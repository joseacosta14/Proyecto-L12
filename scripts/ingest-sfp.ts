/**
 * Cruza la nómina de funcionarios de la SFP con las personas del grafo.
 *
 *   npm run ingest:sfp -- data/raw/sfp/funcionarios_*.csv.zip [--desde-cero]
 *
 * --desde-cero borra antes los vínculos TRABAJA_EN y los meses de cada entidad,
 * para rehacer el cruce completo (por ejemplo, después de corregir la carga).
 *
 * Crea (:EntidadPublica {codigo: "nivel.entidad"}) para cada entidad de la
 * nómina (en municipalidades, "30.<municipalidad>") y, para las cédulas que ya
 * están en el grafo como (:Persona),
 *   (:Persona)-[:TRABAJA_EN {meses, desde, hasta, cargos, estados}]->(:EntidadPublica)
 * Después une cada (:Institucion) de la DNCP con su entidad:
 *   (:Institucion)-[:PERTENECE_A {similitud, via}]->(:EntidadPublica)
 * solo si el código PGN coincide y los nombres se parecen (ver entidades.ts).
 * Los meses se suman a los ya cargados, así que se puede cargar de a un mes
 * y repetir sin duplicar. Las personas que entren al grafo después (nuevos
 * proveedores) se cruzan al volver a correr esta carga.
 */
import { basename } from "node:path";
import { closeDriver, getDriver } from "../src/db/driver.js";
import { filasCsv } from "../src/etl/fuentes/csv.js";
import { equivalencias, type InstitucionParaCruce } from "../src/etl/fuentes/entidades.js";
import { AcumuladorSfp, filaSfp, FUENTE_SFP } from "../src/etl/fuentes/sfp.js";
import { lineasZip } from "../src/etl/fuentes/zip.js";

async function main() {
  const archivos = process.argv.slice(2).filter((a) => !a.startsWith("--"));
  if (!archivos.length) {
    console.error("Uso: npm run ingest:sfp -- data/raw/sfp/funcionarios_2026_11.csv.zip …");
    process.exit(2);
  }
  const driver = getDriver();
  await driver.verifyConnectivity();
  const t0 = Date.now();
  try {
    const r = await driver.executeQuery("MATCH (p:Persona) RETURN p.documento AS d", {}, { routing: "READ" });
    const documentos = new Set(r.records.map((x) => String(x.get("d"))));
    console.log(`${documentos.size} personas del grafo para cruzar.`);

    if (process.argv.includes("--desde-cero")) {
      await driver.executeQuery("MATCH (:Persona)-[t:TRABAJA_EN]->(:EntidadPublica) DELETE t");
      await driver.executeQuery("MATCH (ep:EntidadPublica) REMOVE ep.meses_sfp, ep.ultimo_mes_sfp");
      console.log("Vínculos anteriores borrados (--desde-cero).");
    }

    const acc = new AcumuladorSfp();
    let filas = 0;
    for (const archivo of archivos) {
      let enArchivo = 0;
      for await (const fila of filasCsv(lineasZip(archivo, "latin1"))) {
        const f = filaSfp(fila);
        if (!f) continue;
        acc.agregar(f, documentos);
        filas++; enArchivo++;
      }
      console.log(`${basename(archivo)}: ${enArchivo} filas · ${acc.vinculos.size} vínculos persona-entidad hasta ahora`);
    }

    const meta = { fuente: FUENTE_SFP, fecha: new Date().toISOString() };
    await driver.executeQuery(
      `UNWIND $entidades AS e
       MERGE (ep:EntidadPublica {codigo: e.codigo})
       WITH ep, e, coalesce(ep.ultimo_mes_sfp, '') < e.ultimo_mes AS mas_nuevo
       SET ep.nombre_sfp = CASE WHEN mas_nuevo THEN e.nombre ELSE ep.nombre_sfp END,
           ep.ultimo_mes_sfp = CASE WHEN mas_nuevo THEN e.ultimo_mes ELSE ep.ultimo_mes_sfp END,
           ep.nombre = CASE WHEN mas_nuevo THEN e.nombre ELSE coalesce(ep.nombre, e.nombre) END,
           ep.meses_sfp = apoc.coll.sort(apoc.coll.toSet(coalesce(ep.meses_sfp, []) + e.meses)),
           ep.nivel = e.nivel, ep.nivel_nombre = e.nivel_nombre, ep.fuente_sfp = $meta.fuente`,
      { entidades: [...acc.entidades.values()].map((e) => ({ ...e, meses: [...e.meses] })), meta },
    );
    const vinculos = acc.filas();
    for (let i = 0; i < vinculos.length; i += 1000) {
      await driver.executeQuery(
        `UNWIND $filas AS f
         MATCH (p:Persona {documento: f.documento})
         MATCH (ep:EntidadPublica {codigo: f.codigo})
         MERGE (p)-[t:TRABAJA_EN]->(ep)
         WITH t, f, apoc.coll.sort(apoc.coll.toSet(coalesce(t.meses, []) + f.meses)) AS meses
         SET t.meses = meses, t.desde = head(meses), t.hasta = last(meses),
             t.cargos = apoc.coll.sort(apoc.coll.toSet(coalesce(t.cargos, []) + f.cargos)),
             t.estados = apoc.coll.sort(apoc.coll.toSet(coalesce(t.estados, []) + f.estados)),
             t.oees = apoc.coll.sort(apoc.coll.toSet(coalesce(t.oees, []) + f.oees)),
             t.nombre_sfp = f.nombre_sfp, t.fuente = $meta.fuente, t.fecha_carga = datetime($meta.fecha)`,
        { filas: vinculos.slice(i, i + 1000), meta },
      );
    }
    // Equivalencias institución DNCP → entidad SFP, recalculadas con todas las entidades cargadas.
    const ri = await driver.executeQuery(
      "MATCH (i:Institucion) RETURN i.id_dncp AS id_dncp, i.nombre AS nombre, i.codigos_pgn AS codigos_pgn", {}, { routing: "READ" });
    const re = await driver.executeQuery(
      "MATCH (ep:EntidadPublica) RETURN ep.codigo AS codigo, ep.nombre_sfp AS nombre", {}, { routing: "READ" });
    const { unidas, descartadas } = equivalencias(
      ri.records.map((x) => x.toObject() as InstitucionParaCruce),
      re.records.map((x) => x.toObject() as { codigo: string; nombre: string }),
    );
    await driver.executeQuery(
      `MATCH (:Institucion)-[r:PERTENECE_A]->(:EntidadPublica) DELETE r
       WITH count(*) AS borradas
       UNWIND $unidas AS u
       MATCH (i:Institucion {id_dncp: u.id_dncp})
       MATCH (ep:EntidadPublica {codigo: u.codigo})
       MERGE (i)-[r:PERTENECE_A]->(ep)
       SET r.similitud = u.similitud, r.via = u.via, r.fuente = 'Código PGN del OCDS y nombre de la SFP'`,
      { unidas },
    );
    console.log(`${unidas.length} instituciones de la DNCP unidas a su entidad de la SFP (${unidas.filter((u) => u.via === "madre").length} por su institución madre, ${unidas.filter((u) => u.via === "nombre").length} solo por nombre).`);
    if (descartadas.length) {
      console.log(`${descartadas.length} descartadas por nombre distinto con el mismo código:`);
      for (const d of descartadas) console.log(`  ${d.codigo.padEnd(7)} ${d.similitud.toFixed(2)}  ${d.nombre_comparado}  ≠  ${d.nombre_sfp}`);
    }

    const personas = new Set(vinculos.map((v) => v.documento)).size;
    console.log(`Listo: ${filas} filas leídas, ${acc.entidades.size} entidades, ${personas} personas del grafo en la nómina (${vinculos.length} vínculos) en ${((Date.now() - t0) / 1000).toFixed(1)} s.`);
  } finally {
    await closeDriver();
  }
}

main().catch((err) => { console.error("\nError:", err); process.exit(1); });
