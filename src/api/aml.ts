/**
 * Consultas del visor para el dominio AML. Las transferencias y los depósitos
 * se dibujan resumidos: una arista por par y sentido, con la cantidad y el
 * monto total (una cuenta de empresa puede tener cientos de movimientos con
 * la misma contraparte).
 */
import neo4j, { type Driver } from "neo4j-driver";
import { armarSubgrafo, type NodoNeo4j, type RelacionNeo4j, type Subgrafo } from "./grafo.js";

/** Movimientos agregados entre dos nodos. */
export interface Flujo { a: string; b: string; tipo: string; n: number; total: number | null }

/** Aristas virtuales "TRANSFIERE" / "DEPOSITA_EFECTIVO" con `movimientos` y `monto_gs`. Función pura. */
export function aristasDeFlujos(fs: Flujo[]): RelacionNeo4j[] {
  return fs.map((f) => ({
    elementId: `${f.tipo === "TRANSFIERE" ? "tr" : "ef"}:${f.a}:${f.b}`, type: f.tipo, startNodeElementId: f.a, endNodeElementId: f.b,
    properties: { movimientos: f.n, monto_gs: f.total },
  }));
}

/**
 * Cuentas y clientes que cita la evidencia de una alerta AML: la cuenta del
 * sujeto (L1, L3), las de los ciclos (L2) y la red (L7), las contrapartes de
 * una cuenta de paso (L3), los depositantes (L1) y los pagadores (L6). Función pura.
 */
export function idsDeEvidenciaAml(ev: Record<string, unknown>, max = 40): { cuentas: string[]; clientes: string[] } {
  const cuentas = new Set<string>(), clientes = new Set<string>();
  const str = (x: unknown) => (typeof x === "string" ? x : null);
  const add = (s: Set<string>, x: unknown) => { const v = str(x); if (v && s.size < max) s.add(v); };
  add(cuentas, ev.cuenta);
  for (const c of (ev.cuentas as unknown[] | undefined) ?? []) add(cuentas, c);
  for (const c of (ev.ciclos as { cuentas?: unknown[] }[] | undefined) ?? []) for (const x of c.cuentas ?? []) add(cuentas, x);
  for (const m of [...((ev.entradas as { contraparte?: unknown }[] | undefined) ?? []), ...((ev.salidas as { contraparte?: unknown }[] | undefined) ?? [])]) {
    // La contraparte es una cuenta (transferencia) o el cliente que deposita (efectivo): se busca en los dos.
    add(cuentas, m.contraparte);
    add(clientes, m.contraparte);
  }
  for (const d of (ev.ventana as { depositante?: unknown }[] | undefined) ?? []) add(clientes, d.depositante);
  for (const p of (ev.pagos as { cliente?: unknown }[] | undefined) ?? []) add(clientes, p.cliente);
  return { cuentas: [...cuentas], clientes: [...clientes] };
}

interface FilaAml { nodos: NodoNeo4j[]; relaciones: RelacionNeo4j[]; flujos: Flujo[] }

/**
 * Subgrafo de una alerta AML: el sujeto, los clientes involucrados y los de la
 * evidencia, sus cuentas, los movimientos entre esas cuentas, el efectivo que
 * depositan, los contactos y direcciones que comparten y sus vínculos con la DNCP.
 */
export async function subgrafoAlertaAml(
  driver: Driver, id: string, evidencia: Record<string, unknown>, maxNodos = 150,
): Promise<Subgrafo> {
  const { cuentas, clientes } = idsDeEvidenciaAml(evidencia);
  const s = driver.session({ defaultAccessMode: neo4j.session.READ });
  try {
    const r = await s.run(`
      MATCH (a:Alerta {id: $id})
      OPTIONAL MATCH (a)-[:SENALA]->(s)
      WITH a, s,
           COLLECT { MATCH (a)-[:INVOLUCRA]->(c:Cliente) RETURN c } +
           COLLECT { MATCH (c:Cliente) WHERE c.id IN $clientes RETURN c } AS cs0
      WITH s, apoc.coll.toSet(cs0) AS cs
      CALL (s, cs) {
        OPTIONAL MATCH (x:Cuenta) WHERE x.id IN $cuentas OR x = s
        WITH s, cs, collect(x) AS evid
        CALL (cs) { UNWIND cs AS c MATCH (c)-[:TITULAR_DE]->(x:Cuenta) RETURN collect(x) AS propias }
        RETURN apoc.coll.toSet(evid + propias) AS xs
      }
      // Titulares de las cuentas de la evidencia (los orígenes de una cuenta de paso, los intermediarios de un ciclo).
      CALL (xs, cs) {
        RETURN apoc.coll.toSet(cs + COLLECT { MATCH (t:Cliente)-[:TITULAR_DE]->(x) WHERE x IN xs RETURN t }) AS todos,
               COLLECT { MATCH (:Cliente)-[r:TITULAR_DE]->(x) WHERE x IN xs RETURN r } AS rtit
      }
      CALL (xs) {
        UNWIND xs AS x
        MATCH (x)-[t:TRANSFIERE]->(y:Cuenta) WHERE y IN xs
        WITH x, y, count(t) AS n, sum(t.monto_gs) AS total
        RETURN collect({a: elementId(x), b: elementId(y), tipo: 'TRANSFIERE', n: n, total: total}) AS ftr
      }
      CALL (xs, todos) {
        UNWIND todos AS c
        MATCH (c)-[t:DEPOSITA_EFECTIVO]->(y:Cuenta) WHERE y IN xs
        WITH c, y, count(t) AS n, sum(t.monto_gs) AS total
        RETURN collect({a: elementId(c), b: elementId(y), tipo: 'DEPOSITA_EFECTIVO', n: n, total: total}) AS fef
      }
      // Contactos y direcciones que comparten al menos dos de los clientes, y vínculos con la DNCP.
      CALL (todos, s) {
        UNWIND todos AS c
        MATCH (c)-[r:TIENE_CONTACTO|RESIDE_EN|ES_EMPRESA|ES_PERSONA]->(k)
        WHERE k = s OR k:Empresa OR k:Persona OR COUNT { (k)<-[:TIENE_CONTACTO|RESIDE_EN]-(c2:Cliente) WHERE c2 IN todos } >= 2
        RETURN collect(DISTINCT k) AS ks, collect(r) AS rk
      }
      RETURN ([s] + todos + xs + ks)[0..$max] AS nodos, rtit + rk AS relaciones, ftr + fef AS flujos`,
    { id, cuentas, clientes, max: neo4j.int(maxNodos) });
    const f = r.records[0]?.toObject() as FilaAml | undefined;
    if (!f) return { nodos: [], aristas: [] };
    return armarSubgrafo(f.nodos.filter(Boolean), [...f.relaciones, ...aristasDeFlujos(f.flujos)]);
  } finally {
    await s.close();
  }
}

/** Conteos del dominio AML para la barra del visor. */
export async function estadisticasAml(driver: Driver) {
  const s = driver.session({ defaultAccessMode: neo4j.session.READ });
  try {
    const r = await s.run(`
      CALL () {
        MATCH ()-[t:TRANSFIERE]->() RETURN toString(date(min(t.fecha))) AS desde, toString(date(max(t.fecha))) AS hasta
      }
      RETURN COUNT { (:Cliente) } AS clientes, COUNT { (:Cuenta) } AS cuentas,
             COUNT { ()-[:TRANSFIERE]->() } AS transferencias, COUNT { ()-[:DEPOSITA_EFECTIVO]->() } AS depositos,
             COUNT { (:Cliente)-[:ES_EMPRESA|ES_PERSONA]->() } AS vinculos_dncp,
             [f IN COLLECT { MATCH (c:Cliente) RETURN DISTINCT c.fuente } WHERE f IS NOT NULL] AS fuentes, desde, hasta`);
    return r.records[0].toObject();
  } finally {
    await s.close();
  }
}
