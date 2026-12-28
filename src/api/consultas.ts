/**
 * Consultas de solo lectura que usa la API. Todas reciben parámetros (nunca
 * texto concatenado en el Cypher) y tienen un límite de filas.
 */
import neo4j, { type Driver } from "neo4j-driver";
import {
  armarSubgrafo, nodoVisor, ocidsDeEvidencia,
  type NodoNeo4j, type RelacionNeo4j, type Subgrafo,
} from "./grafo.js";
import { aristasDeFlujos, estadisticasAml, subgrafoAlertaAml, type Flujo } from "./aml.js";

/** Aristas que la API arma sin que existan en el grafo: "ganó" resume Empresa→Adjudicacion←Licitacion. */
interface Gano { e: string; l: string; monto: number | null }

function aristasGano(filas: Gano[]): RelacionNeo4j[] {
  const porPar = new Map<string, { e: string; l: string; monto: number | null; lotes: number }>();
  for (const g of filas) {
    const k = `${g.e}|${g.l}`;
    const x = porPar.get(k) ?? { e: g.e, l: g.l, monto: null, lotes: 0 };
    x.lotes++;
    if (g.monto !== null) x.monto = (x.monto ?? 0) + g.monto;
    porPar.set(k, x);
  }
  return [...porPar.values()].map((x) => ({
    elementId: `gano:${x.e}:${x.l}`, type: "GANO", startNodeElementId: x.e, endNodeElementId: x.l,
    properties: { monto: x.monto, lotes: x.lotes },
  }));
}

/** "presupuestó" resume Empresa←USA_PRESUPUESTO←DictamenCosto←TIENE_DICTAMEN←Licitacion (B10). */
interface Presupuesto { e: string; l: string; nombre: string | null; filas_igual: number | null; validas: number | null }

function aristasPresupuesto(filas: Presupuesto[]): RelacionNeo4j[] {
  const unicas = new Map(filas.map((x) => [`${x.e}|${x.l}`, x]));
  return [...unicas.values()].map((x) => ({
    elementId: `presupuesto:${x.e}:${x.l}`, type: "PRESUPUESTO", startNodeElementId: x.e, endNodeElementId: x.l,
    properties: { nombre: x.nombre, filas_igual_al_referencial: x.filas_igual, filas_comprobadas: x.validas },
  }));
}

export async function leer<T = Record<string, unknown>>(driver: Driver, q: string, p: Record<string, unknown> = {}): Promise<T[]> {
  const s = driver.session({ defaultAccessMode: neo4j.session.READ });
  try {
    const r = await s.run(q, p);
    return r.records.map((x) => x.toObject() as T);
  } finally {
    await s.close();
  }
}

// --- Estadísticas ---------------------------------------------------------------

export async function estadisticas(driver: Driver, dominio = "dncp") {
  const [nodos] = dominio === "aml" ? [await estadisticasAml(driver)] : await leer(driver, `
    CALL () {
      MATCH (l:Licitacion) WHERE l.fecha_publicacion IS NOT NULL
      RETURN toString(date(min(l.fecha_publicacion))) AS desde, toString(date(max(l.fecha_publicacion))) AS hasta
    }
    RETURN COUNT { (:Licitacion) } AS licitaciones, COUNT { (:Empresa) } AS empresas,
           COUNT { (:Institucion) } AS instituciones, COUNT { (:Persona) } AS personas,
           COUNT { ()-[:OFERTO_EN]->() } AS ofertas, desde, hasta`);
  const alertas = await leer(driver, `
    MATCH (a:Alerta {dominio: $dominio})
    RETURN a.detector AS detector, a.nivel AS nivel, count(*) AS n, toString(max(a.generada)) AS generada
    ORDER BY detector, nivel`, { dominio });
  return { nodos, alertas };
}

// --- Alertas --------------------------------------------------------------------

export interface FiltrosAlertas {
  dominio: string;
  detector?: string;
  nivel?: string;
  /** Texto libre: busca en el título o en el RUC de las empresas involucradas. */
  q?: string;
  limite: number;
  desde: number;
}

export async function listarAlertas(driver: Driver, f: FiltrosAlertas) {
  const where = `
    WHERE a.dominio = $dominio
      AND ($detector IS NULL OR a.detector = $detector)
      AND ($nivel IS NULL OR a.nivel = $nivel)
      AND ($q IS NULL OR toLower(a.titulo) CONTAINS toLower($q)
           OR EXISTS { (a)-[:INVOLUCRA]->(e) WHERE e.ruc = $q OR e.id = $q })`;
  const p = { dominio: f.dominio, detector: f.detector ?? null, nivel: f.nivel ?? null, q: f.q ?? null };
  const [{ total }] = await leer<{ total: number }>(driver, `MATCH (a:Alerta) ${where} RETURN count(a) AS total`, p);
  const filas = await leer(driver, `
    MATCH (a:Alerta) ${where}
    RETURN a.id AS id, a.detector AS detector, a.nivel AS nivel, a.titulo AS titulo,
           a.sujeto_tipo AS sujeto_tipo, a.sujeto_clave AS sujeto_clave,
           COUNT { (a)-[:INVOLUCRA]->() } AS n_empresas
    ORDER BY CASE a.nivel WHEN 'alta' THEN 0 WHEN 'media' THEN 1 ELSE 2 END, a.detector, a.id
    SKIP $desde LIMIT $limite`,
  { ...p, desde: neo4j.int(f.desde), limite: neo4j.int(f.limite) });
  return { total, desde: f.desde, limite: f.limite, alertas: filas };
}

interface FilaAlerta {
  alerta: NodoNeo4j;
  sujeto: NodoNeo4j | null;
  empresas: { ruc: string; razon_social: string | null; elementId: string }[];
  involucrados: { etiqueta: string; clave: string; nombre: string | null; elementId: string }[];
}

export async function obtenerAlerta(driver: Driver, id: string) {
  const [f] = await leer<FilaAlerta>(driver, `
    MATCH (a:Alerta {id: $id})
    OPTIONAL MATCH (a)-[:SENALA]->(s)
    RETURN a AS alerta, s AS sujeto,
           COLLECT { MATCH (a)-[:INVOLUCRA]->(e:Empresa)
                     RETURN {ruc: e.ruc, razon_social: e.razon_social, elementId: elementId(e)} } AS empresas,
           COLLECT { MATCH (a)-[:INVOLUCRA]->(e)
                     RETURN {etiqueta: labels(e)[0], clave: coalesce(e.ruc, e.id), nombre: coalesce(e.razon_social, e.nombre), elementId: elementId(e)} } AS involucrados`,
  { id });
  if (!f) return null;
  const p = f.alerta.properties;
  return {
    id: p.id, dominio: p.dominio ?? "dncp", detector: p.detector, nivel: p.nivel, titulo: p.titulo, motivos: p.motivos,
    fuentes: p.fuentes, generada: String(p.generada),
    sujeto: f.sujeto ? nodoVisor(f.sujeto) : null,
    empresas: f.empresas,
    involucrados: f.involucrados,
    evidencia: JSON.parse(String(p.evidencia ?? "{}")) as Record<string, unknown>,
  };
}

interface FilaSubgrafo { nodos: NodoNeo4j[]; relaciones: RelacionNeo4j[]; gano: Gano[] }

/**
 * Subgrafo de una alerta: el sujeto, las empresas involucradas, lo que comparten
 * entre sí, las licitaciones de la evidencia con sus oferentes, ganadores e instituciones.
 */
export async function subgrafoAlerta(driver: Driver, id: string, maxNodos = 200): Promise<(Subgrafo & { sujeto: string | null }) | null> {
  const alerta = await obtenerAlerta(driver, id);
  if (!alerta) return null;
  if (alerta.dominio === "aml") return { ...(await subgrafoAlertaAml(driver, id, alerta.evidencia)), sujeto: alerta.sujeto?.id ?? null };
  const ocids = ocidsDeEvidencia(alerta.evidencia);
  const [f] = await leer<FilaSubgrafo & { presup: Presupuesto[] }>(driver, `
    MATCH (a:Alerta {id: $id})
    OPTIONAL MATCH (a)-[:SENALA]->(s)
    WITH a, s, COLLECT { MATCH (a)-[:INVOLUCRA]->(e:Empresa) RETURN e } AS emps
    WITH s, emps, COLLECT { MATCH (l:Licitacion) WHERE l.ocid IN $ocids RETURN l } AS lics
    CALL (lics) {
      UNWIND lics AS l
      MATCH (i:Institucion)-[r:CONVOCA]->(l)
      RETURN collect(DISTINCT i) AS insts, collect(DISTINCT r) AS rconv
    }
    // Con varias licitaciones (A2, A5, B3…) se dibujan solo las empresas involucradas: una licitación
    // grande puede tener más de 100 oferentes. Con una sola (A1, B1…) se muestran todos, hasta $maxOferentes.
    CALL (lics, emps) {
      UNWIND lics AS l
      MATCH (o:Empresa)-[r:OFERTO_EN]->(l)
      WHERE o IN emps OR (size(lics) = 1 AND COUNT { (:Empresa)-[:OFERTO_EN]->(l) } <= $maxOferentes)
      RETURN collect(DISTINCT o) AS oferentes, collect(DISTINCT r) AS rof
    }
    CALL (emps, s) {
      UNWIND emps AS e
      MATCH (e)-[r:COMPARTE_CONTACTO|UBICADA_EN|ES_TITULAR_DE|CORREO_REGISTRO]-(x)
      WHERE x = s OR COUNT { (x)--(e2:Empresa) WHERE e2 IN emps } >= 2
      RETURN collect(DISTINCT x) AS xs, collect(DISTINCT r) AS rx
    }
    // D1: la persona titular, las entidades de su nómina y a cuál pertenece cada institución.
    // C3 (y cualquier alerta sobre una empresa): sus sanciones.
    CALL (s, insts) {
      OPTIONAL MATCH (s)<-[rt:ES_TITULAR_DE]-(p:Persona)-[rw:TRABAJA_EN]->(ep:EntidadPublica)
      WHERE $detector = 'D1'
      OPTIONAL MATCH (i:Institucion)-[rp:PERTENECE_A]->(ep) WHERE i IN insts
      OPTIONAL MATCH (s)-[rs:SANCIONADA]->(sa:Sancion)
      RETURN collect(DISTINCT p) + collect(DISTINCT ep) + collect(DISTINCT sa) AS extra,
             collect(DISTINCT rt) + collect(DISTINCT rw) + collect(DISTINCT rp) + collect(DISTINCT rs) AS rextra
    }
    // D2, D4 y D5: la persona, sus declaraciones juradas y lo que declara sobre las empresas, cargos y comités.
    CALL (emps, lics) {
      OPTIONAL MATCH (p:Persona {documento: $documento})-[rp:PRESENTO]->(dj:DeclaracionJurada)
      WHERE $documento IS NOT NULL
      OPTIONAL MATCH (dj)-[rv:DECLARA_VINCULO]->(e:Empresa) WHERE e IN emps
      OPTIONAL MATCH (dj)-[rc:DECLARA_CARGO]->(ic:Institucion)
      OPTIONAL MATCH (dj)-[rm:DECLARA_COMITE]->(lc:Licitacion) WHERE lc IN lics
      OPTIONAL MATCH (p)-[rt:ES_TITULAR_DE]->(et:Empresa) WHERE et IN emps
      RETURN collect(DISTINCT p) + collect(DISTINCT dj) + collect(DISTINCT ic) AS decl,
             collect(DISTINCT rp) + collect(DISTINCT rv) + collect(DISTINCT rc) + collect(DISTINCT rm) + collect(DISTINCT rt) AS rdecl
    }
    CALL (lics) {
      UNWIND lics AS l
      MATCH (l)-[:TIENE_ADJUDICACION]->(:Adjudicacion)<-[r:ADJUDICADA_EN]-(g:Empresa)
      RETURN collect({e: elementId(g), l: elementId(l), monto: r.monto}) AS gano, collect(DISTINCT g) AS ganadores
    }
    // B10: quién dio cada presupuesto del dictamen de estimación de costos.
    CALL (lics) {
      UNWIND lics AS l
      MATCH (l)-[:TIENE_DICTAMEN]->(d:DictamenCosto)-[u:USA_PRESUPUESTO]->(p:Empresa)
      RETURN collect({e: elementId(p), l: elementId(l), nombre: u.nombre, filas_igual: u.filas_igual, validas: d.validas}) AS presup,
             collect(DISTINCT p) AS presupuestistas
    }
    // Los ganadores van al final: si hay que recortar, se pierden antes que el sujeto o la evidencia.
    RETURN ([s] + emps + extra + decl + lics + insts + oferentes + xs + presupuestistas + ganadores)[0..$max] AS nodos,
           rconv + rof + rx + rextra + rdecl AS relaciones, gano, presup`,
  { id, ocids, detector: alerta.detector, documento: ["D2", "D4", "D5"].includes(String(alerta.detector)) ? (alerta.evidencia.documento ?? null) : null, max: neo4j.int(maxNodos), maxOferentes: neo4j.int(30) });
  const g = armarSubgrafo(f.nodos.filter(Boolean), [...f.relaciones, ...aristasGano(f.gano), ...aristasPresupuesto(f.presup)]);
  return { ...g, sujeto: alerta.sujeto?.id ?? null };
}

// --- Nodos ----------------------------------------------------------------------

/** Vecinos de un nodo, para expandir el grafo en el visor. Las adjudicaciones se resumen como "GANO". */
export async function vecindario(driver: Driver, elementId: string, limite = 60) {
  const [f] = await leer<FilaSubgrafo & { grado: number; flujos: Flujo[]; presup: Presupuesto[] }>(driver, `
    MATCH (n) WHERE elementId(n) = $id
    CALL (n) {
      MATCH (n)-[r]-(m) WHERE NOT m:Adjudicacion AND NOT m:Alerta AND NOT m:DictamenCosto AND NOT r:TRANSFIERE AND NOT r:DEPOSITA_EFECTIVO
      RETURN collect(m)[0..$limite] AS ms, collect(r)[0..$limite] AS rs, count(m) AS grado
    }
    CALL (n) {
      MATCH (n)-[:ADJUDICADA_EN|TIENE_ADJUDICACION]-(:Adjudicacion)-[r:ADJUDICADA_EN|TIENE_ADJUDICACION]-(m)
      WHERE m <> n AND (m:Empresa OR m:Licitacion)
      WITH n, m, r LIMIT $limite
      RETURN collect(m) AS mg,
             collect(CASE WHEN n:Empresa THEN {e: elementId(n), l: elementId(m), monto: r.monto}
                          ELSE {e: elementId(m), l: elementId(n), monto: r.monto} END) AS gano
    }
    // AML: los movimientos con cada contraparte se resumen en una arista por sentido, de mayor a menor monto.
    CALL (n) {
      MATCH (n)-[r:TRANSFIERE|DEPOSITA_EFECTIVO]-(m)
      WITH m, type(r) AS tipo, startNode(r) = n AS sale, count(r) AS k, sum(r.monto_gs) AS total
      ORDER BY total DESC
      WITH collect({m: m, tipo: tipo, sale: sale, k: k, total: total}) AS xs
      RETURN [x IN xs[0..$limite] | x.m] AS mf,
             [x IN xs[0..$limite] | {a: CASE WHEN x.sale THEN $id ELSE elementId(x.m) END, b: CASE WHEN x.sale THEN elementId(x.m) ELSE $id END,
                                     tipo: x.tipo, n: x.k, total: x.total}] AS flujos,
             size(apoc.coll.toSet([x IN xs | x.m])) AS grado_flujos
    }
    // B10: el dictamen se resume en una arista "presupuestó" entre la empresa y la licitación.
    CALL (n) {
      MATCH (n)-[:TIENE_DICTAMEN|USA_PRESUPUESTO]-(d:DictamenCosto)-[:TIENE_DICTAMEN|USA_PRESUPUESTO]-(m)
      WHERE m <> n AND ((n:Licitacion AND m:Empresa) OR (n:Empresa AND m:Licitacion))
      WITH n, m, d, COLLECT { MATCH (d)-[u:USA_PRESUPUESTO]->(x) WHERE x = n OR x = m RETURN u }[0] AS u LIMIT $limite
      RETURN collect(m) AS mp,
             collect({e: CASE WHEN n:Empresa THEN elementId(n) ELSE elementId(m) END, l: CASE WHEN n:Empresa THEN elementId(m) ELSE elementId(n) END,
                      nombre: u.nombre, filas_igual: u.filas_igual, validas: d.validas}) AS presup
    }
    RETURN [n] + ms + mg + mf + mp AS nodos, rs AS relaciones, gano, flujos, presup, grado + grado_flujos AS grado`,
  { id: elementId, limite: neo4j.int(limite) });
  if (!f) return null;
  return { ...armarSubgrafo(f.nodos, [...f.relaciones, ...aristasGano(f.gano), ...aristasPresupuesto(f.presup), ...aristasDeFlujos(f.flujos)]), grado: f.grado, limite };
}

/** Un nodo con sus propiedades y las alertas que recaen sobre él o lo involucran. */
export async function obtenerNodo(driver: Driver, elementId: string) {
  const [f] = await leer<{ n: NodoNeo4j; alertas: Record<string, unknown>[] }>(driver, `
    MATCH (n) WHERE elementId(n) = $id
    RETURN n, COLLECT {
      MATCH (a:Alerta)-[:SENALA|INVOLUCRA]->(n)
      RETURN DISTINCT {id: a.id, detector: a.detector, nivel: a.nivel, titulo: a.titulo}
    } AS alertas`, { id: elementId });
  return f ? { ...nodoVisor(f.n), alertas: f.alertas } : null;
}

// --- Búsqueda -------------------------------------------------------------------

/** Escapa los caracteres especiales de Lucene para que el texto se busque tal cual. */
export function escaparLucene(s: string): string {
  return s.replace(/[+\-&|!(){}[\]^"~*?:\\/]/g, "\\$&");
}

export async function buscar(driver: Driver, q: string, limite = 20) {
  const texto = q.trim();
  const terminos = texto.split(/\s+/).filter(Boolean).map((t) => `${escaparLucene(t)}*`).join(" AND ");
  return leer(driver, `
    CALL () {
      MATCH (n) WHERE (n:Empresa AND n.ruc = $q) OR (n:Licitacion AND (n.ocid = $q OR n.id_llamado = $q))
                    OR (n:Cliente AND n.id = $q) OR (n:Cuenta AND n.id = $q)
      RETURN n, 100.0 AS score
      UNION
      CALL db.index.fulltext.queryNodes('busqueda_nombres', $terminos) YIELD node, score
      RETURN node AS n, score
      UNION
      CALL db.index.fulltext.queryNodes('busqueda_clientes', $terminos) YIELD node, score
      RETURN node AS n, score
    }
    WITH n, max(score) AS score ORDER BY score DESC LIMIT $limite
    RETURN elementId(n) AS id, labels(n) AS labels,
           coalesce(n.razon_social, n.nombre, n.nombre_normalizado, n.titulo) AS nombre,
           CASE WHEN n:Cliente OR n:Cuenta THEN n.id ELSE coalesce(n.ruc, n.id_dncp, n.ocid, n.documento) END AS clave,
           COUNT { (:Alerta)-[:SENALA|INVOLUCRA]->(n) } AS alertas`,
  { q: texto, terminos: terminos || "\"\"", limite: neo4j.int(limite) });
}
