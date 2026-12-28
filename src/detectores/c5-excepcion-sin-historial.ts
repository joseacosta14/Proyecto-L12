/**
 * C5 · Proveedor sin historial que gana por excepción.
 *
 * La primera oferta de la empresa en todos los datos es una contratación por
 * vía de la excepción que gana, por un monto considerable. En la excepción
 * (emergencias, proveedor exclusivo) la institución elige a quién invitar:
 * que elija a alguien que nunca le vendió al Estado merece una mirada. Es el
 * patrón de las compras de emergencia de 2020 (DINAC y Proyectos Global:
 * tapabocas por G. 119 millones, primera y única oferta de la empresa).
 *
 * A diferencia de C1, no necesita que la empresa gane mucho en sus primeros
 * meses: basta una adjudicación por excepción. Comparte grupo con C1 en el
 * puntaje.
 *
 * "Sin historial" quiere decir sin ofertas en los datos desde
 * `inicioHistorial` (al menos un año de datos antes). Una empresa antigua que
 * nunca le vendió al Estado también entra: la señal es la falta de historial
 * con el Estado, no la edad.
 *
 * Segunda variante, solo en emergencias: la empresa sí le vendía al Estado,
 * pero nunca le había ofertado a esta institución, y gana una excepción de
 * emergencia (título con emergencia, COVID, contingencia…). Es el caso de
 * Petropar en 2020: Solumedic, proveedor de equipos biomédicos de Salud, IPS
 * y la UNA, le vende por excepción máscaras, bidones, pallets y agua tónica a
 * la petrolera. Nunca pasa de nivel medio: un proveedor con historial puede
 * ser el que tiene el bien disponible en la emergencia.
 */
import type { Session } from "neo4j-driver";
import type { Alerta, Detector, Nivel } from "./tipos.js";
import { ADJUDICACION_CANCELADA, fmtGs, jornalVigente, JORNAL_MINIMO } from "./umbrales.js";

export interface ParametrosC5 {
  /** Primer día en que una primera oferta cuenta como "sin historial" (los datos empiezan en 2010). */
  inicioHistorial: string;
  /** Monto adjudicado en la excepción, en jornales mínimos, para alertar. */
  montoMinimoJornales: number;
  /** Días entre el registro de la sociedad y el llamado para el nivel alto. */
  diasRegistroAlta: number;
}

export const PARAMETROS_C5: ParametrosC5 = {
  inicioHistorial: "2012-01-01",
  montoMinimoJornales: 1_000,
  diasRegistroAlta: 3 * 365,
};

export interface FilaC5 {
  elementId: string;
  ocid: string;
  titulo: string | null;
  institucion: string | null;
  modalidad: string | null;
  fecha_publicacion: string;
  numero_oferentes: number | null;
  ruc: string;
  razon_social: string | null;
  tipo_persona: string | null;
  /** Fecha de constitución (SET) o de inscripción en el Registro Público (Abogacía), la primera que haya. */
  fecha_registro: string | null;
  monto: number;
  /** Ofertas de la empresa después de esta. */
  ofertas_posteriores: number;
  /**
   * Solo en la variante "nuevo para la institución": ofertas previas de la empresa
   * en todo el Estado y las instituciones donde más ofertó.
   */
  historial?: { ofertas_previas: number; instituciones: { institucion: string; n: number }[] };
  url: string | null;
  fuente: string | null;
}

const QUERY = `
MATCH (e:Empresa)-[:OFERTO_EN]->(x:Licitacion)
WHERE x.fecha_publicacion IS NOT NULL
WITH e, min(x.fecha_publicacion) AS primera, count(DISTINCT x) AS n_ofertas
WHERE primera >= datetime($desde)
MATCH (i:Institucion)-[:CONVOCA]->(l:Licitacion)-[:TIENE_ADJUDICACION]->(a:Adjudicacion)<-[r:ADJUDICADA_EN]-(e)
WHERE l.fecha_publicacion = primera AND toLower(coalesce(l.modalidad, '')) CONTAINS 'excepci'
  AND r.monto IS NOT NULL AND coalesce(a.moneda, 'PYG') = 'PYG' AND NOT coalesce(a.estado, '') IN $canceladas
WITH e, n_ofertas, i, l, sum(r.monto) AS monto
WHERE monto >= $minimo
RETURN elementId(l) AS elementId, l.ocid AS ocid, l.titulo AS titulo, i.nombre AS institucion, l.modalidad AS modalidad,
       toString(date(l.fecha_publicacion)) AS fecha_publicacion, l.numero_oferentes AS numero_oferentes,
       e.ruc AS ruc, e.razon_social AS razon_social, e.tipo_persona AS tipo_persona,
       toString(coalesce(e.fecha_constitucion, e.fecha_registro_publico)) AS fecha_registro,
       monto, n_ofertas - 1 AS ofertas_posteriores, l.url AS url, l.fuente AS fuente
`;

/** Llamados de emergencia, por el título. */
const PATRON_EMERGENCIA = "emergencia|covid|pandemia|contingencia|urgencia";
const EMERGENCIA = new RegExp(PATRON_EMERGENCIA, "i");

// Variante: con historial en el Estado, sin ofertas previas a esta institución, en una excepción de emergencia.
const QUERY_INSTITUCION = `
MATCH (i:Institucion)-[:CONVOCA]->(l:Licitacion)-[:TIENE_ADJUDICACION]->(a:Adjudicacion)<-[r:ADJUDICADA_EN]-(e:Empresa)
WHERE toLower(coalesce(l.modalidad, '')) CONTAINS 'excepci' AND l.fecha_publicacion >= datetime($desde)
  AND l.titulo =~ $emergencia
  AND r.monto IS NOT NULL AND coalesce(a.moneda, 'PYG') = 'PYG' AND NOT coalesce(a.estado, '') IN $canceladas
WITH i, l, e, sum(r.monto) AS monto
WHERE monto >= $minimo
  AND NOT EXISTS { MATCH (e)-[:OFERTO_EN]->(x:Licitacion)<-[:CONVOCA]-(i) WHERE x.fecha_publicacion < l.fecha_publicacion }
CALL (e, l) {
  MATCH (e)-[:OFERTO_EN]->(x:Licitacion)<-[:CONVOCA]-(j:Institucion)
  WHERE x.fecha_publicacion < l.fecha_publicacion
  WITH j, count(DISTINCT x) AS n ORDER BY n DESC
  RETURN sum(n) AS ofertas_previas, collect({institucion: j.nombre, n: n})[0..3] AS instituciones
}
WITH i, l, e, monto, ofertas_previas, instituciones WHERE ofertas_previas > 0
RETURN elementId(l) AS elementId, l.ocid AS ocid, l.titulo AS titulo, i.nombre AS institucion, l.modalidad AS modalidad,
       toString(date(l.fecha_publicacion)) AS fecha_publicacion, l.numero_oferentes AS numero_oferentes,
       e.ruc AS ruc, e.razon_social AS razon_social, e.tipo_persona AS tipo_persona,
       toString(coalesce(e.fecha_constitucion, e.fecha_registro_publico)) AS fecha_registro, monto,
       COUNT { (e)-[:OFERTO_EN]->(y:Licitacion) WHERE y.fecha_publicacion > l.fecha_publicacion } AS ofertas_posteriores,
       {ofertas_previas: ofertas_previas, instituciones: instituciones} AS historial,
       l.url AS url, l.fuente AS fuente
`;

const fmtN = (n: number) => n.toLocaleString("es-PY", { maximumFractionDigits: 0 });

/** Convierte una fila del grafo en una alerta, o null si no llega al umbral. Función pura. */
export function alertaC5(f: FilaC5, p: ParametrosC5 = PARAMETROS_C5): Alerta | null {
  const jornal = jornalVigente(f.fecha_publicacion) ?? JORNAL_MINIMO[0].gs;
  const jornales = f.monto / jornal;
  if (jornales < p.montoMinimoJornales) return null;
  const nombre = f.razon_social ?? f.ruc;
  const h = f.historial;

  const motivos = [
    h
      ? `${nombre} nunca le había ofertado a ${f.institucion ?? "esta institución"} antes de ${f.titulo ?? f.ocid} (${f.fecha_publicacion}), ` +
        `aunque tenía ${fmtN(h.ofertas_previas)} ofertas en otras: ${h.instituciones.map((x) => `${x.institucion} (${x.n})`).join(", ")}.`
      : `${nombre} no tiene ofertas en los datos desde ${p.inicioHistorial} hasta esta, su primera: ${f.titulo ?? f.ocid} (${f.fecha_publicacion}).`,
    `Ganó ${fmtGs(f.monto)} (${Math.round(jornales).toLocaleString("es-PY")} jornales) en una ${f.modalidad?.toLowerCase() ?? "contratación por excepción"}, en la que la institución elige a quién invitar.`,
  ];
  if (f.numero_oferentes === 1) motivos.push("Fue la única oferente.");
  if (f.titulo && EMERGENCIA.test(f.titulo)) motivos.push("El llamado es de emergencia: la urgencia reduce los controles previos.");

  let nivel: Nivel = "media";
  // Con historial en el Estado la sociedad no es de fachada por su fecha: no sube a alta.
  if (f.fecha_registro && !h) {
    const dias = (Date.parse(f.fecha_publicacion) - Date.parse(f.fecha_registro.slice(0, 10))) / 86_400_000;
    if (dias >= 0 && dias <= p.diasRegistroAlta) {
      nivel = "alta";
      motivos.push(`La sociedad se registró el ${f.fecha_registro.slice(0, 10)}, ${Math.round(dias)} días antes del llamado.`);
    } else if (dias >= 0) {
      motivos.push(`La sociedad se registró el ${f.fecha_registro.slice(0, 10)}: no es nueva, pero no le había vendido al Estado.`);
    }
  }
  motivos.push(f.ofertas_posteriores === 0
    ? "No volvió a ofertar en los datos."
    : `Después ofertó ${f.ofertas_posteriores} vez(es) más.`);
  motivos.push(h
    ? "En una emergencia la institución puede comprar a quien tiene el bien disponible: revisar si lo comprado corresponde a la emergencia y cómo se eligió al proveedor."
    : "Puede ser un proveedor exclusivo o extranjero legítimo: revisar la justificación de la excepción y cómo se eligió a quién invitar.");

  const { elementId, fuente, ...resto } = f;
  return {
    id: `C5:${f.ocid}:${f.ruc}`,
    detector: "C5",
    titulo: h
      ? `Proveedor nuevo para la institución gana por excepción de emergencia: ${nombre} en ${f.institucion ?? f.ocid}`
      : `Proveedor sin historial gana por excepción: ${nombre}`,
    nivel,
    motivos,
    sujeto: { tipo: "Licitacion", clave: f.ocid, elementId },
    involucra: [f.ruc],
    evidencia: { ...resto, jornales: Math.round(jornales) },
    fuentes: fuente ? [fuente] : [],
  };
}

export const detectorC5: Detector<ParametrosC5> = {
  id: "C5",
  nombre: "Excepción a proveedor sin historial",
  descripcion: "Primera oferta de la empresa en los datos (o, en emergencias, primera en la institución), ganada por vía de la excepción por un monto considerable.",
  parametros: PARAMETROS_C5,
  async ejecutar(session: Session, p: ParametrosC5) {
    const minimo = p.montoMinimoJornales * Math.min(...JORNAL_MINIMO.map((j) => j.gs));
    const params = { desde: p.inicioHistorial, minimo, canceladas: ADJUDICACION_CANCELADA, emergencia: `(?is).*(${PATRON_EMERGENCIA}).*` };
    const filas = [
      ...(await session.run(QUERY, params)).records,
      ...(await session.run(QUERY_INSTITUCION, params)).records,
    ].map((rec) => rec.toObject() as FilaC5);
    return filas.map((f) => alertaC5(f, p)).filter((a): a is Alerta => a !== null);
  },
};
