/**
 * Descarga las causas del observatorio de la Corte y los procesados de las relevantes.
 *   npx tsx scripts/descargar-causas.ts [--solo-lista]
 * Hace un pedido por causa, con pausa, y retoma donde quedó.
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { causaRelevante, type Causa, type Procesado } from "../src/etl/fuentes/csj.js";

const DIR = "data/raw/csj", BASE = "https://datos.csj.gov.py/rest";
const COL_CAUSA = ["codigoCaso", "nroExpediente", "caratula", "hechoPunible", "despachoJudicialCausa", "estadoCasoDespacho", "nombreFiscal", "fechaPrimerActo"];
const COL_PROC = ["codigoCaso", "nombreCompleto", "descripcionTipoActuacion", "fechaUltimaResolucion", "descripcionEstadoProcesal", "estadoCausa"];

async function pedir<T>(recurso: string, cols: string[], filtro: Record<string, string> = {}): Promise<T[]> {
  const q = new URLSearchParams({ draw: "1", start: "0", length: "-1", "order[0][column]": "0", "order[0][dir]": "desc", "search[value]": "", "search[regex]": "false" });
  cols.forEach((c, i) => {
    q.set(`columns[${i}][data]`, c); q.set(`columns[${i}][searchable]`, "true"); q.set(`columns[${i}][orderable]`, "true");
    q.set(`columns[${i}][name]`, ""); q.set(`columns[${i}][extraData]`, "");
    q.set(`columns[${i}][search][value]`, filtro[c] ?? ""); q.set(`columns[${i}][search][regex]`, "false");
  });
  for (let i = 0; ; i++) {
    try {
      const r = await fetch(`${BASE}/${recurso}/data/all?${q}`, { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(90_000) });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return ((await r.json()) as { data: T[] }).data;
    } catch (e) {
      if (i >= 3) throw e;
      await new Promise((ok) => setTimeout(ok, 5000 * (i + 1)));
    }
  }
}

await mkdir(DIR, { recursive: true });
const causas = await pedir<Causa>("causascorrupcion", COL_CAUSA);
await writeFile(`${DIR}/causas.json`, JSON.stringify(causas, null, 1));
const rel = causas.filter(causaRelevante);
console.log(`${causas.length} causas, ${rel.length} de delitos relevantes.`);
if (!process.argv.includes("--solo-lista")) {
  const archivo = `${DIR}/procesados.json`;
  const hechos: Record<string, Procesado[]> = JSON.parse(await readFile(archivo, "utf8").catch(() => "{}"));
  let n = 0;
  for (const c of rel) {
    const k = String(c.codigoCaso);
    if (hechos[k]) continue;
    const ps = await pedir<Procesado>("procesadoscausascorrupcion", COL_PROC, { codigoCaso: k });
    // Si el filtro no se aplicara vendrían procesados de otras causas: se corta antes de guardar.
    if (ps.some((p) => String(p.codigoCaso) !== k)) throw new Error(`El filtro por causa no se aplicó (${k})`);
    hechos[k] = ps;
    if (++n % 25 === 0) { await writeFile(archivo, JSON.stringify(hechos)); console.log(`${n} causas…`); }
    await new Promise((ok) => setTimeout(ok, 400));
  }
  await writeFile(archivo, JSON.stringify(hechos));
  console.log(`Procesados: ${Object.values(hechos).flat().length} filas de ${Object.keys(hechos).length} causas.`);
}
