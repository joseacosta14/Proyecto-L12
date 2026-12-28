/**
 * Observatorio de causas de corrupción de la Corte Suprema (datos.csj.gov.py, CC BY 4.0).
 * Una causa no es una condena, y sus procesados vienen solo con nombre, sin cédula:
 * el cruce con el grafo es una pista para revisar a mano, nunca una señal con puntaje.
 */
import { normalizeName } from "../normalize.js";

export const FUENTE_CSJ = "Corte Suprema de Justicia · Observatorio de causas de corrupción (datos.csj.gov.py)";

export interface Causa {
  codigoCaso: string | number; nroExpediente: string | null; caratula: string | null; hechoPunible: string | null;
  despachoJudicialCausa: string | null; estadoCasoDespacho: string | null; fechaPrimerActo: string | null;
}
export interface Procesado {
  codigoCaso: string | number; nombreCompleto: string | null; descripcionTipoActuacion: string | null;
  fechaUltimaResolucion: string | null; descripcionEstadoProcesal: string | null; estadoCausa: string | null;
}

/** Delitos relacionados con contrataciones, corrupción pública o lavado. Los demás (tránsito, coacción…) no se cruzan. */
const RELEVANTES = /LAVADO|ENRIQUECIMIENTO|LESION DE CONFIANZA|COHECHO|SOBORNO|TRAFICO DE INFLUENCIAS|ESTAFA|ADMINISTRACION EN PROVECHO|EXACCION|ASOCIACION CRIMINAL|EVASION|CONTRABANDO|DECLARACION FALSA|PRODUCCION.*DOCUMENTOS|LICITACION|APROPIACION|SUBVENCIONES|TESTAFERR/;

const plano = (s: string | null | undefined) => (s ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "").toUpperCase();

export function causaRelevante(c: Pick<Causa, "hechoPunible" | "caratula">): boolean {
  return RELEVANTES.test(plano(c.hechoPunible)) || RELEVANTES.test(plano(c.caratula).split(/\bS\//).slice(1).join(" "));
}

/** Palabras de un nombre, sin orden ni partículas: "PEREZ GOMEZ , JUAN DE" = "Juan Pérez Gómez". */
export function palabrasNombre(s: string | null | undefined): string[] {
  const p = normalizeName((s ?? "").replace(/,/g, " ")).toUpperCase().split(/[^A-ZÑ]+/).filter((x) => x.length > 1 && !/^(DE|DEL|LA|LAS|LOS|VDA|Y)$/.test(x));
  return p.sort();
}

/**
 * Qué tan parecidos son dos nombres. `exacto`: las mismas palabras, tres o más.
 * `parcial`: uno contiene al otro y comparten tres o más (falta un segundo nombre o apellido).
 * Con dos palabras en común hay demasiados homónimos: no se cuenta.
 */
export function coincidenciaNombre(a: string[], b: string[]): "exacto" | "parcial" | null {
  const [m, n] = a.length <= b.length ? [a, b] : [b, a];
  // Los apellidos repetidos cuentan dos veces: "Pérez Pérez" no es "Pérez Mazo".
  const resto = [...n];
  const estan = m.every((x) => { const i = resto.indexOf(x); if (i >= 0) resto.splice(i, 1); return i >= 0; });
  if (new Set(m).size < 3 || !estan) return null;
  return m.length === n.length ? "exacto" : "parcial";
}
