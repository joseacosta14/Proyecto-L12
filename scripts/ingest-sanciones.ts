/**
 * Carga sanciones de la DNCP desde un CSV (formato en src/etl/fuentes/sanciones.ts) o desde
 * las páginas JSON de la API v3 (`search/suppliers`), que traen también las revocaciones.
 *
 *   npm run ingest:sanciones -- data/raw/dncp/sanciones/sanciones.csv [--fuente "texto"]
 *   npm run ingest:sanciones -- data/raw/dncp/sanciones/*.json
 *
 * Crea (:Sancion) y (:Empresa)-[:SANCIONADA]->(:Sancion) para las empresas que
 * ya están en el grafo. Un RUC sin DV se busca por su número. Es idempotente.
 */
import { createReadStream } from "node:fs";
import { readFile } from "node:fs/promises";
import { basename } from "node:path";
import { createInterface } from "node:readline";
import { closeDriver, getDriver } from "../src/db/driver.js";
import { filasCsv } from "../src/etl/fuentes/csv.js";
import { filaSancion, sancionesApi, separadorCsv, type SancionRow } from "../src/etl/fuentes/sanciones.js";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 ? process.argv[i + 1] : undefined;
}

async function main() {
  const archivos = process.argv.slice(2).filter((a, i, all) => !a.startsWith("--") && !all[i - 1]?.startsWith("--"));
  if (!archivos.length) {
    console.error("Uso: npm run ingest:sanciones -- <archivo.csv | páginas.json…> [--fuente texto]");
    process.exit(2);
  }
  const json = archivos.every((a) => a.endsWith(".json"));
  if (!json && archivos.length > 1) {
    console.error("Un solo CSV por vez, o solo páginas .json de la API.");
    process.exit(2);
  }
  const fuente = arg("fuente") ?? (json
    ? `DNCP API v3 · search/suppliers (sanciones) · ${new Date().toISOString().slice(0, 10)}`
    : `DNCP · Proveedores sancionados (contrataciones.gov.py) · ${basename(archivos[0])}`);

  const porId = new Map<string, SancionRow>();
  if (json) {
    for (const a of archivos) for (const s of sancionesApi(JSON.parse(await readFile(a, "utf8")))) porId.set(s.id, s);
    console.log(`${archivos.length} páginas, ${porId.size} sanciones (${[...porId.values()].filter((s) => s.levantada && (!s.hasta || s.levantada <= s.hasta)).length} levantadas antes del fin).`);
  } else {
    const archivo = archivos[0];
    const sep = separadorCsv((await readFile(archivo, "utf8")).split(/\r?\n/, 1)[0]);
    const problemas: string[] = [];
    let n = 0;
    const rl = createInterface({ input: createReadStream(archivo, "utf8"), crlfDelay: Infinity });
    for await (const f of filasCsv(rl, sep)) {
      n++;
      const s = filaSancion(f);
      if (typeof s === "string") problemas.push(`fila ${n + 1}: ${s}`);
      else porId.set(s.id, s);
    }
    console.log(`${n} filas, ${porId.size} sanciones válidas${problemas.length ? `, ${problemas.length} con problemas:` : "."}`);
    for (const p of problemas.slice(0, 20)) console.log(`  ${p}`);
  }
  const filas = [...porId.values()];

  const driver = getDriver();
  await driver.verifyConnectivity();
  try {
    const r = await driver.executeQuery(
      `UNWIND $filas AS f
       CALL (f) {
         OPTIONAL MATCH (e:Empresa) WHERE e.ruc = f.ruc OR (NOT f.ruc CONTAINS '-' AND e.ruc STARTS WITH f.ruc + '-')
         RETURN collect(e) AS empresas
       }
       WITH f, empresas WHERE size(empresas) > 0
       MERGE (s:Sancion {id: f.id})
       SET s.tipo = f.tipo, s.tipo_original = f.tipo_original, s.desde = date(f.desde),
           s.hasta = CASE WHEN f.hasta IS NULL THEN null ELSE date(f.hasta) END,
           s.resolucion = f.resolucion, s.motivo = f.motivo, s.url = f.url, s.ruc = f.ruc,
           s.levantada = CASE WHEN f.levantada IS NULL THEN null ELSE date(f.levantada) END,
           s.levantada_motivo = f.levantada_motivo,
           s.razon_social = f.razon_social, s.fuente = $fuente, s.fecha_carga = datetime()
       WITH s, empresas
       UNWIND empresas AS e
       MERGE (e)-[:SANCIONADA]->(s)
       RETURN count(DISTINCT s) AS sanciones, count(DISTINCT e) AS empresas`,
      { filas, fuente },
    );
    const x = r.records[0];
    console.log(`Listo: ${x.get("sanciones")} sanciones de ${x.get("empresas")} empresas del grafo (el resto no está en el grafo).`);
  } finally {
    await closeDriver();
  }
}

main().catch((err) => { console.error("\nError:", err); process.exit(1); });
