/**
 * Listado de RUC de la DNIT (ex SET): https://www.dnit.gov.py/web/portal-institucional/listado-de-ruc-con-sus-equivalencias
 * Diez zips (ruc0 a ruc9, por último dígito del número), cada uno con un .txt
 * en UTF-8 y una línea por contribuyente:
 *
 *   1000000|CAÑETE GONZALEZ, JUANA DEL CARMEN|3|CAGJ761720E|ACTIVO|
 *   número | razón social o "APELLIDOS, NOMBRES" | DV | RUC anterior | estado
 *
 * No trae fecha de constitución ni de inscripción, ni representantes.
 */
import { normalizeName } from "../normalize.js";

export interface ContribuyenteSet {
  numero: string;
  razon_social: string;
  dv: string;
  ruc_anterior: string | null;
  estado: string;
}

export function parseLineaSet(linea: string): ContribuyenteSet | null {
  const c = linea.split("|");
  if (c.length < 5) return null;
  const numero = c[0].trim();
  if (!/^\d+$/.test(numero)) return null;
  return {
    numero: numero.replace(/^0+(?=\d)/, ""),
    razon_social: c[1].trim(),
    dv: c[2].trim(),
    ruc_anterior: c[3].trim() || null,
    estado: c[4].trim().toUpperCase(),
  };
}

/**
 * Dígito verificador del RUC (módulo 11 con pesos 2, 3, … desde la derecha,
 * los que usa la SET). Sirve para detectar RUC mal cargados.
 */
export function dvRuc(numero: string, baseMax = 11): number | null {
  if (!/^\d+$/.test(numero)) return null;
  let total = 0, k = 2;
  for (let i = numero.length - 1; i >= 0; i--) {
    total += Number(numero[i]) * k;
    k = k >= baseMax ? 2 : k + 1;
  }
  const resto = total % 11;
  return resto > 1 ? 11 - resto : 0;
}

/** "APELLIDOS, NOMBRES" de la SET → "NOMBRES APELLIDOS" normalizado, como en el OCDS. */
export function nombreSetNormalizado(razon: string): string {
  const i = razon.indexOf(",");
  return normalizeName(i > 0 ? `${razon.slice(i + 1)} ${razon.slice(0, i)}` : razon);
}

/** Número y DV de un RUC del grafo ("80000519-8"). Los ids propios de la DNCP no son RUC. */
export function partesRuc(ruc: string): { numero: string; dv: string } | null {
  const m = ruc.match(/^(\d+)-(\d)$/);
  return m ? { numero: m[1], dv: m[2] } : null;
}
