import type { Driver } from "neo4j-driver";
import { licitacionesAfectadas, type Alerta } from "./tipos.js";

/**
 * Guarda las alertas de un detector como nodos (:Alerta) en el grafo:
 *   (:Alerta)-[:SENALA]->(sujeto)      el nodo sobre el que recae
 *   (:Alerta)-[:INVOLUCRA]->(:Empresa) las empresas de la evidencia
 *   (:Alerta)-[:AFECTA]->(:Licitacion) las licitaciones a las que se refiere (puntaje)
 *
 * Cada corrida reemplaza las alertas anteriores del mismo detector, en una
 * sola transacción: no quedan alertas viejas de datos que ya no las activan.
 * La evidencia se guarda como JSON en texto, porque Neo4j no admite mapas
 * anidados como propiedad.
 */
export async function guardarAlertas(
  driver: Driver, detector: string, alertas: Alerta[], generada: string,
): Promise<void> {
  const filas = alertas.map((a) => ({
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
    afecta: licitacionesAfectadas(a),
  }));

  const session = driver.session();
  try {
    await session.executeWrite(async (tx) => {
      await tx.run("MATCH (a:Alerta {detector: $detector}) DETACH DELETE a", { detector });
      for (let i = 0; i < filas.length; i += 500) {
        await tx.run(
          `UNWIND $filas AS f
           CREATE (a:Alerta {
             id: f.id, detector: $detector, titulo: f.titulo, nivel: f.nivel, motivos: f.motivos,
             sujeto_tipo: f.sujeto_tipo, sujeto_clave: f.sujeto_clave,
             evidencia: f.evidencia, fuentes: f.fuentes, generada: datetime($generada)
           })
           WITH a, f
           CALL (a, f) {
             MATCH (s) WHERE elementId(s) = f.sujeto_element_id
             CREATE (a)-[:SENALA]->(s)
           }
           CALL (a, f) {
             UNWIND f.involucra AS ruc
             MATCH (e:Empresa {ruc: ruc})
             CREATE (a)-[:INVOLUCRA]->(e)
           }
           CALL (a, f) {
             UNWIND f.afecta AS x
             MATCH (l:Licitacion {ocid: x.ocid})
             CREATE (a)-[:AFECTA {nivel: x.nivel}]->(l)
           }`,
          { filas: filas.slice(i, i + 500), detector, generada },
        );
      }
    });
  } finally {
    await session.close();
  }
}
