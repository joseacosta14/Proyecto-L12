/**
 * Alertas del dominio DNCP sobre el núcleo (src/core/senales.ts). Una alerta
 * es una señal de riesgo, no una acusación.
 */
import { mayorNivelPorClave, unidadesAfectadas, type Detector as DetectorCore, type Nivel, type Senal } from "../core/senales.js";

export { PESO_NIVEL, ordenarAlertas, type Nivel } from "../core/senales.js";

export interface Alerta extends Senal {
  /**
   * ocid de todas las licitaciones a las que se refiere la señal (la evidencia
   * puede traer solo una muestra). Es lo que suma en el puntaje de riesgo de
   * cada licitación. Si falta y el sujeto es una licitación, se usa esa.
   */
  licitaciones?: string[];
  /**
   * Nivel de la señal en cada licitación, cuando no es el mismo para todas
   * (D1: misma entidad u otra; C3: ganó u ofertó). En el puntaje cuenta el
   * menor entre este y el de la alerta.
   */
  nivel_licitacion?: Record<string, Nivel>;
}

export type Detector<P = Record<string, unknown>> = DetectorCore<P, Alerta>;

/** Licitaciones que afecta una alerta, con el nivel de la señal en cada una. */
export function licitacionesAfectadas(a: Alerta): { ocid: string; nivel: Nivel }[] {
  return unidadesAfectadas({ ...a, afecta: a.licitaciones, nivel_afecta: a.nivel_licitacion }, "Licitacion")
    .map((x) => ({ ocid: x.clave, nivel: x.nivel }));
}

/** Mayor nivel de cada licitación en una lista de coincidencias. */
export function nivelPorLicitacion(cs: { ocid: string; nivel: Nivel }[]): Record<string, Nivel> {
  return mayorNivelPorClave(cs.map((c) => ({ clave: c.ocid, nivel: c.nivel })));
}
