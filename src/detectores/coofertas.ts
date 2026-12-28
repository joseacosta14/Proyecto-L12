/**
 * Lógica común de A3 (rotación de ganadores), A4 (ofertas de cobertura) y A6
 * (comunidades cerradas): el grafo de co-ofertas.
 *
 * Dos empresas están unidas si ofertaron juntas en al menos `minCoOfertas`
 * licitaciones, con un peso igual a la cantidad de licitaciones compartidas.
 * Solo cuentan las licitaciones con entre 2 y `maxOferentes` oferentes: en una
 * compra de medicamentos con 80 oferentes, ofertar junto no dice nada. Las
 * agrupaciones (consorcios, coaseguros) no se cuentan.
 *
 * Las comunidades se buscan con Louvain de Neo4j GDS sobre ese grafo
 * proyectado en memoria; las métricas de cada comunidad se calculan aquí, en
 * funciones puras.
 *
 * Quedan fuera los llamados de consultores individuales: varias personas se
 * postulan a cada uno y que se repitan entre ellas es lo esperable.
 */
import { createHash } from "node:crypto";
import type { Session } from "neo4j-driver";
import neo4j from "neo4j-driver";
import { agruparComunidades as agrupar, centralidades, comunidadesLouvain as louvain, type Centralidad, type ProyeccionPares } from "../core/gds.js";
import { claveEmpresa } from "../etl/fuentes/contraloria.js";
import { ADJUDICACION_CANCELADA } from "./umbrales.js";

export interface ParametrosCoofertas {
  /** Máximo de oferentes de una licitación para que cuente como co-oferta. */
  maxOferentes: number;
  /** Licitaciones compartidas para unir a dos empresas en el grafo de co-ofertas. */
  minCoOfertas: number;
}

export const PARAMETROS_COOFERTAS: ParametrosCoofertas = { maxOferentes: 10, minCoOfertas: 2 };

export interface LicitacionCo {
  ocid: string;
  titulo: string | null;
  institucion: string | null;
  fecha: string | null;
  oferentes: string[];
  ganadores: string[];
  monto_adjudicado: number | null;
}

export interface EmpresaCo {
  ruc: string; razon_social: string | null; elementId: string; fuente: string | null;
  /** Otros identificadores de la misma empresa (ver `identificadorComun`). */
  alias?: string[];
}

const esRucPy = (id: string) => /^\d{3,9}-\d$/.test(id);

/**
 * Las empresas extranjeras no tienen RUC y la DNCP les da varios identificadores
 * ("E-00016351", "CMA-SMALL-SYSTEMS-AKTIEBOLAG") con el nombre escrito distinto
 * ("CMA SMALL SYSTEMS AB * * *"): sin unirlas, una empresa "compite" consigo
 * misma. Se unen los identificadores que no son RUC paraguayo y cuyas primeras
 * tres palabras del nombre coinciden. Los RUC paraguayos no se unen nunca.
 */
export function identificadorComun(empresas: EmpresaCo[]): Map<string, string> {
  const out = new Map<string, string>();
  const porClave = new Map<string, string>();
  for (const e of [...empresas].sort((a, b) => a.ruc.localeCompare(b.ruc))) {
    if (esRucPy(e.ruc)) continue;
    const clave = claveEmpresa((e.razon_social ?? "").replace(/\*/g, " ")).split(" ").slice(0, 3).join(" ");
    if (clave.length < 4) continue;
    const primero = porClave.get(clave);
    if (primero) out.set(e.ruc, primero);
    else porClave.set(clave, e.ruc);
  }
  return out;
}

/** Un teléfono, email, dirección o titular que comparten dos empresas y que usan pocas en todo el grafo. */
export interface VinculoCo { a: string; b: string; tipo: string; valor: string }

export interface DatosCoofertas {
  licitaciones: LicitacionCo[];
  empresas: Map<string, EmpresaCo>;
  vinculos: VinculoCo[];
}

/** Mismo criterio que CONSULTOR_INDIVIDUAL de D1, en sintaxis de Cypher. */
const NO_CONSULTOR = "NOT coalesce(l.titulo, '') =~ '(?is).*consultor(es|a|as)? +individual.*|.*consultor[ií]a +individual.*'";

const QUERY_LICITACIONES = `
MATCH (l:Licitacion) WHERE ${NO_CONSULTOR}
WITH l, [(e:Empresa)-[:OFERTO_EN]->(l) WHERE coalesce(e.tipo_persona, '') <> 'consorcio' | e] AS es
WHERE size(es) >= 2 AND size(es) <= $maxOferentes
OPTIONAL MATCH (i:Institucion)-[:CONVOCA]->(l)
CALL (l) {
  OPTIONAL MATCH (l)-[:TIENE_ADJUDICACION]->(a:Adjudicacion)<-[r:ADJUDICADA_EN]-(g:Empresa)
  WHERE NOT coalesce(a.estado, '') IN $canceladas
  RETURN collect(DISTINCT g.ruc) AS ganadores, sum(r.monto) AS monto, min(a.fecha_adjudicacion) AS fecha_adj
}
RETURN l.ocid AS ocid, l.titulo AS titulo, i.nombre AS institucion,
       toString(date(coalesce(fecha_adj, l.fecha_publicacion))) AS fecha,
       [e IN es | e.ruc] AS oferentes, ganadores, monto AS monto_adjudicado,
       [e IN es | {ruc: e.ruc, razon_social: e.razon_social, elementId: elementId(e), fuente: e.fuente}] AS empresas
`;

// El mismo criterio de "elemento específico" que A1: lo usan pocas empresas.
const QUERY_VINCULOS = `
MATCH (x) WHERE x:Contacto OR x:Direccion OR x:Persona
WITH x, [(x)-[:COMPARTE_CONTACTO|UBICADA_EN|ES_TITULAR_DE]-(e:Empresa) WHERE coalesce(e.tipo_persona, '') <> 'consorcio' | e.ruc] AS rucs
WHERE size(rucs) >= 2 AND size(rucs) <= CASE WHEN x:Direccion THEN $maxGradoDireccion ELSE $maxGradoEspecifico END
UNWIND rucs AS a
UNWIND rucs AS b
WITH x, a, b WHERE a < b
RETURN a, b, CASE WHEN x:Contacto THEN x.tipo WHEN x:Direccion THEN 'direccion' ELSE 'persona' END AS tipo,
       coalesce(x.valor, x.texto_normalizado, x.nombre_normalizado, x.documento) AS valor
`;

export async function cargarCoofertas(session: Session, p: ParametrosCoofertas): Promise<DatosCoofertas> {
  const r = await session.run(QUERY_LICITACIONES, { maxOferentes: neo4j.int(p.maxOferentes), canceladas: ADJUDICACION_CANCELADA });
  const todas = new Map<string, EmpresaCo>();
  for (const x of r.records) for (const e of x.get("empresas") as EmpresaCo[]) todas.set(e.ruc, e);
  const comun = identificadorComun([...todas.values()]);
  const id = (ruc: string) => comun.get(ruc) ?? ruc;
  const empresas = new Map<string, EmpresaCo>();
  for (const e of todas.values()) if (!comun.has(e.ruc)) empresas.set(e.ruc, { ...e, alias: [] });
  for (const [alias, ruc] of comun) empresas.get(ruc)?.alias?.push(alias);
  const licitaciones: LicitacionCo[] = r.records.map((x) => {
    const l = x.toObject() as LicitacionCo & { empresas: unknown };
    return {
      ocid: l.ocid, titulo: l.titulo, institucion: l.institucion, fecha: l.fecha, monto_adjudicado: l.monto_adjudicado,
      oferentes: [...new Set(l.oferentes.map(id))], ganadores: [...new Set(l.ganadores.map(id))],
    };
  });
  const v = await session.run(QUERY_VINCULOS, { maxGradoEspecifico: neo4j.int(5), maxGradoDireccion: neo4j.int(3) });
  const vinculos = v.records.map((x) => x.toObject() as VinculoCo).map((x) => ({ ...x, a: id(x.a), b: id(x.b) })).filter((x) => x.a !== x.b);
  return { licitaciones, empresas, vinculos };
}

/** El grafo de co-ofertas para GDS: empresas unidas por las licitaciones en que ofertaron juntas. */
function proyeccionCoofertas(p: ParametrosCoofertas): ProyeccionPares {
  return {
    prefijo: "coofertas",
    clave: "ruc",
    pares: `
      MATCH (a:Empresa)-[:OFERTO_EN]->(l:Licitacion)<-[:OFERTO_EN]-(b:Empresa)
      WHERE a.ruc < b.ruc AND coalesce(a.tipo_persona, '') <> 'consorcio' AND coalesce(b.tipo_persona, '') <> 'consorcio'
        AND ${NO_CONSULTOR}
        AND COUNT { (e:Empresa)-[:OFERTO_EN]->(l) WHERE coalesce(e.tipo_persona, '') <> 'consorcio' } <= $maxOferentes
      WITH a, b, count(DISTINCT l) AS w WHERE w >= $minCoOfertas`,
    parametros: { maxOferentes: neo4j.int(p.maxOferentes), minCoOfertas: neo4j.int(p.minCoOfertas) },
  };
}

/**
 * Comunidades del grafo de co-ofertas con Louvain (GDS), con el proyector del
 * núcleo (src/core/gds.ts).
 */
export function comunidadesLouvain(session: Session, p: ParametrosCoofertas): Promise<Map<string, number>> {
  return louvain(session, proyeccionCoofertas(p));
}

/** Centralidad de cada empresa en el grafo de co-ofertas (PageRank, intermediación), por RUC. */
export function centralidadCoofertas(session: Session, p: ParametrosCoofertas = PARAMETROS_COOFERTAS): Promise<Map<string, Centralidad>> {
  return centralidades(session, proyeccionCoofertas(p));
}

export type { Centralidad };

/** Percentil a partir del cual la intermediación de una empresa se menciona en los motivos. */
export const INTERMEDIACION_DESTACADA = 0.99;

/** Centralidad resumida para la evidencia. */
export function centralidadEvidencia(c: Centralidad | undefined) {
  if (!c) return null;
  const r = (x: number) => Math.round(x * 1000) / 1000;
  return { grado: c.grado, pagerank: r(c.pagerank), intermediacion: Math.round(c.intermediacion), pct_pagerank: r(c.pct_pagerank), pct_intermediacion: r(c.pct_intermediacion) };
}

/** Agrupa las empresas por comunidad, con los identificadores de una misma empresa unidos. */
export function agruparComunidades(com: Map<string, number>, d?: Pick<DatosCoofertas, "empresas">): string[][] {
  const canon = new Map<string, string>();
  for (const e of d?.empresas.values() ?? []) for (const a of e.alias ?? []) canon.set(a, e.ruc);
  return agrupar(com, canon);
}

/** Id estable de un grupo de empresas: no depende del número de comunidad de Louvain. */
export function idGrupo(rucs: string[]): string {
  return createHash("sha1").update([...rucs].sort().join(",")).digest("hex").slice(0, 12);
}

export interface MetricasGrupo {
  miembros: string[];
  /** Licitaciones en las que ofertaron al menos dos miembros. */
  compartidas: LicitacionCo[];
  /** Ofertas de miembros sobre el total de ofertas de las compartidas (1 = nadie de afuera). */
  cerramiento: number;
  /** Ofertas de los miembros en compartidas sobre todas sus ofertas (1 = solo compiten entre ellos). */
  exclusividad: number;
  /** Compartidas que ganó algún miembro. */
  ganadas_por_miembros: number;
  /** Compartidas con un solo ganador (sin lotes repartidos): la base para medir la rotación. */
  unicas: LicitacionCo[];
  /** Compartidas de un solo ganador que ganó cada miembro. */
  victorias: Record<string, number>;
  /** Compartidas de un solo ganador que ganó algún miembro. */
  unicas_ganadas: number;
  /** Veces que cambia el miembro ganador entre las compartidas de un solo ganador, en orden de fecha. */
  cambios_de_ganador: number;
  /** Instituciones distintas de las compartidas. */
  instituciones: string[];
  /** La institución con más compartidas y su parte (0 a 1). */
  institucion_principal: { nombre: string; parte: number };
  /** Empresas de afuera que más ofertan en las compartidas. */
  externos: { ruc: string; ofertas: number }[];
  /** Vínculos (contacto, dirección, titular) entre miembros. */
  vinculos: VinculoCo[];
}

/** Métricas de un grupo de empresas sobre las licitaciones. Función pura. */
export function metricasGrupo(miembros: string[], d: Pick<DatosCoofertas, "licitaciones" | "vinculos">): MetricasGrupo {
  const m = new Set(miembros);
  const compartidas: LicitacionCo[] = [];
  let ofertasMiembros = 0, ofertasTotal = 0, ofertasMiembrosEnTodas = 0;
  const externos = new Map<string, number>();
  for (const l of d.licitaciones) {
    const propios = l.oferentes.filter((r) => m.has(r)).length;
    ofertasMiembrosEnTodas += propios;
    if (propios < 2) continue;
    compartidas.push(l);
    ofertasMiembros += propios;
    ofertasTotal += l.oferentes.length;
    for (const r of l.oferentes) if (!m.has(r)) externos.set(r, (externos.get(r) ?? 0) + 1);
  }
  compartidas.sort((a, b) => (a.fecha ?? "").localeCompare(b.fecha ?? ""));
  const ganadas = compartidas.filter((l) => l.ganadores.some((r) => m.has(r))).length;
  const unicas = compartidas.filter((l) => l.ganadores.length === 1);
  const victorias: Record<string, number> = Object.fromEntries(miembros.map((r) => [r, 0]));
  let unicasGanadas = 0, cambios = 0;
  let anterior: string | null = null;
  for (const l of unicas) {
    const g = l.ganadores[0];
    if (!m.has(g)) continue;
    unicasGanadas++;
    victorias[g]++;
    if (anterior !== null && g !== anterior) cambios++;
    anterior = g;
  }
  return {
    miembros: [...miembros].sort(),
    compartidas,
    cerramiento: ofertasTotal ? ofertasMiembros / ofertasTotal : 0,
    exclusividad: ofertasMiembrosEnTodas ? ofertasMiembros / ofertasMiembrosEnTodas : 0,
    ganadas_por_miembros: ganadas,
    unicas,
    victorias,
    unicas_ganadas: unicasGanadas,
    cambios_de_ganador: cambios,
    instituciones: [...new Set(compartidas.map((l) => l.institucion ?? "sin institución"))],
    institucion_principal: principal(compartidas),
    externos: [...externos].map(([ruc, ofertas]) => ({ ruc, ofertas })).sort((a, b) => b.ofertas - a.ofertas).slice(0, 10),
    vinculos: d.vinculos.filter((v) => m.has(v.a) && m.has(v.b)),
  };
}

function principal(ls: LicitacionCo[]): { nombre: string; parte: number } {
  const n = new Map<string, number>();
  for (const l of ls) n.set(l.institucion ?? "sin institución", (n.get(l.institucion ?? "sin institución") ?? 0) + 1);
  const [nombre, c] = [...n].sort((a, b) => b[1] - a[1])[0] ?? ["", 0];
  return { nombre, parte: ls.length ? c / ls.length : 0 };
}

/** El grupo se concentra en una institución: al menos 60 % de sus licitaciones compartidas. */
export const CONCENTRACION_MINIMA = 0.6;

export const ETIQUETA_VINCULO: Record<string, string> = { telefono: "teléfono", email: "email", direccion: "dirección", persona: "titular" };

export function textoVinculos(vs: VinculoCo[], nombre: (ruc: string) => string): string {
  return vs.slice(0, 4).map((v) => `${nombre(v.a)} y ${nombre(v.b)} comparten ${ETIQUETA_VINCULO[v.tipo] ?? v.tipo} (${v.valor})`).join("; ");
}

/** Licitación resumida para la evidencia (el visor las dibuja por `ocid`). */
export function licitacionEvidencia(l: LicitacionCo, miembros: Set<string>) {
  return {
    ocid: l.ocid, titulo: l.titulo, institucion: l.institucion, fecha: l.fecha, monto_adjudicado: l.monto_adjudicado,
    oferentes: l.oferentes.length, miembros_ofertaron: l.oferentes.filter((r) => miembros.has(r)),
    ganadores: l.ganadores,
  };
}
