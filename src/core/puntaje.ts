/**
 * Puntaje de riesgo explicable de una unidad (una licitación, un cliente…),
 * igual para todos los dominios:
 *
 *   riesgo(unidad) = Σ  puntos(detector) × factor(nivel) × alcance(señal)
 *
 * - Cada detector suma una sola vez por unidad: si varias señales del mismo
 *   detector la afectan, cuenta la de mayor aporte y las demás quedan en el
 *   desglose como "ya contada".
 * - Los detectores de un mismo `grupo` miden el mismo fenómeno con los mismos
 *   datos: del grupo suma solo el de mayor aporte.
 * - Las señales "de conjunto" (`diluye`) se reparten: hasta `alcancePleno`
 *   unidades cuentan enteras; más allá, por √(alcancePleno / n).
 * - Los detectores de `contexto` no suman: describen el entorno.
 *
 * El puntaje ordena qué mirar primero. No es una probabilidad ni una acusación.
 * Todo es puro: los pesos los pone cada dominio.
 */
import type { Nivel } from "./senales.js";

export interface PesoDetector {
  /** Puntos que aporta una señal de nivel alto que afecta a pocas unidades. */
  puntos: number;
  /** Familia de señales (A, B, C… según el dominio). */
  familia: string;
  /** Detectores del mismo grupo no se suman entre sí. */
  grupo?: string;
  /** La señal es sobre un conjunto de unidades y se reparte entre ellas. */
  diluye?: boolean;
  /** No suma puntos: describe el contexto, no a las unidades. */
  contexto?: boolean;
}

export interface ConfigPuntaje {
  pesos: Record<string, PesoDetector>;
  factorNivel: Record<Nivel, number>;
  /** Unidades que una señal de conjunto puede abarcar sin repartirse. */
  alcancePleno: number;
  /** Nombre de las unidades en plural, para las explicaciones ("licitaciones", "clientes"). */
  plural: string;
  /** Explicación de un detector de contexto. */
  textoContexto?: (detector: string) => string;
}

export const FACTOR_NIVEL_COMUN: Record<Nivel, number> = { alta: 1, media: 0.6, baja: 0.3 };

/** Lo que el puntaje necesita de cada señal. */
export interface SenalPuntuable {
  id: string;
  detector: string;
  nivel: Nivel;
  titulo: string;
  /** Cantidad de unidades que afecta la señal (para repartir las señales de conjunto). */
  n_afectadas: number;
  /** El caso detrás de la señal, para ver repeticiones; si falta, el id. */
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

export interface PuntajeUnidad {
  puntaje: number;
  /** Familias que suman. */
  familias: string[];
  /** Detectores que suman, ordenados por aporte. */
  detectores: string[];
  desglose: Aporte[];
  /**
   * El caso de la señal que más suma (un par de empresas en A1, una persona en
   * D1…). Varias unidades con el mismo caso principal repiten el mismo hallazgo.
   */
  caso_principal: string | null;
}

export const redondear = (x: number) => Math.round(x * 10) / 10;

export function alcance(n: number, diluye: boolean | undefined, pleno: number): number {
  if (!diluye || n <= pleno) return 1;
  return Math.sqrt(pleno / n);
}

/** Puntaje de una unidad a partir de las señales que la afectan. Función pura. */
export function puntuar(senales: SenalPuntuable[], cfg: ConfigPuntaje): PuntajeUnidad {
  const { pesos, factorNivel } = cfg;
  const aportes: Aporte[] = senales.map((a) => {
    const w = pesos[a.detector];
    const base = { alerta: a.id, caso: a.caso, detector: a.detector, nivel: a.nivel, titulo: a.titulo, puntos: 0, bruto: 0, alcance: 1 };
    if (!w || (!w.contexto && w.puntos <= 0)) {
      return { ...base, estado: "sin_peso", explicacion: `${a.detector} no tiene peso asignado.` };
    }
    if (w.contexto) {
      return { ...base, estado: "contexto", explicacion: cfg.textoContexto?.(a.detector) ?? `${a.detector} describe el contexto: no suma.` };
    }
    const alc = alcance(a.n_afectadas, w.diluye, cfg.alcancePleno);
    const bruto = redondear(w.puntos * factorNivel[a.nivel] * alc);
    const alcTxt = alc < 1 ? ` × ${alc.toFixed(2)} (la señal abarca ${a.n_afectadas} ${cfg.plural})` : "";
    return {
      ...base, bruto, alcance: alc, estado: "suma",
      explicacion: `${w.puntos} puntos de ${a.detector} × nivel ${a.nivel} (×${factorNivel[a.nivel]})${alcTxt} = ${bruto}.`,
    };
  });

  // Mayor aporte primero; a igual aporte, orden estable por id.
  const candidatos = aportes.filter((x) => x.estado === "suma").sort((x, y) => y.bruto - x.bruto || x.alerta.localeCompare(y.alerta));
  const detectoresUsados = new Map<string, string>(); // detector -> señal que sumó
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
    caso_principal: suman.length ? (suman[0].caso ?? suman[0].alerta) : null,
  };
}

/** Puntaje de cada unidad, a partir de las señales agrupadas por clave. Función pura. */
export function puntuarTodas(porUnidad: Map<string, SenalPuntuable[]>, cfg: ConfigPuntaje): Map<string, PuntajeUnidad> {
  const out = new Map<string, PuntajeUnidad>();
  for (const [clave, ss] of porUnidad) {
    const p = puntuar(ss, cfg);
    if (p.desglose.length) out.set(clave, p);
  }
  return out;
}

/** Copia de los pesos sin algunos detectores (para calibrar dejando afuera el que define la etiqueta). */
export function pesosSin(detectores: string[], pesos: Record<string, PesoDetector>): Record<string, PesoDetector> {
  const out = { ...pesos };
  for (const d of detectores) delete out[d];
  return out;
}

/** Percentil p (0 a 1) de una lista ordenada de menor a mayor. */
export function percentil(ordenada: number[], p: number): number {
  if (!ordenada.length) return 0;
  return ordenada[Math.min(ordenada.length - 1, Math.floor(p * ordenada.length))];
}

/** AUC de Mann-Whitney: P(puntaje positivo > puntaje negativo), empates cuentan 0,5. */
export function auc(pos: number[], neg: number[]): number | null {
  if (!pos.length || !neg.length) return null;
  const s = [...neg].sort((a, b) => a - b);
  let total = 0;
  for (const p of pos) {
    let menores = 0, iguales = 0;
    for (const n of s) { if (n < p) menores++; else if (n === p) iguales++; else break; }
    total += menores + iguales / 2;
  }
  return total / (pos.length * neg.length);
}
