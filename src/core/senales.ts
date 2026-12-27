/**
 * Núcleo del motor: qué es una señal de riesgo y qué es un detector, sin
 * suponer nada del dominio (contrataciones públicas, lavado de dinero…).
 *
 * Una señal no es una acusación: dice qué patrón se vio, con qué datos y por
 * qué tiene el nivel que tiene. La decisión de investigar la toma una persona.
 */
import type { Session } from "neo4j-driver";

export type Nivel = "alta" | "media" | "baja";

/** Orden de los niveles: primero los más altos. */
export const PESO_NIVEL: Record<Nivel, number> = { alta: 3, media: 2, baja: 1 };

export interface Senal {
  /** Estable entre corridas: `${detector}:${clave del sujeto}`. */
  id: string;
  detector: string;
  titulo: string;
  nivel: Nivel;
  /** Razones legibles del nivel asignado, en el orden en que se evaluaron. */
  motivos: string[];
  /** Nodo sobre el que recae la señal. `tipo` es su etiqueta en el grafo. */
  sujeto: { tipo: string; clave: string; elementId: string };
  /** Claves de las entidades del dominio que aparecen en la evidencia (empresas, clientes…). */
  involucra: string[];
  /** Datos que activan la señal, tal como salen del grafo. */
  evidencia: Record<string, unknown>;
  /** Fuentes de los datos de la evidencia (campo `fuente` de los nodos). */
  fuentes: string[];
  /**
   * Claves de todas las unidades que la señal afecta y que reciben puntaje
   * (licitaciones, clientes…). Si falta y el sujeto es una unidad, se usa esa.
   */
  afecta?: string[];
  /** Nivel de la señal en cada unidad, cuando no es el mismo para todas. Cuenta el menor entre este y el de la señal. */
  nivel_afecta?: Record<string, Nivel>;
}

export interface Detector<P = Record<string, unknown>, S extends Senal = Senal> {
  id: string;
  nombre: string;
  descripcion: string;
  parametros: P;
  ejecutar(session: Session, parametros: P): Promise<S[]>;
}

/** Ordena señales: primero las de nivel más alto, después por id. */
export function ordenarAlertas<S extends Pick<Senal, "nivel" | "id">>(a: S[]): S[] {
  return [...a].sort((x, y) => PESO_NIVEL[y.nivel] - PESO_NIVEL[x.nivel] || x.id.localeCompare(y.id));
}

/** El menor de dos niveles. */
export const menorNivel = (a: Nivel, b: Nivel): Nivel => (PESO_NIVEL[a] <= PESO_NIVEL[b] ? a : b);

/** Baja un nivel: alta → media → baja. */
export function bajarNivel(n: Nivel): "media" | "baja" {
  return n === "alta" ? "media" : "baja";
}

/**
 * Unidades que afecta una señal, con el nivel en cada una. `etiquetaUnidad`
 * es la etiqueta de las unidades del dominio (Licitacion, Cliente…).
 */
export function unidadesAfectadas(
  s: Pick<Senal, "afecta" | "nivel_afecta" | "nivel" | "sujeto">, etiquetaUnidad: string,
): { clave: string; nivel: Nivel }[] {
  const claves = s.afecta ? [...new Set(s.afecta)] : s.sujeto.tipo === etiquetaUnidad ? [s.sujeto.clave] : [];
  return claves.map((clave) => {
    const n = s.nivel_afecta?.[clave];
    return { clave, nivel: n ? menorNivel(n, s.nivel) : s.nivel };
  });
}

/** Mayor nivel de cada clave en una lista de coincidencias. */
export function mayorNivelPorClave(cs: { clave: string; nivel: Nivel }[]): Record<string, Nivel> {
  const out: Record<string, Nivel> = {};
  for (const c of cs) if (!out[c.clave] || PESO_NIVEL[c.nivel] > PESO_NIVEL[out[c.clave]]) out[c.clave] = c.nivel;
  return out;
}
