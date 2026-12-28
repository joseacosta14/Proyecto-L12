/**
 * B10 · Referencia dirigida.
 *
 * El precio referencial de un llamado sale del dictamen de estimación de costos de la UOC
 * (Res. DNCP 454/2024): una planilla que promedia, ítem por ítem, presupuestos pedidos a
 * potenciales oferentes y precios adjudicados en otros llamados. Si en casi todas las filas el
 * "promedio" es exactamente el precio de una de las fuentes, no promedia nada: la referencia es ese
 * presupuesto, y las otras fuentes quedan simétricas alrededor de él (con tres fuentes, la suma de
 * las otras dos es el doble). Lo grave es de quién es ese presupuesto: un contratista habitual de
 * la misma convocante, alguien que oferta en el llamado, o el propio ganador.
 *
 * Salió de Nueva Toledo y San Joaquín: en 7 de 11 dictámenes el referencial es el presupuesto de
 * CSE Ingeniería (Ever Ovelar Aquino, contratista de la municipalidad) o de BEM en el 78 al 100 %
 * de los ítems, y en la 461292 la oferta ganadora es el referencial × 1,095 en todos los renglones.
 * La 468362 sirve de control: ahí sí es un promedio.
 *
 * Necesita los dictámenes leídos con OCR y cargados en el grafo:
 * `npm run ocr`, `npm run dictamenes` y `npm run ingest:dictamenes` (DictamenCosto, USA_PRESUPUESTO).
 * Solo cuentan las filas cuyo promedio quedó comprobado con su aritmética.
 *
 * Niveles:
 * - media: el referencial es el precio de una sola fuente en al menos el 60 % de las filas
 *   comprobadas (`minProporcion`), con al menos 5 filas (`minFilas`).
 * - alta: además, esa fuente es una empresa que ganó otras licitaciones de la misma convocante
 *   (`minGanadasConvocante`), ofertó o ganó en este llamado, o el ganador cobra el referencial por un
 *   factor constante en al menos 3 ítems (`minItemsFactor`, cruzando por cantidad con los ítems
 *   adjudicados del OCDS).
 * - Un nivel menos con menos de 10 filas comprobadas (`minFilasPlenas`): pocas filas pueden
 *   coincidir por redondeo o por ítems de precio fijo.
 */
import type { Session } from "neo4j-driver";
import type { Alerta, Detector, Nivel } from "./tipos.js";
import { ADJUDICACION_CANCELADA, bajarNivel, fmtGs } from "./umbrales.js";

export interface ParametrosB10 {
  /** Por debajo de esta dispersión de las fuentes, el motivo dice que son casi idénticas. */
  maxDispersionIdenticas: number;
  minFilas: number;
  minFilasPlenas: number;
  minProporcion: number;
  minGanadasConvocante: number;
  minItemsFactor: number;
}

export const PARAMETROS_B10: ParametrosB10 = { maxDispersionIdenticas: 0.01, minFilas: 5, minFilasPlenas: 10, minProporcion: 0.6, minGanadasConvocante: 1, minItemsFactor: 3 };

export interface PresupuestoB10 {
  columna: number;
  nombre: string | null;
  ruc: string;
  razon_social: string | null;
  /** "ruc" o "nombre" (más débil). */
  cruce: string | null;
  oferto_aqui: boolean;
  gano_aqui: boolean;
  /** Otras licitaciones de la misma convocante que ganó, y por cuánto. */
  ganadas_convocante: number;
  monto_convocante: number | null;
}

export interface GanadorB10 {
  ruc: string;
  razon_social: string | null;
  monto: number | null;
}

export interface ItemB10 {
  cantidad: number;
  precio_unitario: number;
  n_items: number | null;
}

export interface FilaB10 {
  elementId: string;
  ocid: string;
  id_llamado: string | null;
  titulo: string | null;
  fecha_publicacion: string | null;
  monto_estimado: number | null;
  numero_oferentes: number | null;
  institucion_id: string | null;
  institucion: string | null;
  dictamen: {
    archivo: string | null;
    sha256: string;
    filas: number;
    validas: number;
    igual: number[];
    simetricas: number[];
    /** Mediana de (fuente más cara − más barata) / referencial; null si no se calculó. */
    dispersion?: number | null;
    nombres_fuente: string[];
    cantidades: number[];
    referenciales: number[];
  };
  presupuestos: PresupuestoB10[];
  ganadores: GanadorB10[];
  items: ItemB10[];
  fuente: string | null;
}

const QUERY = `
MATCH (inst:Institucion)-[:CONVOCA]->(l:Licitacion)-[:TIENE_DICTAMEN]->(d:DictamenCosto)
WHERE d.validas >= $minFilas
CALL (l, d, inst) {
  OPTIONAL MATCH (d)-[u:USA_PRESUPUESTO]->(e:Empresa)
  WITH l, inst, u, e WHERE e IS NOT NULL
  CALL (l, inst, e) {
    OPTIONAL MATCH (inst)-[:CONVOCA]->(o:Licitacion)-[:TIENE_ADJUDICACION]->(a:Adjudicacion)<-[r:ADJUDICADA_EN]-(e)
    WHERE o <> l AND NOT coalesce(a.estado, '') IN $canceladas
    RETURN count(DISTINCT o) AS ganadas, sum(r.monto) AS monto
  }
  RETURN collect({
    columna: u.columna, nombre: u.nombre, ruc: e.ruc, razon_social: e.razon_social, cruce: u.cruce,
    oferto_aqui: EXISTS { (e)-[:OFERTO_EN]->(l) },
    gano_aqui: EXISTS { (l)-[:TIENE_ADJUDICACION]->(a:Adjudicacion)<-[:ADJUDICADA_EN]-(e) WHERE NOT coalesce(a.estado, '') IN $canceladas },
    ganadas_convocante: ganadas, monto_convocante: monto
  }) AS presupuestos
}
CALL (l) {
  OPTIONAL MATCH (l)-[:TIENE_ADJUDICACION]->(a:Adjudicacion)<-[r:ADJUDICADA_EN]-(g:Empresa)
  WHERE NOT coalesce(a.estado, '') IN $canceladas
  WITH g, sum(r.monto) AS monto WHERE g IS NOT NULL
  RETURN collect({ruc: g.ruc, razon_social: g.razon_social, monto: monto}) AS ganadores
}
CALL (l) {
  OPTIONAL MATCH (l)-[:TIENE_ADJUDICACION]->(a:Adjudicacion)-[i:INCLUYE_ITEM]->(:ItemCatalogo)
  WHERE NOT coalesce(a.estado, '') IN $canceladas AND i.cantidad > 0 AND i.precio_unitario > 0
  WITH i WHERE i IS NOT NULL
  RETURN collect({cantidad: i.cantidad, precio_unitario: i.precio_unitario, n_items: i.n_items}) AS items
}
RETURN elementId(l) AS elementId, l.ocid AS ocid, coalesce(l.id_llamado, d.id_llamado) AS id_llamado, l.titulo AS titulo,
       toString(l.fecha_publicacion) AS fecha_publicacion, l.monto_estimado AS monto_estimado, l.numero_oferentes AS numero_oferentes,
       inst.id_dncp AS institucion_id, inst.nombre AS institucion,
       {archivo: d.archivo, sha256: d.sha256, filas: d.filas, validas: d.validas, igual: d.igual, simetricas: d.simetricas, dispersion: d.dispersion,
        nombres_fuente: d.nombres_fuente, cantidades: d.cantidades, referenciales: d.referenciales} AS dictamen,
       presupuestos, ganadores, items, d.fuente AS fuente
`;

/**
 * Factor entre el precio adjudicado y el referencial. Cada ítem del OCDS se cruza con la fila del
 * dictamen de la misma cantidad, solo si es una y el ítem no agrupa varios renglones (n_items = 1:
 * cuando agrupa, el precio es un promedio ponderado). Devuelve el factor más frecuente, redondeado a
 * milésimas, y en cuántos de los ítems cruzados se repite.
 */
export function factorAdjudicado(cantidades: number[], referenciales: number[], items: ItemB10[]): { factor: number; items: number; cruzados: number } | null {
  const cuenta = new Map<number, number>();
  let cruzados = 0;
  for (const it of items) {
    if ((it.n_items ?? 1) !== 1) continue;
    const filas = cantidades.flatMap((c, k) => (Math.abs(c - it.cantidad) < 0.005 ? [k] : []));
    if (filas.length !== 1 || !referenciales[filas[0]]) continue;
    cruzados++;
    const f = Math.round((1000 * it.precio_unitario) / referenciales[filas[0]]) / 1000;
    cuenta.set(f, (cuenta.get(f) ?? 0) + 1);
  }
  const [mejor] = [...cuenta.entries()].sort((a, b) => b[1] - a[1]);
  return mejor ? { factor: mejor[0], items: mejor[1], cruzados } : null;
}

/** "EDGAR … Nombre Fantasia: BEM EMPRENDIMIENTOS" → "EDGAR … (BEM EMPRENDIMIENTOS)". */
export function nombreEmpresa(x: { razon_social: string | null; ruc: string }): string {
  const [propio, fantasia] = (x.razon_social ?? x.ruc).split(/\s*\bnombre\s+fantas[ií]a\s*:\s*/i);
  return fantasia ? `${propio.trim()} (${fantasia.trim()})` : propio.trim();
}

const pct = (a: number, b: number) => `${Math.round((100 * a) / b)} %`;
const fmtFactor = (f: number) => `× ${f.toLocaleString("es-PY", { minimumFractionDigits: 3, maximumFractionDigits: 3 })}`;

/** Convierte una fila del grafo en una alerta, o null si el referencial sí promedia. Función pura. */
export function alertaB10(f: FilaB10, p: ParametrosB10 = PARAMETROS_B10): Alerta | null {
  const d = f.dictamen;
  if (d.validas < p.minFilas || !d.igual.length) return null;
  const c = d.igual.reduce((m, v, k, a) => (v > a[m] ? k : m), 0);
  const igual = d.igual[c];
  if (igual / d.validas < p.minProporcion) return null;

  const pres = f.presupuestos.find((x) => x.columna === c) ?? null;
  const nombreFuente = pres ? `${nombreEmpresa(pres)}${pres.nombre && pres.razon_social && !pres.razon_social.toUpperCase().includes(pres.nombre.toUpperCase()) ? ` («${pres.nombre}»)` : ""}`
    : d.nombres_fuente[c] ? `«${d.nombres_fuente[c]}» (sin RUC en el grafo)` : `la columna ${c + 1} (fuente sin identificar)`;
  const factor = factorAdjudicado(d.cantidades, d.referenciales, f.items);
  const conFactor = factor && factor.items >= p.minItemsFactor && factor.items / factor.cruzados >= p.minProporcion ? factor : null;

  const agravantes: string[] = [];
  if (pres?.gano_aqui) agravantes.push(`${nombreEmpresa(pres)} ganó este llamado: la referencia es su propio presupuesto.`);
  else if (pres?.oferto_aqui) agravantes.push(`${nombreEmpresa(pres)} también ofertó en este llamado: fijó el precio contra el que compitió.`);
  if (pres && pres.ganadas_convocante >= p.minGanadasConvocante) {
    agravantes.push(`${nombreEmpresa(pres)} es contratista de ${f.institucion ?? "la convocante"}: ganó otras ${pres.ganadas_convocante} ` +
      `${pres.ganadas_convocante === 1 ? "licitación" : "licitaciones"}${pres.monto_convocante ? ` (${fmtGs(pres.monto_convocante)})` : ""}.`);
  }
  if (conFactor) {
    agravantes.push(conFactor.factor === 1
      ? `El precio adjudicado es el referencial, al guaraní, en ${conFactor.items} de ${conFactor.cruzados} ítems cruzados con el OCDS.`
      : `El precio adjudicado es el referencial ${fmtFactor(conFactor.factor)} en ${conFactor.items} de ${conFactor.cruzados} ítems cruzados con el OCDS: un factor constante.`);
  }
  let nivel: Nivel = agravantes.length ? "alta" : "media";
  const pocas = d.validas < p.minFilasPlenas;
  if (pocas) nivel = bajarNivel(nivel);

  const otras = f.presupuestos.filter((x) => x.columna !== c);
  const sim = d.simetricas[c] ?? 0;
  const motivos = [
    `En el dictamen de estimación de costos, el precio referencial es exactamente el de ${nombreFuente} en ${igual} de ${d.validas} filas ` +
      `con el promedio comprobado (${pct(igual, d.validas)}): el "promedio" no promedia nada.`,
  ];
  if (sim) motivos.push(`En ${sim} de esas filas las otras fuentes quedan a la misma distancia por arriba y por abajo de ese precio.`);
  if (d.dispersion != null && d.dispersion < p.maxDispersionIdenticas) {
    motivos.push(`Las fuentes son casi idénticas: en la fila típica la más cara y la más barata difieren en ${(100 * d.dispersion).toLocaleString("es-PY", { maximumFractionDigits: 3 })} % del referencial. Presupuestos de empresas que compiten no suelen coincidir así.`);
  }
  motivos.push(...agravantes);
  if (otras.length) {
    motivos.push(`Las otras fuentes con empresa en el grafo: ${otras.map((x) => nombreEmpresa(x) +
      `${x.ganadas_convocante ? ` (ganó ${x.ganadas_convocante} de la convocante)` : ""}${x.oferto_aqui ? " (ofertó aquí)" : ""}`).join("; ")}.`);
  }
  if (f.ganadores.length) {
    motivos.push(`${f.numero_oferentes === 1 ? "Único oferente y ganador" : "Ganó"}: ${f.ganadores.map((g) => `${nombreEmpresa(g)}${g.monto ? ` (${fmtGs(g.monto)})` : ""}`).join("; ")}.`);
  }
  if (pres?.cruce === "nombre") motivos.push("La empresa del presupuesto se identificó por el nombre (el documento no trae su RUC): confirmarla.");
  if (pocas) motivos.push(`Solo ${d.validas} filas comprobadas: pocas para descartar la casualidad. Se baja un nivel.`);
  motivos.push("Las filas salen del OCR del escaneo, validadas con su propia aritmética: cotejar cada una con el documento antes de concluir.");

  const involucra = [...new Set([...f.presupuestos.map((x) => x.ruc), ...f.ganadores.map((g) => g.ruc)])];
  const { elementId, fuente, items, dictamen, presupuestos, ganadores, ...licitacion } = f;
  return {
    id: `B10:${f.ocid}`,
    detector: "B10",
    titulo: `El referencial de ${f.id_llamado ?? f.ocid} es el presupuesto de ${pres ? nombreEmpresa(pres) : d.nombres_fuente[c] || "una sola fuente"}`,
    nivel,
    motivos,
    sujeto: { tipo: "Licitacion", clave: f.ocid, elementId },
    involucra,
    licitaciones: [f.ocid],
    evidencia: {
      licitacion, presupuestos, ganadores,
      dictamen: { archivo: dictamen.archivo, sha256: dictamen.sha256, filas: dictamen.filas, validas: dictamen.validas,
        igual: dictamen.igual, simetricas: dictamen.simetricas, dispersion: dictamen.dispersion ?? null, nombres_fuente: dictamen.nombres_fuente },
      columna: c + 1, filas_igual: igual, proporcion: Math.round((1000 * igual) / d.validas) / 1000,
      factor_adjudicado: factor,
    },
    fuentes: fuente ? [fuente] : [],
  };
}

export const detectorB10: Detector<ParametrosB10> = {
  id: "B10",
  nombre: "Referencia dirigida",
  descripcion: "El precio referencial del dictamen de estimación de costos es, ítem por ítem, el presupuesto de una sola fuente.",
  parametros: PARAMETROS_B10,
  async ejecutar(session: Session, p: ParametrosB10) {
    const r = await session.run(QUERY, { canceladas: ADJUDICACION_CANCELADA, minFilas: p.minFilas });
    // Un llamado puede tener más de un documento con planilla (el dictamen y una copia en el informe del
    // comité): queda una alerta por licitación, la del documento con más filas iguales al referencial.
    const porLicitacion = new Map<string, Alerta>();
    for (const rec of r.records) {
      const a = alertaB10(rec.toObject() as FilaB10, p);
      const prev = a && porLicitacion.get(a.id);
      if (a && (!prev || (a.evidencia.filas_igual as number) > (prev.evidencia.filas_igual as number))) porLicitacion.set(a.id, a);
    }
    return [...porLicitacion.values()];
  },
};
