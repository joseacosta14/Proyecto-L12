/**
 * C3 · Proveedor sancionado.
 *
 * Una empresa recibe una adjudicación mientras está inhabilitada por la DNCP,
 * u oferta en ese período. La inhabilitación impide contratar con el Estado:
 * si aparece una adjudicación en ese lapso, o la sanción se suspendió (por
 * ejemplo por una medida judicial) o el control falló.
 *
 * Necesita las sanciones cargadas con `npm run ingest:sanciones`: sin ellas,
 * no produce alertas.
 *
 * Niveles:
 * - alta: adjudicación o firma del contrato con fecha dentro de una inhabilitación.
 * - media: ofertó (sin ganar) en una licitación publicada durante una inhabilitación, o
 *   la adjudicación o firma es del mismo día en que empezó la inhabilitación (el OCDS casi
 *   siempre pone las 12:00 y no se sabe qué pasó primero ese día).
 * - baja: adjudicación durante una amonestación u otra sanción que no inhabilita
 *   (es un antecedente, no un impedimento).
 * La alerta toma el nivel más alto.
 *
 * Una amonestación sin fecha de fin es un apercibimiento puntual, no un período:
 * no cubre las adjudicaciones posteriores. (En la DNCP, 809 de 810 no tienen fin.)
 * Una inhabilitación sin fecha de fin sí sigue vigente desde su inicio.
 *
 * Una sanción deja de regir el día en que se revocó o se rehabilitó al proveedor
 * (`levantada`, de los eventos de la API de la DNCP), aunque su fin sea posterior.
 *
 * Fechas de una adjudicación: la del OCDS (`awards.date`) y la firma del contrato.
 * La del OCDS a veces es la de carga y no la de la resolución: si es posterior a la
 * firma, no se usa (la resolución tiene que ser anterior a la firma). Cuenta si
 * cualquiera de las dos que quedan cae dentro de la inhabilitación.
 */
import type { Session } from "neo4j-driver";
import { PESO_NIVEL, nivelPorLicitacion, type Alerta, type Detector, type Nivel } from "./tipos.js";
import { ADJUDICACION_CANCELADA, fmtGs } from "./umbrales.js";

export type ParametrosC3 = Record<string, never>;
export const PARAMETROS_C3: ParametrosC3 = {};

export interface SancionC3 {
  tipo: "inhabilitacion" | "amonestacion" | "otra";
  tipo_original: string | null;
  desde: string;
  hasta: string | null;
  resolucion: string | null;
  motivo: string | null;
  fuente: string | null;
  /** Día desde el que no rige (revocada o proveedor rehabilitado), si se levantó. */
  levantada?: string | null;
  levantada_motivo?: string | null;
}

export interface HechoC3 {
  ocid: string;
  titulo: string | null;
  institucion: string | null;
  /** Fecha de la adjudicación en el OCDS, o de publicación de la licitación si solo ofertó. */
  fecha: string;
  /** Primera firma de contrato de la adjudicación, si la hay. */
  fecha_firma?: string | null;
  gano: boolean;
  monto: number | null;
}

export interface FilaC3 {
  elementId: string;
  ruc: string;
  razon_social: string | null;
  sanciones: SancionC3[];
  hechos: HechoC3[];
  fuente: string | null;
}

export type MomentoC3 = "adjudicación" | "firma del contrato" | "oferta";

export interface CoincidenciaC3 extends HechoC3 {
  nivel: Nivel;
  sancion: SancionC3;
  /** Qué fecha cayó dentro de la sanción. */
  momento: MomentoC3;
  fecha_sancionada: string;
}

const dia = (s: string) => s.slice(0, 10);
export const vigente = (s: SancionC3, fecha: string) => {
  if (s.hasta === null && s.tipo !== "inhabilitacion") return false; // puntual: no tiene período
  const d = dia(fecha);
  return d >= s.desde && (s.hasta === null || d <= s.hasta) && (!s.levantada || d < s.levantada);
};

/** El hecho es del mismo día en que empezó la sanción: no se sabe cuál fue antes. */
export const diaDeInicio = (s: SancionC3, fecha: string) => dia(fecha) === s.desde;

/** Fechas que se cruzan con las sanciones: ver el comentario del módulo. */
export function fechasHecho(h: HechoC3): { momento: MomentoC3; fecha: string }[] {
  if (!h.gano) return [{ momento: "oferta", fecha: h.fecha }];
  const out: { momento: MomentoC3; fecha: string }[] = [];
  const firma = h.fecha_firma ?? null;
  if (h.fecha && (!firma || dia(h.fecha) <= dia(firma))) out.push({ momento: "adjudicación", fecha: h.fecha });
  if (firma) out.push({ momento: "firma del contrato", fecha: firma });
  return out;
}

/** Cruza cada adjudicación u oferta con las sanciones vigentes ese día. Función pura. */
export function coincidenciasC3(f: FilaC3): CoincidenciaC3[] {
  const out: CoincidenciaC3[] = [];
  for (const h of f.hechos) {
    let mejor: CoincidenciaC3 | null = null;
    for (const s of f.sanciones) {
      // Ofertar estando amonestado no es señal: la amonestación no impide participar.
      if (s.tipo !== "inhabilitacion" && !h.gano) continue;
      const m = fechasHecho(h).find((x) => vigente(s, x.fecha));
      if (!m) continue;
      const nivel: Nivel = s.tipo !== "inhabilitacion" ? "baja" : h.gano && !diaDeInicio(s, m.fecha) ? "alta" : "media";
      if (!mejor || PESO_NIVEL[nivel] > PESO_NIVEL[mejor.nivel]) {
        mejor = { ...h, nivel, sancion: s, momento: m.momento, fecha_sancionada: m.fecha };
      }
    }
    if (mejor) out.push(mejor);
  }
  return out.sort((a, b) => a.fecha_sancionada.localeCompare(b.fecha_sancionada));
}

const describir = (s: SancionC3) => {
  const lev = s.levantada && (!s.hasta || s.levantada <= s.hasta)
    ? `; dejó de regir el ${s.levantada}${s.levantada_motivo ? ` (${s.levantada_motivo})` : ""}` : "";
  return `${s.tipo_original ?? s.tipo} desde el ${s.desde}${s.hasta ? ` hasta el ${s.hasta}` : " por tiempo indeterminado"}${s.resolucion ? ` (resolución ${s.resolucion})` : ""}${lev}`;
};

export function alertaC3(f: FilaC3): Alerta | null {
  const cs = coincidenciasC3(f);
  if (!cs.length) return null;
  const nivel: Nivel = cs.some((c) => c.nivel === "alta") ? "alta" : cs.some((c) => c.nivel === "media") ? "media" : "baja";
  const nombre = f.razon_social ?? f.ruc;
  const motivos: string[] = [];
  const inhab = (c: CoincidenciaC3) => c.gano && c.sancion.tipo === "inhabilitacion";
  const ganadas = cs.filter((c) => inhab(c) && !diaDeInicio(c.sancion, c.fecha_sancionada));
  const mismoDia = cs.filter((c) => inhab(c) && diaDeInicio(c.sancion, c.fecha_sancionada));
  const ofertas = cs.filter((c) => !c.gano);
  const otras = cs.filter((c) => c.gano && c.sancion.tipo !== "inhabilitacion");
  if (ganadas.length) {
    const firmas = ganadas.filter((c) => c.momento === "firma del contrato").length;
    motivos.push(`${nombre} recibió ${ganadas.length} adjudicación(es) por ${fmtGs(ganadas.reduce((s, c) => s + (c.monto ?? 0), 0))} mientras estaba inhabilitada por la DNCP${firmas ? ` (en ${firmas}, lo que cae dentro es la firma del contrato)` : ""}.`);
  }
  if (mismoDia.length) {
    motivos.push(`${mismoDia.length} adjudicación(es) o firma(s) por ${fmtGs(mismoDia.reduce((s, c) => s + (c.monto ?? 0), 0))} son del mismo día en que empezó la inhabilitación: con las fechas del OCDS no se sabe cuál fue antes.`);
  }
  if (ofertas.length) motivos.push(`Ofertó en ${ofertas.length} licitación(es) publicadas durante una inhabilitación, sin ganarlas.`);
  if (otras.length) motivos.push(`Recibió ${otras.length} adjudicación(es) durante una sanción que no inhabilita (amonestación u otra): es un antecedente, no un impedimento.`);
  for (const s of [...new Set(cs.map((c) => c.sancion))]) motivos.push(`Sanción: ${describir(s)}.`);
  if (nivel === "alta") {
    motivos.push("La fecha de adjudicación del OCDS puede no ser la de la resolución: confirmarla en la resolución de adjudicación y en el contrato.");
    motivos.push("Verificar si la sanción estaba suspendida (por ejemplo, por una medida judicial) en esa fecha.");
  }

  const { elementId, fuente, hechos, ...resto } = f;
  return {
    id: `C3:${f.ruc}`,
    detector: "C3",
    titulo: `Proveedor sancionado: ${nombre}`,
    nivel,
    motivos,
    sujeto: { tipo: "Empresa", clave: f.ruc, elementId },
    involucra: [f.ruc],
    licitaciones: cs.map((c) => c.ocid),
    nivel_licitacion: nivelPorLicitacion(cs),
    evidencia: { ...resto, coincidencias: cs.slice(0, 40), total_coincidencias: cs.length },
    fuentes: [...new Set([fuente, ...f.sanciones.map((s) => s.fuente)].filter((x): x is string => !!x))],
  };
}

const QUERY = `
MATCH (e:Empresa)-[:SANCIONADA]->(:Sancion)
WITH DISTINCT e
CALL (e) {
  MATCH (e)-[:SANCIONADA]->(s:Sancion)
  RETURN collect({tipo: s.tipo, tipo_original: s.tipo_original, desde: toString(s.desde), hasta: toString(s.hasta),
                  resolucion: s.resolucion, motivo: s.motivo, fuente: s.fuente,
                  levantada: toString(s.levantada), levantada_motivo: s.levantada_motivo}) AS sanciones
}
CALL (e) {
  MATCH (e)-[r:ADJUDICADA_EN]->(a:Adjudicacion)<-[:TIENE_ADJUDICACION]-(l:Licitacion)
  WHERE (a.fecha_adjudicacion IS NOT NULL OR a.fecha_firma_contrato IS NOT NULL)
    AND NOT coalesce(a.estado, '') IN $canceladas
  OPTIONAL MATCH (i:Institucion)-[:CONVOCA]->(l)
  WITH l, i, min(a.fecha_adjudicacion) AS fecha, min(a.fecha_firma_contrato) AS firma, sum(r.monto) AS monto
  RETURN collect({ocid: l.ocid, titulo: l.titulo, institucion: i.nombre, fecha: toString(coalesce(fecha, firma)),
                  fecha_firma: toString(firma), gano: true, monto: monto}) AS ganadas
}
CALL (e) {
  MATCH (e)-[:OFERTO_EN]->(l:Licitacion)
  WHERE l.fecha_publicacion IS NOT NULL
    AND NOT EXISTS { (e)-[:ADJUDICADA_EN]->(:Adjudicacion)<-[:TIENE_ADJUDICACION]-(l) }
  OPTIONAL MATCH (i:Institucion)-[:CONVOCA]->(l)
  RETURN collect({ocid: l.ocid, titulo: l.titulo, institucion: i.nombre, fecha: toString(l.fecha_publicacion), gano: false, monto: null}) AS ofertas
}
RETURN elementId(e) AS elementId, e.ruc AS ruc, e.razon_social AS razon_social, sanciones,
       ganadas + ofertas AS hechos, e.fuente AS fuente
`;

export const detectorC3: Detector<ParametrosC3> = {
  id: "C3",
  nombre: "Proveedor sancionado",
  descripcion: "Adjudicación u oferta mientras la empresa estaba inhabilitada (o amonestada) por la DNCP.",
  parametros: PARAMETROS_C3,
  async ejecutar(session: Session) {
    const r = await session.run(QUERY, { canceladas: ADJUDICACION_CANCELADA });
    return r.records.map((rec) => alertaC3(rec.toObject() as FilaC3)).filter((a): a is Alerta => a !== null);
  },
};
