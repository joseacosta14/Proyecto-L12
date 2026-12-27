/**
 * Cruce de instituciones de la DNCP con entidades de la SFP.
 *
 * Las dos usan el código del Presupuesto General de la Nación ("nivel.entidad";
 * en municipalidades, "30.<municipalidad>"). Pero un mismo código puede pasar
 * de una entidad a otra entre años (23.27 fue la ANEAES y luego la Comisión
 * Nacional de la Competencia), así que el código solo no alcanza: también
 * tienen que parecerse los nombres. Una institución mal unida haría que un
 * funcionario de un ente aparezca como funcionario de otro.
 */
import { normalizeName } from "../normalize.js";

/** Palabras que no distinguen una entidad de otra. */
const GENERICAS = new Set([
  "DE", "DEL", "LA", "LAS", "LOS", "EL", "Y", "E", "EN", "PARA",
  "GOBIERNO", "DEPARTAMENTAL", "DEPARTAMENTO", "GOBERNACION",
  "I", "II", "III", "IV", "V", "VI", "VII", "VIII", "IX", "X", "XI", "XII", "XIII", "XIV", "XV", "XVI", "XVII",
  "SA", "S", "A", "HONORABLE",
  // Tipos de entidad: dos municipalidades distintas no se parecen por llamarse "municipalidad".
  "MUNICIPALIDAD", "MINISTERIO", "UNIVERSIDAD", "NACIONAL", "NAC", "INSTITUTO", "DIRECCION", "SECRETARIA",
  "SERVICIO", "ADMINISTRACION", "COMISION", "CONSEJO",
]);

export function palabrasEntidad(nombre: string | null | undefined): Set<string> {
  const sinSiglas = (nombre ?? "").replace(/\([^)]*\)/g, " ");
  return new Set(
    normalizeName(sinSiglas).split(" ")
      .filter((w) => w.length > 0 && !GENERICAS.has(w))
      .map((w) => (w.length > 4 && w.endsWith("S") ? w.slice(0, -1) : w)),
  );
}

/**
 * Las palabras distintivas juntas y escritas "como suenan": los nombres en
 * guaraní se escriben de varias formas (Yby Yaú / YBYYAU, Avaí / ABAI).
 */
export function claveFonetica(nombre: string | null | undefined): string {
  return [...palabrasEntidad(nombre)].join("")
    .replace(/Y/g, "I").replace(/V/g, "B").replace(/H/g, "").replace(/Z/g, "S")
    .replace(/(.)\1+/g, "$1");
}

/** Proporción de palabras distintivas del nombre más corto que están en el otro (0 a 1). */
export function similitudEntidad(a: string | null | undefined, b: string | null | undefined): number {
  const x = palabrasEntidad(a), y = palabrasEntidad(b);
  if (!x.size || !y.size) return 0;
  const fa = claveFonetica(a);
  if (fa.length >= 4 && fa === claveFonetica(b)) return 1;
  let comunes = 0;
  for (const w of x) if (y.has(w)) comunes++;
  return comunes / Math.min(x.size, y.size);
}

export const SIMILITUD_MINIMA = 0.5;

/** "Facultad de Ingeniería / Universidad Nacional de Asunción" → "Universidad Nacional de Asunción". */
export function institucionMadre(nombre: string | null | undefined): string | null {
  const i = nombre?.lastIndexOf(" / ") ?? -1;
  return i > 0 ? nombre!.slice(i + 3).trim() : null;
}

export interface InstitucionParaCruce { id_dncp: string; nombre: string | null; codigos_pgn: string[] | null }
export interface EntidadSfp { codigo: string; nombre: string }
export interface Equivalencia { id_dncp: string; codigo: string; similitud: number; via: "codigo" | "madre" | "nombre"; nombre_comparado: string }

/** Mismo nombre: las mismas palabras distintivas, o la misma clave fonética. */
export function mismoNombre(a: string | null | undefined, b: string | null | undefined): boolean {
  const x = palabrasEntidad(a), y = palabrasEntidad(b);
  if (!x.size || x.size !== y.size) return claveFonetica(a).length >= 4 && claveFonetica(a) === claveFonetica(b);
  for (const w of x) if (!y.has(w)) return claveFonetica(a) === claveFonetica(b);
  return true;
}

/**
 * Para cada institución, la entidad de la SFP con su código y un nombre
 * parecido. Las unidades sin código propio ("Facultad … / UNA") heredan los
 * códigos de su institución madre, si está en el grafo con ese nombre.
 */
export function equivalencias(insts: InstitucionParaCruce[], entidades: EntidadSfp[]): { unidas: Equivalencia[]; descartadas: (Equivalencia & { nombre_sfp: string })[] } {
  const porCodigo = new Map(entidades.map((e) => [e.codigo, e]));
  // La madre se busca por su nombre completo (sin siglas): por palabras distintivas,
  // "Universidad Nacional de Asunción" y "Municipalidad de Asunción" serían iguales.
  const nombreCompleto = (n: string | null | undefined) => normalizeName((n ?? "").replace(/\([^)]*\)/g, " "));
  const porNombre = new Map<string, InstitucionParaCruce>();
  for (const i of insts) if (i.codigos_pgn?.length) porNombre.set(nombreCompleto(i.nombre), i);

  const unidas: Equivalencia[] = [];
  const descartadas: (Equivalencia & { nombre_sfp: string })[] = [];
  for (const i of insts) {
    let codigos = i.codigos_pgn ?? [];
    let via: Equivalencia["via"] = "codigo";
    let nombre = i.nombre ?? "";
    if (!codigos.length) {
      const madre = institucionMadre(i.nombre);
      const m = madre ? porNombre.get(nombreCompleto(madre)) : undefined;
      if (!m) continue;
      codigos = m.codigos_pgn ?? [];
      via = "madre";
      nombre = m.nombre ?? madre!;
    }
    for (const c of codigos) {
      const e = porCodigo.get(c);
      if (!e) continue;
      const sim = similitudEntidad(nombre, e.nombre);
      const eq = { id_dncp: i.id_dncp, codigo: c, similitud: Math.round(sim * 100) / 100, via, nombre_comparado: nombre };
      if (sim >= SIMILITUD_MINIMA) unidas.push(eq);
      else descartadas.push({ ...eq, nombre_sfp: e.nombre });
    }
  }
  // Respaldo: el código no coincide (numeración distinta en la SFP, como en las municipalidades
  // del Chaco), pero hay una sola entidad del mismo nivel con exactamente el mismo nombre.
  const unidasIds = new Set(unidas.map((u) => u.id_dncp));
  for (const i of insts) {
    if (unidasIds.has(i.id_dncp) || !i.codigos_pgn?.length) continue;
    const niveles = new Set(i.codigos_pgn.map((c) => c.split(".")[0]));
    const candidatas = entidades.filter((e) => niveles.has(e.codigo.split(".")[0]) && mismoNombre(i.nombre, e.nombre));
    if (candidatas.length !== 1) continue;
    unidas.push({ id_dncp: i.id_dncp, codigo: candidatas[0].codigo, similitud: 1, via: "nombre", nombre_comparado: i.nombre ?? "" });
  }
  return { unidas, descartadas };
}
