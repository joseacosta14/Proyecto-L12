/**
 * Puntaje de riesgo de las licitaciones con el cálculo del núcleo
 * (src/core/calculo.ts): lee (:Alerta {dominio: 'dncp'})-[:AFECTA]->(:Licitacion)
 * y guarda en cada licitación riesgo_puntaje, riesgo_familias,
 * riesgo_detectores, riesgo_desglose y riesgo_calculado.
 */
import type { Driver } from "neo4j-driver";
import * as core from "../core/calculo.js";
import { percentil } from "../core/puntaje.js";
import { DNCP_BASE } from "../dominios/dncp/base.js";
import { ALCANCE_PLENO, FACTOR_NIVEL, PESOS, type AlertaPuntuable, type PesoDetector, type PuntajeLicitacion } from "./puntaje.js";

export { percentil };

/** Alertas agrupadas por la licitación que afectan. */
export async function leerAlertasPorLicitacion(driver: Driver): Promise<Map<string, AlertaPuntuable[]>> {
  const m = await core.leerSenalesPorUnidad(driver, DNCP_BASE);
  return new Map([...m].map(([k, ss]) => [k, ss.map(({ n_afectadas, ...s }) => ({ ...s, n_licitaciones: n_afectadas }))]));
}

export function guardarPuntajes(driver: Driver, puntajes: Map<string, PuntajeLicitacion>, calculado: string): Promise<void> {
  return core.guardarPuntajes(driver, DNCP_BASE, puntajes, calculado);
}

export interface ResumenRiesgo {
  calculado: string;
  licitaciones_con_alertas: number;
  licitaciones_con_puntaje: number;
  /** Cuántas licitaciones tienen señales de 1, 2, 3 o 4 familias. */
  por_familias: Record<string, number>;
  percentiles: Record<string, number>;
}

export function resumir(puntajes: Map<string, PuntajeLicitacion>, calculado: string): ResumenRiesgo {
  const { con_alertas, con_puntaje, ...r } = core.resumir(puntajes, calculado);
  return { ...r, licitaciones_con_alertas: con_alertas, licitaciones_con_puntaje: con_puntaje };
}

/** Lee las alertas, calcula y guarda el puntaje de cada licitación. */
export async function calcularRiesgo(driver: Driver, pesos: Record<string, PesoDetector> = PESOS): Promise<ResumenRiesgo> {
  const { resumen } = await core.calcularPuntajes(driver, { ...DNCP_BASE, pesos, factorNivel: FACTOR_NIVEL, alcancePleno: ALCANCE_PLENO }, pesos);
  const { con_alertas, con_puntaje, ...r } = resumen;
  return { ...r, licitaciones_con_alertas: con_alertas, licitaciones_con_puntaje: con_puntaje };
}
