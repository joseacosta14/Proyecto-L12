/**
 * OCR de los PDF de la DNCP que no tienen capa de texto.
 *
 *   npm run ocr -- [carpeta o PDF …] [--forzar] [--dpi 300] [--lang spa] [--hilos N]
 *
 * Por defecto recorre data/raw/dncp. Para cada PDF:
 *   - si pdftotext ya da texto, lo guarda en <nombre>.txt (si no existe) y sigue;
 *   - si es un escaneo, rasteriza cada página con pdftoppm y le pasa tesseract, y guarda
 *     <nombre>.ocr.txt (texto por página, con "=== página N") y <nombre>.ocr.json
 *     (renglones con la posición de cada palabra y su confianza, para leer tablas).
 * Lleva un manifiesto (data/raw/dncp/ocr-manifiesto.json) con el SHA-256 de cada PDF:
 * si el archivo no cambió, no se vuelve a procesar. Necesita poppler-utils, tesseract-ocr
 * y tesseract-ocr-spa.
 */
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { availableParallelism, tmpdir } from "node:os";
import { basename, dirname, extname, join } from "node:path";
import { promisify } from "node:util";
import { necesitaOcr, renglonesTsv, type Renglon } from "../src/etl/fuentes/ocr.js";

const ejecutar = promisify(execFile);
const MAX_BUFFER = 64 * 1024 * 1024;

interface Entrada {
  sha256: string;
  paginas: number;
  modo: "nativo" | "ocr";
  confianza?: number;
  fecha: string;
}

function opcion(nombre: string, porDefecto: string): string {
  const i = process.argv.indexOf(`--${nombre}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : porDefecto;
}

async function* pdfs(ruta: string): AsyncGenerator<string> {
  const s = await stat(ruta);
  if (s.isFile()) {
    if (extname(ruta).toLowerCase() === ".pdf") yield ruta;
    return;
  }
  for (const e of (await readdir(ruta, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
    yield* pdfs(join(ruta, e.name));
  }
}

async function paginasPdf(pdf: string): Promise<number> {
  const { stdout } = await ejecutar("pdfinfo", [pdf], { maxBuffer: MAX_BUFFER });
  return Number(/^Pages:\s+(\d+)/m.exec(stdout)?.[1] ?? 0);
}

/** Corre `tarea` sobre cada elemento con a lo sumo `n` a la vez; devuelve los resultados en orden. */
async function enParalelo<T, R>(items: T[], n: number, tarea: (x: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let siguiente = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (siguiente < items.length) {
      const i = siguiente++;
      out[i] = await tarea(items[i]);
    }
  }));
  return out;
}

// Un hilo por tesseract y varias páginas a la vez: rinde más que dejar que cada tesseract use 4 hilos.
const ENTORNO_TESS = { ...process.env, OMP_THREAD_LIMIT: "1" };

async function ocrPdf(pdf: string, paginas: number, dpi: string, lang: string, hilos: number) {
  const tmp = await mkdtemp(join(tmpdir(), "ocr-"));
  try {
    const numeros = Array.from({ length: paginas }, (_, i) => i + 1);
    return await enParalelo(numeros, hilos, async (n) => {
      const img = join(tmp, `p${n}`);
      await ejecutar("pdftoppm", ["-r", dpi, "-gray", "-png", "-f", String(n), "-l", String(n), "-singlefile", pdf, img], { maxBuffer: MAX_BUFFER });
      // psm 4: una columna de texto de tamaño variable; conserva mejor las filas de las tablas que el 3.
      const { stdout } = await ejecutar("tesseract", [`${img}.png`, "-", "-l", lang, "--psm", "4", "tsv"], { maxBuffer: MAX_BUFFER, env: ENTORNO_TESS });
      await rm(`${img}.png`, { force: true });
      return { pagina: n, renglones: renglonesTsv(stdout, n) as Renglon[] };
    });
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
}

async function main() {
  const rutas = process.argv.slice(2).filter((a, i, all) => !a.startsWith("--") && !all[i - 1]?.match(/^--(dpi|lang|hilos)$/));
  const forzar = process.argv.includes("--forzar");
  const dpi = opcion("dpi", "300");
  const lang = opcion("lang", "spa");
  const hilos = Math.max(1, Number(opcion("hilos", String(Math.max(1, availableParallelism() - 2)))));
  const manifiestoRuta = "data/raw/dncp/ocr-manifiesto.json";
  const manifiesto: Record<string, Entrada> = existsSync(manifiestoRuta) ? JSON.parse(await readFile(manifiestoRuta, "utf8")) : {};

  try {
    await ejecutar("tesseract", ["--list-langs"]);
  } catch {
    console.error("Falta tesseract. Instalar con: sudo apt install tesseract-ocr tesseract-ocr-spa");
    process.exit(1);
  }

  let nativos = 0, ocr = 0, saltados = 0, errores = 0;
  for (const raiz of rutas.length ? rutas : ["data/raw/dncp"]) {
    for await (const pdf of pdfs(raiz)) {
      const base = join(dirname(pdf), basename(pdf, extname(pdf)));
      try {
        const sha256 = createHash("sha256").update(await readFile(pdf)).digest("hex");
        const previa = manifiesto[pdf];
        if (!forzar && previa?.sha256 === sha256 && (previa.modo === "nativo" || existsSync(`${base}.ocr.txt`))) {
          saltados++;
          continue;
        }
        const paginas = await paginasPdf(pdf);
        const { stdout: nativo } = await ejecutar("pdftotext", ["-layout", pdf, "-"], { maxBuffer: MAX_BUFFER });
        if (!necesitaOcr(nativo, paginas)) {
          if (!existsSync(`${base}.txt`)) await writeFile(`${base}.txt`, nativo);
          manifiesto[pdf] = { sha256, paginas, modo: "nativo", fecha: new Date().toISOString() };
          nativos++;
          continue;
        }
        const t0 = Date.now();
        const porPagina = await ocrPdf(pdf, paginas, dpi, lang, hilos);
        const todos = porPagina.flatMap((p) => p.renglones);
        const confianza = todos.length ? todos.reduce((s, r) => s + r.confianza, 0) / todos.length : 0;
        const texto = porPagina.map((p) => `=== página ${p.pagina}\n${p.renglones.map((r) => r.texto).join("\n")}`).join("\n\n");
        await writeFile(`${base}.ocr.txt`, texto + "\n");
        await writeFile(`${base}.ocr.json`, JSON.stringify({ pdf: basename(pdf), sha256, dpi: Number(dpi), lang, paginas: porPagina }, null, 1));
        manifiesto[pdf] = { sha256, paginas, modo: "ocr", confianza: Math.round(confianza), fecha: new Date().toISOString() };
        ocr++;
        console.log(`OCR ${pdf} · ${paginas} pág. · confianza ${Math.round(confianza)} · ${((Date.now() - t0) / 1000).toFixed(0)} s`);
        await writeFile(manifiestoRuta, JSON.stringify(manifiesto, null, 1));
      } catch (e) {
        errores++;
        console.error(`ERROR ${pdf}: ${(e as Error).message.split("\n")[0]}`);
      }
    }
  }
  await writeFile(manifiestoRuta, JSON.stringify(manifiesto, null, 1));
  console.log(`\n${ocr} con OCR · ${nativos} con texto propio · ${saltados} sin cambios · ${errores} con error`);
}

main();
