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
 * "presupuesto" en el nombre, con texto propio o con OCR), el que contiene la mayor parte de sus precios,
 * y anota los RUC que citan ese presupuesto y las solicitudes dirigidas a esa fuente. El número de
 * llamado sale de la carpeta (x_461292 o 461292). `npm run ingest:dictamenes` lo lleva al grafo.
 */
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { promisify } from "node:util";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { fuentesConRuc, idLlamadoDeRuta, idsCitadosEn, leerDictamen, rucsParaFuente, nombreDePresupuesto, nombresDeColumnas, resumirDictamen, rucsEnTexto, type FilaDictamen } from "../src/etl/fuentes/dictamen.js";
import { normalizeName } from "../src/etl/normalize.js";
import { montosEn, renglonesBbox } from "../src/etl/fuentes/ocr.js";

const ejecutar = promisify(execFile);

const ES_DICTAMEN = /precios?\s+referencial|comparaci[oó]n\s+de\s+precios|estimaci[oó]n\s+de\s+costo/i;

/**
 * Documentos a leer: los escaneos con OCR (<nombre>.ocr.json y .ocr.txt) y los PDF con capa de texto
 * (<nombre>.pdf y .txt, que deja `npm run ocr`). De estos se sacan las posiciones de las palabras con
 * `pdftotext -bbox-layout`, en la escala del OCR.
 */
interface Documento { base: string; texto: string; pdf: string }

async function* archivos(dir: string): AsyncGenerator<Documento> {
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) yield* archivos(p);
    else if (e.name.endsWith(".ocr.json")) {
      const base = p.replace(/\.ocr\.json$/, "");
      if (existsSync(`${base}.ocr.txt`)) yield { base, texto: `${base}.ocr.txt`, pdf: `${base}.pdf` };
    } else if (/\.pdf$/i.test(e.name)) {
      const base = p.replace(/\.pdf$/i, "");
      if (existsSync(`${base}.txt`) && !existsSync(`${base}.ocr.json`)) yield { base, texto: `${base}.txt`, pdf: p };
    }
  }
}

async function posiciones(d: Documento): Promise<{ pdf: string; sha256?: string; paginas: ReturnType<typeof renglonesBbox> }> {
  if (d.texto.endsWith(".ocr.txt")) return JSON.parse(await readFile(`${d.base}.ocr.json`, "utf8"));
  const { stdout } = await ejecutar("pdftotext", ["-bbox-layout", d.pdf, "-"], { maxBuffer: 256 * 1024 * 1024 });
  const sha256 = createHash("sha256").update(await readFile(d.pdf)).digest("hex");
  return { pdf: d.pdf, sha256, paginas: renglonesBbox(stdout) };
}

/** Presupuestos de la carpeta: nombre → montos que aparecen en su texto y RUC que cita. */
async function presupuestos(dir: string): Promise<Map<string, { montos: Set<number>; rucs: Set<string> }>> {
  const out = new Map<string, { montos: Set<number>; rucs: Set<string> }>();
  for (const f of await readdir(dir)) {
    // "Presupuesto de …", "Cotización …" o "CMGV PRECIOS REFERENCIAL" (Policía, 464541).
    if (!/presupuesto|cotizaci[oó]n|precios?\s*referencial/i.test(f) || /^solicitud/i.test(f) || !/\.(ocr\.)?txt$/.test(f)) continue;
    // Un cuadro comparativo o la propia planilla traen los precios de todas las fuentes: no son el presupuesto de una.
    if (/cuadro|comparativ|planilla|dictamen|antecedentes|metodolog/i.test(f)) continue;
    const nombre = f.replace(/\.(ocr\.)?txt$/, "");
    const p = out.get(nombre) ?? { montos: new Set<number>(), rucs: new Set<string>() };
    const texto = await readFile(join(dir, f), "utf8");
    for (const m of montosEn(texto)) p.montos.add(m);
    for (const r of rucsEnTexto(texto)) p.rucs.add(r);
    out.set(nombre, p);
  }
  return out;
}

// Palabras que no distinguen a un oferente de otro en el nombre de un archivo.
const GENERICAS = new Set(["CONSTRUCCIONES", "CONSTRUCTORA", "INGENIERIA", "EMPRESA", "EMPRENDIMIENTOS", "SERVICIOS", "SA", "SRL", "EAS", "DE", "LA", "EL", "Y"]);

/**
 * RUC de las solicitudes de presupuesto (o de precio referencial) dirigidas a la misma fuente: las que
 * llevan en el nombre alguna palabra propia del presupuesto ("MF", "CSE", "BEM"). Traen también el RUC
 * de la convocante, que se descarta al cruzar con el grafo.
 */
async function rucsDeSolicitudes(dir: string, nombre: string): Promise<string[]> {
  const propias = nombreDePresupuesto(nombre).toUpperCase().split(/[^A-ZÑ0-9]+/).filter((w) => w.length >= 2 && !GENERICAS.has(w));
  if (!propias.length) return [];
  const out = new Set<string>();
  for (const f of await readdir(dir)) {
    if (!/^solicitud/i.test(f) || !/\.(ocr\.)?txt$/.test(f)) continue;
    const palabras = new Set(f.replace(/\.(ocr\.)?txt$/, "").toUpperCase().split(/[^A-ZÑ0-9]+/));
    if (!propias.some((w) => palabras.has(w))) continue;
    for (const r of rucsEnTexto(await readFile(join(dir, f), "utf8"))) out.add(r);
  }
  return [...out];
}

function fuenteDeColumna(filas: FilaDictamen[], columna: number, presup: Map<string, { montos: Set<number>; rucs: Set<string> }>) {
  const valores = filas.map((f) => (f.correccion?.columna === columna ? f.correccion.despejado : f.fuentes[columna]));
  let mejor: { nombre: string; parte: number; rucs: string[] } | null = null;
  for (const [nombre, { montos, rucs }] of presup) {
    const parte = valores.filter((v) => montos.has(v)).length / valores.length;
    if (!mejor || parte > mejor.parte) mejor = { nombre, parte, rucs: [...rucs] };
  }
  return mejor && mejor.parte >= 0.6 ? mejor : null;
}

/**
 * RUC de una fuente nombrada en el encabezado, cuando todo viene en un solo PDF (ANNP, 474763): los
 * que aparecen en las páginas que la nombran y no nombran a ninguna otra fuente (su nota y su
 * presupuesto). Sin las páginas de la planilla, que las nombran a todas.
 */
function rucsDeNombre(paginas: { renglones: { texto: string }[] }[], nombre: string, otros: string[]): string[] {
  const palabras = (n: string) => normalizeName(n).split(" ").filter((w) => w.length >= 4);
  const tiene = (texto: string, n: string) => { const ws = palabras(n); return ws.length > 0 && ws.every((w) => texto.includes(w)); };
  const out = new Set<string>();
  for (const p of paginas) {
    const crudo = p.renglones.map((r) => r.texto).join("\n");
    const texto = normalizeName(crudo);
    if (!tiene(texto, nombre) || otros.some((o) => tiene(texto, o))) continue;
    for (const r of rucsEnTexto(crudo)) out.add(r);
  }
  return [...out];
}

const pct = (a: number, b: number) => (b ? `${Math.round((100 * a) / b)} %` : "—");

async function main() {
  const i = process.argv.indexOf("--min-filas");
  const minFilas = i >= 0 ? Number(process.argv[i + 1]) : 5;
  const rutas = process.argv.slice(2).filter((a, j, all) => !a.startsWith("--") && all[j - 1] !== "--min-filas");
  const lineas = ["archivo,filas,con_promedio_comprobado,columnas,columna_igual_al_referencial,filas_igual,filas_simetricas,fuente_de_esa_columna"];
  let leidos = 0;
  for (const raiz of rutas.length ? rutas : ["data/raw/dncp"]) {
    for await (const d of archivos(raiz)) {
      const { base } = d, json = `${base}.ocr.json`;
      if (!ES_DICTAMEN.test(await readFile(d.texto, "utf8"))) continue;
      const doc = await posiciones(d);
      const hermanos = await readdir(dirname(json));
      const ids = hermanos.flatMap((f) => /^ID\s*(\d{6})\.pdf$/i.exec(f)?.[1] ?? []).map(Number);
      const filas = leerDictamen(doc.paginas, ids);
      if (filas.length < minFilas) continue;
      leidos++;
      const r = resumirDictamen(filas);
      const usables = filas.filter((f) => f.estado === "valida" || f.estado === "reparada" || f.estado === "promedio");
      const presup = await presupuestos(dirname(json));
      const fuentes = await Promise.all(Array.from({ length: r.columnas ?? 0 }, async (_, c) => {
        const f = fuenteDeColumna(usables.filter((x) => x.fuentes.length === r.columnas), c, presup);
        return f && { ...f, nombre_fuente: nombreDePresupuesto(f.nombre), rucs_solicitud: await rucsDeSolicitudes(dirname(json), f.nombre) };
      }));
      // Un mismo archivo no puede ser el presupuesto de dos columnas: si pasa, no se sabe cuál es cuál.
      const repetidos = new Set(fuentes.flatMap((f, k) => (f && fuentes.some((g, j) => j !== k && g?.nombre === f.nombre) ? [f.nombre] : [])));
      for (const [k, f] of fuentes.entries()) if (f && repetidos.has(f.nombre)) fuentes[k] = null;
      // Las columnas sin presupuesto propio toman el nombre del encabezado de la planilla, si lo trae,
      // y los RUC de las páginas que nombran solo a esa fuente.
      const encabezado = nombresDeColumnas(doc.paginas, r.columnas ?? 0);
      // "… de Francisco Medina con RUC N° 1190525-5": los RUC que el dictamen y las solicitudes dan
      // junto al nombre de cada fuente (Yguazú, 459905).
      const citadas = (await Promise.all((await readdir(dirname(json))).filter((f) => /\.(ocr\.)?txt$/.test(f))
        .map(async (f) => fuentesConRuc(await readFile(join(dirname(json), f), "utf8"))))).flat();
      if (encabezado) {
        for (const [k, nombre] of encabezado.entries()) {
          if (fuentes[k]) continue;
          const otros = encabezado.filter((_, j) => j !== k);
          fuentes[k] = { nombre, parte: 0, rucs: rucsDeNombre(doc.paginas, nombre, otros), nombre_fuente: nombre, rucs_solicitud: [], origen: "encabezado" } as (typeof fuentes)[number];
        }
      }
      for (const f of fuentes) {
        if (!f) continue;
        const extra = rucsParaFuente(f.nombre_fuente, citadas).filter((x) => !f.rucs_solicitud.includes(x));
        f.rucs_solicitud = [...f.rucs_solicitud, ...extra];
      }
      const id_llamado = idLlamadoDeRuta(json);
      // Tipo de cada columna: "presupuesto" si se cruzó con un archivo de presupuesto de la carpeta;
      // "adjudicado" si no, y el dictamen cita otros procesos (precio según ID adjudicado en el SICP).
      // Si una sola columna de adjudicados quedó sin nombre ni RUC (San Joaquín, 476140: el encabezado
      // da «RATIVO PROME»), toma los ID citados, para cruzarla con quienes ganaron esos llamados.
      const citados = [...new Set([...ids, ...idsCitadosEn(doc.paginas)])].filter((x) => String(x) !== id_llamado).sort((a, b) => a - b);
      const tipos = fuentes.map((f) => (f && !(f as { origen?: string }).origen ? "presupuesto" : citados.length ? "adjudicado" : null));
      const sinNombre = fuentes.flatMap((f, k) => (tipos[k] === "adjudicado" && (!f || (!f.rucs.length && !f.rucs_solicitud.length)) ? [k] : []));
      if (sinNombre.length === 1 && tipos.filter((t) => t === "adjudicado").length === 1) {
        const nombre = `Precios adjudicados (ID ${citados.join(", ")})`;
        fuentes[sinNombre[0]] = { nombre, parte: 0, rucs: [], nombre_fuente: nombre, rucs_solicitud: [], origen: "ids" } as (typeof fuentes)[number];
      }
      fuentes.forEach((f, k) => { if (f) (f as { tipo?: string | null }).tipo = tipos[k]; });
      await writeFile(`${base}.dictamen.json`, JSON.stringify({ pdf: doc.pdf, sha256: doc.sha256, id_llamado, resumen: r, fuentes, filas }, null, 1));

      // La columna en que el referencial coincide más veces con la fuente.
      const c = r.referencialIgualAFuente.reduce((m, v, k, a) => (v > a[m] ? k : m), 0);
      const igual = r.referencialIgualAFuente[c] ?? 0, sim = r.simetricas[c] ?? 0;
      const fuente = fuentes[c] ? `${fuentes[c]!.nombre} (${pct(fuentes[c]!.parte * 100, 100)})` : "";
      lineas.push([`"${d.pdf}"`, r.filas, r.validas, r.columnas ?? "", c + 1, igual, sim, `"${fuente}"`].join(","));
      const marca = r.validas >= minFilas && igual / r.validas >= 0.6 ? "  ← referencial = una fuente" : "";
      console.log(`${d.pdf}\n  ${r.filas} filas · ${r.validas} con promedio comprobado (${pct(r.validas, r.filas)}) · ${r.columnas ?? "?"} fuentes · `
        + `columna ${c + 1}: referencial igual en ${igual} (${pct(igual, r.validas)}), simétrica en ${sim}${fuente ? ` · ${fuente}` : ""}${marca}`);
    }
  }
  await mkdir("data/reportes", { recursive: true });
  await writeFile("data/reportes/dictamenes.csv", lineas.join("\n") + "\n");
  console.log(`\n${leidos} dictámenes leídos · data/reportes/dictamenes.csv`);
}

main();
