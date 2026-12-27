/**
 * Comunidades con Louvain de Neo4j GDS sobre un grafo de pares ponderados que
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

/** Comunidad de cada nodo, por su `clave`. */
export async function comunidadesLouvain(session: Session, p: ProyeccionPares): Promise<Map<string, number>> {
  if (!/^[a-z_]+$/.test(p.prefijo)) throw new Error(`Prefijo inválido: ${p.prefijo}`);
  const nombre = `${p.prefijo}_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
  try {
    await session.run(`
      ${p.pares}
      WITH gds.graph.project($nombre, a, b, {relationshipProperties: {w: toFloat(w)}}, {undirectedRelationshipTypes: ['*']}) AS g
      RETURN g.nodeCount AS nodos`,
    { ...p.parametros, nombre });
    const r = await session.run(`
      CALL gds.louvain.stream($nombre, {relationshipWeightProperty: 'w', concurrency: 1})
      YIELD nodeId, communityId
      RETURN gds.util.asNode(nodeId)[$clave] AS clave, communityId`, { nombre, clave: p.clave });
    return new Map(r.records.map((x) => [String(x.get("clave")), Number(x.get("communityId"))]));
  } finally {
    await session.run("CALL gds.graph.drop($nombre, false) YIELD graphName RETURN graphName", { nombre });
  }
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
