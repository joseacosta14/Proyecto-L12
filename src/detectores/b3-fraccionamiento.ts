/**
 * B3 · Fraccionamiento.
 *
 * Una institución compra lo mismo en varios llamados chicos, en poco tiempo,
 * cuando la suma superaba el tope de la modalidad usada. Partir una compra
 * permite usar un procedimiento con menos competencia y control.
 *
 * "Lo mismo" = misma institución, misma categoría, misma modalidad y títulos
 * parecidos. La consulta trae los llamados adjudicados de las modalidades con
 * tope; la agrupación se hace en `gruposFraccionamiento`, que es pura.
 */
import type { Session } from "neo4j-driver";
import { normalizeText } from "../etl/normalize.js";
import type { Alerta, Detector, Nivel } from "./tipos.js";
import { ADJUDICACION_CANCELADA, fmtGs, pct, TOPE_JORNALES, topeModalidad } from "./umbrales.js";

export interface ParametrosB3 {
  /** Días máximos entre dos llamados para considerarlos parte de la misma compra. */
  ventanaDias: number;
  /** Parecido mínimo de títulos (Jaccard de palabras significativas). */
  similitudTitulos: number;
  /**
   * También se parecen dos títulos que empiezan por las mismas palabras significativas (el objeto de la
   * compra), aunque después nombren lugares distintos: "Reparación y mantenimiento de aulas en la
   * escuela N° 6867 San Wenceslao" y "… en la escuela 15378 Luis María Argaña" (Capiatá, 2017).
   * Cuántas palabras iniciales deben coincidir; 0 lo apaga.
   */
  prefijoObjeto: number;
  /** Llamados mínimos en el grupo. */
  minimoLlamados: number;
  /** Un llamado está "justo bajo el tope" si su monto es al menos esta fracción del tope. */
  fraccionCercaTope: number;
}

export const PARAMETROS_B3: ParametrosB3 = { ventanaDias: 60, similitudTitulos: 0.6, prefijoObjeto: 3, minimoLlamados: 3, fraccionCercaTope: 0.8 };

export interface LlamadoB3 {
  ocid: string;
  id_llamado: string | null;
  titulo: string | null;
  fecha_publicacion: string;
  monto_estimado: number;
  /** RUC de quienes ganaron el llamado. */
  ganadores?: string[];
}

export interface FilaB3 {
  elementId: string; // institución
  institucion_id: string;
  institucion: string | null;
  categoria: string | null;
  modalidad: string;
  llamados: LlamadoB3[];
  fuente: string | null;
}

const QUERY = `
MATCH (i:Institucion)-[:CONVOCA]->(l:Licitacion)
WHERE l.modalidad IN $modalidades AND l.moneda = 'PYG' AND l.monto_estimado > 0
  AND l.fecha_publicacion IS NOT NULL AND l.estado = 'Adjudicada'
WITH i, l.categoria AS categoria, l.modalidad AS modalidad,
     collect(l {.ocid, .id_llamado, .titulo, .monto_estimado, fecha_publicacion: toString(l.fecha_publicacion),
       ganadores: COLLECT { MATCH (l)-[:TIENE_ADJUDICACION]->(a:Adjudicacion)<-[:ADJUDICADA_EN]-(e:Empresa)
                            WHERE NOT coalesce(a.estado, '') IN $canceladas RETURN DISTINCT e.ruc }}) AS llamados
WHERE size(llamados) >= $minimo
RETURN elementId(i) AS elementId, i.id_dncp AS institucion_id, i.nombre AS institucion,
       categoria, modalidad, llamados, i.fuente AS fuente
`;

/** Palabras que no distinguen el objeto de una compra. */
const VACIAS = new Set(
  ("de del la las el los y e o u en para por con sin a al un una su sus segun " +
    "adquisicion adquisiciones compra provision servicio servicios contratacion llamado lote lotes item items " +
    "nro no n numero segundo tercer tercero primer primero llamado cd mcn co lpn sbe ad referendum " +
    "municipalidad municipal institucion ministerio uso destinado destinados destinadas ano ejercicio fiscal").split(" "),
);

export function palabrasClave(titulo: string | null): Set<string> {
  return new Set(
    normalizeText(titulo).replace(/[^a-z0-9ñ ]/g, " ").split(" ")
      .filter((w) => w.length > 2 && !VACIAS.has(w) && !/\d/.test(w)),
  );
}

/** Singular aproximado, para comparar el objeto: "refacciones" → "refaccion", "aulas" → "aula". */
function singular(w: string): string {
  if (w.endsWith("ciones")) return w.slice(0, -2);
  if (w.length > 4 && w.endsWith("es") && /[^aeiou]es$/.test(w) && !w.endsWith("ses")) return w.slice(0, -2);
  if (w.length > 3 && w.endsWith("s")) return w.slice(0, -1);
  return w;
}

/** Las primeras `n` palabras significativas del título, en orden y en singular: el objeto de la compra. */
export function objeto(titulo: string | null, n: number): string | null {
  const ws = normalizeText(titulo).replace(/[^a-z0-9ñ ]/g, " ").split(" ")
    .filter((w) => w.length > 2 && !VACIAS.has(w) && !/\d/.test(w)).map(singular);
  return n > 0 && ws.length >= n ? ws.slice(0, n).join(" ") : null;
}

export function jaccard(a: Set<string>, b: Set<string>): number {
  if (!a.size || !b.size) return 0;
  let inter = 0;
  for (const w of a) if (b.has(w)) inter++;
  return inter / (a.size + b.size - inter);
}

const dias = (a: string, b: string) => Math.abs(Date.parse(a) - Date.parse(b)) / 86_400_000;

export interface GrupoB3 {
  llamados: (LlamadoB3 & { tope: number })[];
  total: number;
  tope: number;
  cerca_del_tope: number;
}

/**
 * Agrupa los llamados de una fila: dos llamados se unen si están a menos de
 * `ventanaDias` y sus títulos se parecen, y ningún grupo abarca más de
 * `ventanaDias`. Un mismo id_llamado (segundo llamado
 * de un proceso desierto) cuenta una sola vez. Devuelve los grupos cuya suma
 * supera el tope de la modalidad.
 */
export function gruposFraccionamiento(f: FilaB3, p: ParametrosB3 = PARAMETROS_B3): GrupoB3[] {
  const vistos = new Set<string>();
  const ls = [...f.llamados]
    .sort((a, b) => a.fecha_publicacion.localeCompare(b.fecha_publicacion))
    .filter((l) => {
      const k = l.id_llamado ?? l.ocid;
      if (vistos.has(k)) return false;
      vistos.add(k);
      return true;
    })
    .map((l) => ({ ...l, tope: topeModalidad(f.modalidad, l.fecha_publicacion) }))
    .filter((l): l is LlamadoB3 & { tope: number } => l.tope !== null);
  const claves = ls.map((l) => palabrasClave(l.titulo));
  const objetos = ls.map((l) => objeto(l.titulo, p.prefijoObjeto));

  // Unión de componentes (union-find) sobre pares cercanos en el tiempo y con títulos parecidos.
  const padre = ls.map((_, i) => i);
  const raiz = (i: number): number => (padre[i] === i ? i : (padre[i] = raiz(padre[i])));
  for (let i = 0; i < ls.length; i++) {
    for (let j = i + 1; j < ls.length && dias(ls[i].fecha_publicacion, ls[j].fecha_publicacion) <= p.ventanaDias; j++) {
      const mismoObjeto = objetos[i] !== null && objetos[i] === objetos[j] && (ls[i].ganadores ?? []).some((g) => (ls[j].ganadores ?? []).includes(g));
      if (jaccard(claves[i], claves[j]) >= p.similitudTitulos || mismoObjeto) padre[raiz(j)] = raiz(i);
    }
  }
  const comps = new Map<number, (LlamadoB3 & { tope: number })[]>();
  ls.forEach((l, i) => comps.set(raiz(i), [...(comps.get(raiz(i)) ?? []), l]));

  // Los pares encadenan: A~B~C puede abarcar meses. Cada componente se corta en
  // tramos de a lo sumo `ventanaDias` desde su primer llamado.
  const tramos: (LlamadoB3 & { tope: number })[][] = [];
  for (const c of comps.values()) {
    let actual: (LlamadoB3 & { tope: number })[] = [];
    for (const l of c) {
      if (actual.length && dias(actual[0].fecha_publicacion, l.fecha_publicacion) > p.ventanaDias) {
        tramos.push(actual);
        actual = [];
      }
      actual.push(l);
    }
    tramos.push(actual);
  }

  const out: GrupoB3[] = [];
  for (const g of tramos) {
    if (g.length < p.minimoLlamados) continue;
    const total = g.reduce((s, l) => s + l.monto_estimado, 0);
    const tope = g[0].tope; // el del primer llamado: el que se habría tenido que usar al planificar la compra
    if (total <= tope) continue;
    out.push({ llamados: g, total, tope, cerca_del_tope: g.filter((l) => l.monto_estimado >= p.fraccionCercaTope * l.tope).length });
  }
  return out;
}

/** Convierte un grupo en una alerta con su nivel y sus motivos. Función pura. */
export function alertaB3(f: FilaB3, g: GrupoB3, p: ParametrosB3 = PARAMETROS_B3): Alerta {
  const desde = g.llamados[0].fecha_publicacion.slice(0, 10);
  const hasta = g.llamados[g.llamados.length - 1].fecha_publicacion.slice(0, 10);
  const motivos = [
    `${g.llamados.length} llamados de ${f.modalidad} con títulos parecidos entre ${desde} y ${hasta}, ` +
      `en ${f.institucion ?? f.institucion_id} (${f.categoria ?? "sin categoría"}).`,
    `Suman ${fmtGs(g.total)}: ${(g.total / g.tope).toLocaleString("es-PY", { maximumFractionDigits: 1 })} veces el tope ` +
      `de la modalidad (${fmtGs(g.tope)} = ${TOPE_JORNALES[f.modalidad]?.toLocaleString("es-PY")} jornales mínimos).`,
  ];
  let nivel: Nivel = "media";
  if (g.cerca_del_tope >= p.minimoLlamados) {
    nivel = "alta";
    motivos.push(`${g.cerca_del_tope} llamados están justo bajo el tope (${pct(p.fraccionCercaTope)} o más de él).`);
  } else if (g.cerca_del_tope) {
    motivos.push(`${g.cerca_del_tope} llamado(s) justo bajo el tope.`);
  }
  motivos.push("Puede ser una compra planificada por partes con justificación: revisar el plan anual de contrataciones.");

  const ganadores = [...new Set(g.llamados.flatMap((l) => l.ganadores ?? []))].sort();
  if (ganadores.length === 1) motivos.splice(2, 0, `Todos los llamados los ganó la misma empresa (${ganadores[0]}).`);
  else if (ganadores.length) motivos.splice(2, 0, `Ganadores: ${ganadores.length} empresas distintas.`);

  const { elementId, fuente, llamados, ...resto } = f;
  return {
    id: `B3:${f.institucion_id}:${g.llamados[0].ocid}`,
    detector: "B3",
    titulo: `Posible fraccionamiento: ${g.llamados.length} llamados de ${f.modalidad} en ${f.institucion ?? f.institucion_id}`,
    nivel,
    motivos,
    sujeto: { tipo: "Institucion", clave: f.institucion_id, elementId },
    involucra: ganadores,
    licitaciones: g.llamados.map((l) => l.ocid),
    evidencia: { ...resto, total: g.total, tope: g.tope, cerca_del_tope: g.cerca_del_tope, licitaciones: g.llamados },
    fuentes: fuente ? [fuente] : [],
  };
}

export const detectorB3: Detector<ParametrosB3> = {
  id: "B3",
  nombre: "Fraccionamiento",
  descripcion: "Varios llamados parecidos y cercanos de una modalidad con tope cuya suma supera ese tope.",
  parametros: PARAMETROS_B3,
  async ejecutar(session: Session, p: ParametrosB3) {
    const r = await session.run(QUERY, { modalidades: Object.keys(TOPE_JORNALES), minimo: p.minimoLlamados, canceladas: ADJUDICACION_CANCELADA });
    const alertas: Alerta[] = [];
    for (const rec of r.records) {
      const f = rec.toObject() as FilaB3;
      for (const g of gruposFraccionamiento(f, p)) alertas.push(alertaB3(f, g, p));
    }
    return alertas;
  },
};
