/**
 * OCR de los PDF escaneados de la DNCP (CCO, actas, informes de evaluación, presupuestos).
 *
 * Lo externo (pdftotext, pdftoppm, tesseract) lo llama scripts/ocr-pdf.ts. Aquí quedan las
 * partes puras, para probarlas sin binarios:
 *   - decidir si un PDF ya tiene capa de texto;
 *   - armar renglones a partir del TSV de tesseract, con la posición de cada palabra;
 *   - leer montos en guaraníes escritos con puntos de miles ("1.234.567", "Gs. 351.600.000").
 */

/** Caracteres visibles por página por debajo de los cuales se considera que el PDF es un escaneo. */
export const MIN_CARACTERES_POR_PAGINA = 40;

export function necesitaOcr(textoNativo: string, paginas: number): boolean {
  const visibles = textoNativo.replace(/\s+/g, "").length;
  return visibles < MIN_CARACTERES_POR_PAGINA * Math.max(1, paginas);
}

export interface Palabra {
  texto: string;
  x: number; // borde izquierdo, en píxeles
  y: number;
  ancho: number;
  alto: number;
  confianza: number; // 0–100, como la da tesseract
}

export interface Renglon {
  pagina: number;
  bloque: number;
  parrafo: number;
  linea: number;
  palabras: Palabra[];
  texto: string;
  confianza: number; // promedio de las palabras
}

/**
 * Lee el TSV de `tesseract … tsv` (columnas level, page_num, block_num, par_num, line_num,
 * word_num, left, top, width, height, conf, text) y devuelve los renglones en orden.
 * `pagina` reemplaza a page_num, porque se pasa una imagen por página.
 */
export function renglonesTsv(tsv: string, pagina: number): Renglon[] {
  const lineas = tsv.split(/\r?\n/);
  const cab = (lineas.shift() ?? "").split("\t");
  const col = (n: string) => cab.indexOf(n);
  const [iLevel, iBlock, iPar, iLine, iLeft, iTop, iW, iH, iConf, iText] =
    ["level", "block_num", "par_num", "line_num", "left", "top", "width", "height", "conf", "text"].map(col);
  if ([iLevel, iBlock, iPar, iLine, iText].some((i) => i < 0)) throw new Error("TSV de tesseract sin las columnas esperadas");

  const porClave = new Map<string, Renglon>();
  for (const l of lineas) {
    if (!l) continue;
    const c = l.split("\t");
    if (c[iLevel] !== "5") continue; // 5 = palabra
    const texto = (c[iText] ?? "").trim();
    if (!texto) continue;
    const bloque = Number(c[iBlock]), parrafo = Number(c[iPar]), linea = Number(c[iLine]);
    const clave = `${bloque}|${parrafo}|${linea}`;
    let r = porClave.get(clave);
    if (!r) {
      r = { pagina, bloque, parrafo, linea, palabras: [], texto: "", confianza: 0 };
      porClave.set(clave, r);
    }
    r.palabras.push({
      texto, x: Number(c[iLeft]), y: Number(c[iTop]), ancho: Number(c[iW]), alto: Number(c[iH]),
      confianza: Number(c[iConf]),
    });
  }
  const out = [...porClave.values()];
  for (const r of out) {
    r.palabras.sort((a, b) => a.x - b.x);
    r.texto = r.palabras.map((p) => p.texto).join(" ");
    r.confianza = r.palabras.reduce((s, p) => s + p.confianza, 0) / r.palabras.length;
  }
  // Orden de lectura: de arriba abajo; en la misma altura, de izquierda a derecha.
  out.sort((a, b) => yMedio(a) - yMedio(b) || a.palabras[0].x - b.palabras[0].x);
  return out;
}

function yMedio(r: Renglon): number {
  return r.palabras.reduce((s, p) => s + p.y + p.alto / 2, 0) / r.palabras.length;
}

/**
 * Junta en una fila de tabla los renglones que tesseract separó pero están a la misma altura
 * (pasa en los presupuestos: la descripción y los montos salen como bloques distintos).
 */
export function filasPorAltura(renglones: Renglon[], tolerancia = 0.6): Renglon[][] {
  const filas: Renglon[][] = [];
  for (const r of [...renglones].sort((a, b) => yMedio(a) - yMedio(b))) {
    const alto = r.palabras.reduce((s, p) => s + p.alto, 0) / r.palabras.length;
    const ultima = filas.at(-1);
    if (ultima && Math.abs(yMedio(ultima[0]) - yMedio(r)) <= alto * tolerancia) ultima.push(r);
    else filas.push([r]);
  }
  for (const f of filas) f.sort((a, b) => a.palabras[0].x - b.palabras[0].x);
  return filas;
}

/**
 * Monto en guaraníes con puntos de miles: "351.600.000", "Gs. 1.234", "₲ 12.500,00".
 * Devuelve null si no es un número entero con los puntos en su lugar (así "1.5" o "12.34.5",
 * típicos errores del OCR, no pasan como montos). Corrige O→0 y l/I→1 dentro de los dígitos.
 */
export function montoGs(s: string): number | null {
  let t = s.trim().replace(/^(gs\.?|₲|g\.)\s*/i, "").replace(/[.,]-$/, "");
  // Algunos presupuestos usan comas de miles ("3,430,000"): solo si todos los grupos son de 3 cifras
  // y no hay puntos, así "123,00" sigue siendo una cantidad con decimales.
  if (/^\d{1,3}(,\d{3})+$/.test(t)) return Number(t.replace(/,/g, ""));
  t = t.replace(/,(00?)$/, ""); // decimales en cero
  if (/^[\dOolI.]+$/.test(t) && /\d/.test(t)) t = t.replace(/[Oo]/g, "0").replace(/[lI]/g, "1");
  if (!/^\d{1,3}(\.\d{3})*$/.test(t) && !/^\d{1,4}$/.test(t)) return null;
  return Number(t.replace(/\./g, ""));
}

/** Todos los montos de un texto, en orden. */
export function montosEn(texto: string): number[] {
  const out: number[] = [];
  // Sin una letra pegada adelante ni atrás: el 2 de "m2" y el 1 de "1D 464591" (el OCR lee
  // "ID" como "1D") no son montos. Un número cortado ("3.164.00(") tampoco.
  for (const m of texto.matchAll(/(?<![\p{L}\d.,])(?:gs\.?\s*|₲\s*)?\d[\dOo.]*(?:,\d{1,3})*(?![\p{L}\d.,(])/giu)) {
    const v = montoGs(m[0]);
    if (v !== null) out.push(v);
  }
  return out;
}
