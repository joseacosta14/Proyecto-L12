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
 * - alta: adjudicación con fecha dentro de una inhabilitación.
 * - media: ofertó (sin ganar) en una licitación publicada durante una inhabilitación.
 * - baja: adjudicación durante una amonestación u otra sanción que no inhabilita
 *   (es un antecedente, no un impedimento).
 * La alerta toma el nivel más alto.
 *
 * Una amonestación sin fecha de fin es un apercibimiento puntual, no un período:
 * no cubre las adjudicaciones posteriores. (En la DNCP, 809 de 810 no tienen fin.)
 * Una inhabilitación sin fecha de fin sí sigue vigente desde su inicio.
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
}

export interface HechoC3 {
  ocid: string;
  titulo: string | null;
  institucion: string | null;
  /** Fecha de la adjudicación, o de publicación de la licitación si solo ofertó. */
  fecha: string;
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

export interface CoincidenciaC3 extends HechoC3 {
  nivel: Nivel;
  sancion: SancionC3;
}

const dia = (s: string) => s.slice(0, 10);
export const vigente = (s: SancionC3, fecha: string) => {
  if (s.hasta === null && s.tipo !== "inhabilitacion") return false; // puntual: no tiene período
  return dia(fecha) >= s.desde && (s.hasta === null || dia(fecha) <= s.hasta);
};

/** Cruza cada adjudicación u oferta con las sanciones vigentes ese día. Función pura. */
export function coincidenciasC3(f: FilaC3): CoincidenciaC3[] {
  const out: CoincidenciaC3[] = [];
  for (const h of f.hechos) {
    let mejor: CoincidenciaC3 | null = null;
    for (const s of f.sanciones) {
      if (!vigente(s, h.fecha)) continue;
      // Ofertar estando amonestado no es señal: la amonestación no impide participar.
      if (s.tipo !== "inhabilitacion" && !h.gano) continue;
      const nivel: Nivel = s.tipo !== "inhabilitacion" ? "baja" : h.gano ? "alta" : "media";
      if (!mejor || PESO_NIVEL[nivel] > PESO_NIVEL[mejor.nivel]) mejor = { ...h, nivel, sancion: s };
    }
    if (mejor) out.push(mejor);
  }
  return out.sort((a, b) => a.fecha.localeCompare(b.fecha));
}

const describir = (s: SancionC3) =>
  `${s.tipo_original ?? s.tipo} desde el ${s.desde}${s.hasta ? ` hasta el ${s.hasta}` : " por tiempo indeterminado"}${s.resolucion ? ` (resolución ${s.resolucion})` : ""}`;

export function alertaC3(f: FilaC3): Alerta | null {
  const cs = coincidenciasC3(f);
  if (!cs.length) return null;
  const nivel: Nivel = cs.some((c) => c.nivel === "alta") ? "alta" : cs.some((c) => c.nivel === "media") ? "media" : "baja";
  const nombre = f.razon_social ?? f.ruc;
  const motivos: string[] = [];
  const ganadas = cs.filter((c) => c.gano && c.sancion.tipo === "inhabilitacion");
  const ofertas = cs.filter((c) => !c.gano);
  const otras = cs.filter((c) => c.gano && c.sancion.tipo !== "inhabilitacion");
  if (ganadas.length) {
    motivos.push(`${nombre} recibió ${ganadas.length} adjudicación(es) por ${fmtGs(ganadas.reduce((s, c) => s + (c.monto ?? 0), 0))} mientras estaba inhabilitada por la DNCP.`);
  }
  if (ofertas.length) motivos.push(`Ofertó en ${ofertas.length} licitación(es) publicadas durante una inhabilitación, sin ganarlas.`);
  if (otras.length) motivos.push(`Recibió ${otras.length} adjudicación(es) durante una sanción que no inhabilita (amonestación u otra): es un antecedente, no un impedimento.`);
  for (const s of [...new Set(cs.map((c) => c.sancion))]) motivos.push(`Sanción: ${describir(s)}.`);
  if (nivel === "alta") motivos.push("Verificar si la sanción estaba suspendida (por ejemplo, por una medida judicial) en la fecha de la adjudicación.");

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
                  resolucion: s.resolucion, motivo: s.motivo, fuente: s.fuente}) AS sanciones
}
CALL (e) {
  MATCH (e)-[r:ADJUDICADA_EN]->(a:Adjudicacion)<-[:TIENE_ADJUDICACION]-(l:Licitacion)
  WHERE a.fecha_adjudicacion IS NOT NULL AND NOT coalesce(a.estado, '') IN $canceladas
  OPTIONAL MATCH (i:Institucion)-[:CONVOCA]->(l)
  WITH l, i, min(a.fecha_adjudicacion) AS fecha, sum(r.monto) AS monto
  RETURN collect({ocid: l.ocid, titulo: l.titulo, institucion: i.nombre, fecha: toString(fecha), gano: true, monto: monto}) AS ganadas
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
