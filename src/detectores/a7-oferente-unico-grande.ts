/**
 * A7 · Oferente único en un llamado grande.
 *
 * Una licitación de monto muy alto, en una modalidad competitiva, recibió una
 * sola oferta. Es la señal clásica de "single bid" de la OCP: con tanto dinero
 * en juego se espera competencia, y una sola oferta puede indicar un pliego
 * dirigido o un mercado cerrado.
 *
 * A2 necesita que la misma empresa repita el patrón en la institución (3 veces
 * o más), así que no ve un único llamado enorme (Metrobús: G. 322.629 millones,
 * una oferta). A7 mira cada llamado por sí solo y comparte grupo con A2 en el
 * puntaje: si las dos alertan, cuenta una.
 *
 * El monto se mide en jornales mínimos del día de la publicación, para
 * comparar años distintos. Solo guaraníes.
 */
import type { Session } from "neo4j-driver";
import type { Alerta, Detector, Nivel } from "./tipos.js";
import { ADJUDICACION_CANCELADA, fmtGs, jornalVigente, JORNAL_MINIMO } from "./umbrales.js";

export interface ParametrosA7 {
  /** Monto del llamado, en jornales mínimos, a partir del cual se alerta (media) y para el nivel alto. */
  jornalesMedia: number;
  jornalesAlta: number;
  /** Modalidades en las que un solo oferente es lo esperado (además de toda modalidad "por excepción"). */
  modalidadesExcluidas: string[];
}

export const PARAMETROS_A7: ParametrosA7 = {
  jornalesMedia: 100_000,
  jornalesAlta: 1_000_000,
  // Los acuerdos son entre entidades del Estado (Petropar "compra" caña a Petropar): no hay competencia que esperar.
  modalidadesExcluidas: ["Locación de inmuebles", "Cve con difusión previa", "Acuerdo nacional", "Acuerdo internacional"],
};

export interface FilaA7 {
  elementId: string;
  ocid: string;
  titulo: string | null;
  institucion: string | null;
  modalidad: string | null;
  estado: string | null;
  fecha_publicacion: string | null;
  monto_estimado: number | null;
  monto_adjudicado: number | null;
  duracion_ofertas_dias: number | null;
  ruc: string;
  razon_social: string | null;
  url: string | null;
  fuente: string | null;
}

const QUERY = `
MATCH (i:Institucion)-[:CONVOCA]->(l:Licitacion)-[:TIENE_ADJUDICACION]->(a:Adjudicacion)<-[:ADJUDICADA_EN]-(e:Empresa)
WHERE NOT coalesce(l.modalidad, '') IN $excluidas AND NOT toLower(coalesce(l.modalidad, '')) CONTAINS 'excepci'
  AND NOT coalesce(a.estado, '') IN $canceladas
WITH DISTINCT i, l, e
WITH i, l, e, COUNT { (:Empresa)-[:OFERTO_EN]->(l) } AS n_rel
WHERE CASE WHEN coalesce(l.numero_oferentes, 0) > n_rel THEN l.numero_oferentes ELSE n_rel END = 1
CALL (l, e) {
  MATCH (l)-[:TIENE_ADJUDICACION]->(a:Adjudicacion)<-[r:ADJUDICADA_EN]-(e)
  WHERE coalesce(a.moneda, 'PYG') = 'PYG'
  RETURN sum(r.monto) AS monto_adjudicado, count(r.monto) AS con_monto
}
WITH i, l, e, CASE WHEN con_monto > 0 THEN monto_adjudicado END AS monto_adjudicado,
     CASE WHEN coalesce(l.moneda, 'PYG') = 'PYG' THEN l.monto_estimado END AS monto_estimado
WHERE coalesce(monto_estimado, 0) >= $minimo OR coalesce(monto_adjudicado, 0) >= $minimo
RETURN elementId(l) AS elementId, l.ocid AS ocid, l.titulo AS titulo, i.nombre AS institucion, l.modalidad AS modalidad,
       l.estado AS estado, toString(date(l.fecha_publicacion)) AS fecha_publicacion, monto_estimado, monto_adjudicado,
       l.duracion_ofertas_dias AS duracion_ofertas_dias, e.ruc AS ruc, e.razon_social AS razon_social, l.url AS url, l.fuente AS fuente
`;

const fmtN = (n: number) => n.toLocaleString("es-PY", { maximumFractionDigits: 0 });

/** Jornal del día de la publicación; antes de la tabla, el primero. */
export function jornalDe(fecha: string | null): number {
  return jornalVigente(fecha) ?? JORNAL_MINIMO[0].gs;
}

/** Convierte una fila del grafo en una alerta, o null si no llega al umbral. Función pura. */
export function alertaA7(f: FilaA7, p: ParametrosA7 = PARAMETROS_A7): Alerta | null {
  const monto = Math.max(f.monto_estimado ?? 0, f.monto_adjudicado ?? 0);
  const jornal = jornalDe(f.fecha_publicacion);
  const jornales = monto / jornal;
  if (jornales < p.jornalesMedia) return null;
  const nivel: Nivel = jornales >= p.jornalesAlta ? "alta" : "media";

  const motivos = [
    `${f.titulo ?? f.ocid} tuvo un solo oferente, ${f.razon_social ?? f.ruc}, que ganó.`,
    `Monto ${f.monto_estimado ? `estimado ${fmtGs(f.monto_estimado)}` : `adjudicado ${fmtGs(f.monto_adjudicado)}`}: ` +
      `${fmtN(jornales)} jornales mínimos de la fecha (umbral ${fmtN(p.jornalesMedia)}; nivel alto desde ${fmtN(p.jornalesAlta)}).`,
    `Modalidad competitiva (${f.modalidad ?? "sin modalidad"}): con este monto se espera más de una oferta.`,
  ];
  if (f.duracion_ofertas_dias !== null) motivos.push(`Plazo para ofertar: ${f.duracion_ofertas_dias} días.`);
  if (f.modalidad?.startsWith("Bid") || f.modalidad?.startsWith("Bm")) {
    motivos.push("Llamado con financiamiento externo: el pliego sigue las normas del organismo, que también exigen competencia.");
  }
  motivos.push("Puede ser un mercado de pocos proveedores capaces (obras muy grandes, tecnología específica): revisar la difusión, las consultas y si hubo empresas que compraron el pliego sin ofertar.");

  const { elementId, fuente, ...resto } = f;
  return {
    id: `A7:${f.ocid}`,
    detector: "A7",
    titulo: `Oferente único en un llamado grande: ${f.titulo ?? f.ocid}`,
    nivel,
    motivos,
    sujeto: { tipo: "Licitacion", clave: f.ocid, elementId },
    involucra: [f.ruc],
    evidencia: { ...resto, jornales: Math.round(jornales), jornal },
    fuentes: fuente ? [fuente] : [],
  };
}

export const detectorA7: Detector<ParametrosA7> = {
  id: "A7",
  nombre: "Oferente único en llamado grande",
  descripcion: "Licitación competitiva de monto muy alto con una sola oferta.",
  parametros: PARAMETROS_A7,
  async ejecutar(session: Session, p: ParametrosA7) {
    // Prefiltro con el jornal más bajo de la tabla; el umbral exacto de cada fecha se aplica en alertaA7.
    const minimo = p.jornalesMedia * Math.min(...JORNAL_MINIMO.map((j) => j.gs));
    const r = await session.run(QUERY, { excluidas: p.modalidadesExcluidas, canceladas: ADJUDICACION_CANCELADA, minimo });
    return r.records.map((rec) => alertaA7(rec.toObject() as FilaA7, p)).filter((a): a is Alerta => a !== null);
  },
};
