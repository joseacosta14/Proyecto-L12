/**
 * Comunidades (Louvain) y centralidad (PageRank, intermediación) con Neo4j GDS
 * sobre un grafo de pares ponderados que
 * define cada dominio (empresas que ofertan juntas, cuentas que se transfieren
 * entre sí…). El grafo se proyecta en memoria con un nombre único y se borra
 * al terminar. Con concurrencia 1 el resultado es reproducible.
 */
import type { Session } from "neo4j-driver";

export interface ProyeccionPares {
  /**
   * Cypher que termina en filas con `a` y `b` (nodos) y `w` (peso numérico).
   * Puede usar los `parametros`. Cada par se toma como arista no dirigida.
   */
  pares: string;
  parametros?: Record<string, unknown>;
  /** Propiedad que identifica a los nodos en el resultado. */
  clave: string;
  /** Prefijo del nombre del grafo en memoria. */
  prefijo: string;
}

/** Proyecta el grafo de pares en memoria, corre `fn` con su nombre y lo borra al terminar. */
async function conProyeccion<T>(session: Session, p: ProyeccionPares, fn: (nombre: string) => Promise<T>): Promise<T> {
  if (!/^[a-z_]+$/.test(p.prefijo)) throw new Error(`Prefijo inválido: ${p.prefijo}`);
  const nombre = `${p.prefijo}_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
  try {
    await session.run(`
      ${p.pares}
      WITH gds.graph.project($nombre, a, b, {relationshipProperties: {w: toFloat(w)}}, {undirectedRelationshipTypes: ['*']}) AS g
      RETURN g.nodeCount AS nodos`,
    { ...p.parametros, nombre });
    return await fn(nombre);
  } finally {
    await session.run("CALL gds.graph.drop($nombre, false) YIELD graphName RETURN graphName", { nombre });
  }
}

/** Comunidad de cada nodo, por su `clave`. */
export function comunidadesLouvain(session: Session, p: ProyeccionPares): Promise<Map<string, number>> {
  return conProyeccion(session, p, async (nombre) => {
    const r = await session.run(`
      CALL gds.louvain.stream($nombre, {relationshipWeightProperty: 'w', concurrency: 1})
      YIELD nodeId, communityId
      RETURN gds.util.asNode(nodeId)[$clave] AS clave, communityId`, { nombre, clave: p.clave });
    return new Map(r.records.map((x) => [String(x.get("clave")), Number(x.get("communityId"))]));
  });
}

export interface Centralidad {
  /** Vecinos distintos en el grafo de pares. */
  grado: number;
  /** PageRank ponderado por `w`. */
  pagerank: number;
  /**
   * Intermediación (betweenness) sin pesos: en cuántos caminos más cortos entre
   * otros dos nodos está el nodo. Alta = conecta grupos que de otro modo no se cruzan.
   */
  intermediacion: number;
  /** Percentiles (0 a 1) de pagerank e intermediación entre todos los nodos del grafo. */
  pct_pagerank: number;
  pct_intermediacion: number;
}

/** Percentil de cada valor: la parte de los valores que son menores o iguales. Función pura. */
export function percentiles(valores: Map<string, number>): Map<string, number> {
  const orden = [...valores.values()].sort((a, b) => a - b);
  const n = orden.length;
  const hasta = (x: number) => { // cantidad de valores <= x (búsqueda binaria)
    let lo = 0, hi = n;
    while (lo < hi) { const m = (lo + hi) >> 1; if (orden[m] <= x) lo = m + 1; else hi = m; }
    return lo;
  };
  return new Map([...valores].map(([k, v]) => [k, n ? hasta(v) / n : 0]));
}

/** PageRank, intermediación y grado de cada nodo, por su `clave`. Con concurrencia 1, reproducible. */
export function centralidades(session: Session, p: ProyeccionPares): Promise<Map<string, Centralidad>> {
  return conProyeccion(session, p, async (nombre) => {
    const pr = await session.run(`
      CALL gds.pageRank.stream($nombre, {relationshipWeightProperty: 'w', concurrency: 1})
      YIELD nodeId, score
      RETURN gds.util.asNode(nodeId)[$clave] AS clave, score`, { nombre, clave: p.clave });
    const bt = await session.run(`
      CALL gds.betweenness.stream($nombre, {concurrency: 1})
      YIELD nodeId, score
      RETURN gds.util.asNode(nodeId)[$clave] AS clave, score`, { nombre, clave: p.clave });
    const gr = await session.run(`
      CALL gds.degree.stream($nombre, {concurrency: 1})
      YIELD nodeId, score
      RETURN gds.util.asNode(nodeId)[$clave] AS clave, score`, { nombre, clave: p.clave });
    const aMapa = (r: typeof pr) => new Map(r.records.map((x) => [String(x.get("clave")), Number(x.get("score"))]));
    const pagerank = aMapa(pr), inter = aMapa(bt), grado = aMapa(gr);
    const pPr = percentiles(pagerank), pBt = percentiles(inter);
    return new Map([...pagerank].map(([k, v]) => [k, {
      grado: grado.get(k) ?? 0, pagerank: v, intermediacion: inter.get(k) ?? 0,
      pct_pagerank: pPr.get(k) ?? 0, pct_intermediacion: pBt.get(k) ?? 0,
    }]));
  });
}

/** Agrupa las claves por comunidad (cada grupo ordenado). `canon` une claves de una misma entidad. */
export function agruparComunidades(com: Map<string, number>, canon: Map<string, string> = new Map()): string[][] {
  const g = new Map<number, Set<string>>();
  for (const [k, c] of com) {
    let s = g.get(c);
    if (!s) g.set(c, (s = new Set()));
    s.add(canon.get(k) ?? k);
  }
  return [...g.values()].map((m) => [...m].sort());
}
