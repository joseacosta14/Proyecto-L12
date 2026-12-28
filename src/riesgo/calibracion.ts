/**
 * Herramientas para calibrar el puntaje. Todas son funciones puras sobre las
 * alertas agrupadas por licitación (lo que devuelve leerAlertasPorLicitacion).
 *
 * - coocurrencia: qué detectores salen juntos en las mismas licitaciones. Un
 *   par con mucho solapamiento y lift alto probablemente mide lo mismo: sumar
 *   los dos cuenta dos veces la misma evidencia.
 * - dominancia: qué parte de los puntos del ranking alto aporta cada detector.
 * - sensibilidad: cuánto cambia el ranking alto si se saca un detector.
 * - evaluarCasos: dónde quedan, en el ranking, casos públicos conocidos
 *   (sanciones, causas judiciales, auditorías). Es la calibración de verdad:
 *   sin casos solo se puede revisar la coherencia interna.
 */
import { puntuarTodas, type AlertaPuntuable, type PesoDetector, type PuntajeLicitacion, PESOS } from "./puntaje.js";

type PorLicitacion = Map<string, AlertaPuntuable[]>;

// --- Coocurrencia ---------------------------------------------------------------

export interface ParCoocurrencia {
  a: string;
  b: string;
  ambas: number;
  solo_a: number;
  solo_b: number;
  /** ambas / min(n_a, n_b): 1 = una está contenida en la otra. */
  solapamiento: number;
  /** P(a y b) / (P(a) × P(b)), sobre el universo de licitaciones. */
  lift: number;
}

export function coocurrencia(porLicitacion: PorLicitacion, universo: number, minAmbas = 5): ParCoocurrencia[] {
  const n = new Map<string, number>();
  const pares = new Map<string, number>();
  for (const as of porLicitacion.values()) {
    const ds = [...new Set(as.map((a) => a.detector))].sort();
    for (const d of ds) n.set(d, (n.get(d) ?? 0) + 1);
    for (let i = 0; i < ds.length; i++) for (let j = i + 1; j < ds.length; j++) {
      const k = `${ds[i]}|${ds[j]}`;
      pares.set(k, (pares.get(k) ?? 0) + 1);
    }
  }
  const out: ParCoocurrencia[] = [];
  for (const [k, ambas] of pares) {
    if (ambas < minAmbas) continue;
    const [a, b] = k.split("|");
    const na = n.get(a)!, nb = n.get(b)!;
    out.push({
      a, b, ambas, solo_a: na - ambas, solo_b: nb - ambas,
      solapamiento: ambas / Math.min(na, nb),
      lift: (ambas * universo) / (na * nb),
    });
  }
  return out.sort((x, y) => y.solapamiento - x.solapamiento || y.ambas - x.ambas);
}

// --- Ranking --------------------------------------------------------------------

/** ocids ordenados por puntaje (mayor primero; a igual puntaje, por ocid). */
export function ordenarRanking(puntajes: Map<string, PuntajeLicitacion>): string[] {
  return [...puntajes].filter(([, p]) => p.puntaje > 0)
    .sort(([a, x], [b, y]) => y.puntaje - x.puntaje || y.familias.length - x.familias.length || a.localeCompare(b))
    .map(([ocid]) => ocid);
}

export interface Dominancia { detector: string; puntos: number; parte: number; licitaciones: number }

/** Parte de los puntos de las `top` primeras licitaciones que aporta cada detector. */
export function dominancia(puntajes: Map<string, PuntajeLicitacion>, top: number): Dominancia[] {
  const ids = ordenarRanking(puntajes).slice(0, top);
  const puntos = new Map<string, number>(), lics = new Map<string, number>();
  let total = 0;
  for (const id of ids) {
    for (const x of puntajes.get(id)!.desglose) {
      if (x.estado !== "suma") continue;
      puntos.set(x.detector, (puntos.get(x.detector) ?? 0) + x.puntos);
      lics.set(x.detector, (lics.get(x.detector) ?? 0) + 1);
      total += x.puntos;
    }
  }
  return [...puntos].map(([detector, p]) => ({ detector, puntos: Math.round(p * 10) / 10, parte: total ? p / total : 0, licitaciones: lics.get(detector)! }))
    .sort((a, b) => b.puntos - a.puntos);
}

/**
 * Alertas que más se repiten en el ranking alto. Si una sola alerta (un par de
 * empresas en A1, una persona en D1) ocupa muchos puestos, el ranking muestra
 * el mismo caso muchas veces y esconde otros.
 */
export function repeticion(puntajes: Map<string, PuntajeLicitacion>, top: number, max = 10): { caso: string; licitaciones: number; parte: number }[] {
  const ids = ordenarRanking(puntajes).slice(0, top);
  const n = new Map<string, number>();
  for (const id of ids) {
    for (const k of new Set(puntajes.get(id)!.desglose.filter((x) => x.estado === "suma").map((x) => x.caso ?? x.alerta))) n.set(k, (n.get(k) ?? 0) + 1);
  }
  return [...n].map(([caso, k]) => ({ caso, licitaciones: k, parte: ids.length ? k / ids.length : 0 }))
    .sort((a, b) => b.licitaciones - a.licitaciones || a.caso.localeCompare(b.caso)).slice(0, max);
}

export interface Sensibilidad {
  detector: string;
  /** Licitaciones del top que siguen en el top sin el detector (0 a 1). */
  se_mantiene: number;
  /** Licitaciones que salen del top. */
  salen: number;
}

/** Cuánto del ranking alto depende de cada detector: se recalcula sacando uno a la vez. */
export function sensibilidad(porLicitacion: PorLicitacion, top: number, pesos: Record<string, PesoDetector> = PESOS): Sensibilidad[] {
  const base = new Set(ordenarRanking(puntuarTodas(porLicitacion, pesos)).slice(0, top));
  const presentes = new Set([...porLicitacion.values()].flatMap((as) => as.map((a) => a.detector)));
  const out: Sensibilidad[] = [];
  for (const d of [...presentes].sort()) {
    if (!pesos[d] || pesos[d].contexto) continue;
    const sin = { ...pesos };
    delete sin[d];
    const otro = new Set(ordenarRanking(puntuarTodas(porLicitacion, sin)).slice(0, top));
    const quedan = [...base].filter((x) => otro.has(x)).length;
    out.push({ detector: d, se_mantiene: base.size ? quedan / base.size : 1, salen: base.size - quedan });
  }
  return out.sort((a, b) => a.se_mantiene - b.se_mantiene);
}

// --- Casos conocidos ------------------------------------------------------------

export interface CasoConocido {
  /** licitacion: clave es el ocid o el ID de llamado; empresa: el RUC (cuentan sus licitaciones). */
  tipo: "licitacion" | "empresa";
  clave: string;
  /** positivo: irregularidad confirmada por una fuente pública; negativo: revisada y sin irregularidad. */
  etiqueta: "positivo" | "negativo";
  fuente: string;
  nota?: string;
}

export interface EvaluacionCasos {
  universo: number;
  positivos: number;
  negativos: number;
  /** Positivos que no tienen ninguna alerta (puntaje 0). */
  positivos_sin_puntaje: number;
  /** Mediana del percentil de los positivos (1 = primero del ranking). */
  percentil_mediano_positivos: number | null;
  /** Parte de los positivos que quedan en el 1 %, 5 % y 10 % más alto. */
  recall: Record<string, number>;
  /**
   * Probabilidad de que un positivo tenga más puntaje que un negativo. Si no
   * hay negativos etiquetados, se compara contra el resto de las licitaciones
   * (que no están revisadas: es una cota inferior).
   */
  auc: number | null;
  auc_contra: "negativos" | "resto";
  detalle: { ocid: string; etiqueta: string; puntaje: number; percentil: number; detectores: string[]; fuente: string }[];
}

/**
 * Percentil de cada licitación en el universo (1 = el puntaje más alto, 0 = el más bajo).
 * Los empates comparten el percentil medio; las licitaciones sin alertas tienen 0 puntos.
 */
export function percentiles(puntajes: Map<string, number>, universo: number): (p: number) => number {
  const vals = [...puntajes.values()].sort((a, b) => a - b);
  const ceros = universo - vals.length;
  return (p: number) => {
    // posición media de p entre todos (contando los ceros implícitos)
    let menores = 0, iguales = 0;
    for (const v of vals) { if (v < p) menores++; else if (v === p) iguales++; }
    if (p > 0) menores += ceros; else iguales += ceros;
    return universo > 1 ? (menores + (iguales - 1) / 2) / (universo - 1) : 1;
  };
}

import { auc } from "../core/puntaje.js";

export { auc };

/**
 * Evalúa el puntaje contra casos conocidos. `casos` ya resueltos a ocid
 * (las empresas, a las licitaciones que ganaron o en las que ofertaron).
 */
export function evaluarCasos(
  puntajes: Map<string, PuntajeLicitacion>,
  universoOcids: string[],
  casos: { ocid: string; etiqueta: "positivo" | "negativo"; fuente: string }[],
): EvaluacionCasos {
  const universo = universoOcids.length;
  const valor = new Map([...puntajes].map(([o, p]) => [o, p.puntaje]));
  const pct = percentiles(valor, universo);
  const porOcid = new Map<string, (typeof casos)[number]>();
  for (const c of casos) if (!porOcid.has(c.ocid) || c.etiqueta === "positivo") porOcid.set(c.ocid, c);
  const pos = [...porOcid.values()].filter((c) => c.etiqueta === "positivo");
  const neg = [...porOcid.values()].filter((c) => c.etiqueta === "negativo");
  const pts = (o: string) => valor.get(o) ?? 0;
  const pp = pos.map((c) => pct(pts(c.ocid))).sort((a, b) => a - b);

  const recall: Record<string, number> = {};
  for (const q of [0.01, 0.05, 0.1]) recall[`top_${q * 100}%`] = pos.length ? pp.filter((x) => x >= 1 - q).length / pos.length : 0;

  const contraNeg = neg.length > 0;
  const resto = contraNeg ? neg.map((c) => pts(c.ocid)) : universoOcids.filter((o) => !porOcid.has(o)).map(pts);
  return {
    universo, positivos: pos.length, negativos: neg.length,
    positivos_sin_puntaje: pos.filter((c) => pts(c.ocid) === 0).length,
    percentil_mediano_positivos: pp.length ? pp[Math.floor(pp.length / 2)] : null,
    recall,
    auc: auc(pos.map((c) => pts(c.ocid)), resto),
    auc_contra: contraNeg ? "negativos" : "resto",
    detalle: [...porOcid.values()].map((c) => ({
      ocid: c.ocid, etiqueta: c.etiqueta, puntaje: pts(c.ocid), percentil: pct(pts(c.ocid)),
      detectores: puntajes.get(c.ocid)?.detectores ?? [], fuente: c.fuente,
    })).sort((a, b) => b.puntaje - a.puntaje),
  };
}

/** Lee el CSV de casos (tipo,clave,etiqueta,fuente,nota). Devuelve los casos válidos y los errores por línea. */
export function parsearCasos(filas: Record<string, string>[]): { casos: CasoConocido[]; errores: string[] } {
  const casos: CasoConocido[] = [], errores: string[] = [];
  filas.forEach((f, i) => {
    const tipo = f.tipo?.trim().toLowerCase(), etiqueta = f.etiqueta?.trim().toLowerCase(), clave = f.clave?.trim();
    const linea = i + 2;
    if (tipo !== "licitacion" && tipo !== "empresa") return errores.push(`línea ${linea}: tipo debe ser licitacion o empresa`);
    if (etiqueta !== "positivo" && etiqueta !== "negativo") return errores.push(`línea ${linea}: etiqueta debe ser positivo o negativo`);
    if (!clave) return errores.push(`línea ${linea}: falta la clave`);
    if (!f.fuente?.trim()) return errores.push(`línea ${linea}: falta la fuente (sin fuente pública no es un caso conocido)`);
    casos.push({ tipo, clave, etiqueta, fuente: f.fuente.trim(), nota: f.nota?.trim() || undefined });
  });
  return { casos, errores };
}

// --- Tasa por detector contra un grupo de control -------------------------------

export interface TasaDetector {
  detector: string;
  /** Licitaciones del grupo con al menos una alerta del detector. */
  en_grupo: number;
  en_control: number;
  tasa_grupo: number;
  tasa_control: number;
  /** tasa_grupo / tasa_control (null si el control no tiene ninguna). */
  razon: number | null;
}

/**
 * Para cada detector, qué parte de las licitaciones de un grupo (por ejemplo, las
 * que ganaron empresas que después fueron sancionadas) tiene una alerta suya,
 * comparada con un grupo de control (las demás adjudicadas). Una razón > 1 dice que
 * el detector sale más en el grupo; no dice por qué.
 */
export function tasaPorDetector(porLicitacion: PorLicitacion, grupo: string[], control: string[], excluir: string[] = []): TasaDetector[] {
  const contar = (ocids: string[]) => {
    const c = new Map<string, number>();
    for (const o of ocids) {
      for (const d of new Set((porLicitacion.get(o) ?? []).map((a) => a.detector))) {
        if (!excluir.includes(d)) c.set(d, (c.get(d) ?? 0) + 1);
      }
    }
    return c;
  };
  const g = contar(grupo), k = contar(control);
  return [...new Set([...g.keys(), ...k.keys()])].map((detector) => {
    const en_grupo = g.get(detector) ?? 0, en_control = k.get(detector) ?? 0;
    const tasa_grupo = grupo.length ? en_grupo / grupo.length : 0;
    const tasa_control = control.length ? en_control / control.length : 0;
    return { detector, en_grupo, en_control, tasa_grupo, tasa_control, razon: tasa_control > 0 ? tasa_grupo / tasa_control : null };
  }).sort((a, b) => (b.razon ?? Infinity) - (a.razon ?? Infinity) || a.detector.localeCompare(b.detector));
}
