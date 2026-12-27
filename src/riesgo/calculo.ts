/**
 * Calcula el puntaje de riesgo de todas las licitaciones a partir de los nodos
 * (:Alerta)-[:AFECTA]->(:Licitacion) y lo guarda en cada licitación:
 *
 *   riesgo_puntaje      número (0 si ninguna alerta suma)
 *   riesgo_familias     familias de detectores que suman (A, B, C, D)
 *   riesgo_detectores   detectores que suman, de mayor a menor aporte
 *   riesgo_desglose     JSON con cada alerta y su cuenta (ver puntaje.ts)
 *   riesgo_calculado    fecha del cálculo
 *
 * Solo las licitaciones con alguna alerta tienen estas propiedades; cada
 * cálculo borra las del anterior, en una sola transacción.
 */
import type { Driver } from "neo4j-driver";
import { PESOS, puntuarTodas, type AlertaPuntuable, type PesoDetector, type PuntajeLicitacion } from "./puntaje.js";

interface FilaAfecta { ocid: string; alertas: AlertaPuntuable[] }

/** Alertas agrupadas por la licitación que afectan. */
export async function leerAlertasPorLicitacion(driver: Driver): Promise<Map<string, AlertaPuntuable[]>> {
  const s = driver.session({ defaultAccessMode: "READ" });
  try {
    const r = await s.run(`
      MATCH (a:Alerta)
      WITH a, COUNT { (a)-[:AFECTA]->() } AS n
      MATCH (a)-[r:AFECTA]->(l:Licitacion)
      RETURN l.ocid AS ocid,
             collect({id: a.id, detector: a.detector, nivel: coalesce(r.nivel, a.nivel), titulo: a.titulo, n_licitaciones: n,
                      caso: CASE WHEN a.sujeto_tipo = 'Licitacion' AND EXISTS { (a)-[:INVOLUCRA]->() }
                                 THEN a.detector + ':' + apoc.text.join(apoc.coll.sort([(a)-[:INVOLUCRA]->(e) | e.ruc]), '+')
                                 ELSE a.id END}) AS alertas`);
    return new Map(r.records.map((x) => { const f = x.toObject() as FilaAfecta; return [f.ocid, f.alertas]; }));
  } finally {
    await s.close();
  }
}

export async function guardarPuntajes(driver: Driver, puntajes: Map<string, PuntajeLicitacion>, calculado: string): Promise<void> {
  const filas = [...puntajes].map(([ocid, p]) => ({
    ocid, puntaje: p.puntaje, familias: p.familias, detectores: p.detectores, desglose: JSON.stringify(p.desglose),
  }));
  const s = driver.session();
  try {
    await s.executeWrite(async (tx) => {
      await tx.run(`
        MATCH (l:Licitacion) WHERE l.riesgo_calculado IS NOT NULL
        REMOVE l.riesgo_puntaje, l.riesgo_familias, l.riesgo_detectores, l.riesgo_desglose, l.riesgo_calculado`);
      for (let i = 0; i < filas.length; i += 2000) {
        await tx.run(`
          UNWIND $filas AS f
          MATCH (l:Licitacion {ocid: f.ocid})
          SET l.riesgo_puntaje = f.puntaje, l.riesgo_familias = f.familias, l.riesgo_detectores = f.detectores,
              l.riesgo_desglose = f.desglose, l.riesgo_calculado = datetime($calculado)`,
        { filas: filas.slice(i, i + 2000), calculado });
      }
    });
  } finally {
    await s.close();
  }
}

export interface ResumenRiesgo {
  calculado: string;
  licitaciones_con_alertas: number;
  licitaciones_con_puntaje: number;
  /** Cuántas licitaciones tienen señales de 1, 2, 3 o 4 familias. */
  por_familias: Record<string, number>;
  percentiles: Record<string, number>;
}

/** Percentil p (0 a 1) de una lista ordenada de menor a mayor. */
export function percentil(ordenada: number[], p: number): number {
  if (!ordenada.length) return 0;
  return ordenada[Math.min(ordenada.length - 1, Math.floor(p * ordenada.length))];
}

export function resumir(puntajes: Map<string, PuntajeLicitacion>, calculado: string): ResumenRiesgo {
  const valores = [...puntajes.values()].map((p) => p.puntaje).filter((x) => x > 0).sort((a, b) => a - b);
  const por_familias: Record<string, number> = {};
  for (const p of puntajes.values()) if (p.familias.length) por_familias[p.familias.length] = (por_familias[p.familias.length] ?? 0) + 1;
  return {
    calculado,
    licitaciones_con_alertas: puntajes.size,
    licitaciones_con_puntaje: valores.length,
    por_familias,
    percentiles: Object.fromEntries([0.5, 0.9, 0.99, 1].map((p) => [`p${p * 100}`, percentil(valores, p)])),
  };
}

/** Lee las alertas, calcula y guarda el puntaje de cada licitación. */
export async function calcularRiesgo(driver: Driver, pesos: Record<string, PesoDetector> = PESOS): Promise<ResumenRiesgo> {
  const calculado = new Date().toISOString();
  const puntajes = puntuarTodas(await leerAlertasPorLicitacion(driver), pesos);
  await guardarPuntajes(driver, puntajes, calculado);
  return resumir(puntajes, calculado);
}
