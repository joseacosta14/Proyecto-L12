/**
 * B5 · Ampliaciones de monto por encima del tope.
 *
 * Un contrato se amplió después de adjudicado en más del 20 % de su monto.
 * Ese es el tope habitual de las ampliaciones: en los datos, 1.777 de las
 * 3.870 licitaciones con ampliaciones llegan justo al 20 %. Superarlo puede
 * indicar que el contrato se adjudicó barato para ganar y se infló después.
 *
 * Se usa la mayor ampliación de un contrato respecto de su propio monto
 * (`max_ampliacion_contrato`), no el total de la licitación, para que un
 * contrato muy ampliado no se diluya entre otros.
 */
import type { Session } from "neo4j-driver";
import type { Alerta, Detector, Nivel } from "./tipos.js";
import { bajarNivel, fmtGs, pct } from "./umbrales.js";

export interface ParametrosB5 {
  /** Ampliación (fracción del monto del contrato) a partir de la cual se alerta, y para el nivel alto. */
  ampliacionMedia: number;
  ampliacionAlta: number;
  /** Modalidades donde ampliar o renovar es habitual (alquileres): bajan un nivel. */
  modalidadesRenovables: string[];
  /** Modalidades con financiamiento externo (BID, Banco Mundial) o de consultoría, que siguen las normas del financiador: bajan un nivel. */
  modalidadesFinanciador: string[];
}

export const PARAMETROS_B5: ParametrosB5 = {
  ampliacionMedia: 0.205, // un margen sobre el 20 % para no marcar redondeos
  ampliacionAlta: 0.5,
  modalidadesRenovables: ["Locación de inmuebles"],
  modalidadesFinanciador: ["Bid -", "Bm -", "Banco mundial", "Selección "],
};

export interface FilaB5 {
  elementId: string;
  ocid: string;
  titulo: string | null;
  institucion: string | null;
  modalidad: string | null;
  fecha_publicacion: string | null;
  monto_estimado: number | null;
  monto_contratado: number | null;
  monto_enmiendas: number | null;
  n_contratos: number;
  n_enmiendas: number;
  max_ampliacion_contrato: number;
  ganadores: { ruc: string; razon_social: string | null }[];
  url: string | null;
  fuente: string | null;
}

const QUERY = `
MATCH (l:Licitacion)
WHERE l.max_ampliacion_contrato >= $minimo
OPTIONAL MATCH (i:Institucion)-[:CONVOCA]->(l)
RETURN elementId(l) AS elementId, l.ocid AS ocid, l.titulo AS titulo, i.nombre AS institucion,
       l.modalidad AS modalidad, toString(l.fecha_publicacion) AS fecha_publicacion,
       l.monto_estimado AS monto_estimado, l.monto_contratado AS monto_contratado, l.monto_enmiendas AS monto_enmiendas,
       l.n_contratos AS n_contratos, l.n_enmiendas AS n_enmiendas, l.max_ampliacion_contrato AS max_ampliacion_contrato,
       COLLECT { MATCH (l)-[:TIENE_ADJUDICACION]->(:Adjudicacion)<-[:ADJUDICADA_EN]-(e:Empresa)
                 RETURN DISTINCT {ruc: e.ruc, razon_social: e.razon_social} } AS ganadores,
       l.url AS url, l.fuente AS fuente
`;

/** Convierte una fila del grafo en una alerta con su nivel y sus motivos. Función pura. */
export function alertaB5(f: FilaB5, p: ParametrosB5 = PARAMETROS_B5): Alerta {
  const a = f.max_ampliacion_contrato;
  const motivos = [
    `Un contrato se amplió en ${pct(a)} de su monto, por encima del 20 % habitual.`,
    `En total: ${f.n_enmiendas} enmiendas por ${fmtGs(f.monto_enmiendas)} sobre ${fmtGs(f.monto_contratado)} ` +
      `contratados en ${f.n_contratos} contrato(s).`,
  ];
  let nivel: Nivel = a >= p.ampliacionAlta ? "alta" : "media";
  if (f.modalidad && p.modalidadesRenovables.includes(f.modalidad)) {
    nivel = bajarNivel(nivel);
    motivos.push(`En ${f.modalidad} las renovaciones anuales se cargan como ampliaciones: probablemente es una renovación.`);
  } else if (f.modalidad && p.modalidadesFinanciador.some((m) => f.modalidad!.startsWith(m))) {
    nivel = bajarNivel(nivel);
    motivos.push(`${f.modalidad}: rigen las normas del organismo financiador, que pueden permitir ampliaciones mayores.`);
  }
  if (a >= 0.95 && a <= 1.05) motivos.push("La ampliación es casi igual al contrato: puede ser una renovación por otro período.");

  const { elementId, fuente, ganadores, ...licitacion } = f;
  return {
    id: `B5:${f.ocid}`,
    detector: "B5",
    titulo: `Contrato ampliado ${pct(a)} en ${f.titulo ?? f.ocid}`,
    nivel,
    motivos,
    sujeto: { tipo: "Licitacion", clave: f.ocid, elementId },
    involucra: ganadores.map((g) => g.ruc).sort(),
    evidencia: { licitacion, ganadores },
    fuentes: fuente ? [fuente] : [],
  };
}

export const detectorB5: Detector<ParametrosB5> = {
  id: "B5",
  nombre: "Ampliaciones sobre el tope",
  descripcion: "Contrato ampliado después de adjudicado en más del 20 % de su monto.",
  parametros: PARAMETROS_B5,
  async ejecutar(session: Session, p: ParametrosB5) {
    const r = await session.run(QUERY, { minimo: p.ampliacionMedia });
    return r.records.map((rec) => alertaB5(rec.toObject() as FilaB5, p));
  },
};
