/**
 * B7 · Proceso impugnado.
 *
 * La licitación recibió protestas ante la DNCP. Una protesta es un derecho
 * de los oferentes y no prueba nada por sí sola; pesa cuando varios oferentes
 * distintos protestan el mismo proceso.
 *
 * El resultado de cada protesta (si se le dio la razón al protestante) está
 * en documentos de la DNCP, no en campos del OCDS: el nivel no lo usa.
 */
import type { Session } from "neo4j-driver";
import { normalizeText } from "../etl/normalize.js";
import type { Alerta, Detector, Nivel } from "./tipos.js";
import { ADJUDICACION_CANCELADA, fmtGs } from "./umbrales.js";

export interface ParametrosB7 {
  /** Protestantes distintos para el nivel medio y para el alto. */
  protestantesMedia: number;
  protestantesAlta: number;
}

export const PARAMETROS_B7: ParametrosB7 = { protestantesMedia: 2, protestantesAlta: 3 };

export interface FilaB7 {
  elementId: string;
  ocid: string;
  titulo: string | null;
  institucion: string | null;
  modalidad: string | null;
  estado: string | null;
  fecha_publicacion: string | null;
  monto_estimado: number | null;
  n_protestas: number;
  protestantes: string[];
  ganadores: { ruc: string; razon_social: string | null }[];
  url: string | null;
  fuente: string | null;
}

const QUERY = `
MATCH (l:Licitacion) WHERE l.n_protestas > 0
OPTIONAL MATCH (i:Institucion)-[:CONVOCA]->(l)
RETURN elementId(l) AS elementId, l.ocid AS ocid, l.titulo AS titulo, i.nombre AS institucion,
       l.modalidad AS modalidad, l.estado AS estado, toString(l.fecha_publicacion) AS fecha_publicacion,
       l.monto_estimado AS monto_estimado, l.n_protestas AS n_protestas, coalesce(l.protestantes, []) AS protestantes,
       COLLECT { MATCH (l)-[:TIENE_ADJUDICACION]->(a:Adjudicacion)<-[:ADJUDICADA_EN]-(e:Empresa)
                 WHERE NOT coalesce(a.estado, '') IN $canceladas
                 RETURN DISTINCT {ruc: e.ruc, razon_social: e.razon_social} } AS ganadores,
       l.url AS url, l.fuente AS fuente
`;

const palabras = (s: string) => new Set(normalizeText(s).replace(/[^a-z0-9ñ ]/g, " ").split(" ").filter((w) => w.length > 2));

/**
 * Agrupa las variantes de un mismo protestante: la DNCP carga el nombre a mano
 * en cada protesta ("Consorcio Ypoa en formación" aparece escrito de tres formas).
 * Dos nombres son el mismo si las palabras de uno están todas en el otro.
 */
export function protestantesDistintos(nombres: string[]): string[] {
  const grupos: { nombre: string; ws: Set<string> }[] = [];
  for (const n of [...nombres].sort((a, b) => b.length - a.length)) {
    const ws = palabras(n);
    const igual = grupos.find((g) => [...ws].every((w) => g.ws.has(w)) || [...g.ws].every((w) => ws.has(w)));
    if (!igual) grupos.push({ nombre: n, ws });
  }
  return grupos.map((g) => g.nombre).sort();
}

/** Convierte una fila del grafo en una alerta con su nivel y sus motivos. Función pura. */
export function alertaB7(f: FilaB7, p: ParametrosB7 = PARAMETROS_B7): Alerta {
  const nombres = protestantesDistintos(f.protestantes);
  const distintos = nombres.length;
  const motivos = [
    `${f.n_protestas} protesta(s) ante la DNCP` + (distintos ? ` de ${distintos} protestante(s): ${nombres.join("; ")}.` : "."),
  ];
  let nivel: Nivel = "baja";
  if (distintos >= p.protestantesAlta) nivel = "alta";
  else if (distintos >= p.protestantesMedia) nivel = "media";
  if (nivel !== "baja") motivos.push("Varios oferentes distintos objetaron el mismo proceso.");
  if (f.estado) motivos.push(`Estado del proceso: ${f.estado}.`);
  if (f.ganadores.length) motivos.push(`Adjudicadas: ${f.ganadores.map((g) => g.razon_social ?? g.ruc).join(", ")}.`);
  if (f.monto_estimado !== null) motivos.push(`Monto estimado: ${fmtGs(f.monto_estimado)}.`);
  motivos.push("El resultado de cada protesta está en las resoluciones de la DNCP enlazadas en el llamado.");

  const { elementId, fuente, ganadores, ...licitacion } = f;
  return {
    id: `B7:${f.ocid}`,
    detector: "B7",
    titulo: `Proceso protestado (${f.n_protestas}) ${f.titulo ?? f.ocid}`,
    nivel,
    motivos,
    sujeto: { tipo: "Licitacion", clave: f.ocid, elementId },
    involucra: ganadores.map((g) => g.ruc).sort(),
    evidencia: { licitacion, protestantes_distintos: nombres, ganadores },
    fuentes: fuente ? [fuente] : [],
  };
}

export const detectorB7: Detector<ParametrosB7> = {
  id: "B7",
  nombre: "Proceso impugnado",
  descripcion: "Licitación con protestas ante la DNCP, sobre todo de varios oferentes.",
  parametros: PARAMETROS_B7,
  async ejecutar(session: Session, p: ParametrosB7) {
    const r = await session.run(QUERY, { canceladas: ADJUDICACION_CANCELADA });
    return r.records.map((rec) => alertaB7(rec.toObject() as FilaB7, p));
  },
};
