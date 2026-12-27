/**
 * Guarda las señales de un detector como nodos (:Alerta {dominio}) en el grafo:
 *   (:Alerta)-[:SENALA]->(sujeto)          el nodo sobre el que recae
 *   (:Alerta)-[:INVOLUCRA]->(involucrado)  las entidades de la evidencia (empresas, clientes…)
 *   (:Alerta)-[:AFECTA {nivel}]->(unidad)  las unidades que reciben puntaje
 *
 * Cada corrida reemplaza las señales anteriores del mismo detector, en una
 * sola transacción: no quedan señales viejas de datos que ya no las activan.
 * La evidencia se guarda como JSON en texto, porque Neo4j no admite mapas
 * anidados como propiedad.
 */
import type { Driver } from "neo4j-driver";
import { afectadasDe, ident, type DominioBase } from "./dominio.js";
import type { Senal } from "./senales.js";

export async function guardarSenales<S extends Senal>(
  driver: Driver, dominio: DominioBase<S>, detector: string, senales: S[], generada: string,
): Promise<void> {
  const inv = dominio.involucrado, uni = dominio.unidad;
  const filas = senales.map((a) => ({
    id: a.id,
    titulo: a.titulo,
    nivel: a.nivel,
    motivos: a.motivos,
    sujeto_tipo: a.sujeto.tipo,
    sujeto_clave: a.sujeto.clave,
    sujeto_element_id: a.sujeto.elementId,
    involucra: a.involucra,
    evidencia: JSON.stringify(a.evidencia),
    fuentes: a.fuentes,
    afecta: afectadasDe(dominio, a),
  }));

  const session = driver.session();
  try {
    await session.executeWrite(async (tx) => {
      await tx.run("MATCH (a:Alerta {detector: $detector}) DETACH DELETE a", { detector });
      for (let i = 0; i < filas.length; i += 500) {
        await tx.run(
          `UNWIND $filas AS f
           CREATE (a:Alerta {
             id: f.id, dominio: $dominio, detector: $detector, titulo: f.titulo, nivel: f.nivel, motivos: f.motivos,
             sujeto_tipo: f.sujeto_tipo, sujeto_clave: f.sujeto_clave,
             evidencia: f.evidencia, fuentes: f.fuentes, generada: datetime($generada)
           })
           WITH a, f
           CALL (a, f) {
             MATCH (s) WHERE elementId(s) = f.sujeto_element_id
             CREATE (a)-[:SENALA]->(s)
           }
           CALL (a, f) {
             UNWIND f.involucra AS k
             MATCH (e:${ident(inv.etiqueta)} {${ident(inv.clave)}: k})
             CREATE (a)-[:INVOLUCRA]->(e)
           }
           CALL (a, f) {
             UNWIND f.afecta AS x
             MATCH (u:${ident(uni.etiqueta)} {${ident(uni.clave)}: x.clave})
             CREATE (a)-[:AFECTA {nivel: x.nivel}]->(u)
           }`,
          { filas: filas.slice(i, i + 500), detector, dominio: dominio.id, generada },
        );
      }
    });
  } finally {
    await session.close();
  }
}
