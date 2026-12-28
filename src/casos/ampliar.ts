/**
 * Ampliación de un caso conocido: a partir de las personas y empresas de una imputación,
 * una acusación o una nota de prensa (las «semillas»), arma una ficha con lo que dicen de
 * ellas las fuentes públicas: padrón de RUC, Abogacía, DNCP y MADES.
 *
 * No es un detector ni suma puntaje. Ver docs/NARCOLAVADO.md.
 *  - Solo se sigue un paso: personas → sus empresas → los otros directivos o dueños de esas empresas.
 *  - Un nombre lleva a una cédula solo si es el único contribuyente del padrón con ese nombre,
 *    y aun así queda marcado como coincidencia sin confirmar.
 */
import { coincidenciaNombre, palabrasNombre } from "../etl/fuentes/csj.js";
import { claveNombre } from "../etl/fuentes/listas.js";

export interface Semilla {
  /** Como la escribió el usuario. */
  texto: string;
  /** RUC o cédula sin DV, si la línea es un número. */
  documento: string | null;
  palabras: string[];
  nota: string | null;
}

/**
 * Una semilla por línea: un nombre, o un RUC o cédula (con o sin puntos y DV).
 * Lo que sigue a `#` es una nota (de dónde sale la semilla). Las líneas vacías o solo con nota se ignoran.
 */
export function leerSemillas(texto: string): Semilla[] {
  const out: Semilla[] = [];
  for (const linea of texto.split(/\r?\n/)) {
    const i = linea.indexOf("#");
    const cuerpo = (i >= 0 ? linea.slice(0, i) : linea).trim();
    const nota = i >= 0 ? linea.slice(i + 1).trim() || null : null;
    if (!cuerpo) continue;
    const num = cuerpo.replace(/[.\s]/g, "").replace(/-\d$/, "");
    const documento = /^\d{5,9}$/.test(num) ? num.replace(/^0+/, "") : null;
    out.push({ texto: cuerpo, documento, palabras: documento ? [] : palabrasNombre(cuerpo), nota });
  }
  return out;
}

export interface Contribuyente { numero: string; dv: string; nombre: string; estado: string }

/**
 * Los RUC de sociedades empiezan en 80.000.000. Entre 50 y 80 millones hay RUC de personas
 * extranjeras (sin cédula paraguaya), que se tratan como personas.
 */
export const esSociedad = (numero: string) => Number(numero) >= 80_000_000;

export type Confianza = "documento" | "nombre_unico" | "homonimos" | "parcial" | "sin_padron";

export interface Identificacion {
  semilla: Semilla;
  confianza: Confianza;
  /** Documento con el que se cruzan las demás fuentes; null si el nombre no lleva a uno solo. */
  documento: string | null;
  candidatos: (Contribuyente & { coincidencia: "exacto" | "parcial" | "documento" })[];
}

/**
 * Compara una semilla con un contribuyente del padrón. Personas: mismas palabras del nombre
 * (tres o más, o una contenida en la otra). Sociedades: mismas palabras sin la forma societaria.
 */
export function coincideConPadron(s: Semilla, c: Contribuyente, palabrasC = palabrasNombre(c.nombre)): "exacto" | "parcial" | "documento" | null {
  if (s.documento) return s.documento === c.numero ? "documento" : null;
  if (esSociedad(c.numero)) {
    const a = claveNombre(s.texto), b = claveNombre(c.nombre);
    return a.length >= 4 && a === b ? "exacto" : null;
  }
  return coincidenciaNombre(s.palabras, palabrasC);
}

/** Decide con qué documento seguir: el dado, o el único contribuyente que se llama exactamente igual. */
export function identificar(s: Semilla, candidatos: Identificacion["candidatos"]): Identificacion {
  if (s.documento) return { semilla: s, confianza: "documento", documento: s.documento, candidatos };
  const exactos = candidatos.filter((c) => c.coincidencia === "exacto");
  if (exactos.length === 1) return { semilla: s, confianza: "nombre_unico", documento: exactos[0].numero, candidatos };
  if (exactos.length > 1) return { semilla: s, confianza: "homonimos", documento: null, candidatos };
  if (candidatos.length) return { semilla: s, confianza: "parcial", documento: null, candidatos };
  return { semilla: s, confianza: "sin_padron", documento: null, candidatos };
}

export const TEXTO_CONFIANZA: Record<Confianza, string> = {
  documento: "documento dado en la semilla",
  nombre_unico: "nombre único en el padrón (coincidencia sin confirmar)",
  homonimos: "varios contribuyentes con ese nombre: no se cruza",
  parcial: "solo coincidencias parciales: no se cruza",
  sin_padron: "no está en el padrón de RUC",
};

/**
 * ¿El proponente de un relatorio del MADES nombra a la semilla? Se exige que estén todas las
 * palabras del nombre (tres o más) dentro del texto del proponente, que suele traer también
 * al representante legal. Sociedades: el nombre sin forma societaria, contenido en el texto.
 */
export function proponenteNombra(nombre: string, proponente: string, sociedad: boolean): boolean {
  const a = sociedad ? claveNombre(nombre).split(" ").filter(Boolean) : palabrasNombre(nombre);
  const b = sociedad ? claveNombre(proponente).split(" ") : palabrasNombre(proponente);
  // Una sociedad de una sola palabra corta («SAN», «ALFA») daría demasiadas coincidencias.
  if (sociedad ? !(a.length >= 2 || (a[0]?.length ?? 0) >= 6) : new Set(a).size < 3) return false;
  const resto = [...b];
  return a.every((x) => { const i = resto.indexOf(x); if (i >= 0) resto.splice(i, 1); return i >= 0; });
}
