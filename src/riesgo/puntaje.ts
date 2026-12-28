/**
 * Puntaje de riesgo explicable de una licitación: el puntaje del núcleo
 * (src/core/puntaje.ts) con los pesos de la DNCP.
 *
 *   riesgo(licitación) = Σ  puntos(detector) × factor(nivel) × alcance(señal)
 *
 * - Cada detector suma una sola vez por licitación: si varias alertas del
 *   mismo detector la afectan, cuenta la de mayor aporte y las demás quedan
 *   en el desglose como "ya contada".
 * - Los detectores de un mismo `grupo` miden el mismo fenómeno con los mismos
 *   datos (A3, A4 y A6 salen del grafo de co-ofertas; D2, D4 y D5 de la misma
 *   declaración jurada; A2 y C2, un proveedor que domina una institución, se
 *   solapan en casi la mitad de los casos): del grupo suma solo el de mayor aporte.
 * - Las señales "de conjunto" (`diluye`) se reparten: una empresa que gana 40
 *   licitaciones de una institución sin competencia es una señal sobre el
 *   conjunto, no sobre cada una. Hasta `ALCANCE_PLENO` licitaciones cuentan
 *   enteras; más allá, por √(ALCANCE_PLENO / n).
 * - Los detectores de `contexto` (sobre una institución o un contacto, sin
 *   licitaciones propias) no suman: el reporte los muestra al lado.
 *
 * El puntaje ordena qué mirar primero. No es una probabilidad de fraude ni
 * una acusación. Los pesos y su justificación están en docs/PUNTAJE.md, y
 * cualquier cambio tiene que quedar anotado ahí.
 */
import * as core from "../core/puntaje.js";
import type { Nivel } from "../core/senales.js";
import { DNCP_BASE } from "../dominios/dncp/base.js";

export type { Aporte, EstadoAporte } from "../core/puntaje.js";

export interface PesoDetector extends core.PesoDetector {
  familia: "A" | "B" | "C" | "D";
}

export const PESOS: Record<string, PesoDetector> = {
  A1: { puntos: 25, familia: "A" },
  A2: { puntos: 10, familia: "A", grupo: "dominio", diluye: true },
  A3: { puntos: 20, familia: "A", grupo: "coofertas", diluye: true },
  A4: { puntos: 15, familia: "A", grupo: "coofertas", diluye: true },
  A5: { puntos: 0, familia: "A", contexto: true },
  A6: { puntos: 12, familia: "A", grupo: "coofertas", diluye: true },
  A7: { puntos: 10, familia: "A", grupo: "dominio" }, // provisional (2026-12-28): sale de un solo caso (Metrobús)
  B1: { puntos: 8, familia: "B" },
  B2: { puntos: 0, familia: "B", contexto: true },
  B3: { puntos: 15, familia: "B" },
  B4: { puntos: 12, familia: "B" },
  B5: { puntos: 8, familia: "B" },
  B6: { puntos: 0, familia: "B", contexto: true },
  B7: { puntos: 4, familia: "B" },
  B8: { puntos: 15, familia: "B" },
  B9: { puntos: 12, familia: "B" }, // provisional, como B4: sin casos para calibrar
  B10: { puntos: 15, familia: "B" }, // provisional: sale de un solo caso (Nueva Toledo y San Joaquín)
  B11: { puntos: 15, familia: "B" }, // provisional (2026-12-28): sale de un solo caso (Metrobús)
  B12: { puntos: 10, familia: "B" }, // provisional (2026-12-28): sale del grupo Jure e Iruña
  C1: { puntos: 10, familia: "C", grupo: "nuevo", diluye: true },
  C2: { puntos: 6, familia: "C", grupo: "dominio", diluye: true },
  C3: { puntos: 30, familia: "C" },
  C4: { puntos: 8, familia: "C", diluye: true },
  C5: { puntos: 10, familia: "C", grupo: "nuevo" }, // provisional (2026-12-28): sale de un solo caso (DINAC, tapabocas 2020)
  D1: { puntos: 25, familia: "D" },
  D2: { puntos: 20, familia: "D", grupo: "declaraciones" },
  D4: { puntos: 15, familia: "D", grupo: "declaraciones" },
  D5: { puntos: 25, familia: "D", grupo: "declaraciones" },
  D6: { puntos: 20, familia: "D", diluye: true }, // provisional: sale de un solo caso (Iruña)
};

export const FACTOR_NIVEL: Record<Nivel, number> = core.FACTOR_NIVEL_COMUN;

/** Licitaciones que una señal de conjunto puede abarcar sin repartirse. */
export const ALCANCE_PLENO = 5;

/** Lo que el puntaje necesita de cada alerta. */
export interface AlertaPuntuable extends Omit<core.SenalPuntuable, "n_afectadas"> {
  /** Cantidad de licitaciones que afecta la alerta (para repartir las señales de conjunto). */
  n_licitaciones: number;
}

export type PuntajeLicitacion = core.PuntajeUnidad;

const config = (pesos: Record<string, core.PesoDetector>): core.ConfigPuntaje => ({
  pesos, factorNivel: FACTOR_NIVEL, alcancePleno: ALCANCE_PLENO, plural: DNCP_BASE.unidad.plural, textoContexto: DNCP_BASE.textoContexto,
});

const aNucleo = ({ n_licitaciones, ...a }: AlertaPuntuable): core.SenalPuntuable => ({ ...a, n_afectadas: n_licitaciones });

export const alcance = (n: number, diluye: boolean | undefined) => core.alcance(n, diluye, ALCANCE_PLENO);

/** Puntaje de una licitación a partir de las alertas que la afectan. Función pura. */
export function puntuarLicitacion(alertas: AlertaPuntuable[], pesos: Record<string, core.PesoDetector> = PESOS): PuntajeLicitacion {
  return core.puntuar(alertas.map(aNucleo), config(pesos));
}

/** Puntaje de cada licitación, a partir de las alertas agrupadas por ocid. Función pura. */
export function puntuarTodas(
  porLicitacion: Map<string, AlertaPuntuable[]>, pesos: Record<string, core.PesoDetector> = PESOS,
): Map<string, PuntajeLicitacion> {
  return core.puntuarTodas(new Map([...porLicitacion].map(([k, as]) => [k, as.map(aNucleo)])), config(pesos));
}

/** Copia de los pesos sin un detector (para calibrar dejando afuera el que define la etiqueta). */
export function pesosSin(detectores: string[], pesos: Record<string, PesoDetector> = PESOS): Record<string, PesoDetector> {
  return core.pesosSin(detectores, pesos) as Record<string, PesoDetector>;
}
