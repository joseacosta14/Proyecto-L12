import type { Session } from "neo4j-driver";

/**
 * Una alerta es una señal de riesgo, no una acusación: dice qué patrón se vio,
 * con qué datos y por qué tiene el nivel que tiene. La decisión de investigar
 * la toma una persona.
 */
export type Nivel = "alta" | "media" | "baja";

export interface Alerta {
  /** Estable entre corridas: `${detector}:${clave del sujeto}`. */
  id: string;
  detector: string;
  titulo: string;
  nivel: Nivel;
  /** Razones legibles del nivel asignado, en el orden en que se evaluaron. */
  motivos: string[];
  /** Nodo sobre el que recae la alerta (licitación, empresa, contacto…). */
  sujeto: { tipo: string; clave: string; elementId: string };
  /** RUC de las empresas que aparecen en la evidencia. */
  involucra: string[];
  /** Datos que activan la alerta, tal como salen del grafo. */
  evidencia: Record<string, unknown>;
  /** Fuentes de los datos de la evidencia (campo `fuente` de los nodos). */
  fuentes: string[];
  /**
   * ocid de todas las licitaciones a las que se refiere la señal (la evidencia
   * puede traer solo una muestra). Es lo que suma en el puntaje de riesgo de
   * cada licitación. Si falta y el sujeto es una licitación, se usa esa.
   */
  licitaciones?: string[];
  /**
   * Nivel de la señal en cada licitación, cuando no es el mismo para todas
   * (D1: misma entidad u otra; C3: ganó u ofertó). En el puntaje cuenta el
   * menor entre este y el de la alerta.
   */
  nivel_licitacion?: Record<string, Nivel>;
}

/** Licitaciones que afecta una alerta, con el nivel de la señal en cada una. */
export function licitacionesAfectadas(a: Alerta): { ocid: string; nivel: Nivel }[] {
  const ocids = a.licitaciones ? [...new Set(a.licitaciones)] : a.sujeto.tipo === "Licitacion" ? [a.sujeto.clave] : [];
  return ocids.map((ocid) => {
    const n = a.nivel_licitacion?.[ocid];
    return { ocid, nivel: n && PESO_NIVEL[n] < PESO_NIVEL[a.nivel] ? n : a.nivel };
  });
}

/** Mayor nivel de cada licitación en una lista de coincidencias. */
export function nivelPorLicitacion(cs: { ocid: string; nivel: Nivel }[]): Record<string, Nivel> {
  const out: Record<string, Nivel> = {};
  for (const c of cs) if (!out[c.ocid] || PESO_NIVEL[c.nivel] > PESO_NIVEL[out[c.ocid]]) out[c.ocid] = c.nivel;
  return out;
}

export interface Detector<P = Record<string, unknown>> {
  id: string;
  nombre: string;
  descripcion: string;
  parametros: P;
  ejecutar(session: Session, parametros: P): Promise<Alerta[]>;
}

/** Orden para listar alertas: primero las de nivel más alto. */
export const PESO_NIVEL: Record<Nivel, number> = { alta: 3, media: 2, baja: 1 };

export function ordenarAlertas(a: Alerta[]): Alerta[] {
  return [...a].sort((x, y) => PESO_NIVEL[y.nivel] - PESO_NIVEL[x.nivel] || x.id.localeCompare(y.id));
}
