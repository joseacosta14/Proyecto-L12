/**
 * Calcula el puntaje de riesgo de todas las unidades de un dominio a partir de
 * (:Alerta {dominio})-[:AFECTA]->(unidad) y lo guarda en cada unidad:
 *
 *   riesgo_puntaje      número (0 si ninguna señal suma)
 *   riesgo_familias     familias de detectores que suman
 *   riesgo_detectores   detectores que suman, de mayor a menor aporte
 *   riesgo_desglose     JSON con cada señal y su cuenta (ver puntaje.ts)
 *   riesgo_caso         caso de la señal que más suma (para agrupar repeticiones)
 *   riesgo_calculado    fecha del cálculo
 *
 * Solo las unidades con alguna señal tienen estas propiedades; cada cálculo
 * borra las del anterior, en una sola transacción.
 */
import neo4j, { type Driver } from "neo4j-driver";
import { configPuntaje, ident, type Dominio, type DominioBase, type DominioPuntaje } from "./dominio.js";
import { percentil, puntuarTodas, type Aporte, type PesoDetector, type PuntajeUnidad, type SenalPuntuable } from "./puntaje.js";

/** Señales agrupadas por la unidad que afectan. */
export async function leerSenalesPorUnidad(driver: Driver, d: Omit<DominioBase, "afectadas">): Promise<Map<string, SenalPuntuable[]>> {
  const s = driver.session({ defaultAccessMode: "READ" });
  try {
    const r = await s.run(`
      MATCH (a:Alerta {dominio: $dominio})
      WITH a, COUNT { (a)-[:AFECTA]->() } AS n
      MATCH (a)-[r:AFECTA]->(u:${ident(d.unidad.etiqueta)})
      RETURN u.${ident(d.unidad.clave)} AS clave,
             collect({id: a.id, detector: a.detector, nivel: coalesce(r.nivel, a.nivel), titulo: a.titulo, n_afectadas: n,
                      caso: CASE WHEN a.sujeto_tipo = $unidad AND EXISTS { (a)-[:INVOLUCRA]->() }
                                 THEN a.detector + ':' + apoc.text.join(apoc.coll.sort([(a)-[:INVOLUCRA]->(e) | toString(e.${ident(d.involucrado.clave)})]), '+')
                                 ELSE a.id END}) AS senales`,
    { dominio: d.id, unidad: d.unidad.etiqueta });
    return new Map(r.records.map((x) => [x.get("clave") as string, x.get("senales") as SenalPuntuable[]]));
  } finally {
    await s.close();
  }
}

export async function guardarPuntajes(driver: Driver, d: Pick<Dominio, "unidad">, puntajes: Map<string, PuntajeUnidad>, calculado: string): Promise<void> {
  const U = ident(d.unidad.etiqueta), K = ident(d.unidad.clave);
  const filas = [...puntajes].map(([clave, p]) => ({
    clave, puntaje: p.puntaje, familias: p.familias, detectores: p.detectores, desglose: JSON.stringify(p.desglose),
    caso: p.caso_principal,
  }));
  const s = driver.session();
  try {
    await s.executeWrite(async (tx) => {
      await tx.run(`
        MATCH (u:${U}) WHERE u.riesgo_calculado IS NOT NULL
        REMOVE u.riesgo_puntaje, u.riesgo_familias, u.riesgo_detectores, u.riesgo_desglose, u.riesgo_calculado, u.riesgo_caso`);
      for (let i = 0; i < filas.length; i += 2000) {
        await tx.run(`
          UNWIND $filas AS f
          MATCH (u:${U} {${K}: f.clave})
          SET u.riesgo_puntaje = f.puntaje, u.riesgo_familias = f.familias, u.riesgo_detectores = f.detectores,
              u.riesgo_desglose = f.desglose, u.riesgo_caso = f.caso, u.riesgo_calculado = datetime($calculado)`,
        { filas: filas.slice(i, i + 2000), calculado });
      }
    });
  } finally {
    await s.close();
  }
}

export interface Resumen {
  calculado: string;
  con_alertas: number;
  con_puntaje: number;
  /** Cuántas unidades tienen señales de 1, 2, 3… familias. */
  por_familias: Record<string, number>;
  percentiles: Record<string, number>;
}

export function resumir(puntajes: Map<string, PuntajeUnidad>, calculado: string): Resumen {
  const valores = [...puntajes.values()].map((p) => p.puntaje).filter((x) => x > 0).sort((a, b) => a - b);
  const por_familias: Record<string, number> = {};
  for (const p of puntajes.values()) if (p.familias.length) por_familias[p.familias.length] = (por_familias[p.familias.length] ?? 0) + 1;
  return {
    calculado,
    con_alertas: puntajes.size,
    con_puntaje: valores.length,
    por_familias,
    percentiles: Object.fromEntries([0.5, 0.9, 0.99, 1].map((p) => [`p${p * 100}`, percentil(valores, p)])),
  };
}

/** Lee las señales, calcula y guarda el puntaje de cada unidad del dominio. */
export async function calcularPuntajes(driver: Driver, d: DominioPuntaje, pesos: Record<string, PesoDetector> = d.pesos): Promise<{ resumen: Resumen; puntajes: Map<string, PuntajeUnidad> }> {
  const calculado = new Date().toISOString();
  const puntajes = puntuarTodas(await leerSenalesPorUnidad(driver, d), configPuntaje(d, pesos));
  await guardarPuntajes(driver, d, puntajes, calculado);
  return { resumen: resumir(puntajes, calculado), puntajes };
}

export interface FilaRankingUnidad {
  clave: string;
  puntaje: number;
  familias: string[];
  detectores: string[];
  datos: Record<string, unknown>;
}

export interface FiltrosUnidades { limite?: number; desde?: number; detector?: string; familias?: number }

/** Unidades de un dominio ordenadas por puntaje, con las propiedades de `unidad.mostrar`. */
export async function rankingUnidades(driver: Driver, d: Pick<Dominio, "unidad">, { limite = 50, desde = 0, detector, familias }: FiltrosUnidades = {}): Promise<{ total: number; desde: number; unidades: FilaRankingUnidad[] }> {
  const U = ident(d.unidad.etiqueta), K = ident(d.unidad.clave);
  const where = `WHERE u.riesgo_puntaje > 0 AND ($detector IS NULL OR $detector IN u.riesgo_detectores)
                   AND ($familias IS NULL OR size(u.riesgo_familias) >= $familias)`;
  const p = { detector: detector ?? null, familias: familias ? neo4j.int(familias) : null };
  const s = driver.session({ defaultAccessMode: "READ" });
  try {
    const t = await s.run(`MATCH (u:${U}) ${where} RETURN count(u) AS n`, p);
    const r = await s.run(`
      MATCH (u:${U}) ${where}
      RETURN u.${K} AS clave, u.riesgo_puntaje AS puntaje, u.riesgo_familias AS familias, u.riesgo_detectores AS detectores,
             {${d.unidad.mostrar.map((x) => `${ident(x)}: u.${ident(x)}`).join(", ")}} AS datos
      ORDER BY puntaje DESC, clave SKIP $desde LIMIT $limite`,
    { ...p, desde: neo4j.int(desde), limite: neo4j.int(limite) });
    return { total: Number(t.records[0].get("n")), desde, unidades: r.records.map((x) => x.toObject() as FilaRankingUnidad) };
  } finally {
    await s.close();
  }
}

export interface DetalleUnidad {
  clave: string;
  elementId: string;
  props: Record<string, unknown>;
  puntaje: number;
  familias: string[];
  detectores: string[];
  desglose: Aporte[];
  /** Puesto en el ranking (1 = el mayor puntaje), o null si no tiene puntaje. */
  posicion: number | null;
  total_con_puntaje: number;
  calculado: string | null;
}

/** Una unidad con su puntaje, su desglose y su puesto. Null si no existe. */
export async function detalleUnidad(driver: Driver, d: Pick<Dominio, "unidad">, clave: string): Promise<DetalleUnidad | null> {
  const U = ident(d.unidad.etiqueta), K = ident(d.unidad.clave);
  const s = driver.session({ defaultAccessMode: "READ" });
  try {
    const r = await s.run(`
      MATCH (u:${U} {${K}: $clave})
      RETURN u.${K} AS clave, elementId(u) AS elementId, properties(u) AS props,
             coalesce(u.riesgo_puntaje, 0) AS puntaje, coalesce(u.riesgo_familias, []) AS familias,
             coalesce(u.riesgo_detectores, []) AS detectores, u.riesgo_desglose AS desglose, toString(u.riesgo_calculado) AS calculado,
             CASE WHEN u.riesgo_puntaje > 0
                  THEN COUNT { MATCH (o:${U}) WHERE o.riesgo_puntaje > u.riesgo_puntaje OR (o.riesgo_puntaje = u.riesgo_puntaje AND o.${K} < u.${K}) } + 1
             END AS posicion,
             COUNT { MATCH (o:${U}) WHERE o.riesgo_puntaje > 0 } AS total_con_puntaje`, { clave });
    const x = r.records[0];
    if (!x) return null;
    const props = { ...(x.get("props") as Record<string, unknown>) };
    delete props.riesgo_desglose;
    return {
      clave: x.get("clave"), elementId: x.get("elementId"), props,
      puntaje: x.get("puntaje"), familias: x.get("familias"), detectores: x.get("detectores"),
      desglose: x.get("desglose") ? (JSON.parse(x.get("desglose")) as Aporte[]) : [],
      posicion: x.get("posicion") === null ? null : Number(x.get("posicion")),
      total_con_puntaje: Number(x.get("total_con_puntaje")), calculado: x.get("calculado"),
    };
  } finally {
    await s.close();
  }
}
