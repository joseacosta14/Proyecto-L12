/**
 * Dominios registrados sobre el núcleo. Para agregar uno: definir su modelo,
 * su ingesta, sus detectores y sus pesos, armar un `Dominio` y sumarlo aquí
 * (ver docs/ARQUITECTURA.md).
 */
import { validarDominios, type Dominio } from "../core/dominio.js";
import { DOMINIO_AML } from "./aml/index.js";
import { DOMINIO_DNCP } from "./dncp/index.js";
import { DOMINIO_SOCIETARIO } from "./societario/index.js";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const DOMINIOS: Dominio<any>[] = [DOMINIO_DNCP, DOMINIO_AML, DOMINIO_SOCIETARIO];

const errores = validarDominios(DOMINIOS);
if (errores.length) throw new Error(`Dominios mal definidos:\n${errores.join("\n")}`);

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function dominio(id: string): Dominio<any> {
  const d = DOMINIOS.find((x) => x.id === id);
  if (!d) throw new Error(`No hay un dominio ${id}. Disponibles: ${DOMINIOS.map((x) => x.id).join(", ")}`);
  return d;
}
