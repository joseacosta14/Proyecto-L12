/**
 * B8 · Precio unitario sobre la mediana del mismo ítem.
 *
 * Compara el precio unitario de cada ítem adjudicado con lo que pagaron las
 * demás instituciones por el mismo código del catálogo de la DNCP (nivel 5) y
 * en la misma unidad de medida. Es el "sobreprecio por ítem" que B4 (contra
 * el estimado de la propia licitación) no puede ver.
 *
 * Referencia: la mediana de las adjudicaciones del código y la unidad en una
 * ventana de años alrededor del año del ítem (por defecto el mismo año, el
 * anterior y el siguiente), si hay al menos `minimoObservaciones` de `minimoInstituciones` instituciones
 * distintas. Un ítem está "caro" si supera a la vez `factorMedia` veces la
 * mediana y la valla de valores atípicos (p75 + `vallaIqr` × rango
 * intercuartil). Solo se comparan códigos de precio homogéneo: el p75 no
 * puede pasar de `dispersionMaxima` veces el p25 (un "Servidor" puede ser de
 * 20 o de 2.000 millones, un "Oxígeno líquido" no).
 *
 * La ventana evita comparar precios de 2011 con los de 2026 (Fase 12): con una
 * inflación de unos pocos puntos al año, dentro de tres años la diferencia es
 * chica frente al factor 2 que exige la señal.
 *
 * Límites: un mismo código puede abarcar calidades o presentaciones distintas;
 * dentro de la ventana los precios no se ajustan por inflación; en los
 * contratos abiertos la cantidad es un máximo, así que el exceso es una cota.
 * Se excluyen las unidades globales ("Unidad Medida Global"), que no son un
 * precio unitario, y los servicios (segmentos UNSPSC 70 en adelante): un
 * mismo código de servicio abarca tareas muy distintas ("mantenimiento de
 * vehículos" va del cambio de aceite a la caja de cambios), ni los inmuebles.
 */
import type { Session } from "neo4j-driver";
import type { Alerta, Detector, Nivel } from "./tipos.js";
import { ADJUDICACION_CANCELADA, fmtGs } from "./umbrales.js";

export interface ParametrosB8 {
  minimoObservaciones: number;
  minimoInstituciones: number;
  /** Máximo de p75 / p25 para que el código sea comparable. */
  dispersionMaxima: number;
  /** Veces la mediana a partir de las que un ítem está caro, y para el nivel alto. */
  factorMedia: number;
  factorAlta: number;
  /** Múltiplos del rango intercuartil sobre el p75 (valla de atípicos). */
  vallaIqr: number;
  /** Por encima de esto lo más probable es un error de carga (unidad o cantidad). */
  factorErrorCarga: number;
  /** Exceso mínimo de un ítem ((precio − mediana) × cantidad) para contarlo. */
  excesoMinimoItem: number;
  /** Exceso total de la licitación para alertar, y para el nivel alto. */
  excesoMinimo: number;
  excesoAlta: number;
  unidadesExcluidas: string[];
  /** Primer segmento UNSPSC de servicios: solo se comparan los bienes (segmentos menores). */
  segmentoServicios: string;
  /** Segmentos de bienes que no tienen precio unitario comparable (57: inmuebles). */
  segmentosExcluidos: string[];
  /** Años a cada lado del año del ítem que entran en su referencia (0: solo el mismo año). */
  ventanaAnios: number;
}

export const PARAMETROS_B8: ParametrosB8 = {
  minimoObservaciones: 10,
  minimoInstituciones: 3,
  dispersionMaxima: 3,
  factorMedia: 2,
  factorAlta: 4,
  vallaIqr: 3,
  factorErrorCarga: 50,
  excesoMinimoItem: 5_000_000,
  excesoMinimo: 20_000_000,
  excesoAlta: 100_000_000,
  unidadesExcluidas: ["Unidad Medida Global"],
  segmentoServicios: "70",
  segmentosExcluidos: ["57"],
  ventanaAnios: 1,
};

export interface Referencia {
  codigo: string;
  unidad: string;
  /** Año del ítem al que se aplica (el centro de la ventana). */
  anio: number;
  n: number;
  n_inst: number;
  mediana: number;
  p25: number;
  p75: number;
}

export interface ItemB8 {
  codigo: string;
  descripcion: string | null;
  unidad: string;
  cantidad: number;
  precio_unitario: number;
  mediana: number;
  n_referencia: number;
  n_instituciones: number;
  /** Año de la adjudicación, que define la ventana de la referencia. */
  anio?: number;
  proveedor: string | null;
  razon_social: string | null;
}

export interface FilaB8 {
  elementId: string;
  ocid: string;
  titulo: string | null;
  institucion: string | null;
  modalidad: string | null;
  estado: string | null;
  monto_estimado: number | null;
  fecha_publicacion: string | null;
  url: string | null;
  fuente: string | null;
  items: ItemB8[];
}

// El año de un ítem: el de la adjudicación o, si no tiene fecha, el de la publicación del llamado.
const ANIO = "coalesce(a.fecha_adjudicacion.year, l.fecha_publicacion.year)";

// Cada ítem entra en la referencia de su año y de los años vecinos (ventana centrada).
const QUERY_REFERENCIAS = `
MATCH (inst:Institucion)-[:CONVOCA]->(l:Licitacion)-[:TIENE_ADJUDICACION]->(a:Adjudicacion)-[i:INCLUYE_ITEM]->(c:ItemCatalogo)
WHERE c.segmento < $servicios AND NOT c.segmento IN $segExcluidos AND i.moneda = 'PYG' AND i.unidad IS NOT NULL AND NOT i.unidad IN $excluidas
  AND NOT coalesce(a.estado, '') IN $canceladas
WITH c.codigo AS codigo, i.unidad AS unidad, inst, i.precio_unitario AS precio, ${ANIO} AS anio_item
WHERE anio_item IS NOT NULL
UNWIND range(anio_item - $ventana, anio_item + $ventana) AS anio
WITH codigo, unidad, anio, count(*) AS n, count(DISTINCT inst) AS n_inst,
     percentileCont(precio, 0.5) AS mediana,
     percentileCont(precio, 0.25) AS p25, percentileCont(precio, 0.75) AS p75
WHERE n >= $minObs AND n_inst >= $minInst AND p25 > 0 AND p75 <= p25 * $dispersion
RETURN codigo, unidad, anio, n, n_inst, mediana, p25, p75
`;

const QUERY_ITEMS = `
UNWIND $refs AS ref
MATCH (c:ItemCatalogo {codigo: ref.codigo})<-[i:INCLUYE_ITEM]-(a:Adjudicacion)<-[:TIENE_ADJUDICACION]-(l:Licitacion)
WHERE i.unidad = ref.unidad AND i.moneda = 'PYG' AND i.precio_unitario >= ref.umbral
  AND (i.precio_unitario - ref.mediana) * i.cantidad >= $excesoItem
  AND NOT coalesce(a.estado, '') IN $canceladas
  AND ${ANIO} = ref.anio
OPTIONAL MATCH (e:Empresa)-[:ADJUDICADA_EN]->(a)
WITH l, c, i, ref, collect(e)[0] AS e
OPTIONAL MATCH (inst:Institucion)-[:CONVOCA]->(l)
RETURN elementId(l) AS elementId, l.ocid AS ocid, l.titulo AS titulo, inst.nombre AS institucion,
       l.modalidad AS modalidad, l.estado AS estado, l.monto_estimado AS monto_estimado,
       toString(date(l.fecha_publicacion)) AS fecha_publicacion, l.url AS url, l.fuente AS fuente,
       {codigo: c.codigo, descripcion: c.descripcion, unidad: i.unidad, cantidad: i.cantidad,
        precio_unitario: i.precio_unitario, mediana: ref.mediana, n_referencia: ref.n, n_instituciones: ref.n_inst,
        anio: ref.anio, proveedor: e.ruc, razon_social: e.razon_social} AS item
`;

/** Precio a partir del cual un ítem de esta referencia está caro. Función pura. */
export function umbralReferencia(r: Pick<Referencia, "mediana" | "p25" | "p75">, p: ParametrosB8 = PARAMETROS_B8): number {
  return Math.max(r.mediana * p.factorMedia, r.p75 + p.vallaIqr * (r.p75 - r.p25));
}

const exceso = (it: ItemB8) => (it.precio_unitario - it.mediana) * it.cantidad;
const veces = (x: number) => `${x.toLocaleString("es-PY", { maximumFractionDigits: 1 })} veces`;

/** Convierte una licitación con sus ítems caros en una alerta, o null si no alcanza. Función pura. */
export function alertaB8(f: FilaB8, p: ParametrosB8 = PARAMETROS_B8): Alerta | null {
  const items = [...f.items].sort((a, b) => exceso(b) - exceso(a) || a.codigo.localeCompare(b.codigo));
  const posiblesErrores = items.filter((it) => it.precio_unitario >= it.mediana * p.factorErrorCarga);
  const validos = items.filter((it) => it.precio_unitario < it.mediana * p.factorErrorCarga);
  const total = validos.reduce((s, it) => s + exceso(it), 0);
  const totalErrores = posiblesErrores.reduce((s, it) => s + exceso(it), 0);
  if (total < p.excesoMinimo && totalErrores < p.excesoMinimo) return null;

  const maxVeces = validos.length ? Math.max(...validos.map((it) => it.precio_unitario / it.mediana)) : 0;
  let nivel: Nivel;
  const motivos: string[] = [];
  if (total >= p.excesoMinimo) {
    nivel = total >= p.excesoAlta && maxVeces >= p.factorAlta ? "alta" : "media";
    motivos.push(`${validos.length} ítem(s) adjudicados muy por encima de la mediana de lo que pagaron otras instituciones por el mismo código y unidad: ` +
      `${fmtGs(total)} más que a precio mediano.`);
    const top = validos[0];
    motivos.push(`El de mayor diferencia: ${top.descripcion ?? top.codigo} a ${fmtGs(top.precio_unitario)} por ${top.unidad.toLowerCase()} ` +
      `(${veces(top.precio_unitario / top.mediana)} la mediana de ${fmtGs(top.mediana)}, sobre ${top.n_referencia} adjudicaciones de ${top.n_instituciones} instituciones${top.anio ? (p.ventanaAnios ? ` entre ${top.anio - p.ventanaAnios} y ${top.anio + p.ventanaAnios}` : ` de ${top.anio}`) : ""}).`);
  } else {
    nivel = "baja";
    motivos.push(`Los ítems caros superan ${p.factorErrorCarga} veces la mediana: lo más probable es un error de carga (unidad o cantidad).`);
  }
  if (posiblesErrores.length && total >= p.excesoMinimo) {
    motivos.push(`Otros ${posiblesErrores.length} ítem(s) superan ${p.factorErrorCarga} veces la mediana y no se cuentan: probable error de carga.`);
  }
  // Los proveedores de la señal: los de los ítems que cuentan (o, si solo hay errores de carga, los de esos).
  const cuentan = total >= p.excesoMinimo ? validos : posiblesErrores;
  const proveedores = [...new Set(cuentan.map((it) => it.razon_social ?? it.proveedor).filter(Boolean))];
  if (proveedores.length) motivos.push(`Adjudicados a: ${proveedores.slice(0, 5).join(", ")}${proveedores.length > 5 ? "…" : ""}.`);
  motivos.push("Un mismo código puede abarcar calidades o presentaciones distintas, se compara con compras de años cercanos sin ajustar por inflación y en contratos abiertos la cantidad es un máximo: comparar con el pliego.");

  const { elementId, fuente, items: _i, ...licitacion } = f;
  return {
    id: `B8:${f.ocid}`,
    detector: "B8",
    titulo: `Precios unitarios sobre la mediana en ${f.titulo ?? f.ocid}`,
    nivel,
    motivos,
    sujeto: { tipo: "Licitacion", clave: f.ocid, elementId },
    involucra: [...new Set(cuentan.map((it) => it.proveedor).filter((x): x is string => Boolean(x)))].sort(),
    evidencia: {
      licitacion, exceso_total: total, max_veces_mediana: maxVeces,
      items: validos.slice(0, 20).map((it) => ({ ...it, veces_mediana: it.precio_unitario / it.mediana, exceso: exceso(it) })),
      posibles_errores_carga: posiblesErrores.slice(0, 10).map((it) => ({ ...it, veces_mediana: it.precio_unitario / it.mediana })),
    },
    fuentes: fuente ? [fuente] : [],
  };
}

/** Agrupa las filas (una por ítem) por licitación. Función pura. */
export function agruparPorLicitacion(filas: (Omit<FilaB8, "items"> & { item: ItemB8 })[]): FilaB8[] {
  const m = new Map<string, FilaB8>();
  for (const { item, ...l } of filas) {
    let f = m.get(l.ocid);
    if (!f) m.set(l.ocid, (f = { ...l, items: [] }));
    f.items.push(item);
  }
  return [...m.values()];
}

export const detectorB8: Detector<ParametrosB8> = {
  id: "B8",
  nombre: "Sobre la mediana del ítem",
  descripcion: "Ítems adjudicados muy por encima de la mediana del mismo código de catálogo y unidad en otras instituciones.",
  parametros: PARAMETROS_B8,
  async ejecutar(session: Session, p: ParametrosB8) {
    const refs = (await session.run(QUERY_REFERENCIAS, {
      excluidas: p.unidadesExcluidas, servicios: p.segmentoServicios, segExcluidos: p.segmentosExcluidos, canceladas: ADJUDICACION_CANCELADA, minObs: p.minimoObservaciones, minInst: p.minimoInstituciones, dispersion: p.dispersionMaxima, ventana: p.ventanaAnios,
    })).records.map((r) => r.toObject() as Referencia).filter((r) => r.mediana > 0);
    const filas: (Omit<FilaB8, "items"> & { item: ItemB8 })[] = [];
    for (let i = 0; i < refs.length; i += 2000) {
      const lote = refs.slice(i, i + 2000).map((r) => ({ ...r, umbral: umbralReferencia(r, p) }));
      const r = await session.run(QUERY_ITEMS, { refs: lote, excesoItem: p.excesoMinimoItem, canceladas: ADJUDICACION_CANCELADA });
      for (const rec of r.records) filas.push(rec.toObject() as Omit<FilaB8, "items"> & { item: ItemB8 });
    }
    return agruparPorLicitacion(filas).map((f) => alertaB8(f, p)).filter((a): a is Alerta => a !== null);
  },
};
