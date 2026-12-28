/**
 * Lleva al grafo los dictámenes de estimación de costos leídos con `npm run dictamenes`.
 *
 *   npm run ingest:dictamenes -- [carpeta …]
 *
 * Por defecto recorre data/raw/dncp buscando los .dictamen.json. Para cada uno con número de llamado
 * (la carpeta x_461292 o 461292) crea:
 *   (:Licitacion)-[:TIENE_DICTAMEN]->(:DictamenCosto {sha256, archivo, filas, validas, columnas, …})
 *   (:DictamenCosto)-[:USA_PRESUPUESTO {columna, nombre, cruce, parte, filas_igual, simetricas}]->(:Empresa)
 * La empresa de cada columna sale del RUC del presupuesto o de la solicitud, o de su nombre si es
 * igual al de una sola empresa del grafo (ver `cruzarFuente`). Una columna de precios adjudicados
 * ("CONTRATO 134/2024 ID 450223", o "Precios adjudicados (ID …, …)" con varios) es de quienes ganaron esos llamados, uno por ID (cruce
 * "adjudicado"). Las columnas sin empresa quedan en
 * `d.nombres_fuente`; el tipo de cada columna ("presupuesto", "adjudicado" o vacío), en `d.tipos_fuente`. Guarda también la cantidad, el referencial y la descripción de las filas con el
 * promedio comprobado, que el detector B10 compara con los precios adjudicados, las filas en que el
 * "promedio" declarado es una fuente sin ser el promedio (`no_promedia`, `igual_no_promedia`) y las
 * fuentes que salen de otra por una diferencia o un factor constante (`derivadas`, en JSON).
 * Es idempotente: vuelve a escribir el dictamen y sus presupuestos.
 */
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { closeDriver, getDriver } from "../src/db/driver.js";
import { ADJUDICACION_CANCELADA } from "../src/detectores/umbrales.js";
import { cruzarFuente, indiceEmpresas, type FilaDictamen, type ResumenDictamen } from "../src/etl/fuentes/dictamen.js";

interface FuenteJson { nombre: string; nombre_fuente?: string; parte: number; rucs?: string[]; rucs_solicitud?: string[]; tipo?: string | null }
interface DictamenJson { pdf: string; sha256: string; id_llamado?: string | null; resumen: ResumenDictamen; fuentes: (FuenteJson | null)[]; filas: FilaDictamen[] }

async function* archivos(dir: string): AsyncGenerator<string> {
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) yield* archivos(p);
    else if (e.name.endsWith(".dictamen.json")) yield p;
  }
}

const USABLE = new Set(["valida", "reparada", "promedio"]);

// Algunas licitaciones del OCDS no traen planning.identifier (id_llamado nulo): el ocid lleva el número.
const DEL_LLAMADO = "(l.id_llamado = id OR l.ocid STARTS WITH 'ocds-03ad3f-' + id + '-')";

/** "CONTRATO 134/2024 ID 450223" → ["450223"]; "Precios adjudicados (ID 455141, 455765)" → los dos. */
function idsDeNombre(nombre: string): string[] {
  const m = /\bID\s*N?[°º]?\s*(\d{6}(?:\s*,\s*\d{6})*)/i.exec(nombre);
  return m ? m[1].split(/\s*,\s*/) : [];
}

async function main() {
  const rutas = process.argv.slice(2).filter((a) => !a.startsWith("--"));
  const driver = getDriver();
  await driver.verifyConnectivity();
  const fuente = "Dictamen de estimación de costos de la UOC (documentos del llamado en la DNCP, leídos con OCR)";
  try {
    const dictamenes: { ruta: string; d: DictamenJson }[] = [];
    for (const raiz of rutas.length ? rutas : ["data/raw/dncp"]) {
      for await (const ruta of archivos(raiz)) {
        const d = JSON.parse(await readFile(ruta, "utf8")) as DictamenJson;
        if (!d.id_llamado) { console.log(`sin número de llamado (no está en una carpeta x_NNNNNN): ${ruta}`); continue; }
        dictamenes.push({ ruta, d });
      }
    }
    const llamados = [...new Set(dictamenes.map((x) => x.d.id_llamado!))];
    const conv = await driver.executeQuery(
      `UNWIND $llamados AS id
       MATCH (i:Institucion)-[:CONVOCA]->(l:Licitacion) WHERE ${DEL_LLAMADO}
       RETURN DISTINCT id, i.ruc AS ruc`,
      { llamados }, { routing: "READ" },
    );
    const rucConvocante = new Map(conv.records.map((r) => [r.get("id") as string, r.get("ruc") as string | null]));
    const emp = await driver.executeQuery("MATCH (e:Empresa) RETURN e.ruc AS ruc, e.razon_social AS razon_social", {}, { routing: "READ" });
    const indice = indiceEmpresas(emp.records.map((r) => ({ ruc: r.get("ruc") as string, razon_social: r.get("razon_social") as string | null })));
    // Columnas de precios adjudicados en otro llamado: el número de llamado que cita el encabezado.
    const idsCitados = [...new Set(dictamenes.flatMap(({ d }) => d.fuentes.flatMap((f) => idsDeNombre(f?.nombre_fuente ?? f?.nombre ?? ""))))];
    const adj = await driver.executeQuery(
      `UNWIND $ids AS id
       MATCH (l:Licitacion)-[:TIENE_ADJUDICACION]->(a:Adjudicacion)<-[:ADJUDICADA_EN]-(e:Empresa) WHERE ${DEL_LLAMADO}
         AND NOT coalesce(a.estado, '') IN $canceladas
       RETURN id, collect(DISTINCT e.ruc) AS rucs`,
      { ids: idsCitados, canceladas: ADJUDICACION_CANCELADA }, { routing: "READ" },
    );
    const ganadorDe = new Map<string, string>(adj.records.flatMap((r) => ((r.get("rucs") as string[]).length === 1 ? [[r.get("id") as string, (r.get("rucs") as string[])[0]] as [string, string]] : [])));

    let cargados = 0;
    for (const { ruta, d } of dictamenes) {
      if (!rucConvocante.has(d.id_llamado!)) { console.log(`${d.id_llamado}: el llamado no está en el grafo · ${ruta}`); continue; }
      const r = d.resumen;
      const usables = d.filas.filter((f) => USABLE.has(f.estado) && f.fuentes.length === r.columnas);
      type Pres = { columna: number; nombre: string; archivo: string; parte: number; filas_igual: number; simetricas: number; ruc?: string; cruce?: string; ruc_documento?: string };
      const presupuestos = d.fuentes.flatMap((f, columna): Pres[] => {
        if (!f) return [];
        const nombre = f.nombre_fuente ?? f.nombre;
        const base = { columna, nombre, archivo: f.nombre, parte: f.parte, filas_igual: r.referencialIgualAFuente[columna] ?? 0, simetricas: r.simetricas[columna] ?? 0 };
        // Una columna de precios adjudicados es de quienes ganaron los llamados que cita: uno por ID.
        const ganadores = [...new Set(idsDeNombre(nombre).flatMap((id: string) => ganadorDe.get(id) ?? []))];
        if (ganadores.length) return ganadores.map((ruc) => ({ ...base, ruc, cruce: "adjudicado" }));
        const c: { ruc: string; cruce: string; ruc_documento?: string } | null =
          cruzarFuente({ nombre_fuente: nombre, rucs: f.rucs ?? [], rucs_solicitud: f.rucs_solicitud ?? [] }, indice, rucConvocante.get(d.id_llamado!) ?? null);
        return [{ ...base, ...c }];
      });
      await driver.executeQuery(
        `MERGE (d:DictamenCosto {sha256: $sha256})
         SET d.archivo = $archivo, d.pdf = $pdf, d.id_llamado = $id_llamado, d.filas = $filas, d.validas = $validas,
             d.columnas = $columnas, d.igual = $igual, d.no_promedia = $no_promedia, d.igual_no_promedia = $igual_no_promedia, d.derivadas = $derivadas, d.dispersion = $dispersion, d.simetricas = $simetricas, d.nombres_fuente = $nombres, d.tipos_fuente = $tipos,
             d.cantidades = $cantidades, d.referenciales = $referenciales, d.descripciones = $descripciones,
             d.fuente = $fuente, d.fecha_carga = datetime()
         WITH d
         OPTIONAL MATCH (d)-[old:USA_PRESUPUESTO]->() DELETE old
         WITH DISTINCT d
         WITH d, $id_llamado AS id
         MATCH (l:Licitacion) WHERE ${DEL_LLAMADO}
         MERGE (l)-[:TIENE_DICTAMEN]->(d)
         WITH DISTINCT d
         UNWIND $presupuestos AS p
         MATCH (e:Empresa {ruc: p.ruc})
         MERGE (d)-[u:USA_PRESUPUESTO {columna: p.columna, ruc: p.ruc}]->(e)
         SET u.nombre = p.nombre, u.archivo = p.archivo, u.cruce = p.cruce, u.ruc_documento = p.ruc_documento,
             u.parte = p.parte, u.filas_igual = p.filas_igual, u.simetricas = p.simetricas`,
        {
          sha256: d.sha256, archivo: ruta, pdf: d.pdf, id_llamado: d.id_llamado, filas: r.filas, validas: r.validas,
          columnas: r.columnas, igual: r.referencialIgualAFuente,
          no_promedia: r.noPromedia ?? 0, igual_no_promedia: r.igualNoPromedia ?? [], derivadas: JSON.stringify(r.derivadas ?? []), dispersion: r.dispersion ?? null, simetricas: r.simetricas,
          tipos: Array.from({ length: r.columnas ?? 0 }, (_, c) => d.fuentes[c]?.tipo ?? ""),
          nombres: Array.from({ length: r.columnas ?? 0 }, (_, c) => d.fuentes[c]?.nombre_fuente ?? d.fuentes[c]?.nombre ?? null).map((n) => n ?? ""),
          cantidades: usables.map((f) => (Number.isFinite(f.cantidad) ? f.cantidad : 0)), // 0: planilla sin cantidad
          referenciales: usables.map((f) => f.referencial),
          descripciones: usables.map((f) => f.descripcion),
          presupuestos: presupuestos.filter((p) => p.ruc), fuente,
        },
      );
      cargados++;
      const cols = presupuestos.map((p) => `${p.columna + 1}: ${p.nombre} → ${p.ruc ? `${p.ruc} (${p.cruce}${p.ruc_documento ? `, el documento dice ${p.ruc_documento}` : ""})` : "sin empresa"}`);
      console.log(`${d.id_llamado} · ${r.validas} de ${r.filas} filas comprobadas · ${cols.join(" · ")}`);
    }
    console.log(`\n${cargados} dictámenes en el grafo.`);
  } finally {
    await closeDriver();
  }
}

main().catch((err) => { console.error("\nError:", err); process.exit(1); });
