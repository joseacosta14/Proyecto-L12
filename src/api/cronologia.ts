/**
 * Línea de tiempo de una licitación: cómo se llegó a la adjudicación y qué pasó después.
 *
 * Sale del registro OCDS de la DNCP (planificación, llamado, consultas, adendas, apertura,
 * evaluación, adjudicación, protestas, contratos, enmiendas y pagos) y de las sanciones
 * de los oferentes que están en el grafo. El registro se lee del disco si ya se descargó
 * (data/raw/dncp/<id>/record.json o data/raw/dncp/ocds/<ocid>.json); si no, se pide a la API
 * de la DNCP y se guarda.
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Driver } from "neo4j-driver";
import { leer } from "./consultas.js";

export type Etapa =
  | "planificacion" | "convocatoria" | "ofertas" | "evaluacion" | "adjudicacion"
  | "protesta" | "contrato" | "ejecucion" | "sancion";

export interface Documento { titulo: string; url: string; tipo: string | null }

export interface Evento {
  /** AAAA-MM-DD, la fecha local que publica la DNCP. */
  fecha: string;
  etapa: Etapa;
  titulo: string;
  detalle?: string;
  documentos?: Documento[];
  /** Hito principal del proceso (publicación, apertura, adjudicación, firma). */
  hito?: boolean;
  /** Algo que conviene mirar: una sanción vigente, una protesta acogida… */
  atencion?: boolean;
}

export interface SancionOferente {
  ruc: string;
  razon_social: string | null;
  tipo: string;
  desde: string | null;
  hasta: string | null;
  motivo: string | null;
  gano: boolean;
}

const ORDEN_ETAPA: Record<Etapa, number> = {
  planificacion: 0, convocatoria: 1, ofertas: 2, evaluacion: 3, adjudicacion: 4,
  protesta: 5, contrato: 6, ejecucion: 7, sancion: 8,
};

type Obj = Record<string, any>;

const dia = (s: unknown): string | null => (typeof s === "string" && /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : null);
const hora = (s: unknown): string | null => (typeof s === "string" && /T\d{2}:\d{2}/.test(s) ? s.slice(11, 16) : null);
const gs = (n: number) => `Gs ${Math.round(n).toLocaleString("es-PY")}`;
const fechaPy = (d: string) => `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}`;
const plural = (n: number, uno: string, varios: string) => `${n} ${n === 1 ? uno : varios}`;

function diasEntre(a: string, b: string): number {
  return Math.round((Date.parse(b) - Date.parse(a)) / 86_400_000);
}

/** Documentos con URL, sin repetir (el OCDS repite los de la adjudicación en cada adjudicación). */
function documentos(lista: Obj[] | undefined, vistos: Set<string>): (Documento & { fecha: string | null })[] {
  const out: (Documento & { fecha: string | null })[] = [];
  for (const d of lista ?? []) {
    const url = typeof d.url === "string" ? d.url : null;
    if (!url || vistos.has(url)) continue;
    // Las "URL de la convocatoria/adjudicación" son la página del portal, no un documento del proceso.
    if (d.format === "text/html" && /^URL de/i.test(String(d.title ?? ""))) continue;
    vistos.add(url);
    out.push({ titulo: String(d.title ?? "documento"), url, tipo: d.documentTypeDetails ?? null, fecha: dia(d.datePublished) });
  }
  return out;
}

/** Agrupa documentos por fecha. */
function porFecha<T extends { fecha: string | null }>(xs: T[]): Map<string, T[]> {
  const m = new Map<string, T[]>();
  for (const x of xs) {
    if (!x.fecha) continue;
    m.set(x.fecha, [...(m.get(x.fecha) ?? []), x]);
  }
  return m;
}

function tiposDe(docs: Documento[]): string {
  const tipos = [...new Set(docs.map((d) => d.tipo ?? d.titulo))];
  return tipos.length <= 3 ? tipos.join(", ") : `${tipos.slice(0, 3).join(", ")} y otros`;
}

const sinFecha = ({ fecha: _f, ...d }: Documento & { fecha: string | null }): Documento => d;

const TIPO_SANCION: Record<string, string> = { amonestacion: "Amonestación", multa: "Multa", inhabilitacion: "Inhabilitación" };

/** Documentos de evaluación (los demás de la adjudicación van con la adjudicación). */
const DE_EVALUACION = /informe de evaluaci|cuadro comparativo|acta de apertura|evaluaci[oó]n|cco/i;

/** "Escrito de Protesta" / "Protestante: X" → "Protesta de X". */
function tituloQueja(eventos: Obj[]): { clase: string; quien: string | null } {
  const textos = eventos.map((e) => `${e.type ?? ""} ${e.description ?? ""}`).join(" | ");
  const clase = /investigaci/i.test(textos) && !/protesta/i.test(textos) ? "Investigación de la DNCP"
    : /reconsideraci/i.test(textos) && !/protesta/i.test(textos) ? "Pedido de reconsideración"
      : /denuncia/i.test(textos) && !/protesta/i.test(textos) ? "Denuncia" : "Protesta";
  const quien = textos.match(/Protestante:\s*([^|]+?)\s*(?:\||$)/i)?.[1]
    ?? textos.match(/Denunciante:\s*([^|]+?)\s*(?:\||$)/i)?.[1] ?? null;
  return { clase, quien };
}

/**
 * Arma la línea de tiempo a partir del compiledRelease del OCDS. Función pura.
 * `sanciones`: sanciones de los oferentes (del grafo). Solo entran las que se superponen con el proceso.
 */
export function armarCronologia(cr: Obj, sanciones: SancionOferente[] = [], nOferentes?: number | null): Evento[] {
  const ev: Evento[] = [];
  const vistos = new Set<string>();
  const t: Obj = cr.tender ?? {};
  const add = (e: Evento | null) => { if (e && e.fecha) ev.push(e); };

  // --- Planificación y convocatoria ---------------------------------------------------
  const pac = dia(cr.planning?.estimatedDate);
  if (pac) add({ fecha: pac, etapa: "planificacion", titulo: "Fecha estimada en el Programa Anual de Contrataciones" });

  const pub = dia(t.datePublished);
  const docsLlamado = porFecha(documentos(t.documents, vistos));
  if (pub) {
    const partes = [
      t.procurementMethodDetails ?? null,
      typeof t.value?.amount === "number" ? `monto estimado ${gs(t.value.amount)}` : null,
      t.tenderPeriod?.durationInDays ? `${t.tenderPeriod.durationInDays} días para ofertar` : null,
    ].filter(Boolean);
    add({
      fecha: pub, etapa: "convocatoria", titulo: "Publicación del llamado", hito: true,
      detalle: partes.length ? partes.join(" · ") : undefined,
      documentos: docsLlamado.get(pub)?.map(sinFecha),
    });
    docsLlamado.delete(pub);
  }
  const consultas: Obj[] = t.enquiries ?? [];
  if (consultas.length) {
    const fechas = consultas.map((c) => dia(c.date)).filter((x): x is string => !!x).sort();
    const sinResp = consultas.filter((c) => !c.dateAnswered && !c.answer).length;
    if (fechas.length) {
      add({
        fecha: fechas[0], etapa: "convocatoria",
        titulo: `Consultas de los interesados: ${plural(consultas.length, "pregunta", "preguntas")}`,
        detalle: `Del ${fechaPy(fechas[0])} al ${fechaPy(fechas[fechas.length - 1])}${sinResp ? `; ${sinResp} sin respuesta registrada` : ""}.`,
      });
    }
  }
  // El acta de apertura va con el evento de la apertura, no como un documento suelto del llamado.
  const apertura = dia(t.bidOpening?.date);
  const esActa = (d: Documento) => /acta de apertura/i.test(`${d.tipo ?? ""} ${d.titulo}`);
  const actas = apertura ? (docsLlamado.get(apertura) ?? []).filter(esActa) : [];
  if (apertura && actas.length) {
    const resto = (docsLlamado.get(apertura) ?? []).filter((d) => !esActa(d));
    if (resto.length) docsLlamado.set(apertura, resto); else docsLlamado.delete(apertura);
  }
  const finConsultas = dia(t.enquiryPeriod?.endDate);
  if (finConsultas) add({ fecha: finConsultas, etapa: "convocatoria", titulo: "Cierre del período de consultas" });
  for (const [fecha, docs] of docsLlamado) {
    add({
      fecha, etapa: docs.every(esActa) ? "ofertas" : "convocatoria",
      titulo: docs.length === 1 ? (docs[0].tipo ?? "Documento de la convocatoria") : `Documentos de la convocatoria: ${tiposDe(docs)}`,
      documentos: docs.map(sinFecha),
    });
  }

  // --- Ofertas ------------------------------------------------------------------------
  const finOfertas = dia(t.tenderPeriod?.endDate);
  if (finOfertas && finOfertas !== apertura) add({ fecha: finOfertas, etapa: "ofertas", titulo: "Cierre de recepción de ofertas" });
  if (apertura) {
    const h = hora(t.bidOpening?.date);
    add({
      fecha: apertura, etapa: "ofertas", titulo: "Apertura de ofertas", hito: true,
      detalle: [typeof nOferentes === "number" ? plural(nOferentes, "oferente", "oferentes") : null, h ? `a las ${h}` : null].filter(Boolean).join(" · ") || undefined,
      documentos: actas.length ? actas.map(sinFecha) : undefined,
    });
  }

  // --- Evaluación y adjudicación --------------------------------------------------------
  const awards: Obj[] = cr.awards ?? [];
  const docsAdj = documentos(awards.flatMap((a) => a.documents ?? []), vistos);
  const docsAdjPorFecha = porFecha(docsAdj);
  const adjPorFecha = new Map<string, Obj[]>();
  for (const a of awards) {
    const f = dia(a.date);
    if (f) adjPorFecha.set(f, [...(adjPorFecha.get(f) ?? []), a]);
  }
  for (const [fecha, as] of adjPorFecha) {
    const activas = as.filter((a) => a.status !== "cancelled" && a.status !== "unsuccessful");
    const proveedores = new Set(activas.flatMap((a) => (a.suppliers ?? []).map((s: Obj) => s.id ?? s.name)));
    const total = activas.reduce((s, a) => s + (typeof a.value?.amount === "number" ? a.value.amount : 0), 0);
    const canceladas = as.length - activas.length;
    const docs = docsAdjPorFecha.get(fecha) ?? [];
    docsAdjPorFecha.delete(fecha);
    add({
      fecha, etapa: "adjudicacion", hito: activas.length > 0,
      titulo: activas.length ? "Adjudicación" : "Adjudicaciones canceladas o desiertas",
      detalle: [
        activas.length ? `${plural(activas.length, "adjudicación", "adjudicaciones")} a ${plural(proveedores.size, "proveedor", "proveedores")}${total ? ` por ${gs(total)}` : ""}` : null,
        canceladas ? `${canceladas} cancelada(s) o desierta(s)` : null,
      ].filter(Boolean).join(" · "),
      documentos: docs.length ? docs.map(sinFecha) : undefined,
    });
  }
  for (const [fecha, docs] of docsAdjPorFecha) {
    const evaluacion = docs.every((d) => DE_EVALUACION.test(`${d.tipo ?? ""} ${d.titulo}`));
    add({
      fecha, etapa: evaluacion ? "evaluacion" : "adjudicacion",
      titulo: docs.length === 1 ? (docs[0].tipo ?? docs[0].titulo) : tiposDe(docs),
      documentos: docs.map(sinFecha),
    });
  }

  // --- Protestas, reconsideraciones e investigaciones de la DNCP -------------------------------
  for (const q of cr.complaints ?? []) {
    const eventos: Obj[] = (q.events ?? []).filter((e: Obj) => dia(e.period?.startDate))
      .sort((a: Obj, b: Obj) => String(a.period.startDate).localeCompare(String(b.period.startDate)));
    if (!eventos.length) continue;
    const { clase, quien } = tituloQueja(eventos);
    const inicio = dia(eventos[0].period.startDate)!;
    const cierre = [...eventos].reverse().find((e) => /cierre/i.test(`${e.type} ${e.description}`));
    const fin = cierre ? dia(cierre.period.startDate) : null;
    add({
      fecha: inicio, etapa: "protesta",
      titulo: quien ? `${clase} de ${quien}` : clase,
      detalle: fin ? `Cerrada el ${fechaPy(fin)} (${plural(diasEntre(inicio, fin), "día", "días")}).` : "Sin cierre registrado.",
    });
    for (const d of documentos(q.documents, vistos)) {
      if (!d.fecha) continue;
      const n = d.titulo.match(/(\d+)_(\d{2})\.pdf$/i);
      add({
        fecha: d.fecha, etapa: "protesta",
        titulo: n ? `Resolución DNCP N° ${n[1]}/${n[2]}${quien ? ` (${clase.toLowerCase()} de ${quien})` : ""}` : (d.tipo ?? d.titulo),
        documentos: [sinFecha(d)],
      });
    }
  }

  // --- Contratos y ejecución -------------------------------------------------------------
  const contratos: Obj[] = cr.contracts ?? [];
  const firmas = new Map<string, Obj[]>();
  for (const k of contratos) {
    const f = dia(k.dateSigned);
    if (f) firmas.set(f, [...(firmas.get(f) ?? []), k]);
  }
  const docsContr = porFecha(documentos(contratos.flatMap((k) => k.documents ?? []), vistos));
  for (const [fecha, ks] of firmas) {
    const total = ks.reduce((s, k) => s + (typeof k.value?.amount === "number" ? k.value.amount : 0), 0);
    const docs = docsContr.get(fecha) ?? [];
    docsContr.delete(fecha);
    add({
      fecha, etapa: "contrato", hito: true,
      titulo: ks.length === 1 ? "Firma del contrato" : `Firma de ${ks.length} contratos`,
      detalle: total ? `Por ${gs(total)}` : undefined,
      documentos: docs.length ? docs.map(sinFecha) : undefined,
    });
  }
  for (const [fecha, docs] of docsContr) {
    add({ fecha, etapa: "contrato", titulo: docs.length === 1 ? (docs[0].tipo ?? docs[0].titulo) : `Documentos de contratos: ${tiposDe(docs)}`, documentos: docs.map(sinFecha) });
  }
  const enmiendas = new Map<string, string[]>();
  for (const k of contratos) {
    for (const a of k.amendments ?? []) {
      const f = dia(a.date);
      if (f) enmiendas.set(f, [...(enmiendas.get(f) ?? []), String(a.description ?? "Enmienda")]);
    }
  }
  for (const [fecha, ds] of enmiendas) {
    const tipos = [...new Set(ds)];
    add({
      fecha, etapa: "contrato",
      titulo: ds.length === 1 ? `Enmienda: ${ds[0]}` : `${ds.length} enmiendas: ${tipos.slice(0, 3).join(", ")}${tipos.length > 3 ? "…" : ""}`,
    });
  }
  const pagos = contratos.flatMap((k) => k.implementation?.transactions ?? [])
    .map((x: Obj) => ({ f: dia(x.date), m: typeof x.value?.amount === "number" ? x.value.amount : 0 }))
    .filter((x): x is { f: string; m: number } => !!x.f)
    .sort((a, b) => a.f.localeCompare(b.f));
  if (pagos.length) {
    const total = pagos.reduce((s, x) => s + x.m, 0);
    add({
      fecha: pagos[0].f, etapa: "ejecucion",
      titulo: `Pagos: ${plural(pagos.length, "pago", "pagos")} por ${gs(total)}`,
      detalle: `Del ${fechaPy(pagos[0].f)} al ${fechaPy(pagos[pagos.length - 1].f)}.`,
    });
  }
  const finContratos = contratos.map((k) => dia(k.period?.endDate)).filter((x): x is string => !!x).sort();
  if (finContratos.length) {
    add({ fecha: finContratos[finContratos.length - 1], etapa: "ejecucion", titulo: "Fin previsto del último contrato" });
  }

  // --- Sanciones de los oferentes que se cruzan con el proceso --------------------------------
  const fechas = ev.map((e) => e.fecha).sort();
  if (fechas.length) {
    const desde = pub ?? fechas[0];
    const hasta = fechas[fechas.length - 1];
    const adjudicacion = [...adjPorFecha.keys()].sort()[0] ?? null;
    for (const s of sanciones) {
      const ini = dia(s.desde);
      if (!ini) continue;
      const fin = dia(s.hasta);
      const inhab = /inhabilit/i.test(s.tipo);
      // Puntual (amonestación, multa): dentro del proceso. Inhabilitación: si el período se superpone.
      const cruza = inhab ? ini <= hasta && (fin ?? "9999") >= desde : ini >= desde && ini <= hasta;
      if (!cruza) continue;
      const vigenteAlAdjudicar = inhab && !!adjudicacion && ini <= adjudicacion && (fin ?? "9999") >= adjudicacion;
      const quien = s.razon_social ?? s.ruc;
      add({
        fecha: ini, etapa: "sancion",
        titulo: inhab ? `Inhabilitación de ${quien}` : `${TIPO_SANCION[s.tipo.toLowerCase()] ?? s.tipo} a ${quien}`,
        detalle: [
          inhab ? (fin ? `Hasta el ${fechaPy(fin)}` : "Sin fecha de fin registrada") : null,
          s.gano ? "fue adjudicada en esta licitación" : "ofertó en esta licitación",
          vigenteAlAdjudicar ? "estaba vigente el día de la adjudicación" : null,
          s.motivo ? s.motivo.trim().slice(0, 160) : null,
        ].filter(Boolean).join(" · "),
        atencion: vigenteAlAdjudicar && s.gano,
      });
    }
  }

  return ev.sort((a, b) => a.fecha.localeCompare(b.fecha) || ORDEN_ETAPA[a.etapa] - ORDEN_ETAPA[b.etapa]);
}

// --- Registro OCDS: disco o API de la DNCP -----------------------------------------------------

export const URL_REGISTRO = (ocid: string) => `https://www.contrataciones.gov.py/datos/api/v3/doc/ocds/record/${encodeURIComponent(ocid)}`;

export interface OpcionesOcds {
  /** Carpeta de los datos crudos de la DNCP (por omisión data/raw/dncp). */
  dir: string;
  /** Descarga un JSON; por omisión fetch con 30 s de espera. Se puede reemplazar en las pruebas. */
  descargar?: (url: string) => Promise<unknown>;
}

async function descargarJson(url: string): Promise<unknown> {
  const r = await fetch(url, { signal: AbortSignal.timeout(30_000), headers: { Accept: "application/json" } });
  if (!r.ok) throw new Error(`la DNCP respondió ${r.status}`);
  return r.json();
}

function compiledDe(doc: unknown, ocid: string): Obj | null {
  const recs = (doc as Obj)?.records;
  if (!Array.isArray(recs)) return null;
  const r = recs.find((x: Obj) => x?.ocid === ocid) ?? null;
  return r?.compiledRelease ?? null;
}

async function leerJson(archivo: string): Promise<unknown | null> {
  try { return JSON.parse(await readFile(archivo, "utf8")); } catch { return null; }
}

export interface Registro { compiled: Obj; archivo: string; url: string; descargado: boolean }

/** El registro OCDS de la licitación: primero del disco, si no de la API (y se guarda). */
export async function registroOcds(ocid: string, idLlamado: string | null, op: OpcionesOcds): Promise<Registro> {
  const url = URL_REGISTRO(ocid);
  const candidatos = [
    ...(idLlamado && /^\d{1,12}$/.test(idLlamado) ? [join(op.dir, idLlamado, "record.json")] : []),
    join(op.dir, "ocds", `${ocid}.json`),
  ];
  for (const archivo of candidatos) {
    const c = compiledDe(await leerJson(archivo), ocid);
    if (c) return { compiled: c, archivo, url, descargado: false };
  }
  const doc = await (op.descargar ?? descargarJson)(url);
  const c = compiledDe(doc, ocid);
  if (!c) throw new Error("la DNCP no devolvió el registro de esta licitación");
  const archivo = join(op.dir, "ocds", `${ocid}.json`);
  await mkdir(join(op.dir, "ocds"), { recursive: true });
  await writeFile(archivo, JSON.stringify(doc));
  return { compiled: c, archivo, url, descargado: true };
}

// --- Consulta para la API ----------------------------------------------------------------------

interface FilaLic {
  ocid: string; id_llamado: string | null; fecha_publicacion: unknown; numero_oferentes: number | null;
  adjudicaciones: { fecha: unknown; firma: unknown; monto: number | null }[];
  sanciones: SancionOferente[];
}

export async function cronologiaLicitacion(driver: Driver, ocid: string, op: OpcionesOcds) {
  const [l] = await leer<FilaLic>(driver, `
    MATCH (l:Licitacion {ocid: $ocid})
    RETURN l.ocid AS ocid, l.id_llamado AS id_llamado, toString(l.fecha_publicacion) AS fecha_publicacion,
           coalesce(l.numero_oferentes, COUNT { (:Empresa)-[:OFERTO_EN]->(l) }) AS numero_oferentes,
           COLLECT { MATCH (l)-[:TIENE_ADJUDICACION]->(a:Adjudicacion)
                     RETURN {fecha: toString(a.fecha_adjudicacion), firma: toString(a.fecha_firma_contrato), monto: a.monto_adjudicado} } AS adjudicaciones,
           COLLECT { MATCH (e:Empresa)-[:OFERTO_EN]->(l) MATCH (e)-[:SANCIONADA]->(s:Sancion)
                     RETURN {ruc: e.ruc, razon_social: e.razon_social, tipo: s.tipo, desde: toString(s.desde), hasta: toString(s.hasta), motivo: s.motivo,
                             gano: EXISTS { (e)-[:ADJUDICADA_EN]->(:Adjudicacion)<-[:TIENE_ADJUDICACION]-(l) }} } AS sanciones`,
  { ocid });
  if (!l) return null;
  const n = l.numero_oferentes === null ? null : Number(l.numero_oferentes);
  try {
    const reg = await registroOcds(ocid, l.id_llamado, op);
    return {
      ocid, completa: true,
      fuente: { url: reg.url, descargado: reg.descargado },
      eventos: armarCronologia(reg.compiled, l.sanciones, n),
    };
  } catch (e) {
    // Sin el registro: lo que hay en el grafo (publicación, adjudicaciones y firmas).
    const cr = {
      tender: { datePublished: l.fecha_publicacion },
      awards: l.adjudicaciones.map((a) => ({ date: a.fecha, status: "active", value: { amount: a.monto } })),
      contracts: l.adjudicaciones.filter((a) => a.firma).map((a) => ({ dateSigned: a.firma })),
    };
    return {
      ocid, completa: false,
      aviso: `No se pudo obtener el registro completo de la DNCP (${(e as Error).message}). Se muestra solo lo que está en el grafo.`,
      fuente: { url: URL_REGISTRO(ocid), descargado: false },
      eventos: armarCronologia(cr, l.sanciones, n),
    };
  }
}
