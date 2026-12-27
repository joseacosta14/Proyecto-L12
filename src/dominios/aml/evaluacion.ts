/**
 * Evaluación del dominio AML contra las tipologías plantadas por el generador
 * sintético. Mide que los detectores encuentran lo que se plantó; no calibra
 * los pesos para datos reales.
 */
import { auc, type PuntajeUnidad, type SenalPuntuable } from "../../core/puntaje.js";
import type { CasoEsperado } from "./sintetico.js";

export interface EvaluacionAml {
  positivos: number;
  auc: number | null;
  en_top: number;
  casos: {
    tipologia: string; esperados: string[]; encontrados: string[]; faltan: string[];
    clientes: { id: string; puntaje: number; puesto: number | null; detectores: string[] }[];
  }[];
  falsos_top: { id: string; puntaje: number; detectores: string[] }[];
}

/** Función pura. `senales` son las señales por cliente (también las que no suman), para ver qué detectores tocaron cada caso. */
export function evaluarEsperado(
  casos: CasoEsperado[], puntajes: Map<string, PuntajeUnidad>, senales: Map<string, SenalPuntuable[]>, universo: number, top: number,
): EvaluacionAml {
  const orden = [...puntajes].filter(([, p]) => p.puntaje > 0).sort((a, b) => b[1].puntaje - a[1].puntaje || a[0].localeCompare(b[0]));
  const puesto = new Map(orden.map(([k], i) => [k, i + 1]));
  const pos = new Set(casos.flatMap((c) => c.clientes));
  const pts = (k: string) => puntajes.get(k)?.puntaje ?? 0;
  const noPlantados = [...puntajes.keys()].filter((k) => !pos.has(k));
  // Los clientes sin ninguna señal tienen 0 puntos.
  const negativos = [...noPlantados.map(pts), ...Array<number>(Math.max(0, universo - pos.size - noPlantados.length)).fill(0)];
  const topSet = new Set(orden.slice(0, top).map(([k]) => k));
  return {
    positivos: pos.size,
    auc: auc([...pos].map(pts), negativos),
    en_top: [...pos].filter((k) => topSet.has(k)).length,
    casos: casos.map((c) => {
      const encontrados = [...new Set(c.clientes.flatMap((k) => (senales.get(k) ?? []).map((s) => s.detector)))].sort();
      return {
        tipologia: c.tipologia, esperados: c.detectores, encontrados, faltan: c.detectores.filter((d) => !encontrados.includes(d)),
        clientes: c.clientes.map((k) => ({ id: k, puntaje: pts(k), puesto: puesto.get(k) ?? null, detectores: puntajes.get(k)?.detectores ?? [] })),
      };
    }),
    falsos_top: orden.slice(0, top).filter(([k]) => !pos.has(k)).map(([id, p]) => ({ id, puntaje: p.puntaje, detectores: p.detectores })),
  };
}
