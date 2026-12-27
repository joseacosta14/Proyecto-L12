import { detectorA1 } from "./a1-falsa-competencia.js";
import { detectorA2 } from "./a2-oferente-unico.js";
import { detectorA5 } from "./a5-nodos-puente.js";
import { detectorB1 } from "./b1-plazo-corto.js";
import { detectorB2 } from "./b2-excepciones.js";
import { detectorB3 } from "./b3-fraccionamiento.js";
import { detectorB4 } from "./b4-sobreprecio.js";
import { detectorB5 } from "./b5-enmiendas.js";
import { detectorB6 } from "./b6-fin-de-anio.js";
import { detectorB7 } from "./b7-impugnado.js";
import { detectorC1 } from "./c1-proveedor-nuevo.js";
import { detectorC2 } from "./c2-concentracion.js";
import type { Detector } from "./tipos.js";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const DETECTORES: Detector<any>[] = [
  detectorA1, detectorA2, detectorA5,
  detectorB1, detectorB2, detectorB3, detectorB4, detectorB5, detectorB6, detectorB7,
  detectorC1, detectorC2,
];

export * from "./tipos.js";
export { guardarAlertas } from "./persistencia.js";
