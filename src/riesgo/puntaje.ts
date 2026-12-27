/**
 * Puntaje de riesgo explicable de una licitación.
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
import type { Nivel } from "../detectores/tipos.js";

export interface PesoDetector {
  /** Puntos que aporta una alerta de nivel alto que afecta a pocas licitaciones. */
  puntos: number;
  familia: "A" | "B" | "C" | "D";
  /** Detectores del mismo grupo no se suman entre sí. */
  grupo?: string;
  /** La señal es sobre un conjunto de licitaciones y se reparte entre ellas. */
  diluye?: boolean;
  /** No suma puntos: describe a la institución o a un contacto, no a licitaciones. */
  contexto?: boolean;
}

export const PESOS: Record<string, PesoDetector> = {
  A1: { puntos: 25, familia: "A" },
  A2: { puntos: 10, familia: "A", grupo: "dominio", diluye: true },
  A3: { puntos: 20, familia: "A", grupo: "coofertas", diluye: true },
  A4: { puntos: 15, familia: "A", grupo: "coofertas", diluye: true },
  A5: { puntos: 0, familia: "A", contexto: true },
  A6: { puntos: 12, familia: "A", grupo: "coofertas", diluye: true },
  B1: { puntos: 8, familia: "B" },
  B2: { puntos: 0, familia: "B", contexto: true },
  B3: { puntos: 15, familia: "B" },
  B4: { puntos: 12, familia: "B" },
  B5: { puntos: 8, familia: "B" },
  B6: { puntos: 0, familia: "B", contexto: true },
  B7: { puntos: 4, familia: "B" },
  C1: { puntos: 10, familia: "C", diluye: true },
  C2: { puntos: 6, familia: "C", grupo: "dominio", diluye: true },
  C3: { puntos: 30, familia: "C" },
  D1: { puntos: 25, familia: "D" },
  D2: { puntos: 20, familia: "D", grupo: "declaraciones" },
  D4: { puntos: 15, familia: "D", grupo: "declaraciones" },
  D5: { puntos: 25, familia: "D", grupo: "declaraciones" },
};

export const FACTOR_NIVEL: Record<Nivel, number> = { alta: 1, media: 0.6, baja: 0.3 };

/** Licitaciones que una señal de conjunto puede abarcar sin repartirse. */
export const ALCANCE_PLENO = 5;

/** Lo que el puntaje necesita de cada alerta. */
export interface AlertaPuntuable {
  id: string;
  detector: string;
  nivel: Nivel;
  titulo: string;
  /** Cantidad de licitaciones que afecta la alerta (para repartir las señales de conjunto). */
  n_licitaciones: number;
  /**
   * El caso detrás de la alerta, para ver repeticiones: en las alertas sobre una
   * licitación (A1, B7…), el detector y las empresas; si falta, el id.
   */
  caso?: string;
}

export type EstadoAporte = "suma" | "ya_contada" | "mismo_grupo" | "contexto" | "sin_peso";

export interface Aporte {
  alerta: string;
  caso?: string;
  detector: string;
  nivel: Nivel;
  titulo: string;
  /** Puntos que suma (0 si no suma). */
  puntos: number;
  /** Lo que habría sumado sola: puntos × nivel × alcance. */
  bruto: number;
  alcance: number;
  estado: EstadoAporte;
  /** Explicación de la cuenta, en palabras. */
  explicacion: string;
}

export interface PuntajeLicitacion {
  puntaje: number;
  /** Familias (A competencia, B proceso, C proveedor, D conflicto de interés) que suman. */
  familias: string[];
  /** Detectores que suman, ordenados por aporte. */
  detectores: string[];
  desglose: Aporte[];
}

const redondear = (x: number) => Math.round(x * 10) / 10;

export function alcance(n: number, diluye: boolean | undefined): number {
  if (!diluye || n <= ALCANCE_PLENO) return 1;
  return Math.sqrt(ALCANCE_PLENO / n);
}

/** Puntaje de una licitación a partir de las alertas que la afectan. Función pura. */
export function puntuarLicitacion(alertas: AlertaPuntuable[], pesos: Record<string, PesoDetector> = PESOS): PuntajeLicitacion {
  const aportes: Aporte[] = alertas.map((a) => {
    const w = pesos[a.detector];
    const nivelTxt = `nivel ${a.nivel} (×${FACTOR_NIVEL[a.nivel]})`;
    if (!w || (!w.contexto && w.puntos <= 0)) {
      return { alerta: a.id, caso: a.caso, detector: a.detector, nivel: a.nivel, titulo: a.titulo, puntos: 0, bruto: 0, alcance: 1, estado: "sin_peso", explicacion: `${a.detector} no tiene peso asignado.` };
    }
    if (w.contexto) {
      return { alerta: a.id, caso: a.caso, detector: a.detector, nivel: a.nivel, titulo: a.titulo, puntos: 0, bruto: 0, alcance: 1, estado: "contexto", explicacion: `${a.detector} describe a la institución o a un contacto: es contexto y no suma.` };
    }
    const alc = alcance(a.n_licitaciones, w.diluye);
    const bruto = redondear(w.puntos * FACTOR_NIVEL[a.nivel] * alc);
    const alcTxt = alc < 1 ? ` × ${alc.toFixed(2)} (la señal abarca ${a.n_licitaciones} licitaciones)` : "";
    return {
      alerta: a.id, caso: a.caso, detector: a.detector, nivel: a.nivel, titulo: a.titulo, puntos: 0, bruto, alcance: alc, estado: "suma",
      explicacion: `${w.puntos} puntos de ${a.detector} × ${nivelTxt}${alcTxt} = ${bruto}.`,
    };
  });

  // Mayor aporte primero; a igual aporte, orden estable por id.
  const candidatos = aportes.filter((x) => x.estado === "suma").sort((x, y) => y.bruto - x.bruto || x.alerta.localeCompare(y.alerta));
  const detectoresUsados = new Map<string, string>(); // detector -> alerta que sumó
  const gruposUsados = new Map<string, string>(); // grupo -> detector que sumó
  for (const x of candidatos) {
    const w = pesos[x.detector];
    const previa = detectoresUsados.get(x.detector);
    if (previa) {
      x.estado = "ya_contada";
      x.explicacion += ` No suma: ${x.detector} ya cuenta por ${previa}.`;
      continue;
    }
    const delGrupo = w.grupo ? gruposUsados.get(w.grupo) : undefined;
    if (delGrupo) {
      x.estado = "mismo_grupo";
      x.explicacion += ` No suma: mide lo mismo que ${delGrupo} (grupo ${w.grupo}), que ya cuenta.`;
      continue;
    }
    x.puntos = x.bruto;
    detectoresUsados.set(x.detector, x.alerta);
    if (w.grupo) gruposUsados.set(w.grupo, x.detector);
  }

  const orden: Record<EstadoAporte, number> = { suma: 0, ya_contada: 1, mismo_grupo: 2, contexto: 3, sin_peso: 4 };
  const desglose = [...aportes].sort((x, y) => orden[x.estado] - orden[y.estado] || y.bruto - x.bruto || x.alerta.localeCompare(y.alerta));
  const suman = desglose.filter((x) => x.estado === "suma");
  return {
    puntaje: redondear(suman.reduce((s, x) => s + x.puntos, 0)),
    familias: [...new Set(suman.map((x) => pesos[x.detector].familia))].sort(),
    detectores: suman.map((x) => x.detector),
    desglose,
  };
}

/** Puntaje de cada licitación, a partir de las alertas agrupadas por ocid. Función pura. */
export function puntuarTodas(
  porLicitacion: Map<string, AlertaPuntuable[]>, pesos: Record<string, PesoDetector> = PESOS,
): Map<string, PuntajeLicitacion> {
  const out = new Map<string, PuntajeLicitacion>();
  for (const [ocid, as] of porLicitacion) {
    const p = puntuarLicitacion(as, pesos);
    if (p.desglose.length) out.set(ocid, p);
  }
  return out;
}

/** Copia de los pesos sin un detector (para calibrar dejando afuera el que define la etiqueta). */
export function pesosSin(detectores: string[], pesos: Record<string, PesoDetector> = PESOS): Record<string, PesoDetector> {
  const out = { ...pesos };
  for (const d of detectores) delete out[d];
  return out;
}
