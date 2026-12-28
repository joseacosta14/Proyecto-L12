/**
 * Quién dio el precio referencial: los oferentes de un llamado que aparecen como fuente en sus
 * documentos de estimación de costos (dictamen de la UOC, nota de precios referenciales y los
 * presupuestos adjuntos), leídos con OCR o con su capa de texto. Lo usa el detector B12.
 *
 * Se buscan solo los oferentes del llamado, no todas las empresas del grafo: así el cruce por nombre
 * puede ser exacto y sin ambigüedad. Una empresa cuenta como fuente si el texto trae
 * - su RUC (el número sin el DV, con o sin puntos), o
 * - su razón social (o nombre de fantasía, o el nombre del registro de la SET) sin la forma
 *   jurídica, comparada sin espacios ni signos: "BLUEOCEAN" y "Blue Ocean Company S.A." cruzan.
 * Además, el dictamen puede citar contratos anteriores ("Contrato anterior ID 406.952"): el ganador
 * de ese llamado que oferta en este también puso el precio, a través de su contrato.
 */
import { normalizeName } from "../normalize.js";

/** Palabras que hablan de estimar el precio, en el encabezado del documento. */
const ESTIMA = /precios?\s+(unitarios?\s+)?referencial|precios?\s+de\s+referencia|estimaci[oó]n\s+(global\s+)?de\s+(los\s+)?(costos?|precios?)|antecedentes?\s+de\s+(la\s+)?estimaci/i;
/** Documentos posteriores a la apertura, que nombran a los oferentes como oferentes. */
const DESPUES = /informe\s+de\s+(evaluaci|re-?evaluaci)|comit[eé]\s+de\s+evaluaci|evaluaci[oó]n\s+de\s+(las\s+)?ofertas|acta\s+de\s+apertura|apertura\s+de\s+(sobres|ofertas)|cuadro\s+comparativo\s+de\s+ofertas|dictamen\s+de\s+adjudicaci|sugerencia\s+de\s+adjudicaci|resoluci[oó]n\s+de\s+adjudicaci|recomienda\s+adjudicar|protesta|notificaci[oó]n\s+de\s+adjudicaci/i;

/** Largo del encabezado en que se buscan las palabras de estimación. */
const ENCABEZADO = 2500;
/**
 * Largo del título en que se buscan las de evaluación: más abajo, la nota de precios referenciales
 * suele explicar qué se hará "durante la evaluación de las ofertas" (Conatel, 419105).
 */
const TITULO = 700;

/**
 * ¿Es un documento de estimación de costos? El encabezado debe hablar de estimar el precio, y el
 * título no debe ser el de un informe de evaluación, un acta de apertura ni un dictamen de adjudicación.
 */
export function esEstimacion(texto: string): boolean {
  return ESTIMA.test(texto.slice(0, ENCABEZADO)) && !DESPUES.test(texto.slice(0, TITULO));
}

/**
 * ¿Está el documento en el paquete de "Antecedentes de la estimación de costos"? Lo dice la carpeta
 * (`ant`, `z_antecedentes_de_precios_…`) o el zip original que `descargar-antecedentes` deja al lado
 * (antecedentes.zip). Ahí todo es fuente del precio: presupuestos que no dicen "referencial" y
 * contratos anteriores cuyo contratista puso el precio (Iruña, 407034: el contrato 04/21 de A.R.).
 */
export function enAntecedentes(ruta: string, hermanos: string[]): boolean {
  const carpetas = ruta.split(/[\\/]/).slice(0, -1);
  return carpetas.some((c) => c === "ant" || /antecedente/i.test(c)) || hermanos.some((h) => /^antecedentes\.(zip|rar|7z)$/i.test(h));
}

/** Documento de estimación: por su encabezado, o por estar en el paquete de antecedentes sin ser una evaluación. */
export function esDocumentoDeEstimacion(texto: string, ruta: string, hermanos: string[]): boolean {
  return esEstimacion(texto) || (enAntecedentes(ruta, hermanos) && !DESPUES.test(texto.slice(0, TITULO)));
}

const FORMA_JURIDICA = new Set([
  "S", "A", "SA", "SRL", "SAECA", "SACI", "EIRL", "EAS", "SOCIEDAD", "ANONIMA", "RESPONSABILIDAD", "LIMITADA", "DE", "EMISORA", "CAPITAL", "ABIERTO",
]);

/** Palabras genéricas del final del nombre que los documentos suelen omitir: "BLUEOCEAN" por "Blue Ocean Company". */
const COLA_GENERICA = new Set(["COMPANY", "CORPORATION", "CORP", "GROUP", "GRUPO", "DEL", "PARAGUAY", "PY", "INTERNACIONAL", "INTERNATIONAL", "Y", "CIA"]);

function palabrasDelNombre(razon: string | null | undefined): string[] {
  const palabras = normalizeName(razon).split(" ").filter(Boolean);
  while (palabras.length && (FORMA_JURIDICA.has(palabras[palabras.length - 1]) || palabras[palabras.length - 1].length === 1)) palabras.pop();
  return palabras;
}

/**
 * Nombre comparable de una empresa: normalizado, sin la forma jurídica al final, sin espacios.
 * "Blue Ocean Company S.A." → "BLUEOCEANCOMPANY"; "TSV DEL PARAGUAY S.R.L." → "TSVDELPARAGUAY".
 * Null si queda muy corto para buscarlo sin falsos positivos (menos de 6 letras).
 */
export function nombreComparable(razon: string | null | undefined): string | null {
  const s = palabrasDelNombre(razon).join("");
  return s.length >= 6 ? s : null;
}

/**
 * Los nombres de una sola palabra pueden ser palabras comunes ("Vigilancia S.A." en un llamado de
 * seguridad y vigilancia): esos se buscan como palabra seguida de la forma jurídica ("VIGILANCIA S A",
 * "ESCORPION SRL"). Devuelve la palabra, o null si el nombre tiene más de una.
 */
export function nombreDeUnaPalabra(razon: string | null | undefined): string | null {
  const p = palabrasDelNombre(razon);
  return p.length === 1 ? p[0] : null;
}

const SIGUE_FORMA = /^\s(S\sA\b|SA\b|S\sR\sL\b|SRL\b|SOCIEDAD\b|SAECA\b|EAS\b|E\sA\sS\b)/;

/**
 * Formas cortas del nombre, sin las palabras genéricas del final: "BLUEOCEAN" (se busca sin
 * espacios, como el nombre completo) y siglas de 3 a 5 letras como "TSV", que se buscan como
 * palabra entera. Vacío si el nombre no tiene cola genérica.
 */
export function nombresCortos(razon: string | null | undefined): { pegado?: string; palabra?: string }[] {
  const palabras = palabrasDelNombre(razon);
  let n = palabras.length;
  while (n > 1 && COLA_GENERICA.has(palabras[n - 1])) n--;
  if (n === palabras.length) return [];
  const s = palabras.slice(0, n).join("");
  if (s.length >= 6) return [{ pegado: s }];
  if (s.length >= 3 && n === 1) return [{ palabra: s }];
  return [];
}

function conFormaJuridica(espaciado: string, palabra: string): boolean {
  for (let i = espaciado.indexOf(palabra); i >= 0; i = espaciado.indexOf(palabra, i + 1)) {
    const antes = i === 0 ? " " : espaciado[i - 1];
    if (antes === " " && SIGUE_FORMA.test(espaciado.slice(i + palabra.length, i + palabra.length + 12))) return true;
  }
  return false;
}

/** Texto comparable: normalizado y sin espacios, para buscar nombres con `nombreComparable`. */
export function textoComparable(texto: string): string {
  return normalizeName(texto).replace(/ /g, "");
}

/** Números de RUC (sin el DV) que aparecen en el texto, con o sin puntos de miles: 80.079.379-0, 80079379-0. */
export function numerosRuc(texto: string): Set<string> {
  const out = new Set<string>();
  for (const m of texto.matchAll(/(?<![\d.])(\d{1,3}(?:\.\d{3}){1,2}|\d{5,9})\s*[-–]\s*\d(?!\d)/g)) out.add(m[1].replace(/\./g, "").replace(/^0+/, ""));
  return out;
}

/** Llamados citados como antecedente: "ID 406.952", "ID N° 367107", "Contrato anterior: ID 406952". */
export function llamadosCitados(texto: string): string[] {
  const out = new Set<string>();
  for (const m of texto.matchAll(/\bID\b\s*(?:N[^\s\d]{0,3}\s*)?[:.]?\s*(\d{3}\.\d{3}|\d{6})\b/gi)) out.add(m[1].replace(/\./g, ""));
  return [...out];
}

export interface Oferente {
  ruc: string;
  /** Razón social, nombre de fantasía y nombres del registro de la SET. */
  nombres: (string | null)[];
}

export interface Cita {
  ruc: string;
  /** "ruc", "nombre", o "contrato" (ganó un llamado que el documento cita como antecedente). */
  via: "ruc" | "nombre" | "contrato";
  /** El nombre o el ID con que aparece. */
  como: string;
}

/**
 * Oferentes del llamado que el texto de estimación nombra, por RUC o por nombre. `ganadoresCitados`
 * da, para cada llamado citado, los RUC que lo ganaron: si alguno es oferente, cuenta como fuente
 * por contrato (salvo que ya se lo nombre directamente). El llamado propio no cuenta.
 */
export function oferentesCitados(texto: string, oferentes: Oferente[], ganadoresCitados: Map<string, string[]> = new Map(), idPropio: string | null = null): Cita[] {
  const comparable = textoComparable(texto);
  const espaciado = normalizeName(texto);
  const palabras = new Set(espaciado.split(" "));
  const rucs = numerosRuc(texto);
  const out = new Map<string, Cita>();
  for (const o of oferentes) {
    const numero = /^(\d+)-\d$/.exec(o.ruc)?.[1];
    if (numero && numero.length >= 6 && rucs.has(numero)) { out.set(o.ruc, { ruc: o.ruc, via: "ruc", como: o.ruc }); continue; }
    for (const n of o.nombres) {
      const unaPalabra = nombreDeUnaPalabra(n);
      if (unaPalabra) {
        if (conFormaJuridica(espaciado, unaPalabra)) { out.set(o.ruc, { ruc: o.ruc, via: "nombre", como: n! }); break; }
        continue;
      }
      const c = nombreComparable(n);
      const cortos = nombresCortos(n);
      if ((c && comparable.includes(c)) || cortos.some((k) => (k.pegado && comparable.includes(k.pegado)) || (k.palabra && palabras.has(k.palabra)))) {
        out.set(o.ruc, { ruc: o.ruc, via: "nombre", como: n! });
        break;
      }
    }
  }
  for (const id of llamadosCitados(texto)) {
    if (id === idPropio) continue;
    for (const ruc of ganadoresCitados.get(id) ?? []) {
      if (!out.has(ruc) && oferentes.some((o) => o.ruc === ruc)) out.set(ruc, { ruc, via: "contrato", como: `ID ${id}` });
    }
  }
  return [...out.values()];
}
