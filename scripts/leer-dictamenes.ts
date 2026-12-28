/**
 * Lee las planillas de comparación de precios de los dictámenes de estimación de costos ya pasados
 * por OCR (npm run ocr) y resume las señales de cada una.
 *
 *   npm run dictamenes -- [carpeta …] [--min-filas 5]
 *
 * Por defecto recorre data/raw/dncp. Toma los .ocr.json cuyo texto habla de precio referencial o de
 * comparación de precios. Para cada uno guarda <nombre>.dictamen.json con las filas leídas y su estado,
 * y escribe data/reportes/dictamenes.csv con una línea por dictamen.
 *
 * Para cada columna de fuentes busca, entre los presupuestos de la misma carpeta (archivos con
 * "presupuesto" en el nombre, con texto propio o con OCR), el que contiene la mayor parte de sus precios.
 */
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { leerDictamen, resumirDictamen, type FilaDictamen } from "../src/etl/fuentes/dictamen.js";
import { montosEn } from "../src/etl/fuentes/ocr.js";

const ES_DICTAMEN = /precios?\s+referencial|comparaci[oó]n\s+de\s+precios|estimaci[oó]n\s+de\s+costo/i;

async function* archivos(dir: string): AsyncGenerator<string> {
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) yield* archivos(p);
    else if (e.name.endsWith(".ocr.json")) yield p;
  }
}

/** Presupuestos de la carpeta: nombre → montos que aparecen en su texto. */
async function presupuestos(dir: string): Promise<Map<string, Set<number>>> {
  const out = new Map<string, Set<number>>();
  for (const f of await readdir(dir)) {
    if (!/presupuesto/i.test(f) || /^solicitud/i.test(f) || !/\.(ocr\.)?txt$/.test(f)) continue;
    const nombre = f.replace(/\.(ocr\.)?txt$/, "");
    const montos = out.get(nombre) ?? new Set<number>();
    for (const m of montosEn(await readFile(join(dir, f), "utf8"))) montos.add(m);
    out.set(nombre, montos);
  }
  return out;
}

function fuenteDeColumna(filas: FilaDictamen[], columna: number, presup: Map<string, Set<number>>) {
  const valores = filas.map((f) => (f.correccion?.columna === columna ? f.correccion.despejado : f.fuentes[columna]));
  let mejor: { nombre: string; parte: number } | null = null;
  for (const [nombre, montos] of presup) {
    const parte = valores.filter((v) => montos.has(v)).length / valores.length;
    if (!mejor || parte > mejor.parte) mejor = { nombre, parte };
  }
  return mejor && mejor.parte >= 0.6 ? mejor : null;
}

const pct = (a: number, b: number) => (b ? `${Math.round((100 * a) / b)} %` : "—");

async function main() {
  const i = process.argv.indexOf("--min-filas");
  const minFilas = i >= 0 ? Number(process.argv[i + 1]) : 5;
  const rutas = process.argv.slice(2).filter((a, j, all) => !a.startsWith("--") && all[j - 1] !== "--min-filas");
  const lineas = ["archivo,filas,con_promedio_comprobado,columnas,columna_igual_al_referencial,filas_igual,filas_simetricas,fuente_de_esa_columna"];
  let leidos = 0;
  for (const raiz of rutas.length ? rutas : ["data/raw/dncp"]) {
    for await (const json of archivos(raiz)) {
      const base = json.replace(/\.ocr\.json$/, "");
      if (!existsSync(`${base}.ocr.txt`) || !ES_DICTAMEN.test(await readFile(`${base}.ocr.txt`, "utf8"))) continue;
      const doc = JSON.parse(await readFile(json, "utf8"));
      const hermanos = await readdir(dirname(json));
      const ids = hermanos.flatMap((f) => /^ID\s*(\d{6})\.pdf$/i.exec(f)?.[1] ?? []).map(Number);
      const filas = leerDictamen(doc.paginas, ids);
      if (filas.length < minFilas) continue;
      leidos++;
      const r = resumirDictamen(filas);
      const usables = filas.filter((f) => f.estado === "valida" || f.estado === "reparada" || f.estado === "promedio");
      const presup = await presupuestos(dirname(json));
      const fuentes = Array.from({ length: r.columnas ?? 0 }, (_, c) => fuenteDeColumna(usables.filter((f) => f.fuentes.length === r.columnas), c, presup));
      await writeFile(`${base}.dictamen.json`, JSON.stringify({ pdf: doc.pdf, sha256: doc.sha256, resumen: r, fuentes, filas }, null, 1));

      // La columna en que el referencial coincide más veces con la fuente.
      const c = r.referencialIgualAFuente.reduce((m, v, k, a) => (v > a[m] ? k : m), 0);
      const igual = r.referencialIgualAFuente[c] ?? 0, sim = r.simetricas[c] ?? 0;
      const fuente = fuentes[c] ? `${fuentes[c]!.nombre} (${pct(fuentes[c]!.parte * 100, 100)})` : "";
      lineas.push([json, r.filas, r.validas, r.columnas ?? "", c + 1, igual, sim, `"${fuente}"`].join(","));
      const marca = r.validas >= minFilas && igual / r.validas >= 0.6 ? "  ← referencial = una fuente" : "";
      console.log(`${json}\n  ${r.filas} filas · ${r.validas} con promedio comprobado (${pct(r.validas, r.filas)}) · ${r.columnas ?? "?"} fuentes · `
        + `columna ${c + 1}: referencial igual en ${igual} (${pct(igual, r.validas)}), simétrica en ${sim}${fuente ? ` · ${fuente}` : ""}${marca}`);
    }
  }
  await mkdir("data/reportes", { recursive: true });
  await writeFile("data/reportes/dictamenes.csv", lineas.join("\n") + "\n");
  console.log(`\n${leidos} dictámenes leídos · data/reportes/dictamenes.csv`);
}

main();
