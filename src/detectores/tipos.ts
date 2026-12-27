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
