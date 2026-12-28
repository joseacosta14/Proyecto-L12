/**
 * Listas internacionales de sanciones e inhabilitaciones, en el CSV simple de OpenSanctions
 * (targets.simple.csv, CC BY-NC 4.0). Al grafo entra solo lo que coincide por RUC o cédula y
 * figura en la lista con país Paraguay: el mismo número en otro país es otra persona.
 */
import { palabrasNombre } from "./csj.js";

export const LISTAS: Record<string, string> = {
  us_ofac_sdn: "OFAC (EE. UU.) · lista SDN",
  iadb_sanctions: "BID · empresas y personas sancionadas",
  worldbank_debarred: "Banco Mundial · inhabilitados",
};
export interface EntradaLista { id: string; lista: string; esquema: string; nombre: string; alias: string[]; direccion: string; documentos: string[]; sancion: string; desde: string | null; hasta: string | null }

/** Parte un CSV con comillas dobles; las celdas pueden tener comas y saltos de línea. */
export function leerCsv(texto: string): Record<string, string>[] {
  const filas: string[][] = [[]];
  let celda = "", comillas = false;
  for (let i = 0; i < texto.length; i++) {
    const c = texto[i];
    if (comillas) {
      if (c !== '"') celda += c;
      else if (texto[i + 1] === '"') { celda += '"'; i++; }
      else comillas = false;
    } else if (c === '"') comillas = true;
    else if (c === ",") { filas.at(-1)!.push(celda); celda = ""; }
    else if (c === "\n") { filas.at(-1)!.push(celda.replace(/\r$/, "")); celda = ""; filas.push([]); }
    else celda += c;
  }
  if (celda || filas.at(-1)!.length) filas.at(-1)!.push(celda);
  const [cab, ...resto] = filas.filter((f) => f.length > 1);
  return resto.map((f) => Object.fromEntries(cab.map((k, i) => [k, f[i] ?? ""])));
}

const partes = (s: string) => s.split(";").map((x) => x.trim()).filter(Boolean);

export function entradaParaguaya(f: Record<string, string>, lista: string): EntradaLista | null {
  if (!partes(f.countries ?? "").includes("py")) return null;
  const fechas = (f.sanctions ?? "").match(/\d{4}-\d{2}-\d{2}/g) ?? [];
  return { id: f.id, lista, esquema: f.schema, nombre: f.name, alias: partes(f.aliases ?? ""), direccion: f.addresses ?? "",
    documentos: partes(f.identifiers ?? "").map(documentoPy).filter((x): x is string => x !== null), sancion: f.sanctions ?? "", desde: fechas[0] ?? null, hasta: fechas[1] ?? null };
}

/** "2.121.948" y "80028331-7" → número sin puntos ni dígito verificador. Otros formatos (pasaportes) no se usan. */
export function documentoPy(s: string): string | null {
  const n = s.replace(/\./g, "").replace(/-\d$/, "");
  return /^\d{5,8}$/.test(n) ? n : null;
}

const FORMA = /^(SA|SRL|SACI|SACIA|SAECA|SACIC|EIRL|SOCIEDAD|ANONIMA|RESPONSABILIDAD|LIMITADA|CIA|LTDA)$/;
/** Palabras del nombre sin puntos ni forma societaria, para buscar candidatos a revisar. */
export function claveNombre(s: string): string {
  return palabrasNombre(s.replace(/\./g, "")).filter((x) => !FORMA.test(x)).join(" ");
}
