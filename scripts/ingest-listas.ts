/**
 * Marca en el grafo las empresas y personas que figuran en listas internacionales.
 *   npm run ingest:listas
 * Lee data/raw/opensanctions/{us_ofac_sdn,iadb_sanctions,worldbank_debarred}.csv.
 * Por RUC o cédula crea (:Empresa|Persona)-[:EN_LISTA]->(:ListaInternacional). Lo que solo
 * coincide por nombre va a data/casos/listas/por-nombre.csv para revisar a mano. No es una :Sancion
 * de la DNCP y no activa C3: estar en una de estas listas no inhabilita en Paraguay. Es idempotente.
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { closeDriver, getDriver } from "../src/db/driver.js";
import { claveNombre, entradaParaguaya, leerCsv, LISTAS, type EntradaLista } from "../src/etl/fuentes/listas.js";

const entradas: EntradaLista[] = [];
for (const lista of Object.keys(LISTAS)) {
  const filas = leerCsv(await readFile(`data/raw/opensanctions/${lista}.csv`, "utf8"));
  const py = filas.map((f) => entradaParaguaya(f, lista)).filter((x): x is EntradaLista => x !== null);
  console.log(`${LISTAS[lista]}: ${filas.length} entradas, ${py.length} de Paraguay.`);
  entradas.push(...py);
}
const driver = getDriver();
try {
  const r = await driver.executeQuery("MATCH (n) WHERE n:Empresa OR n:Persona RETURN elementId(n) AS id, coalesce(n.ruc, n.documento) AS doc, coalesce(n.razon_social, n.nombre_normalizado) AS nombre, labels(n)[0] AS tipo", {}, { routing: "READ" });
  const nodos = r.records.map((x) => x.toObject() as { id: string; doc: string; nombre: string; tipo: string });
  const porDoc = new Map<string, typeof nodos>(), porNombre = new Map<string, typeof nodos>();
  const sumar = (m: typeof porDoc, k: string, n: (typeof nodos)[number]) => { if (k) m.set(k, [...(m.get(k) ?? []), n]); };
  for (const n of nodos) { sumar(porDoc, String(n.doc ?? "").replace(/-\d$/, ""), n); sumar(porNombre, claveNombre(n.nombre ?? ""), n); }

  const filas: Record<string, unknown>[] = [], pistas: string[][] = [];
  for (const e of entradas) {
    const ciertos = new Set(e.documentos.flatMap((d) => porDoc.get(d) ?? []));
    for (const n of ciertos) filas.push({ nodo: n.id, id: `${e.lista}:${e.id}`, lista: LISTAS[e.lista], nombre: e.nombre, sancion: e.sancion, desde: e.desde, hasta: e.hasta, fuente: `OpenSanctions · ${e.lista}` });
    for (const k of new Set([e.nombre, ...e.alias].map(claveNombre))) {
      if (k.split(" ").length < 2) continue;
      for (const n of porNombre.get(k) ?? []) if (!ciertos.has(n)) pistas.push([LISTAS[e.lista], e.nombre, e.direccion, e.sancion, n.tipo, n.doc, n.nombre, "", ""]);
    }
  }
  await driver.executeQuery("MATCH (x:ListaInternacional) DETACH DELETE x");
  await driver.executeQuery(
    `UNWIND $filas AS f MATCH (n) WHERE elementId(n) = f.nodo
     MERGE (x:ListaInternacional {id: f.id})
     SET x.lista = f.lista, x.nombre = f.nombre, x.sancion = f.sancion, x.desde = f.desde, x.hasta = f.hasta, x.fuente = f.fuente, x.fecha_carga = $ahora
     MERGE (n)-[:EN_LISTA]->(x)`, { filas, ahora: new Date().toISOString() });
  await mkdir("data/casos/listas", { recursive: true });
  const q = (v: string) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  await writeFile("data/casos/listas/por-nombre.csv", ["lista,nombre_lista,direccion_lista,sancion,tipo,documento_grafo,nombre_grafo,confirmado,notas", ...pistas.map((p) => p.map(q).join(","))].join("\n") + "\n");
  console.log(`Por documento: ${filas.length} (${filas.map((f) => f.nombre).join(", ")}). Solo por nombre, para revisar: ${pistas.length} (${pistas.map((p) => p[6]).join(", ")}).`);
} finally { await closeDriver(); }
