/**
 * CSV con comillas dobles (RFC 4180). Los nombres de la SFP traen comas
 * ("MINISTERIO DEL TRABAJO, EMPLEO Y SEGURIDAD SOCIAL"), así que no alcanza
 * con partir por coma. Un campo entre comillas puede ocupar varias líneas.
 */
export function camposCsv(linea: string, sep = ","): { campos: string[]; abierto: boolean } {
  const campos: string[] = [];
  let actual = "";
  let comillas = false;
  for (let i = 0; i < linea.length; i++) {
    const c = linea[i];
    if (comillas) {
      if (c === '"') {
        if (linea[i + 1] === '"') { actual += '"'; i++; } else comillas = false;
      } else actual += c;
    } else if (c === '"' && actual === "") comillas = true;
    else if (c === sep) { campos.push(actual); actual = ""; }
    else actual += c;
  }
  campos.push(actual);
  return { campos, abierto: comillas };
}

/** Convierte un flujo de líneas en objetos con las claves de la primera fila. */
export async function* filasCsv(lineas: AsyncIterable<string>, sep = ","): AsyncGenerator<Record<string, string>> {
  let cabecera: string[] | null = null;
  let pendiente: string | null = null;
  for await (const l of lineas) {
    const linea: string = pendiente === null ? l : `${pendiente}\n${l}`;
    const { campos, abierto } = camposCsv(linea, sep);
    if (abierto) { pendiente = linea; continue; }
    pendiente = null;
    if (!cabecera) { cabecera = campos.map((c) => c.trim().replace(/^﻿/, "").toLowerCase()); continue; }
    if (campos.length === 1 && campos[0].trim() === "") continue;
    const fila: Record<string, string> = {};
    cabecera.forEach((k, i) => { fila[k] = (campos[i] ?? "").trim(); });
    yield fila;
  }
}
