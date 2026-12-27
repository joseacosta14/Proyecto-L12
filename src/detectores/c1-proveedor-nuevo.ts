/**
 * C1 · Proveedor nuevo con adjudicaciones grandes.
 *
 * Una empresa sin historial gana mucho dinero poco después de aparecer. Puede
 * ser una empresa creada para un contrato (de fachada o de un funcionario).
 *
 * El OCDS no trae la fecha de constitución. Hasta cargar el registro de la
 * SET (Fase 6) se usa la primera oferta registrada en los datos: "nueva"
 * quiere decir sin ofertas en al menos `mesesSinHistorial` meses de datos.
 * Con esa aproximación el nivel no pasa de medio; si la empresa tiene
 * `fecha_constitucion` y se constituyó poco antes de ganar, sube a alto.
 */
import type { Session } from "neo4j-driver";
import type { Alerta, Detector, Nivel } from "./tipos.js";
import { ADJUDICACION_CANCELADA, fmtGs, jornalVigente } from "./umbrales.js";

export interface ParametrosC1 {
  /** Desde cuándo los datos están completos. */
  inicioCobertura: string;
  /** Meses de datos sin ofertas de la empresa para considerarla nueva. */
  mesesSinHistorial: number;
  /** Días desde la primera oferta en los que se suman las adjudicaciones. */
  ventanaDias: number;
  /** Monto adjudicado en la ventana, en jornales mínimos, para alertar. */
  montoMinimoJornales: number;
  /** Con fecha de constitución: días máximos entre constitución y primera adjudicación para el nivel alto. */
  diasConstitucionAlta: number;
}

export const PARAMETROS_C1: ParametrosC1 = {
  inicioCobertura: "2024-01-01",
  mesesSinHistorial: 12,
  ventanaDias: 180,
  montoMinimoJornales: 10_000,
  diasConstitucionAlta: 365,
};

export interface FilaC1 {
  elementId: string;
  ruc: string;
  razon_social: string | null;
  tipo_persona: string | null;
  fecha_constitucion: string | null;
  primera_oferta: string;
  monto_ventana: number;
  licitaciones: { ocid: string; titulo: string | null; institucion: string | null; fecha_adjudicacion: string; monto: number }[];
  fuente: string | null;
}

const QUERY = `
MATCH (e:Empresa)-[:OFERTO_EN]->(l:Licitacion)
WHERE e.tipo_persona IN ['juridica', 'desconocido'] AND l.fecha_publicacion IS NOT NULL
WITH e, min(l.fecha_publicacion) AS primera
WHERE primera >= datetime($desde)
CALL (e, primera) {
  MATCH (e)-[r:ADJUDICADA_EN]->(a:Adjudicacion)<-[:TIENE_ADJUDICACION]-(l:Licitacion)
  WHERE r.monto IS NOT NULL AND a.moneda = 'PYG' AND NOT coalesce(a.estado, '') IN $canceladas
    AND a.fecha_adjudicacion <= primera + duration({days: $ventana})
  OPTIONAL MATCH (i:Institucion)-[:CONVOCA]->(l)
  WITH l, i, min(a.fecha_adjudicacion) AS fecha, sum(r.monto) AS monto
  RETURN sum(monto) AS monto_ventana,
         collect({ocid: l.ocid, titulo: l.titulo, institucion: i.nombre, fecha_adjudicacion: toString(fecha), monto: monto}) AS licitaciones
}
WITH e, primera, monto_ventana, licitaciones WHERE monto_ventana >= $minimo
RETURN elementId(e) AS elementId, e.ruc AS ruc, e.razon_social AS razon_social, e.tipo_persona AS tipo_persona,
       toString(e.fecha_constitucion) AS fecha_constitucion, toString(primera) AS primera_oferta,
       monto_ventana, licitaciones, e.fuente AS fuente
`;

/** Fecha desde la que una empresa sin ofertas cuenta como nueva. */
export function fechaDesde(p: ParametrosC1): string {
  const d = new Date(`${p.inicioCobertura}T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + p.mesesSinHistorial);
  return d.toISOString().slice(0, 10);
}

/** Monto mínimo en guaraníes: los jornales del parámetro al jornal vigente al inicio de la ventana. */
export function montoMinimo(p: ParametrosC1): number {
  return p.montoMinimoJornales * (jornalVigente(fechaDesde(p)) ?? 0);
}

/** Convierte una fila del grafo en una alerta con su nivel y sus motivos. Función pura. */
export function alertaC1(f: FilaC1, p: ParametrosC1 = PARAMETROS_C1): Alerta {
  const primera = f.primera_oferta.slice(0, 10);
  const lics = [...f.licitaciones].sort((a, b) => a.fecha_adjudicacion.localeCompare(b.fecha_adjudicacion));
  const motivos = [
    `${f.razon_social ?? f.ruc} no tiene ofertas en los datos desde ${p.inicioCobertura} hasta ${primera}, su primera oferta.`,
    `En los ${p.ventanaDias} días siguientes ganó ${fmtGs(f.monto_ventana)} en ${lics.length} licitación(es).`,
  ];
  let nivel: Nivel = "media";
  if (f.fecha_constitucion && lics.length) {
    const dias = (Date.parse(lics[0].fecha_adjudicacion) - Date.parse(f.fecha_constitucion)) / 86_400_000;
    motivos.push(`Constituida el ${f.fecha_constitucion.slice(0, 10)}, ${Math.round(dias)} días antes de su primera adjudicación.`);
    if (dias <= p.diasConstitucionAlta) nivel = "alta";
    else nivel = "baja";
  } else {
    motivos.push("No se conoce su fecha de constitución (se completará con el registro de la SET): puede ser una empresa antigua sin ventas al Estado.");
  }

  const { elementId, fuente, licitaciones, ...resto } = f;
  return {
    id: `C1:${f.ruc}`,
    detector: "C1",
    titulo: `Proveedor nuevo con adjudicaciones grandes: ${f.razon_social ?? f.ruc}`,
    nivel,
    motivos,
    sujeto: { tipo: "Empresa", clave: f.ruc, elementId },
    involucra: [f.ruc],
    licitaciones: lics.map((l) => l.ocid),
    evidencia: { ...resto, licitaciones: lics.slice(0, 25) },
    fuentes: fuente ? [fuente] : [],
  };
}

export const detectorC1: Detector<ParametrosC1> = {
  id: "C1",
  nombre: "Proveedor nuevo",
  descripcion: "Empresa sin historial que gana montos grandes poco después de su primera oferta.",
  parametros: PARAMETROS_C1,
  async ejecutar(session: Session, p: ParametrosC1) {
    const r = await session.run(QUERY, { desde: fechaDesde(p), ventana: p.ventanaDias, minimo: montoMinimo(p), canceladas: ADJUDICACION_CANCELADA });
    return r.records.map((rec) => alertaC1(rec.toObject() as FilaC1, p));
  },
};
