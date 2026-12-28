/**
 * Lleva al grafo qué oferentes de cada llamado aparecen como fuente del precio referencial en sus
 * documentos de estimación de costos (detector B12).
 *
 *   npm run ingest:estimaciones -- [carpeta …]
 *
 * Por defecto recorre data/raw/dncp. Toma el texto de cada documento (<nombre>.ocr.txt del OCR, o
 * <nombre>.txt de la capa propia del PDF), con el número de llamado de la carpeta (x_461292 o
 * 461292), y se queda con los de estimación de costos (`esDocumentoDeEstimacion`: hablan de precio
 * referencial, o están en el paquete de antecedentes, y no son informes de evaluación ni dictámenes de
 * adjudicación). Busca en ellos a los oferentes del
 * llamado (`oferentesCitados`) y crea
 *   (:Empresa)-[:COTIZO_REFERENCIA {archivos, via, como}]->(:Licitacion)
 * Es idempotente: borra las aristas de los llamados que recorre antes de escribirlas.
 */
import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { closeDriver, getDriver } from "../src/db/driver.js";
import { idLlamadoDeRuta } from "../src/etl/fuentes/dictamen.js";
import { esDocumentoDeEstimacion, llamadosCitados, oferentesCitados, type Cita, type Oferente } from "../src/etl/fuentes/estimacion.js";

const DEL_LLAMADO = "(l.id_llamado = id OR l.ocid STARTS WITH 'ocds-03ad3f-' + id + '-')";

/** Textos de documentos: el del OCR, o el propio del PDF si no hay OCR. */
async function* textos(dir: string): AsyncGenerator<string> {
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) yield* textos(p);
    else if (e.name.endsWith(".ocr.txt")) yield p;
    else if (e.name.endsWith(".txt") && !e.name.endsWith(".ocr.txt") && !existsSync(p.replace(/\.txt$/, ".ocr.txt"))
      && (existsSync(p.replace(/\.txt$/, ".pdf")) || existsSync(p.replace(/\.txt$/, ".PDF")))) yield p;
  }
}

async function main() {
  const rutas = process.argv.slice(2).filter((a) => !a.startsWith("--"));
  const porLlamado = new Map<string, { ruta: string; texto: string }[]>();
  let vistos = 0;
  for (const raiz of rutas.length ? rutas : ["data/raw/dncp"]) {
    for await (const ruta of textos(raiz)) {
      const id = idLlamadoDeRuta(ruta);
      if (!id) continue;
      vistos++;
      const texto = await readFile(ruta, "utf8");
      if (!esDocumentoDeEstimacion(texto, ruta, await readdir(dirname(ruta)))) continue;
      porLlamado.set(id, [...(porLlamado.get(id) ?? []), { ruta, texto }]);
    }
  }
  const llamados = [...porLlamado.keys()];
  console.log(`${vistos} documentos con número de llamado; ${[...porLlamado.values()].flat().length} de estimación, en ${llamados.length} llamados.`);

  const driver = getDriver();
  await driver.verifyConnectivity();
  try {
    const of = await driver.executeQuery(
      `UNWIND $llamados AS id
       MATCH (l:Licitacion) WHERE ${DEL_LLAMADO}
       OPTIONAL MATCH (e:Empresa)-[:OFERTO_EN]->(l)
       RETURN id, collect(DISTINCT {ruc: e.ruc, nombres: [e.razon_social, e.razon_social_set]}) AS oferentes`,
      { llamados }, { routing: "READ" },
    );
    const oferentes = new Map(of.records.map((r) => [r.get("id") as string, (r.get("oferentes") as Oferente[]).filter((o) => o.ruc)]));
    const citados = [...new Set([...porLlamado.values()].flat().flatMap((d) => llamadosCitados(d.texto)))];
    const gan = await driver.executeQuery(
      `UNWIND $citados AS id
       MATCH (l:Licitacion) WHERE ${DEL_LLAMADO}
       MATCH (l)-[:TIENE_ADJUDICACION]->(:Adjudicacion)<-[:ADJUDICADA_EN]-(g:Empresa)
       RETURN id, collect(DISTINCT g.ruc) AS rucs`,
      { citados }, { routing: "READ" },
    );
    const ganadores = new Map(gan.records.map((r) => [r.get("id") as string, r.get("rucs") as string[]]));

    await driver.executeQuery(
      `UNWIND $llamados AS id MATCH (l:Licitacion) WHERE ${DEL_LLAMADO} MATCH ()-[c:COTIZO_REFERENCIA]->(l) DELETE c`,
      { llamados },
    );
    let aristas = 0, conDos = 0;
    for (const [id, docs] of porLlamado) {
      const ofs = oferentes.get(id);
      if (!ofs) { console.log(`${id}: el llamado no está en el grafo`); continue; }
      const porRuc = new Map<string, { cita: Cita; archivos: string[] }>();
      const orden: Record<Cita["via"], number> = { ruc: 0, nombre: 1, contrato: 2 };
      for (const d of docs) {
        for (const c of oferentesCitados(d.texto, ofs, ganadores, id)) {
          const prev = porRuc.get(c.ruc);
          if (!prev) porRuc.set(c.ruc, { cita: c, archivos: [d.ruta] });
          else {
            prev.archivos.push(d.ruta);
            if (orden[c.via] < orden[prev.cita.via]) prev.cita = c;
          }
        }
      }
      const filas = [...porRuc.values()].map((x) => ({ ruc: x.cita.ruc, via: x.cita.via, como: x.cita.como, archivos: x.archivos }));
      if (!filas.length) continue;
      await driver.executeQuery(
        `WITH $id AS id MATCH (l:Licitacion) WHERE ${DEL_LLAMADO}
         UNWIND $filas AS f
         MATCH (e:Empresa {ruc: f.ruc})
         MERGE (e)-[c:COTIZO_REFERENCIA]->(l)
         SET c.via = f.via, c.como = f.como, c.archivos = f.archivos, c.fecha_carga = datetime()`,
        { id, filas },
      );
      aristas += filas.length;
      if (filas.length >= 2) conDos++;
      console.log(`${id} · ${ofs.length} oferentes · fuentes del precio: ${filas.map((f) => `${f.como} (${f.via})`).join("; ")}`);
    }
    console.log(`\n${aristas} oferentes como fuente del precio; ${conDos} llamados con dos o más.`);
  } finally {
    await closeDriver();
  }
}

main().catch((err) => { console.error("\nError:", err); process.exit(1); });
