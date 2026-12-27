/**
 * B4 · Adjudicado por encima de lo estimado.
 *
 * El total adjudicado de una licitación supera bastante su monto estimado.
 * Puede indicar sobreprecio, un estimado armado para un proveedor o una
 * ampliación del objeto después del llamado.
 *
 * Hoy se compara contra el estimado de la propia licitación. La comparación
 * por ítem (precio unitario contra la mediana del mismo ítem del catálogo)
 * necesita cargar los ítems de las adjudicaciones: queda pendiente.
 */
import type { Session } from "neo4j-driver";
import type { Alerta, Detector, Nivel } from "./tipos.js";
import { ADJUDICACION_CANCELADA, fmtGs, pct } from "./umbrales.js";

export interface ParametrosB4 {
  /** Cociente adjudicado / estimado a partir del cual se alerta, y para el nivel alto. */
  cocienteMedia: number;
  cocienteAlta: number;
  /** Por encima de esto lo más probable es un error de carga (unidades, moneda). */
  cocienteErrorCarga: number;
  /** Diferencia mínima en guaraníes para alertar. */
  diferenciaMinima: number;
}

export const PARAMETROS_B4: ParametrosB4 = { cocienteMedia: 1.2, cocienteAlta: 1.5, cocienteErrorCarga: 10, diferenciaMinima: 10_000_000 };

export interface FilaB4 {
  elementId: string;
  ocid: string;
  titulo: string | null;
  institucion: string | null;
  modalidad: string | null;
  estado: string | null;
  fecha_publicacion: string | null;
  monto_estimado: number;
  monto_adjudicado: number;
  n_adjudicaciones: number;
  numero_oferentes: number | null;
  ganadores: { ruc: string; razon_social: string | null; monto: number | null }[];
  url: string | null;
  fuente: string | null;
}

const QUERY = `
MATCH (l:Licitacion)-[:TIENE_ADJUDICACION]->(a:Adjudicacion)
WHERE l.moneda = 'PYG' AND l.monto_estimado > 0 AND a.moneda = 'PYG' AND a.monto_adjudicado IS NOT NULL
  AND NOT coalesce(a.estado, '') IN $canceladas
WITH l, sum(a.monto_adjudicado) AS adjudicado, count(a) AS n_adj
WHERE adjudicado >= l.monto_estimado * $cociente AND adjudicado - l.monto_estimado >= $diferencia
OPTIONAL MATCH (i:Institucion)-[:CONVOCA]->(l)
RETURN elementId(l) AS elementId, l.ocid AS ocid, l.titulo AS titulo, i.nombre AS institucion,
       l.modalidad AS modalidad, l.estado AS estado, toString(l.fecha_publicacion) AS fecha_publicacion,
       l.monto_estimado AS monto_estimado, adjudicado AS monto_adjudicado, n_adj AS n_adjudicaciones,
       l.numero_oferentes AS numero_oferentes,
       COLLECT { MATCH (l)-[:TIENE_ADJUDICACION]->(a:Adjudicacion)<-[r:ADJUDICADA_EN]-(e:Empresa)
                 WHERE NOT coalesce(a.estado, '') IN $canceladas
                 WITH e, sum(r.monto) AS monto
                 RETURN {ruc: e.ruc, razon_social: e.razon_social, monto: monto} } AS ganadores,
       l.url AS url, l.fuente AS fuente
`;

/** Convierte una fila del grafo en una alerta con su nivel y sus motivos. Función pura. */
export function alertaB4(f: FilaB4, p: ParametrosB4 = PARAMETROS_B4): Alerta {
  const cociente = f.monto_adjudicado / f.monto_estimado;
  const motivos = [
    `Se adjudicó ${fmtGs(f.monto_adjudicado)} contra un estimado de ${fmtGs(f.monto_estimado)}: ` +
      `${pct(cociente - 1)} más (${f.n_adjudicaciones} adjudicaciones).`,
  ];
  let nivel: Nivel;
  if (cociente >= p.cocienteErrorCarga) {
    nivel = "baja";
    motivos.push(`La diferencia es de más de ${p.cocienteErrorCarga} veces: lo más probable es un error de carga (unidades o moneda).`);
  } else if (cociente >= p.cocienteAlta) {
    nivel = "alta";
  } else {
    nivel = "media";
  }
  if (f.numero_oferentes === 1) motivos.push("Hubo un solo oferente.");
  if (f.ganadores.length) motivos.push(`Adjudicadas: ${f.ganadores.map((g) => g.razon_social ?? g.ruc).join(", ")}.`);
  motivos.push("En contratos abiertos o con varios lotes el estimado puede no ser comparable: revisar el pliego.");

  const { elementId, fuente, ganadores, ...licitacion } = f;
  return {
    id: `B4:${f.ocid}`,
    detector: "B4",
    titulo: `Adjudicado ${pct(cociente - 1)} sobre lo estimado en ${f.titulo ?? f.ocid}`,
    nivel,
    motivos,
    sujeto: { tipo: "Licitacion", clave: f.ocid, elementId },
    involucra: ganadores.map((g) => g.ruc).sort(),
    evidencia: { licitacion, cociente, ganadores },
    fuentes: fuente ? [fuente] : [],
  };
}

export const detectorB4: Detector<ParametrosB4> = {
  id: "B4",
  nombre: "Adjudicado sobre lo estimado",
  descripcion: "Licitación cuyo total adjudicado supera bastante su monto estimado.",
  parametros: PARAMETROS_B4,
  async ejecutar(session: Session, p: ParametrosB4) {
    const r = await session.run(QUERY, {
      canceladas: ADJUDICACION_CANCELADA, cociente: p.cocienteMedia, diferencia: p.diferenciaMinima,
    });
    return r.records.map((rec) => alertaB4(rec.toObject() as FilaB4, p));
  },
};
