/**
 * Baja los "Antecedentes de la Estimación de Costos" de una lista de llamados de la DNCP: el zip (o
 * PDF, o rar) que la UOC sube con el dictamen de estimación de costos y los presupuestos.
 *
 *   npx tsx scripts/descargar-antecedentes.ts <lista.csv> [--pausa 1500]
 *   npx tsx scripts/descargar-antecedentes.ts --buscar data/raw/ocp-63/2025.jsonl.gz … > lista.csv
 *
 * Con --buscar recorre el OCDS en bloque y escribe, por cada documento de ese tipo, una fila con
 * ocid, id_llamado, entidad, categoria, fecha, monto, titulo, url y archivo, para elegir la muestra.
 *
 * La lista a bajar es un CSV con al menos las columnas `carpeta` (relativa a data/raw/dncp, terminada
 * en x_<id_llamado>, que es de donde `npm run dictamenes` saca el número de llamado), `url` y `archivo`.
 * Baja de a uno, con una pausa entre pedidos, y saltea las carpetas que ya tienen archivos. Los zip y
 * rar se descomprimen sin subcarpetas; el original queda como antecedentes.<ext>.
 * Después: `npm run ocr -- <carpeta>`, `npm run dictamenes -- <carpeta>` y `npm run ingest:dictamenes`.
 */
import { execFileSync } from "node:child_process";
import { createReadStream, existsSync } from "node:fs";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { createGunzip } from "node:zlib";

const RAIZ = "data/raw/dncp";
const TIPO = /^antecedentes de la estimaci/i;

function csvLinea(campos: unknown[]): string {
  return campos.map((c) => {
    const s = c == null ? "" : String(c);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  }).join(",");
}

function csvFilas(texto: string): Record<string, string>[] {
  const filas: string[][] = [];
  let fila: string[] = [], campo = "", comillas = false;
  for (let i = 0; i < texto.length; i++) {
    const c = texto[i];
    if (comillas) {
      if (c === '"' && texto[i + 1] === '"') { campo += '"'; i++; }
      else if (c === '"') comillas = false;
      else campo += c;
    } else if (c === '"') comillas = true;
    else if (c === ",") { fila.push(campo); campo = ""; }
    else if (c === "\n") { fila.push(campo.replace(/\r$/, "")); filas.push(fila); fila = []; campo = ""; }
    else campo += c;
  }
  if (campo || fila.length) { fila.push(campo); filas.push(fila); }
  const [cab, ...resto] = filas;
  return resto.filter((f) => f.length > 1).map((f) => Object.fromEntries(cab.map((k, j) => [k, f[j] ?? ""])));
}

async function buscar(archivos: string[]) {
  console.log(csvLinea(["ocid", "id_llamado", "entidad", "categoria", "fecha", "monto", "titulo", "url", "archivo"]));
  for (const a of archivos) {
    const entrada = a.endsWith(".gz") ? createReadStream(a).pipe(createGunzip()) : createReadStream(a);
    for await (const linea of createInterface({ input: entrada, crlfDelay: Infinity })) {
      if (!linea.includes("Antecedentes de la Estimaci")) continue;
      const o = JSON.parse(linea);
      const r = o.compiledRelease ?? o;
      const t = r.tender ?? {};
      for (const d of t.documents ?? []) {
        if (!TIPO.test(d.documentTypeDetails ?? "")) continue;
        const pe = t.procuringEntity ?? r.buyer ?? {};
        console.log(csvLinea([r.ocid, r.planning?.identifier ?? r.ocid?.split("-")[2], pe.name, t.mainProcurementCategory,
          (t.datePublished ?? r.date ?? "").slice(0, 10), t.value?.amount, (t.title ?? "").slice(0, 160), d.url, d.title]));
      }
    }
  }
}

async function bajar(lista: string, pausa: number) {
  const filas = csvFilas(await readFile(lista, "utf8"));
  let bajados = 0, salteados = 0, fallidos = 0;
  for (const [k, f] of filas.entries()) {
    if (!/x_\d{6}$/.test(f.carpeta) || !/^https:\/\/www\.contrataciones\.gov\.py\//.test(f.url)) {
      console.log(`fila ${k + 2}: carpeta o url inválida, se saltea`);
      fallidos++;
      continue;
    }
    const dir = join(RAIZ, f.carpeta);
    if (existsSync(dir) && (await readdir(dir)).length) { salteados++; continue; }
    await mkdir(dir, { recursive: true });
    try {
      const r = await fetch(f.url, { headers: { "user-agent": "motor-de-grafos (investigacion con datos abiertos)" }, signal: AbortSignal.timeout(120_000) });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const bytes = Buffer.from(await r.arrayBuffer());
      const ext = bytes.subarray(0, 4).toString("latin1") === "PK\u0003\u0004" ? "zip"
        : bytes.subarray(0, 4).toString("latin1") === "Rar!" ? "rar"
        : bytes.subarray(0, 4).toString("latin1") === "%PDF" ? "pdf"
        : (f.archivo.split(".").pop() ?? "bin").toLowerCase();
      const original = join(dir, `antecedentes.${ext}`);
      await writeFile(original, bytes);
      if (ext === "zip") execFileSync("unzip", ["-j", "-o", "-qq", original, "-d", dir], { stdio: "ignore" });
      else if (ext === "rar") execFileSync("unrar", ["e", "-o+", "-idq", original, dir + "/"], { stdio: "ignore" });
      bajados++;
      console.log(`${k + 1}/${filas.length} ${f.carpeta} · ${(bytes.length / 1e6).toFixed(1)} MB · ${ext}`);
    } catch (e) {
      fallidos++;
      console.log(`${k + 1}/${filas.length} ${f.carpeta} · error: ${(e as Error).message}`);
    }
    await new Promise((ok) => setTimeout(ok, pausa));
  }
  console.log(`\n${bajados} bajados · ${salteados} ya estaban · ${fallidos} con error`);
}

const args = process.argv.slice(2);
const i = args.indexOf("--pausa");
const pausa = i >= 0 ? Number(args[i + 1]) : 1500;
if (args[0] === "--buscar") await buscar(args.slice(1));
else if (args[0]) await bajar(args[0], pausa);
else console.error("Uso: descargar-antecedentes.ts <lista.csv> | --buscar <ocds.jsonl.gz …>");
