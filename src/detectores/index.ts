import { detectorA1 } from "./a1-falsa-competencia.js";
import { detectorA2 } from "./a2-oferente-unico.js";
import { detectorA3 } from "./a3-rotacion.js";
import { detectorA4 } from "./a4-cobertura.js";
import { detectorA5 } from "./a5-nodos-puente.js";
import { detectorA6 } from "./a6-comunidades-cerradas.js";
import { detectorA7 } from "./a7-oferente-unico-grande.js";
import { detectorB1 } from "./b1-plazo-corto.js";
import { detectorB2 } from "./b2-excepciones.js";
import { detectorB3 } from "./b3-fraccionamiento.js";
import { detectorB4 } from "./b4-sobreprecio.js";
import { detectorB5 } from "./b5-enmiendas.js";
import { detectorB6 } from "./b6-fin-de-anio.js";
import { detectorB7 } from "./b7-impugnado.js";
import { detectorB8 } from "./b8-precio-unitario.js";
import { detectorB9 } from "./b9-pagado-sobre-contrato.js";
import { detectorB10 } from "./b10-referencia-dirigida.js";
import { detectorB11 } from "./b11-ampliacion-sin-ejecucion.js";
import { detectorB12 } from "./b12-precio-de-los-oferentes.js";
import { detectorC1 } from "./c1-proveedor-nuevo.js";
import { detectorC2 } from "./c2-concentracion.js";
import { detectorC3 } from "./c3-proveedor-sancionado.js";
import { detectorC4 } from "./c4-fuera-de-rubro.js";
import { detectorC5 } from "./c5-excepcion-sin-historial.js";
import { detectorD1 } from "./d1-funcionario-proveedor.js";
import { detectorD2 } from "./d2-pep-vinculado.js";
import { detectorD4 } from "./d4-cambio-de-poder.js";
import { detectorD5 } from "./d5-declaracion-intereses.js";
import { detectorD6 } from "./d6-contacto-convocante.js";
import type { Detector } from "./tipos.js";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const DETECTORES: Detector<any>[] = [
  detectorA1, detectorA2, detectorA3, detectorA4, detectorA5, detectorA6, detectorA7,
  detectorB1, detectorB2, detectorB3, detectorB4, detectorB5, detectorB6, detectorB7, detectorB8, detectorB9, detectorB10, detectorB11, detectorB12,
  detectorC1, detectorC2, detectorC3, detectorC4, detectorC5,
  detectorD1, detectorD2, detectorD4, detectorD5, detectorD6,
];

export * from "./tipos.js";
export { guardarAlertas } from "./persistencia.js";
