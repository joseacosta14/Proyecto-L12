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

const EMERGENCIA = /emergencia|covid|pandemia|contingencia|urgencia|sanitari/i;

/** Convierte una fila del grafo en una alerta, o null si no llega al umbral. Función pura. */
export function alertaC5(f: FilaC5, p: ParametrosC5 = PARAMETROS_C5): Alerta | null {
  const jornal = jornalVigente(f.fecha_publicacion) ?? JORNAL_MINIMO[0].gs;
  const jornales = f.monto / jornal;
  if (jornales < p.montoMinimoJornales) return null;
  const nombre = f.razon_social ?? f.ruc;

  const motivos = [
    `${nombre} no tiene ofertas en los datos desde ${p.inicioHistorial} hasta esta, su primera: ${f.titulo ?? f.ocid} (${f.fecha_publicacion}).`,
    `Ganó ${fmtGs(f.monto)} (${Math.round(jornales).toLocaleString("es-PY")} jornales) en una ${f.modalidad?.toLowerCase() ?? "contratación por excepción"}, en la que la institución elige a quién invitar.`,
  ];
  if (f.numero_oferentes === 1) motivos.push("Fue la única oferente.");
  if (f.titulo && EMERGENCIA.test(f.titulo)) motivos.push("El llamado es de emergencia: la urgencia reduce los controles previos.");

  let nivel: Nivel = "media";
  if (f.fecha_registro) {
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
  motivos.push("Puede ser un proveedor exclusivo o extranjero legítimo: revisar la justificación de la excepción y cómo se eligió a quién invitar.");

  const { elementId, fuente, ...resto } = f;
  return {
    id: `C5:${f.ocid}:${f.ruc}`,
    detector: "C5",
    titulo: `Proveedor sin historial gana por excepción: ${nombre}`,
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
  descripcion: "Primera oferta de la empresa en los datos, ganada por vía de la excepción por un monto considerable.",
  parametros: PARAMETROS_C5,
  async ejecutar(session: Session, p: ParametrosC5) {
    const minimo = p.montoMinimoJornales * Math.min(...JORNAL_MINIMO.map((j) => j.gs));
    const r = await session.run(QUERY, { desde: p.inicioHistorial, minimo, canceladas: ADJUDICACION_CANCELADA });
    return r.records.map((rec) => alertaC5(rec.toObject() as FilaC5, p)).filter((a): a is Alerta => a !== null);
  },
};
