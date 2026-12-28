/**
 * Dominio societario: empresas reales con adjudicaciones, según lo que declararon
 * en el registro de la Abogacía del Tesoro. Busca rasgos de empresa de fachada o de
 * testaferro. No ve movimientos de dinero: no puede decir que hubo lavado.
 *
 * Todo es puro salvo la consulta. Cada empresa se mira una vez y se anotan sus rasgos;
 * el nivel sale de cuántos rasgos INDEPENDIENTES coinciden (`clasesDe`), no de uno solo:
 *
 *   1 clase → baja · 2 → media · 3 o más → alta
 *
 *   dueño    S1
 *   perfil   S2 y S3 (una empresa nueva suele tener poco capital: es una sola clase)
 *   red      S4
 *   compras  señales de la DNCP sobre la misma empresa
 *
 * Tres límites, puestos al revisar a mano la primera corrida (docs/SOCIETARIO.md):
 * - No hay S1 si otro dueño importante declara una ocupación que explique el negocio:
 *   es una empresa familiar, y la alerta nombraría a una persona sin motivo.
 * - Sin dueño ni perfil, el nivel es bajo: un grupo económico que le vende al Estado es normal.
 * - A2 sola no alcanza para el nivel alto: es muy común en empresas grandes.
 */
import type { Session } from "neo4j-driver";
import type { Nivel, Senal } from "../../core/senales.js";
import { ADJUDICACION_CANCELADA } from "../../detectores/umbrales.js";

export interface ParametrosSocietario {
  /** Adjudicado mínimo (Gs) para que valga la pena mirar a la empresa. */
  montoMinimo: number;
  /** Capital, ocupación y dueños son de la fecha de presentación: solo cuentan adjudicaciones a estos años de ella. */
  ventanaAnios: number;
  /** S1: participación mínima (%) del dueño; si no consta, se acepta y se avisa. */
  participacionMinima: number;
  /** S2: mejor año adjudicado sobre el capital. */
  vecesCapital: number;
  /** S3: días máximos entre la inscripción y la primera adjudicación. */
  diasNueva: number;
  /** S3: los datos empiezan en 2011; antes de esta fecha no se sabe si la empresa ya vendía. */
  desdeNueva: string;
  /** S4: entidades del registro que comparten dueño o correo. */
  minimoRed: number;
  /** S4: un correo con más entidades que esto es de un contador o una escribanía. */
  maximoCorreo: number;
}

export const PARAMETROS: ParametrosSocietario = {
  montoMinimo: 1_000_000_000, ventanaAnios: 3, participacionMinima: 25, vecesCapital: 20,
  diasNueva: 365, desdeNueva: "2012-01-01", minimoRed: 3, maximoCorreo: 10,
};

export interface Dueno { documento: string; nombre: string | null; rol: string; porcentaje: number | null; ocupacion: string | null }
export interface Adjudicada { ocid: string; titulo: string | null; institucion: string | null; fecha: string; monto: number; estimado?: number | null }
export interface SenalDncp { id: string; detector: string; nivel: Nivel; titulo: string }
export interface Nexo { elementId: string; tipo: "persona" | "correo"; clave: string; nombre: string | null; entidades: number }

export interface EmpresaSocietaria {
  elementId: string; ruc: string; razon_social: string | null;
  capital: number | null; fecha_registro: string | null; fecha_presentacion: string | null;
  primera_oferta: string | null;
  duenos: Dueno[]; adjudicaciones: Adjudicada[]; dncp: SenalDncp[]; nexos: Nexo[];
}

/**
 * Descarta errores de carga: «Adquisición de agua mineral» figura por G. 2,66 billones (383440).
 * Un billón en una licitación, o 10 veces un estimado que no es de relleno, no se usa.
 */
export function montoVerosimil(a: Pick<Adjudicada, "monto" | "estimado">): boolean {
  return a.monto < 1e12 && !(a.estimado && a.estimado >= 10_000_000 && a.monto >= 10 * a.estimado);
}

export type Clase = "dueño" | "perfil" | "red" | "compras";
export type IdSocietario = "S1" | "S2" | "S3" | "S4";

const NOMBRE_RASGO: Record<IdSocietario, string> = {
  S1: "dueño con ocupación que no explica el negocio (S1)", S2: "capital muy bajo para lo que gana (S2)",
  S3: "ganó al poco tiempo de inscribirse (S3)", S4: "comparte dueño o correo con otras sociedades (S4)",
};

/** Ocupaciones sin ingresos propios. «Empleado» queda afuera: no dice nada. */
const SIN_INGRESOS = /^(ESTUDIANTE|AMA DE CASA|QUEHACERES|LABORES DEL HOGAR|SUS LABORES|EMPLEAD[AO] DOMESTIC[AO]|DESEMPLEAD[AO]|JORNALER[AO])\b/;

export function ocupacionSinIngresos(o: string | null): boolean {
  return SIN_INGRESOS.test((o ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "").toUpperCase().trim());
}

const DIA = 86_400_000;
const sumar = (as: Adjudicada[]) => as.reduce((t, a) => t + a.monto, 0);

/** Adjudicaciones cercanas a la presentación en el registro (todas, si no consta la fecha). */
export function enVentana(e: Pick<EmpresaSocietaria, "adjudicaciones" | "fecha_presentacion">, anios: number): Adjudicada[] {
  if (!e.fecha_presentacion) return e.adjudicaciones;
  const c = Date.parse(e.fecha_presentacion), v = anios * 365.25 * DIA;
  return e.adjudicaciones.filter((a) => Math.abs(Date.parse(a.fecha) - c) <= v);
}

export interface Rasgos {
  S1?: { duenos: Dueno[]; monto: number; adjudicaciones: Adjudicada[] };
  S2?: { anio: string; monto: number; veces: number; adjudicaciones: Adjudicada[] };
  S3?: { dias: number; monto: number; adjudicaciones: Adjudicada[] };
  S4?: { nexos: Nexo[] };
}

/** Rasgos S1 a S3, que dependen solo de la empresa. */
export function rasgosPropios(e: EmpresaSocietaria, p: ParametrosSocietario = PARAMETROS): Rasgos {
  const r: Rasgos = {};
  const cerca = enVentana(e, p.ventanaAnios), monto = sumar(cerca);

  const duenos = e.duenos.filter((d) => d.rol !== "directivo" && ocupacionSinIngresos(d.ocupacion)
    && (d.porcentaje === null || d.porcentaje >= p.participacionMinima));
  const otros = e.duenos.filter((d) => d.rol !== "directivo" && d.ocupacion !== null && !ocupacionSinIngresos(d.ocupacion)
    && (d.porcentaje === null || d.porcentaje >= p.participacionMinima));
  if (duenos.length && !otros.length && monto >= p.montoMinimo) r.S1 = { duenos, monto, adjudicaciones: cerca };

  if (e.capital) {
    const anios = new Map<string, Adjudicada[]>();
    for (const a of cerca) anios.set(a.fecha.slice(0, 4), [...(anios.get(a.fecha.slice(0, 4)) ?? []), a]);
    const mejor = [...anios].map(([anio, as]) => ({ anio, monto: sumar(as), adjudicaciones: as })).sort((a, b) => b.monto - a.monto)[0];
    if (mejor && mejor.monto >= p.montoMinimo && mejor.monto >= p.vecesCapital * e.capital) r.S2 = { ...mejor, veces: mejor.monto / e.capital };
  }

  // Si ofertó antes de "su" fecha, la fecha es de una modificación de estatutos: no es nueva.
  const f = e.fecha_registro, primera = e.adjudicaciones.map((a) => a.fecha).sort()[0];
  if (f && f >= p.desdeNueva && primera && primera >= f && (!e.primera_oferta || e.primera_oferta >= f)) {
    const dias = Math.round((Date.parse(primera) - Date.parse(f)) / DIA);
    const dosAnios = e.adjudicaciones.filter((a) => Date.parse(a.fecha) <= Date.parse(f) + 730 * DIA);
    if (dias <= p.diasNueva && sumar(dosAnios) >= p.montoMinimo) r.S3 = { dias, monto: sumar(dosAnios), adjudicaciones: dosAnios };
  }
  return r;
}

export interface Red { nexo: Nexo; empresas: EmpresaSocietaria[] }

/** Dueños y correos que unen a varias sociedades, dos o más de ellas con adjudicaciones. */
export function redes(es: EmpresaSocietaria[], p: ParametrosSocietario = PARAMETROS): Red[] {
  const m = new Map<string, Red>();
  for (const e of es) for (const n of e.nexos) {
    if (n.entidades < p.minimoRed || (n.tipo === "correo" && n.entidades > p.maximoCorreo)) continue;
    const k = `${n.tipo}:${n.clave}`;
    const x = m.get(k) ?? { nexo: n, empresas: [] };
    x.empresas.push(e);
    m.set(k, x);
  }
  return [...m.values()].filter((r) => r.empresas.length >= 2 && r.empresas.some((e) => sumar(e.adjudicaciones) >= p.montoMinimo));
}

/**
 * Señales de la DNCP que respaldan. A2 es tan común que solo cuenta la de nivel alto.
 * Con S4, A1 no cuenta: suele ser el mismo dueño o correo visto dos veces.
 */
export function respaldoDncp(e: Pick<EmpresaSocietaria, "dncp">, r: Rasgos): SenalDncp[] {
  return e.dncp.filter((a) => a.nivel !== "baja" && (a.detector !== "A2" || a.nivel === "alta") && !(a.detector === "A1" && r.S4));
}

export function clasesDe(e: Pick<EmpresaSocietaria, "dncp">, r: Rasgos): Clase[] {
  const c: Clase[] = [];
  if (r.S1) c.push("dueño");
  if (r.S2 || r.S3) c.push("perfil");
  if (r.S4) c.push("red");
  if (c.length && respaldoDncp(e, r).length) c.push("compras");
  return c;
}

export function nivelDeEmpresa(e: Pick<EmpresaSocietaria, "dncp">, r: Rasgos): Nivel {
  const c = clasesDe(e, r);
  if (c.length < 2 || !(c.includes("dueño") || c.includes("perfil"))) return "baja";
  const soloA2 = c.includes("compras") && respaldoDncp(e, r).every((a) => a.detector === "A2");
  return c.length - (soloA2 ? 1 : 0) >= 3 ? "alta" : "media";
}

const gs = (n: number) => `G. ${Math.round(n).toLocaleString("es-PY")}`;
const muestra = (as: Adjudicada[]) => [...as].sort((a, b) => b.monto - a.monto).slice(0, 25);

/** Motivo que explica el nivel: con qué otros rasgos coincide. */
export function motivoCombinacion(e: EmpresaSocietaria, r: Rasgos, propio: IdSocietario): string {
  const otros = (["S1", "S2", "S3", "S4"] as const).filter((k) => k !== propio && r[k]).map((k) => NOMBRE_RASGO[k]);
  const dncp = [...new Set(respaldoDncp(e, r).map((a) => a.detector))].sort();
  if (dncp.length) otros.push(`señales en compras públicas (${dncp.join(", ")})`);
  return otros.length ? `Coincide con: ${otros.join("; ")}.` : "Es un rasgo aislado: por sí solo no indica nada irregular.";
}

export const FUENTE_REGISTRO = "Abogacía del Tesoro · Registro de beneficiarios finales (datos.abogacia.gov.py, act. 2025-07-08)";
export const FUENTE_DNCP = "DNCP · datos abiertos OCDS";

/** Todas las señales S1 a S4 de un conjunto de empresas. Función pura. */
export function evaluar(es: EmpresaSocietaria[], p: ParametrosSocietario = PARAMETROS): Senal[] {
  const rasgos = new Map(es.map((e) => [e.ruc, rasgosPropios(e, p)]));
  const rs = redes(es, p);
  for (const r of rs) for (const e of r.empresas) {
    const x = rasgos.get(e.ruc)!;
    x.S4 = { nexos: [...(x.S4?.nexos ?? []), r.nexo] };
  }
  const nivelDe = (e: EmpresaSocietaria) => nivelDeEmpresa(e, rasgos.get(e.ruc)!);
  const out: Senal[] = [];

  for (const e of es) {
    const r = rasgos.get(e.ruc)!, nombre = e.razon_social ?? e.ruc;
    const senal = (id: "S1" | "S2" | "S3", titulo: string, motivos: string[], adjudicaciones: Adjudicada[], extra: Record<string, unknown>) => out.push({
      id: `${id}:${e.ruc}`, detector: id, titulo: `${titulo}: ${nombre}`, nivel: nivelDe(e),
      motivos: [...motivos, motivoCombinacion(e, r, id)],
      sujeto: { tipo: "Empresa", clave: e.ruc, elementId: e.elementId }, involucra: [e.ruc], afecta: [e.ruc],
      evidencia: {
        ruc: e.ruc, capital: e.capital, fecha_registro: e.fecha_registro, fecha_presentacion: e.fecha_presentacion, ...extra,
        clases: clasesDe(e, r), senales_dncp: respaldoDncp(e, r).slice(0, 10), n_licitaciones: new Set(adjudicaciones.map((a) => a.ocid)).size, licitaciones: muestra(adjudicaciones),
      },
      fuentes: [FUENTE_REGISTRO, FUENTE_DNCP],
    });
    const cuando = e.fecha_presentacion
      ? `a ${p.ventanaAnios} años o menos de su presentación en el registro (${e.fecha_presentacion})` : "en todos los datos (no consta cuándo se presentó en el registro)";
    if (r.S1) senal("S1", "Dueño con ocupación que no explica el negocio", [
      ...r.S1.duenos.map((d) => `${d.nombre ?? d.documento} figura como ${d.rol.replace("_", " ")}${d.porcentaje !== null ? ` con ${d.porcentaje} %` : " (sin participación informada)"} y declaró ser «${d.ocupacion}».`),
      `La empresa ganó ${gs(r.S1.monto)} ${cuando}.`,
      "Ningún otro dueño importante declara una ocupación que explique el negocio. Aun así, puede ser una empresa familiar.",
    ], r.S1.adjudicaciones, { duenos: r.S1.duenos, monto: r.S1.monto });
    if (r.S2) senal("S2", "Capital desproporcionado", [
      `En ${r.S2.anio} ganó ${gs(r.S2.monto)}, ${Math.round(r.S2.veces)} veces su mayor capital declarado (${gs(e.capital!)}).`,
      "El capital puede estar desactualizado, y uno bajo es legal: importa si la empresa pudo cumplir.",
    ], r.S2.adjudicaciones, { anio: r.S2.anio, monto: r.S2.monto, veces: r.S2.veces });
    if (r.S3) senal("S3", "Empresa recién inscripta", [
      `Ganó su primera licitación ${r.S3.dias} días después de inscribirse en los registros públicos (${e.fecha_registro}), y ${gs(r.S3.monto)} en dos años.`,
      "La fecha puede ser de una modificación de estatutos: hay que confirmar la constitución en la escritura.",
    ], r.S3.adjudicaciones, { dias: r.S3.dias, monto: r.S3.monto });
  }

  const orden: Record<Nivel, number> = { alta: 3, media: 2, baja: 1 };
  for (const { nexo, empresas } of rs) {
    const niveles = Object.fromEntries(empresas.map((e) => [e.ruc, nivelDe(e)]));
    const peor = [...empresas].sort((a, b) => orden[niveles[b.ruc]] - orden[niveles[a.ruc]] || a.ruc.localeCompare(b.ruc));
    const persona = nexo.tipo === "persona", quien = persona ? nexo.nombre ?? nexo.clave : nexo.clave;
    const rucs = empresas.map((e) => e.ruc).sort();
    out.push({
      id: `S4:${nexo.tipo}:${nexo.clave}`, detector: "S4", titulo: `Red de sociedades por ${persona ? "dueño" : "correo"}: ${quien}`,
      nivel: niveles[peor[0].ruc],
      motivos: [
        persona ? `${quien} es socio o beneficiario final de ${nexo.entidades} entidades del registro.` : `${nexo.entidades} entidades del registro declararon el correo ${quien}.`,
        `${empresas.length} de ellas ganaron licitaciones: ${empresas.slice(0, 6).map((e) => e.razon_social ?? e.ruc).join("; ")}${empresas.length > 6 ? "…" : ""}.`,
        persona ? "Tener varias empresas es legal (grupo económico)." : "Puede ser el correo de un contador o una escribanía.",
        `${peor[0].razon_social ?? peor[0].ruc}: ${motivoCombinacion(peor[0], rasgos.get(peor[0].ruc)!, "S4").replace(/^./, (x) => x.toLowerCase())}`,
      ],
      sujeto: { tipo: persona ? "Persona" : "Contacto", clave: nexo.clave, elementId: nexo.elementId },
      involucra: rucs, afecta: rucs, nivel_afecta: niveles,
      evidencia: {
        nexo: { tipo: nexo.tipo, clave: nexo.clave, nombre: nexo.nombre, entidades: nexo.entidades },
        empresas: empresas.map((e) => ({ ruc: e.ruc, razon_social: e.razon_social, adjudicado: sumar(e.adjudicaciones), clases: clasesDe(e, rasgos.get(e.ruc)!) })),
      },
      fuentes: [FUENTE_REGISTRO, FUENTE_DNCP],
    });
  }
  return out;
}

const QUERY = `
MATCH (e:Empresa)
WHERE e.fecha_registro_abogacia IS NOT NULL OR e.capital_registro IS NOT NULL OR EXISTS { (e)<-[t:ES_TITULAR_DE]-() WHERE t.rol IS NOT NULL }
CALL (e) {
  MATCH (e)-[r:ADJUDICADA_EN]->(a:Adjudicacion)<-[:TIENE_ADJUDICACION]-(l:Licitacion)
  WHERE r.monto IS NOT NULL AND a.moneda = 'PYG' AND NOT coalesce(a.estado, '') IN $canceladas
    AND coalesce(a.fecha_adjudicacion, l.fecha_publicacion) IS NOT NULL
  // Por año: un convenio marco es una sola licitación con cientos de órdenes de compra en varios años.
  WITH l, r.monto AS m, coalesce(a.fecha_adjudicacion, l.fecha_publicacion) AS f
  WITH l, f.year AS anio, sum(m) AS monto, min(f) AS fecha
  OPTIONAL MATCH (i:Institucion)-[:CONVOCA]->(l)
  WITH l, monto, fecha, head(collect(i.nombre)) AS institucion
  RETURN collect({ocid: l.ocid, titulo: l.titulo, institucion: institucion, fecha: left(toString(fecha), 10), monto: monto, estimado: l.monto_estimado}) AS adjudicaciones
}
WITH e, adjudicaciones WHERE size(adjudicaciones) > 0
RETURN elementId(e) AS elementId, e.ruc AS ruc, e.razon_social AS razon_social, e.capital_registro AS capital,
  toString(e.fecha_registro_publico) AS fecha_registro, toString(e.fecha_registro_abogacia) AS fecha_presentacion,
  left(toString(reduce(m = null, f IN COLLECT { MATCH (e)-[:OFERTO_EN]->(l:Licitacion) WHERE l.fecha_publicacion IS NOT NULL RETURN l.fecha_publicacion } |
    CASE WHEN m IS NULL OR f < m THEN f ELSE m END)), 10) AS primera_oferta,
  COLLECT { MATCH (p:Persona)-[t:ES_TITULAR_DE]->(e) WHERE t.rol IS NOT NULL AND coalesce(p.tipo, 'fisica') = 'fisica'
            RETURN {documento: p.documento, nombre: p.nombre_normalizado, rol: t.rol, porcentaje: t.porcentaje, ocupacion: t.ocupacion} } AS duenos,
  adjudicaciones,
  COLLECT { MATCH (a:Alerta {dominio: 'dncp'})-[:INVOLUCRA]->(e) WHERE a.detector IN $respaldo AND a.nivel <> 'baja'
            RETURN {id: a.id, detector: a.detector, nivel: a.nivel, titulo: a.titulo} } AS dncp,
  COLLECT { MATCH (p:Persona)-[t:ES_TITULAR_DE]->(e) WHERE t.rol IN ['socio', 'beneficiario_final'] AND p.entidades_registro >= $minimo
            RETURN DISTINCT {elementId: elementId(p), tipo: 'persona', clave: p.documento, nombre: p.nombre_normalizado, entidades: p.entidades_registro} } +
  COLLECT { MATCH (e)-[:CORREO_REGISTRO]->(c:Contacto) WHERE c.entidades_registro >= $minimo
            RETURN {elementId: elementId(c), tipo: 'correo', clave: c.valor, nombre: null, entidades: c.entidades_registro} } AS nexos`;

/** Señales de la DNCP que cuentan como respaldo: colusión, sanción o conflicto de interés, no precios ni plazos. */
const RESPALDO = ["A1", "A2", "A4", "C3", "D1"];

export async function leerEmpresas(session: Session, p: ParametrosSocietario): Promise<EmpresaSocietaria[]> {
  const r = await session.run(QUERY, { canceladas: ADJUDICACION_CANCELADA, respaldo: RESPALDO, minimo: p.minimoRed });
  return r.records.map((x) => x.toObject() as EmpresaSocietaria)
    .map((e) => ({ ...e, adjudicaciones: e.adjudicaciones.filter(montoVerosimil) })).filter((e) => e.adjudicaciones.length > 0);
}
