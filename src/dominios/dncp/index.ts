/**
 * Dominio DNCP: auditoría de contrataciones públicas. Su código vive donde
 * estaba antes del núcleo (src/detectores, src/riesgo, src/etl); aquí solo
 * se arma la definición que usa el núcleo.
 */
import type { Dominio } from "../../core/dominio.js";
import { CONSTRAINTS, INDEXES } from "../../db/schema.js";
import { DETECTORES } from "../../detectores/index.js";
import type { Alerta } from "../../detectores/tipos.js";
import { PESOS } from "../../riesgo/puntaje.js";
import { DNCP_BASE } from "./base.js";

export const DOMINIO_DNCP: Dominio<Alerta> = {
  ...DNCP_BASE,
  detectores: DETECTORES,
  pesos: PESOS,
  esquema: [...CONSTRAINTS, ...INDEXES],
};
