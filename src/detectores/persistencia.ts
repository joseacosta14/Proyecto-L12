/**
 * Guarda las alertas de un detector de la DNCP con la persistencia del núcleo
 * (src/core/persistencia.ts):
 *   (:Alerta {dominio: 'dncp'})-[:SENALA]->(sujeto)
 *   (:Alerta)-[:INVOLUCRA]->(:Empresa)
 *   (:Alerta)-[:AFECTA {nivel}]->(:Licitacion)
 */
import type { Driver } from "neo4j-driver";
import { guardarSenales } from "../core/persistencia.js";
import { DNCP_BASE } from "../dominios/dncp/base.js";
import type { Alerta } from "./tipos.js";

export function guardarAlertas(driver: Driver, detector: string, alertas: Alerta[], generada: string): Promise<void> {
  return guardarSenales(driver, DNCP_BASE, detector, alertas, generada);
}
