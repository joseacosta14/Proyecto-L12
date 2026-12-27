/**
 * L6 · PEP con fondos de terceros (convergente con la DNCP).
 *
 * Una persona expuesta políticamente recibe transferencias importantes de
 * otros clientes. El carácter de PEP sale de dos lugares: lo que declaró el
 * sujeto obligado (`pep`) y la Contraloría (la persona del grafo, por cédula,
 * con `pep_djci`). Si quien paga es una empresa que le vende al Estado (está
 * en la DNCP por RUC y ganó adjudicaciones), es el patrón de un soborno: el
 * proveedor que le paga a la autoridad.
 *
 * Niveles: alta si paga un proveedor del Estado al menos un umbral; media si
 * las personas jurídicas le pagan 3 umbrales o más; baja si los terceros le
 * pagan un umbral o más. Se descuentan los pagos regulares de un único
 * pagador de montos parecidos todos los meses (sueldo).
 */
import type { Session } from "neo4j-driver";
import { bajarNivel, type Detector, type Nivel, type Senal } from "../../../core/senales.js";
import { fmtGs, PARAMETROS_AML, umbralGs, type ParametrosAml } from "../modelo.js";

export interface ParametrosL6 { base: ParametrosAml }

export const PARAMETROS_L6: ParametrosL6 = { base: PARAMETROS_AML };

export interface PagoL6 {
  cliente: string; nombre: string | null; tipo: string; monto: number; fecha: string;
  /** RUC de la empresa de la DNCP, si el pagador es proveedor del Estado. */
  proveedor_estado: string | null;
  adjudicaciones: number;
}
export interface FilaL6 {
  cliente: string; elementId: string; nombre: string | null; pep_declarado: boolean; pep_djci: boolean;
  cargos_pep: string[]; pagos: PagoL6[]; fuente: string | null;
}

const QUERY = `
MATCH (c:Cliente)
OPTIONAL MATCH (c)-[:ES_PERSONA]->(p:Persona)
WITH c, coalesce(c.pep, false) AS declarado, coalesce(p.pep_djci, false) AS djci,
     [(p)-[:PRESENTO]->(d:DeclaracionJurada) WHERE d.pep | d.cargos_pep] AS cargos
WHERE declarado OR djci
CALL (c) {
  MATCH (c)-[:TITULAR_DE]->(:Cuenta)<-[t:TRANSFIERE]-(:Cuenta)<-[:TITULAR_DE]-(o:Cliente)
  WHERE o <> c
  OPTIONAL MATCH (o)-[:ES_EMPRESA]->(e:Empresa)
  WITH t, o, e, CASE WHEN e IS NULL THEN 0 ELSE COUNT { (e)-[:ADJUDICADA_EN]->() } END AS adj
  RETURN collect({cliente: o.id, nombre: o.nombre, tipo: o.tipo, monto: t.monto_gs, fecha: toString(t.fecha),
                  proveedor_estado: CASE WHEN adj > 0 THEN e.ruc END, adjudicaciones: adj}) AS pagos
}
WITH c, declarado, djci, cargos, pagos WHERE size(pagos) > 0
RETURN c.id AS cliente, elementId(c) AS elementId, c.nombre AS nombre, declarado AS pep_declarado, djci AS pep_djci,
       reduce(a = [], x IN cargos | a + x) AS cargos_pep, pagos, c.fuente AS fuente`;

/** Pagadores que parecen el sueldo: un pago por mes, en 3 meses o más, con montos dentro de ±20 %. Función pura. */
export function pagadoresDeSueldo(pagos: PagoL6[]): Set<string> {
  const por = new Map<string, PagoL6[]>();
  for (const x of pagos) por.set(x.cliente, [...(por.get(x.cliente) ?? []), x]);
  const out = new Set<string>();
  for (const [k, ps] of por) {
    const meses = new Set(ps.map((x) => x.fecha.slice(0, 7)));
    const min = Math.min(...ps.map((x) => x.monto)), max = Math.max(...ps.map((x) => x.monto));
    if (meses.size >= 3 && meses.size === ps.length && max <= min * 1.2 && !ps.some((x) => x.proveedor_estado)) out.add(k);
  }
  return out;
}

const pagadoresTxt = (n: number) => (n === 1 ? "un cliente" : `${n} clientes`);

export function alertaL6(f: FilaL6, p: ParametrosL6 = PARAMETROS_L6): Senal | null {
  const u = umbralGs(p.base);
  const sueldo = pagadoresDeSueldo(f.pagos);
  const terceros = f.pagos.filter((x) => !sueldo.has(x.cliente));
  const suma = (xs: PagoL6[]) => xs.reduce((t, x) => t + x.monto, 0);
  const total = suma(terceros);
  if (total < u) return null;
  const proveedores = terceros.filter((x) => x.proveedor_estado);
  const juridicas = terceros.filter((x) => x.tipo === "juridica");
  const origen = f.pep_djci ? (f.pep_declarado ? "declarada por el sujeto obligado y por su declaración jurada ante la Contraloría" : "según su declaración jurada ante la Contraloría") : "declarada por el sujeto obligado";
  const motivos = [`${f.nombre ?? f.cliente} es persona expuesta políticamente (${origen}) y recibió ${fmtGs(total)} de ${pagadoresTxt(new Set(terceros.map((x) => x.cliente)).size)}.`];
  if (f.cargos_pep.length) motivos.push(`Cargo declarado: ${f.cargos_pep.slice(0, 2).join("; ")}.`);
  let nivel: Nivel;
  if (suma(proveedores) >= u) {
    nivel = "alta";
    motivos.push(`${fmtGs(suma(proveedores))} vienen de proveedores del Estado (RUC ${[...new Set(proveedores.map((x) => x.proveedor_estado))].join(", ")}).`);
  } else if (suma(juridicas) >= 3 * u) {
    nivel = "media";
    motivos.push(`${fmtGs(suma(juridicas))} vienen de personas jurídicas.`);
  } else {
    nivel = "baja";
  }
  if (sueldo.size) motivos.push(`No se cuentan los pagos regulares de ${sueldo.size === 1 ? "un pagador" : `${sueldo.size} pagadores`} que parecen sueldo.`);
  const pagadores = [...new Set(terceros.map((x) => x.cliente))].sort();
  const nivelAfecta: Record<string, Nivel> = { [f.cliente]: nivel };
  for (const x of pagadores) nivelAfecta[x] = bajarNivel(nivel);
  const { elementId, fuente, ...resto } = f;
  return {
    id: `L6:${f.cliente}`, detector: "L6", titulo: "PEP que recibe fondos de terceros",
    nivel, motivos, sujeto: { tipo: "Cliente", clave: f.cliente, elementId },
    involucra: [f.cliente, ...pagadores], afecta: Object.keys(nivelAfecta), nivel_afecta: nivelAfecta,
    evidencia: { ...resto, pagos: terceros.slice(0, 30), total_terceros: total, proveedores_estado: [...new Set(proveedores.map((x) => x.proveedor_estado))] },
    fuentes: [...new Set([fuente, f.pep_djci ? "Contraloría General de la República (DJCI)" : null, proveedores.length ? "DNCP (OCDS)" : null].filter((x): x is string => !!x))],
  };
}

export const detectorL6: Detector<ParametrosL6> = {
  id: "L6",
  nombre: "PEP con fondos de terceros",
  descripcion: "Persona expuesta políticamente (sujeto obligado o Contraloría) que recibe transferencias de terceros, sobre todo de proveedores del Estado.",
  parametros: PARAMETROS_L6,
  async ejecutar(session: Session, p: ParametrosL6) {
    const r = await session.run(QUERY);
    return r.records.map((x) => alertaL6(x.toObject() as FilaL6, p)).filter((a): a is Senal => a !== null);
  },
};
