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

// --- Sociedades hermanas ------------------------------------------------------------------------

/** Una sociedad del registro de la Abogacía, con lo necesario para buscar hermanas. */
export interface SociedadRegistro {
  ruc: string;
  nombre: string;
  tipo: string;
  correo: string | null;
  /** Fecha de inscripción en el Registro Público (aaaa-mm-dd). */
  fechaRegistro: string | null;
}

export interface Hermana {
  ruc: string;
  nombre: string;
  /** Por qué se la considera hermana: lo primero es siempre el correo o la raíz del nombre. */
  razones: string[];
  /** Mismo correo; si no, comparte una raíz del nombre y se inscribió cerca en el tiempo (más débil: puede ser un lugar o una palabra común). */
  fuerte: boolean;
}

/** Un correo de más sociedades que esto es de un estudio contable, una escribanía o una fiduciaria. */
export const MAX_CORREO_PROPIO = 10;
/** Una palabra del nombre en más sociedades que esto no identifica a un grupo. */
export const MAX_RAIZ = 10;
/** RUC asignados con esta distancia o menos cuentan como «casi seguidos». */
export const RUC_CERCANO = 20;
/** Una hermana solo por el nombre necesita además inscribirse en el Registro Público con esta diferencia o menos (o RUC casi seguido). */
export const DIAS_CERCANOS = 90;

const RAIZ_VACIA = new Set(["SOCIEDAD", "ANONIMA", "RESPONSABILIDAD", "LIMITADA", "EMPRESA", "ACCIONES", "SIMPLIFICADA",
  "INDIVIDUAL", "GRUPO", "GROUP", "PARAGUAY", "PARAGUAYA", "COMERCIAL", "INDUSTRIAL", "IMPORT", "EXPORT", "IMPORTADORA",
  "EXPORTADORA", "SERVICIOS", "INVERSIONES"]);

/** Palabras del nombre que pueden identificar a un grupo: 4 letras o más, sin forma societaria ni palabras genéricas. */
export function raicesNombre(nombre: string): string[] {
  return [...new Set(claveNombre(nombre).split(" ").filter((p) => p.length >= 4 && /\p{L}/u.test(p) && !RAIZ_VACIA.has(p)))];
}

export const esSociedadComercial = (tipo: string) => /^SOCIEDADES/.test(tipo.toUpperCase());

/**
 * Índice para buscar hermanas en todo el registro. Las hermanas comparten el correo de inscripción
 * (si no es de un estudio) o una palabra rara del nombre («ITAPOPO»). La palabra sola no alcanza
 * («PROPERTY» es tan rara como «ITAPOPO»): hace falta además un RUC casi seguido o una inscripción
 * en el Registro Público con menos de DIAS_CERCANOS de diferencia. RUC y fecha tampoco alcanzan
 * solos: los RUC se asignan en orden a todas las sociedades.
 */
export function indiceHermanas(registro: Iterable<SociedadRegistro>) {
  const porRuc = new Map<string, SociedadRegistro>();
  const porCorreo = new Map<string, string[]>();
  const porRaiz = new Map<string, string[]>();
  for (const s of registro) {
    if (!esSociedadComercial(s.tipo)) continue;
    porRuc.set(s.ruc, s);
    const c = s.correo?.trim().toLowerCase();
    if (c && c.includes("@")) porCorreo.set(c, [...(porCorreo.get(c) ?? []), s.ruc]);
    for (const r of raicesNombre(s.nombre)) porRaiz.set(r, [...(porRaiz.get(r) ?? []), s.ruc]);
  }
  /** Cuántas sociedades comparten el correo de esta (para avisar cuando es de un estudio). */
  const correoCompartido = (ruc: string) => {
    const c = porRuc.get(ruc)?.correo?.trim().toLowerCase();
    return c ? (porCorreo.get(c)?.length ?? 0) : 0;
  };
  const hermanas = (ruc: string): Hermana[] => {
    const s = porRuc.get(ruc);
    if (!s) return [];
    const out = new Map<string, Hermana>();
    const agregar = (otro: string, razon: string, fuerte: boolean) => {
      if (otro === ruc) return;
      const h = out.get(otro) ?? { ruc: otro, nombre: porRuc.get(otro)!.nombre, razones: [], fuerte: false };
      h.razones.push(razon);
      h.fuerte ||= fuerte;
      out.set(otro, h);
    };
    const correo = s.correo?.trim().toLowerCase();
    const delCorreo = correo ? (porCorreo.get(correo) ?? []) : [];
    if (delCorreo.length <= MAX_CORREO_PROPIO) for (const o of delCorreo) agregar(o, `mismo correo (${correo})`, true);
    for (const r of raicesNombre(s.nombre)) {
      const rs = porRaiz.get(r) ?? [];
      if (rs.length <= MAX_RAIZ) for (const o of rs) agregar(o, `nombre con «${r}»`, false);
    }
    for (const h of [...out.values()]) {
      const o = porRuc.get(h.ruc)!;
      const cercano = Math.abs(Number(o.ruc) - Number(ruc)) <= RUC_CERCANO;
      const dias = o.fechaRegistro && s.fechaRegistro ? Math.abs(Date.parse(o.fechaRegistro) - Date.parse(s.fechaRegistro)) / 86_400_000 : null;
      if (cercano) h.razones.push("RUC casi seguido");
      if (dias === 0) h.razones.push(`inscriptas el mismo día (${o.fechaRegistro})`);
      else if (dias !== null && dias <= DIAS_CERCANOS) h.razones.push(`inscriptas con ${Math.round(dias)} días de diferencia`);
      if (!h.fuerte && !cercano && (dias === null || dias > DIAS_CERCANOS)) out.delete(h.ruc);
    }
    return [...out.values()].sort((a, b) => Number(b.fuerte) - Number(a.fuerte) || Number(a.ruc) - Number(b.ruc));
  };
  return { hermanas, correoCompartido };
}
