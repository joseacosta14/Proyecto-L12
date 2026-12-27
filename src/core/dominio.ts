/**
 * Un dominio le dice al núcleo qué se audita: qué nodos reciben puntaje
 * (licitaciones, clientes…), qué entidades se vinculan a las señales
 * (empresas, clientes…), qué detectores corren y con qué pesos.
 *
 * El núcleo (persistencia de señales, puntaje, cálculo, comunidades con GDS)
 * solo conoce esta interfaz. Varios dominios conviven en la misma base: las
 * señales llevan `dominio` y los ids de los detectores no se repiten.
 */
import type { ConfigPuntaje, PesoDetector } from "./puntaje.js";
import { FACTOR_NIVEL_COMUN } from "./puntaje.js";
import { unidadesAfectadas, type Detector, type Nivel, type Senal } from "./senales.js";

/** Lo que el núcleo necesita para guardar señales y puntuar (sin los detectores). */
export type DominioBase<S extends Senal = Senal> = Pick<Dominio<S>, "id" | "unidad" | "involucrado" | "afectadas">;
export type DominioPuntaje = Pick<Dominio, "id" | "unidad" | "involucrado" | "pesos" | "factorNivel" | "alcancePleno" | "textoContexto">;

/** Una etiqueta del grafo y la propiedad que identifica a sus nodos. */
export interface EtiquetaClave { etiqueta: string; clave: string }

export interface Dominio<S extends Senal = Senal> {
  /** Identificador corto, en minúsculas: se guarda en cada (:Alerta). */
  id: string;
  nombre: string;
  descripcion: string;
  /** Lo que recibe puntaje. */
  unidad: EtiquetaClave & {
    nombre: string;
    plural: string;
    /** Propiedades de la unidad que se muestran en el ranking (la primera es el título). */
    mostrar: string[];
  };
  /** Las entidades que la señal vincula con [:INVOLUCRA]. */
  involucrado: EtiquetaClave;
  /** Nombre de cada familia de señales. */
  familias: Record<string, string>;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  detectores: Detector<any, S>[];
  pesos: Record<string, PesoDetector>;
  factorNivel?: Record<Nivel, number>;
  alcancePleno?: number;
  textoContexto?: (detector: string) => string;
  /** Constraints e índices propios (idempotentes). */
  esquema: string[];
  /** Unidades que afecta una señal. Por omisión, `afecta` o el sujeto si es una unidad. */
  afectadas?: (s: S) => { clave: string; nivel: Nivel }[];
}

export const ES_IDENTIFICADOR = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** Etiqueta o propiedad para interpolar en Cypher (no se pueden pasar como parámetro). */
export function ident(s: string): string {
  if (!ES_IDENTIFICADOR.test(s)) throw new Error(`Identificador inválido para Cypher: ${s}`);
  return `\`${s}\``;
}

export function configPuntaje(d: Pick<Dominio, "pesos" | "factorNivel" | "alcancePleno" | "unidad" | "textoContexto">, pesos = d.pesos): ConfigPuntaje {
  return {
    pesos,
    factorNivel: d.factorNivel ?? FACTOR_NIVEL_COMUN,
    alcancePleno: d.alcancePleno ?? 5,
    plural: d.unidad.plural,
    textoContexto: d.textoContexto,
  };
}

export function afectadasDe<S extends Senal>(d: Pick<Dominio<S>, "unidad" | "afectadas">, s: S): { clave: string; nivel: Nivel }[] {
  return d.afectadas ? d.afectadas(s) : unidadesAfectadas(s, d.unidad.etiqueta);
}

/**
 * Errores de configuración de uno o varios dominios: identificadores, pesos
 * sin detector, detectores sin peso, familias desconocidas e ids repetidos
 * entre dominios (las señales de la base se reemplazan por detector). Función pura.
 */
export function validarDominios(ds: Pick<Dominio, "id" | "unidad" | "involucrado" | "familias" | "detectores" | "pesos">[]): string[] {
  const errores: string[] = [];
  const vistos = new Map<string, string>();
  const ids = new Set<string>();
  for (const d of ds) {
    if (!/^[a-z][a-z0-9_]*$/.test(d.id)) errores.push(`Dominio con id inválido: ${d.id}`);
    if (ids.has(d.id)) errores.push(`Dominio repetido: ${d.id}`);
    ids.add(d.id);
    for (const x of [d.unidad.etiqueta, d.unidad.clave, d.involucrado.etiqueta, d.involucrado.clave]) {
      if (!ES_IDENTIFICADOR.test(x)) errores.push(`${d.id}: identificador inválido ${x}`);
    }
    for (const det of d.detectores) {
      const otro = vistos.get(det.id);
      if (otro) errores.push(`El detector ${det.id} está en ${otro} y en ${d.id}`);
      vistos.set(det.id, d.id);
      if (!d.pesos[det.id]) errores.push(`${d.id}: ${det.id} no tiene peso`);
    }
    for (const [id, w] of Object.entries(d.pesos)) {
      if (!d.detectores.some((x) => x.id === id)) errores.push(`${d.id}: hay peso para ${id}, que no es un detector del dominio`);
      if (!d.familias[w.familia]) errores.push(`${d.id}: ${id} es de la familia ${w.familia}, que no está definida`);
    }
  }
  return errores;
}
