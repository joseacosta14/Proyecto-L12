/**
 * B1 · Plazo de ofertas corto.
 *
 * La licitación dio a los oferentes muchos menos días que lo habitual en su
 * modalidad. Un plazo corto reduce la competencia y puede favorecer a quien
 * ya conocía el llamado.
 *
 * El plazo se calcula entre la publicación y el cierre de ofertas. No se usa
 * `tenderPeriod.durationInDays` de la DNCP: en unas 900 licitaciones públicas
 * dice 1 día cuando entre publicación y cierre pasaron semanas.
 */
import type { Session } from "neo4j-driver";
import type { Alerta, Detector, Nivel } from "./tipos.js";
import { ADJUDICACION_CANCELADA, fmtGs, MODALIDADES_EXCEPCION } from "./umbrales.js";

export interface ParametrosB1 {
  /** Solo licitaciones publicadas desde esta fecha (cobertura completa de los datos; los plazos legales cambiaron con la Ley 7021). */
  desde: string;
  /** Se alerta si el plazo es a lo sumo esta fracción de la mediana de la modalidad. */
  fraccionMediana: number;
  /** Licitaciones mínimas de una modalidad para calcular su mediana. */
  minimoModalidad: number;
  /** Con esta cantidad de oferentes o más, el plazo corto no impidió la competencia. */
  oferentesCompetencia: number;
  modalidadesExcluidas: string[];
}

export const PARAMETROS_B1: ParametrosB1 = {
  desde: "2024-01-01",
  fraccionMediana: 0.5,
  minimoModalidad: 30,
  oferentesCompetencia: 3,
  modalidadesExcluidas: [...MODALIDADES_EXCEPCION, "Locación de inmuebles"],
};

export interface FilaB1 {
  elementId: string;
  ocid: string;
  titulo: string | null;
  institucion: string | null;
  institucion_id: string | null;
  modalidad: string;
  estado: string | null;
  monto_estimado: number | null;
  fecha_publicacion: string;
  fecha_fin_ofertas: string;
  dias: number;
  mediana_modalidad: number;
  n_modalidad: number;
  numero_oferentes: number | null;
  ganadores: { ruc: string; razon_social: string | null }[];
  url: string | null;
  fuente: string | null;
}

const QUERY = `
MATCH (l:Licitacion)
WHERE l.fecha_publicacion >= datetime($desde) AND l.fecha_fin_ofertas IS NOT NULL
  AND l.modalidad IS NOT NULL AND NOT l.modalidad IN $excluidas
WITH l, duration.inDays(l.fecha_publicacion, l.fecha_fin_ofertas).days AS dias
WHERE dias > 0
WITH l.modalidad AS modalidad, collect({l: l, dias: dias}) AS filas,
     percentileCont(dias, 0.5) AS mediana, count(*) AS n
WHERE n >= $minimo
UNWIND filas AS f
WITH f.l AS l, f.dias AS dias, modalidad, mediana, n
WHERE dias <= mediana * $fraccion
OPTIONAL MATCH (i:Institucion)-[:CONVOCA]->(l)
RETURN elementId(l) AS elementId, l.ocid AS ocid, l.titulo AS titulo, i.nombre AS institucion,
       i.id_dncp AS institucion_id, modalidad, l.estado AS estado, l.monto_estimado AS monto_estimado,
       toString(l.fecha_publicacion) AS fecha_publicacion, toString(l.fecha_fin_ofertas) AS fecha_fin_ofertas,
       dias, mediana AS mediana_modalidad, n AS n_modalidad,
       CASE WHEN coalesce(l.numero_oferentes, 0) > COUNT { (:Empresa)-[:OFERTO_EN]->(l) }
            THEN l.numero_oferentes ELSE COUNT { (:Empresa)-[:OFERTO_EN]->(l) } END AS numero_oferentes,
       COLLECT { MATCH (l)-[:TIENE_ADJUDICACION]->(a:Adjudicacion)<-[:ADJUDICADA_EN]-(e:Empresa)
                 WHERE NOT coalesce(a.estado, '') IN $canceladas
                 RETURN DISTINCT {ruc: e.ruc, razon_social: e.razon_social} } AS ganadores,
       l.url AS url, l.fuente AS fuente
`;

/** Convierte una fila del grafo en una alerta con su nivel y sus motivos. Función pura. */
export function alertaB1(f: FilaB1, p: ParametrosB1 = PARAMETROS_B1): Alerta {
  const motivos = [
    `Plazo para ofertar: ${f.dias} días entre la publicación (${f.fecha_publicacion.slice(0, 10)}) y el cierre ` +
      `(${f.fecha_fin_ofertas.slice(0, 10)}). La mediana en ${f.modalidad} es de ${f.mediana_modalidad} días ` +
      `(${f.n_modalidad} licitaciones).`,
  ];
  const oferentes = f.numero_oferentes ?? 0;
  let nivel: Nivel = "media";
  if (oferentes === 1 && f.ganadores.length > 0) {
    nivel = "alta";
    motivos.push(`Se presentó un solo oferente y fue adjudicado: ${f.ganadores.map((g) => g.razon_social ?? g.ruc).join(", ")}.`);
  } else if (oferentes >= p.oferentesCompetencia) {
    nivel = "baja";
    motivos.push(`Aun así se presentaron ${oferentes} oferentes: el plazo no impidió la competencia.`);
  } else {
    motivos.push(`Oferentes: ${oferentes}.`);
  }
  if (f.monto_estimado !== null) motivos.push(`Monto estimado: ${fmtGs(f.monto_estimado)}.`);

  const { elementId, fuente, ganadores, ...licitacion } = f;
  return {
    id: `B1:${f.ocid}`,
    detector: "B1",
    titulo: `Plazo corto (${f.dias} días) en ${f.titulo ?? f.ocid}`,
    nivel,
    motivos,
    sujeto: { tipo: "Licitacion", clave: f.ocid, elementId },
    involucra: ganadores.map((g) => g.ruc).sort(),
    evidencia: { licitacion, ganadores },
    fuentes: fuente ? [fuente] : [],
  };
}

export const detectorB1: Detector<ParametrosB1> = {
  id: "B1",
  nombre: "Plazo de ofertas corto",
  descripcion: "Licitación con un plazo para ofertar de la mitad o menos de la mediana de su modalidad.",
  parametros: PARAMETROS_B1,
  async ejecutar(session: Session, p: ParametrosB1) {
    const r = await session.run(QUERY, { desde: p.desde, excluidas: p.modalidadesExcluidas, minimo: p.minimoModalidad, fraccion: p.fraccionMediana, canceladas: ADJUDICACION_CANCELADA });
    return r.records.map((rec) => alertaB1(rec.toObject() as FilaB1, p));
  },
};
