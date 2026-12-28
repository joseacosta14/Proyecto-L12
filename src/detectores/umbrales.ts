/**
 * Umbrales legales y utilidades comunes de los detectores B y C.
 *
 * Los topes de las modalidades se fijan en jornales mínimos. Se verificaron
 * contra los datos: el monto estimado más alto de cada modalidad coincide con
 * el tope del año (por ejemplo, Contratación directa 2023–2024 llega hasta
 * 206.182.000 Gs = 2.000 × 103.091). Ver docs/DETECTORES.md.
 */

/** Jornal mínimo diario en guaraníes (salario mínimo mensual / 26), vigente desde cada fecha. */
export const JORNAL_MINIMO: { desde: string; gs: number }[] = [
  // 2011–2021: deducidos de los datos (los estimados de Contratación directa se apilan en
  // 2.000 jornales: 127.556.000, 140.312.000, 151.116.000, 157.010.000, 162.504.000 y
  // 168.680.000 Gs). El de 2011 rige desde el inicio de los datos; en 2020 no hubo reajuste.
  { desde: "2011-01-01", gs: 63_778 },
  { desde: "2014-03-01", gs: 70_156 },
  { desde: "2016-12-01", gs: 75_558 },
  { desde: "2017-07-01", gs: 78_505 },
  { desde: "2018-07-01", gs: 81_252 },
  { desde: "2019-07-01", gs: 84_340 },
  { desde: "2021-07-01", gs: 88_051 },
  { desde: "2022-07-01", gs: 98_089 },
  { desde: "2023-07-01", gs: 103_091 },
  { desde: "2024-07-01", gs: 107_627 },
  { desde: "2025-07-01", gs: 111_502 },
];

/** Tope de cada modalidad, en jornales mínimos (Ley 2051/03 y Ley 7021/22). */
export const TOPE_JORNALES: Record<string, number> = {
  "Contratación directa": 2_000,
  "Menor cuantía nacional": 5_000,
  "Concurso de ofertas": 10_000,
};

/** Jornal vigente en una fecha ISO, o null si es anterior a la tabla. */
export function jornalVigente(fecha: string | null | undefined): number | null {
  if (!fecha) return null;
  const dia = fecha.slice(0, 10);
  let gs: number | null = null;
  for (const j of JORNAL_MINIMO) if (dia >= j.desde) gs = j.gs;
  return gs;
}

/** Tope en guaraníes de una modalidad en una fecha, o null si la modalidad no tiene tope o la fecha no está en la tabla. */
export function topeModalidad(modalidad: string | null | undefined, fecha: string | null | undefined): number | null {
  const jornales = modalidad ? TOPE_JORNALES[modalidad] : undefined;
  const jornal = jornalVigente(fecha);
  return jornales && jornal ? jornales * jornal : null;
}

/** Modalidades en las que un solo proveedor o un plazo corto son lo esperado. */
export const MODALIDADES_EXCEPCION = ["Contratación por excepción", "Cve con difusión previa"];

/** Estados de adjudicación que no cuentan como compra hecha. */
export const ADJUDICACION_CANCELADA = ["cancelado", "Cancelado", "anulado"];

export const fmtGs = (n: number | null | undefined) =>
  typeof n === "number" ? `${n.toLocaleString("es-PY", { maximumFractionDigits: 0 })} Gs` : "monto desconocido";

export const pct = (x: number) => `${(x * 100).toLocaleString("es-PY", { maximumFractionDigits: 0 })} %`;

/** Mediana de una lista de números (null si está vacía). */
export function mediana(xs: number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/** Baja un nivel: alta → media → baja. */
export function bajarNivel<N extends "alta" | "media" | "baja">(n: N): "media" | "baja" {
  return n === "alta" ? "media" : "baja";
}
