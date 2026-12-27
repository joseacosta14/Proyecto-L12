import { detectorA1 } from "./a1-falsa-competencia.js";
import { detectorA2 } from "./a2-oferente-unico.js";
import { detectorA5 } from "./a5-nodos-puente.js";
import type { Detector } from "./tipos.js";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const DETECTORES: Detector<any>[] = [detectorA1, detectorA2, detectorA5];

export * from "./tipos.js";
export { guardarAlertas } from "./persistencia.js";
