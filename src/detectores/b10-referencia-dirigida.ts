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
 * - Sin alerta si dos columnas empatan en filas iguales al referencial: no hay una sola fuente.
 *
 * Además de las filas con el promedio comprobado, cuentan las filas en que el "promedio" declarado es
 * exactamente el precio de una fuente sin ser el promedio de ellas (ANNP, 474763: 48 filas en que el
 * referencial es el presupuesto de Lemuria y no promedia nada). También suben a alta:
 * - que otra fuente salga de una por una diferencia o un factor constante en muchas filas (los
 *   presupuestos no son independientes: Policía, 464541, CR = contrato de Lemuria + 50 Gs);
 * - que, con tres fuentes, un presupuesto sea 2 × el referencial − un precio adjudicado (el espejo de
 *   un contrato real: Yguazú, 459905, y San Joaquín, 476140);
 * - que otra de las fuentes haya ganado el llamado (ANNP, 474763: ganó Jeroviapy, uno de los tres
 *   presupuestos).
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
  /** Filas simétricas para decir que un presupuesto es el espejo de un precio adjudicado. */
  minFilasEspejo: number;
}

export const PARAMETROS_B10: ParametrosB10 = { maxDispersionIdenticas: 0.01, minFilas: 5, minFilasPlenas: 10, minProporcion: 0.6, minGanadasConvocante: 1, minItemsFactor: 3, minFilasEspejo: 8 };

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
    /** Por columna: "presupuesto", "adjudicado" o "" (ver scripts/ingest-dictamenes.ts). */
    tipos_fuente?: string[] | null;
    /** Filas en que el "promedio" declarado es una fuente y no promedia; por columna, cuántas de cada una. */
    no_promedia?: number | null;
    igual_no_promedia?: number[] | null;
    /** JSON de `FuenteDerivada[]` (src/etl/fuentes/dictamen.ts). */
    derivadas?: string | null;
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
        nombres_fuente: d.nombres_fuente, tipos_fuente: d.tipos_fuente, no_promedia: d.no_promedia, igual_no_promedia: d.igual_no_promedia, derivadas: d.derivadas,
        cantidades: d.cantidades, referenciales: d.referenciales} AS dictamen,
       presupuestos, ganadores, items, d.fuente AS fuente
`;

/**
 * Factor entre el precio adjudicado y el referencial. Cada ítem del OCDS se cruza con la fila del
 * dictamen de la misma cantidad, solo si es una y el ítem no agrupa varios renglones (n_items = 1:
 * cuando agrupa, el precio es un promedio ponderado). Devuelve el factor más frecuente, redondeado a
 * milésimas, y en cuántos de los ítems cruzados se repite.
 */
export function factorAdjudicado(
  cantidades: number[], referenciales: number[], items: ItemB10[], minItems = 3, minParte = 0.6,
): { factor: number; items: number; cruzados: number; aproximado?: boolean } | null {
  const exacto = factorExacto(cantidades, referenciales, items);
  if (exacto && exacto.items >= minItems && exacto.items / exacto.cruzados >= minParte) return exacto;
  const aprox = factorPorCantidadTruncada(cantidades, referenciales, items);
  if (aprox && aprox.items >= minItems && aprox.items / aprox.cruzados >= minParte) return aprox;
  return exacto;
}

/**
 * El OCDS a veces trunca las cantidades (64 por 64,30 en Yguazú, 459905) y muchas filas comparten la
 * cantidad, así que el cruce exacto no encuentra los ítems. Cada ítem vota por los factores de todas las
 * filas con la misma parte entera de la cantidad y de las filas cuya cantidad no se leyó (San Joaquín,
 * 476140: 13 de 31); cuenta para un factor si alguno queda a ±0,002 (el
 * oferente redondea el unitario: 45.000 × 1,097 se ofertó como 49.400). Un factor constante junta los
 * votos de casi todos los ítems; uno casual, no.
 */
function factorPorCantidadTruncada(cantidades: number[], referenciales: number[], items: ItemB10[]) {
  const porItem: number[][] = [];
  for (const it of items) {
    if ((it.n_items ?? 1) !== 1) continue;
    const q = Math.floor(it.cantidad + 1e-9);
    // También las filas sin cantidad (el OCR no la leyó y quedó en 0): solo el precio decide.
    const fs = cantidades.flatMap((c, k) => ((c <= 0 || Math.floor(c + 1e-9) === q) && referenciales[k] ? [it.precio_unitario / referenciales[k]] : []));
    if (fs.length) porItem.push(fs);
  }
  if (!porItem.length) return null;
  const candidatos = new Map<number, number>();
  for (const fs of porItem) for (const f of fs) { const r = Math.round(1000 * f) / 1000; candidatos.set(r, (candidatos.get(r) ?? 0) + 1); }
  let mejor: { factor: number; items: number } | null = null;
  for (const [f, exactos] of [...candidatos.entries()].sort((a, b) => b[1] - a[1])) {
    const n = porItem.filter((fs) => fs.some((x) => Math.abs(x - f) <= 0.002)).length;
    if (!mejor || n > mejor.items || (n === mejor.items && exactos > (candidatos.get(mejor.factor) ?? 0))) mejor = { factor: f, items: n };
  }
  if (!mejor) return null;
  // Se informa la mediana de los factores que coinciden (1,097 en Yguazú y no el centro de la ventana).
  const m = mejor.factor;
  const cerca = porItem.flatMap((fs) => {
    const x = fs.filter((v) => Math.abs(v - m) <= 0.002).sort((a, b) => Math.abs(a - m) - Math.abs(b - m))[0];
    return x === undefined ? [] : [x];
  }).sort((a, b) => a - b);
  const mediana = Math.round(1000 * cerca[Math.floor(cerca.length / 2)]) / 1000;
  return { factor: mediana, items: mejor.items, cruzados: porItem.length, aproximado: true };
}

function factorExacto(cantidades: number[], referenciales: number[], items: ItemB10[]): { factor: number; items: number; cruzados: number } | null {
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
interface Derivada { columna: number; base: number; tipo: "diferencia" | "factor"; valor: number; filas: number; de: number }

function leerDerivadas(json: string | null | undefined): Derivada[] {
  if (!json) return [];
  try { return JSON.parse(json) as Derivada[]; } catch { return []; }
}

export function alertaB10(f: FilaB10, p: ParametrosB10 = PARAMETROS_B10): Alerta | null {
  const d = f.dictamen;
  const noProm = d.no_promedia ?? 0;
  const igualNo = d.igual_no_promedia ?? [];
  const filas = d.validas + noProm;
  // Las filas que no promedian no tienen la aritmética que las confirme: se suman a las comprobadas,
  // pero hacen falta al menos `minFilas` comprobadas (en la 456371 de Iruña solo había 8 sin comprobar).
  if (d.validas < p.minFilas || !d.igual.length) return null;
  const total = d.igual.map((v, k) => v + (igualNo[k] ?? 0));
  const c = total.reduce((m, v, k, a) => (v > a[m] ? k : m), 0);
  const igual = total[c];
  if (igual / filas < p.minProporcion) return null;
  // Si otra columna coincide con el referencial las mismas veces, no es "una sola fuente": las fuentes son
  // copias entre sí o del referencial (un cuadro de ofertas iguales; la planilla de la Policía antes de
  // quitar la columna de la convocante).
  if (total.some((v, k) => k !== c && v === igual)) return null;

  const pres = f.presupuestos.find((x) => x.columna === c) ?? null;
  const nombreColumna = (k: number) => {
    const adj = f.presupuestos.filter((y) => y.columna === k && y.cruce === "adjudicado");
    if (adj.length > 1 || (adj.length && d.nombres_fuente[k]?.startsWith("Precios adjudicados"))) {
      return `los precios adjudicados a ${adj.map(nombreEmpresa).join(", ")}${d.nombres_fuente[k] ? ` («${d.nombres_fuente[k]}»)` : ""}`;
    }
    const x = f.presupuestos.find((y) => y.columna === k);
    return x ? `${nombreEmpresa(x)}${x.nombre && x.razon_social && !x.razon_social.toUpperCase().includes(x.nombre.toUpperCase()) ? ` («${x.nombre}»)` : ""}`
      : d.nombres_fuente[k] ? `«${d.nombres_fuente[k]}» (sin RUC en el grafo)` : `la columna ${k + 1} (fuente sin identificar)`;
  };
  const nombreFuente = nombreColumna(c);
  const factor = factorAdjudicado(d.cantidades, d.referenciales, f.items, p.minItemsFactor, p.minProporcion);
  // Solo agrava un factor de 1 o más: el ganador cobra el referencial o algo encima. Un descuento
  // parejo (× 0,8 en la Policía, 464541) es el reajuste proporcional de la subasta a la baja.
  const conFactor = factor && factor.factor >= 1 && factor.items >= p.minItemsFactor && factor.items / factor.cruzados >= p.minProporcion ? factor : null;

  const agravantes: string[] = [];
  if (pres?.gano_aqui) agravantes.push(`${nombreEmpresa(pres)} ganó este llamado: la referencia es su propio presupuesto.`);
  else if (pres?.oferto_aqui) agravantes.push(`${nombreEmpresa(pres)} también ofertó en este llamado: fijó el precio contra el que compitió.`);
  if (pres && pres.ganadas_convocante >= p.minGanadasConvocante) {
    agravantes.push(`${nombreEmpresa(pres)} es contratista de ${f.institucion ?? "la convocante"}: ganó otras ${pres.ganadas_convocante} ` +
      `${pres.ganadas_convocante === 1 ? "licitación" : "licitaciones"}${pres.monto_convocante ? ` (${fmtGs(pres.monto_convocante)})` : ""}.`);
  }
  const derivadas = leerDerivadas(d.derivadas);
  if (derivadas.length) {
    const fmt = (x: Derivada) => x.tipo === "diferencia"
      ? `${nombreColumna(x.columna)} es ${nombreColumna(x.base)} ${x.valor >= 0 ? "+" : "−"} ${fmtGs(Math.abs(x.valor))}`
      : `${nombreColumna(x.columna)} es ${nombreColumna(x.base)} × ${x.valor.toLocaleString("es-PY", { maximumFractionDigits: 4 })}`;
    agravantes.push(`Las fuentes no son independientes: ${derivadas.map((x) => `${fmt(x)} en ${x.filas} de ${x.de} filas`).join("; ")}, con precios distintos en cada ítem.`);
  }
  // Espejo (Yguazú, 459905; San Joaquín, 476140): con tres fuentes, si el referencial es la columna c y
  // las otras dos quedan simétricas, una es 2 × c − la otra. Si la otra es un precio adjudicado (un
  // contrato real), el presupuesto se calculó a partir de los otros dos: no es independiente.
  const tipo = (k: number) => d.tipos_fuente?.[k] || (f.presupuestos.some((x) => x.columna === k && x.cruce === "adjudicado") ? "adjudicado" : "");
  const simC = d.simetricas[c] ?? 0;
  let espejo: { presupuesto: number; base: number; adjudicado: number; filas: number } | null = null;
  if (d.igual.length === 3 && simC >= p.minFilasEspejo) {
    const [j, k] = [0, 1, 2].filter((x) => x !== c);
    const [pr, ad] = tipo(j) === "presupuesto" && tipo(k) === "adjudicado" ? [j, k] : tipo(k) === "presupuesto" && tipo(j) === "adjudicado" ? [k, j] : [-1, -1];
    // Si ya sale como derivada (Policía, 464541: CMGV = Lemuria + 100 y CR = Lemuria + 50), el espejo no agrega nada.
    if (pr >= 0 && !derivadas.some((x) => x.columna === pr)) {
      espejo = { presupuesto: pr, base: c, adjudicado: ad, filas: simC };
      agravantes.push(`El presupuesto de ${nombreColumna(pr)} se calculó con los otros dos: es 2 × ${nombreColumna(c)} − ${nombreColumna(ad)} ` +
        `en ${simC} de ${d.validas} filas comprobadas. No es un presupuesto independiente.`);
    }
  }
  const otraGano = f.presupuestos.find((x) => x.columna !== c && x.gano_aqui);
  if (otraGano) agravantes.push(`${nombreEmpresa(otraGano)}, que dio otro de los presupuestos de la referencia, ganó este llamado.`);
  if (conFactor) {
    const nota = conFactor.aproximado ? " (El OCDS trunca las cantidades: los ítems se cruzaron por la parte entera de la cantidad, con una tolerancia de ±0,002 en el factor.)" : "";
    agravantes.push((conFactor.factor === 1
      ? `El precio adjudicado es el referencial, al guaraní, en ${conFactor.items} de ${conFactor.cruzados} ítems cruzados con el OCDS.`
      : `El precio adjudicado es el referencial ${fmtFactor(conFactor.factor)} en ${conFactor.items} de ${conFactor.cruzados} ítems cruzados con el OCDS: un factor constante.`) + nota);
  }
  let nivel: Nivel = agravantes.length ? "alta" : "media";
  const pocas = filas < p.minFilasPlenas;
  if (pocas) nivel = bajarNivel(nivel);

  const otras = f.presupuestos.filter((x) => x.columna !== c);
  const sim = d.simetricas[c] ?? 0;
  const igualComprobadas = d.igual[c] ?? 0, igualNoProm = igualNo[c] ?? 0;
  const motivos = [
    noProm
      ? `En el dictamen de estimación de costos, el precio referencial es exactamente el de ${nombreFuente} en ${igual} de ${filas} filas (${pct(igual, filas)}): ` +
        `en ${igualComprobadas} de ${d.validas} filas con el promedio comprobado, y en ${igualNoProm} de ${noProm} filas en que el "promedio" declarado ni siquiera es el promedio de las fuentes.`
      : `En el dictamen de estimación de costos, el precio referencial es exactamente el de ${nombreFuente} en ${igual} de ${d.validas} filas ` +
        `con el promedio comprobado (${pct(igual, d.validas)}): el "promedio" no promedia nada.`,
  ];
  if (sim && !espejo) motivos.push(`En ${sim} de esas filas las otras fuentes quedan a la misma distancia por arriba y por abajo de ese precio.`);
  if (d.dispersion != null && d.dispersion < p.maxDispersionIdenticas) {
    motivos.push(`Las fuentes son casi idénticas: en la fila típica la más cara y la más barata difieren en ${(100 * d.dispersion).toLocaleString("es-PY", { maximumFractionDigits: 3 })} % del referencial. Presupuestos de empresas que compiten no suelen coincidir así.`);
  }
  motivos.push(...agravantes);
  if (otras.length) {
    motivos.push(`Las otras fuentes con empresa en el grafo: ${otras.map((x) => nombreEmpresa(x) +
      `${x.ganadas_convocante ? ` (ganó ${x.ganadas_convocante} de la convocante)` : ""}${x.gano_aqui ? " (ganó este llamado)" : x.oferto_aqui ? " (ofertó aquí)" : ""}` +
      `${x.cruce === "adjudicado" ? " (precios de un contrato suyo)" : ""}`).join("; ")}.`);
  }
  if (f.ganadores.length) {
    motivos.push(`${f.numero_oferentes === 1 ? "Único oferente y ganador" : "Ganó"}: ${f.ganadores.map((g) => `${nombreEmpresa(g)}${g.monto ? ` (${fmtGs(g.monto)})` : ""}`).join("; ")}.`);
  }
  const porNombre = f.presupuestos.filter((x) => x.cruce === "nombre" || x.cruce === "palabra");
  if (porNombre.length) {
    motivos.push(`Identificadas por el nombre, sin RUC en el documento: ${porNombre.map((x) => `${nombreEmpresa(x)}${x.nombre ? ` («${x.nombre}»)` : ""}`).join("; ")}. Confirmarlas.`);
  }
  if (pocas) motivos.push(`Solo ${filas} filas comprobadas: pocas para descartar la casualidad. Se baja un nivel.`);
  motivos.push(noProm
    ? "Las filas salen del OCR del escaneo; las que promedian están validadas con su propia aritmética, las que no promedian no tienen esa comprobación: cotejar cada una con el documento antes de concluir."
    : "Las filas salen del OCR del escaneo, validadas con su propia aritmética: cotejar cada una con el documento antes de concluir.");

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
        igual: dictamen.igual, simetricas: dictamen.simetricas, dispersion: dictamen.dispersion ?? null, nombres_fuente: dictamen.nombres_fuente,
        no_promedia: noProm, igual_no_promedia: igualNo },
      columna: c + 1, filas_igual: igual, proporcion: Math.round((1000 * igual) / filas) / 1000,
      derivadas, espejo,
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
