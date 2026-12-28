/**
 * Ranking de licitaciones por puntaje de riesgo y reporte de una licitación:
 * qué alertas la afectan, cuánto suma cada una y por qué, y el contexto de su
 * institución y sus oferentes. El reporte en Markdown sale de `reporteMarkdown`,
 * que es una función pura.
 */
import neo4j, { type Driver } from "neo4j-driver";
import { fmtGs } from "../detectores/umbrales.js";
import { ALCANCE_PLENO, FACTOR_NIVEL, PESOS, type Aporte } from "./puntaje.js";

export const AVISO =
  "Este reporte reúne señales de riesgo calculadas automáticamente con datos públicos. No afirma que haya " +
  "irregularidades ni acusa a ninguna persona o empresa: indica qué conviene revisar primero. Cada señal tiene " +
  "explicaciones legítimas posibles y debe verificarse en los documentos del llamado antes de sacar conclusiones.";

async function leer<T>(driver: Driver, q: string, p: Record<string, unknown> = {}): Promise<T[]> {
  const s = driver.session({ defaultAccessMode: neo4j.session.READ });
  try {
    return (await s.run(q, p)).records.map((x) => x.toObject() as T);
  } finally {
    await s.close();
  }
}

// --- Ranking --------------------------------------------------------------------

export interface FiltrosRanking {
  limite: number;
  desde: number;
  /** id_dncp de la institución convocante. */
  institucion?: string;
  /** Solo licitaciones en las que suma este detector. */
  detector?: string;
  /** Mínimo de familias distintas que suman (señales que convergen). */
  familias?: number;
  /** Año de publicación. */
  anio?: number;
  /**
   * Una fila por caso: de las licitaciones cuyo aporte principal sale del mismo
   * caso (el mismo par de empresas en A1, la misma persona en D1…), solo la de
   * mayor puntaje, con cuántas más hay.
   */
  agrupar?: boolean;
}

export interface FilaRanking {
  ocid: string;
  elementId: string;
  titulo: string | null;
  institucion: string | null;
  institucion_id: string | null;
  modalidad: string | null;
  fecha_publicacion: string | null;
  monto_estimado: number | null;
  puntaje: number;
  familias: string[];
  detectores: string[];
  /** Caso del aporte principal y cuántas licitaciones del ranking (con los filtros) comparten ese caso. */
  caso: string | null;
  n_caso: number;
}

export async function ranking(driver: Driver, f: FiltrosRanking) {
  const where = `
    WHERE l.riesgo_puntaje > 0
      AND ($detector IS NULL OR $detector IN l.riesgo_detectores)
      AND ($familias IS NULL OR size(l.riesgo_familias) >= $familias)
      AND ($anio IS NULL OR l.fecha_publicacion.year = $anio)
      AND ($institucion IS NULL OR EXISTS { (:Institucion {id_dncp: $institucion})-[:CONVOCA]->(l) })`;
  const p = {
    detector: f.detector ?? null, institucion: f.institucion ?? null,
    familias: f.familias ? neo4j.int(f.familias) : null, anio: f.anio ? neo4j.int(f.anio) : null,
  };
  // Con los filtros aplicados, cada licitación queda con su caso y el tamaño de ese caso;
  // al agrupar, solo la primera de cada caso. Sin caso (ninguna señal suma) es su propio caso.
  const base = `
    MATCH (l:Licitacion) ${where}
    WITH l ORDER BY l.riesgo_puntaje DESC, size(l.riesgo_familias) DESC, l.ocid
    WITH coalesce(l.riesgo_caso, l.ocid) AS caso, collect(l) AS ls
    UNWIND (CASE WHEN $agrupar THEN ls[0..1] ELSE ls END) AS l
    WITH l, caso, size(ls) AS n_caso`;
  const q = { ...p, agrupar: Boolean(f.agrupar) };
  const [{ total }] = await leer<{ total: number }>(driver, `${base} RETURN count(l) AS total`, q);
  const licitaciones = await leer<FilaRanking>(driver, `
    ${base}
    ORDER BY l.riesgo_puntaje DESC, size(l.riesgo_familias) DESC, l.ocid SKIP $desde LIMIT $limite
    OPTIONAL MATCH (i:Institucion)-[:CONVOCA]->(l)
    RETURN l.ocid AS ocid, elementId(l) AS elementId, l.titulo AS titulo, i.nombre AS institucion, i.id_dncp AS institucion_id,
           l.modalidad AS modalidad, toString(date(l.fecha_publicacion)) AS fecha_publicacion, l.monto_estimado AS monto_estimado,
           l.riesgo_puntaje AS puntaje, l.riesgo_familias AS familias, l.riesgo_detectores AS detectores,
           l.riesgo_caso AS caso, n_caso`,
  { ...q, desde: neo4j.int(f.desde), limite: neo4j.int(f.limite) });
  return { total, desde: f.desde, limite: f.limite, agrupado: Boolean(f.agrupar), licitaciones };
}

// --- Reporte de una licitación ----------------------------------------------------

interface AlertaDetalle {
  id: string; detector: string; nivel: string; titulo: string; motivos: string[]; fuentes: string[];
  sujeto_tipo: string; sujeto_clave: string; n_licitaciones?: number; generada?: string | null;
}

export interface AporteDetallado extends Aporte {
  motivos: string[];
  fuentes: string[];
  n_licitaciones: number;
  /** Cuándo corrió el detector que generó la alerta. */
  generada?: string | null;
}

export interface ReporteLicitacion {
  licitacion: {
    ocid: string; elementId: string; id_llamado: string | null; titulo: string | null; modalidad: string | null;
    estado: string | null; fecha_publicacion: string | null; monto_estimado: number | null; moneda: string | null;
    institucion: string | null; institucion_id: string | null; fuente: string | null;
    /** Enlace al llamado en el portal de la DNCP y fecha en que se cargó al grafo. */
    url?: string | null; fecha_carga?: string | null;
  };
  puntaje: number;
  familias: string[];
  /** Puesto en el ranking (1 = mayor puntaje) y total de licitaciones con puntaje. */
  posicion: number | null;
  total_con_puntaje: number;
  calculado: string | null;
  desglose: AporteDetallado[];
  oferentes: { ruc: string; razon_social: string | null; gano: boolean; monto_adjudicado: number | null }[];
  /** Alertas sobre la institución (B2, B6…) que no suman pero ayudan a leer el caso. */
  contexto_institucion: AlertaDetalle[];
  /** Otras alertas de los oferentes, sobre otras licitaciones u otros vínculos. */
  antecedentes_oferentes: (AlertaDetalle & { empresa: string })[];
  aviso: string;
}

export async function reporteLicitacion(driver: Driver, ocid: string): Promise<ReporteLicitacion | null> {
  const [f] = await leer<{
    l: ReporteLicitacion["licitacion"]; puntaje: number | null; familias: string[] | null; desglose: string | null;
    calculado: string | null; posicion: number | null; total: number;
    alertas: AlertaDetalle[]; oferentes: ReporteLicitacion["oferentes"];
    contexto: AlertaDetalle[]; antecedentes: (AlertaDetalle & { empresa: string })[];
  }>(driver, `
    MATCH (l:Licitacion {ocid: $ocid})
    OPTIONAL MATCH (i:Institucion)-[:CONVOCA]->(l)
    WITH l, i, COUNT { MATCH (x:Licitacion) WHERE x.riesgo_puntaje > 0 } AS total,
         CASE WHEN l.riesgo_puntaje > 0
              THEN COUNT { MATCH (x:Licitacion) WHERE x.riesgo_puntaje > l.riesgo_puntaje } + 1 END AS posicion
    RETURN {ocid: l.ocid, elementId: elementId(l), id_llamado: l.id_llamado, titulo: l.titulo, modalidad: l.modalidad,
            estado: l.estado, fecha_publicacion: toString(date(l.fecha_publicacion)), monto_estimado: l.monto_estimado,
            moneda: l.moneda, institucion: i.nombre, institucion_id: i.id_dncp, fuente: l.fuente,
            url: l.url, fecha_carga: toString(l.fecha_carga)} AS l,
           l.riesgo_puntaje AS puntaje, l.riesgo_familias AS familias, l.riesgo_desglose AS desglose,
           toString(l.riesgo_calculado) AS calculado, posicion, total,
           COLLECT { MATCH (a:Alerta)-[:AFECTA]->(l)
                     RETURN a {.id, .detector, .nivel, .titulo, .motivos, .fuentes, .sujeto_tipo, .sujeto_clave,
                               n_licitaciones: COUNT { (a)-[:AFECTA]->() }, generada: toString(a.generada)} } AS alertas,
           COLLECT { MATCH (e:Empresa)-[:OFERTO_EN]->(l)
                     RETURN DISTINCT {ruc: e.ruc, razon_social: e.razon_social,
                       gano: EXISTS { (l)-[:TIENE_ADJUDICACION]->(:Adjudicacion)<-[:ADJUDICADA_EN]-(e) },
                       monto_adjudicado: reduce(t = null, m IN COLLECT { MATCH (l)-[:TIENE_ADJUDICACION]->(:Adjudicacion)<-[r:ADJUDICADA_EN]-(e) RETURN r.monto } |
                                                CASE WHEN m IS NULL THEN t ELSE coalesce(t, 0) + m END)} } AS oferentes,
           COLLECT { MATCH (a:Alerta)-[:SENALA]->(i) WHERE NOT (a)-[:AFECTA]->(l)
                     RETURN a {.id, .detector, .nivel, .titulo, .motivos, .fuentes, .sujeto_tipo, .sujeto_clave} } AS contexto,
           COLLECT { MATCH (e:Empresa)-[:OFERTO_EN]->(l)
                     MATCH (a:Alerta)-[:INVOLUCRA]->(e) WHERE NOT (a)-[:AFECTA]->(l)
                     WITH DISTINCT a, e ORDER BY CASE a.nivel WHEN 'alta' THEN 0 WHEN 'media' THEN 1 ELSE 2 END, a.id LIMIT 30
                     RETURN a {.id, .detector, .nivel, .titulo, .motivos, .fuentes, .sujeto_tipo, .sujeto_clave, empresa: e.ruc} } AS antecedentes`,
  { ocid });
  if (!f) return null;

  const porId = new Map(f.alertas.map((a) => [a.id, a]));
  let aportes: Aporte[] = [];
  try { aportes = f.desglose ? JSON.parse(f.desglose) as Aporte[] : []; } catch { aportes = []; }
  const desglose: AporteDetallado[] = aportes.map((x) => {
    const a = porId.get(x.alerta);
    return { ...x, motivos: a?.motivos ?? [], fuentes: a?.fuentes ?? [], n_licitaciones: a?.n_licitaciones ?? 1, generada: a?.generada ?? null };
  });

  return {
    licitacion: f.l,
    puntaje: f.puntaje ?? 0,
    familias: f.familias ?? [],
    posicion: f.posicion,
    total_con_puntaje: f.total,
    calculado: f.calculado,
    desglose,
    oferentes: [...f.oferentes].sort((a, b) => Number(b.gano) - Number(a.gano) || a.ruc.localeCompare(b.ruc)),
    contexto_institucion: f.contexto,
    antecedentes_oferentes: f.antecedentes,
    aviso: AVISO,
  };
}

// --- Markdown -------------------------------------------------------------------

const FAMILIAS: Record<string, string> = {
  A: "competencia y colusión", B: "proceso y precio", C: "proveedor", D: "conflicto de interés",
};

const ESTADO: Record<string, string> = {
  suma: "suma", ya_contada: "ya contada", mismo_grupo: "mismo grupo", contexto: "contexto", sin_peso: "sin peso",
};

/** Escapa lo mínimo para que un texto de los datos no rompa la tabla ni el formato. */
const md = (s: string | null | undefined) => (s ?? "").replace(/\|/g, "\\|").replace(/([*_`[\]<>])/g, "\\$1").replace(/\s+/g, " ").trim();

/**
 * Oculta los números de cédula que aparecen en los motivos ("cédula 1234567" → "cédula ****567").
 * El RUC de los proveedores es público en la DNCP y se deja.
 */
export const ocultarCedulas = (s: string) => s.replace(/(c[ée]dula\s+(?:n[º°.]?\s*)?)(\d(?:[\d.]*\d)?)/gi, (_m, pre: string, num: string) => {
  const d = num.replace(/\D/g, "");
  return `${pre}${"*".repeat(Math.max(d.length - 3, 1))}${d.slice(-3)}`;
});

/**
 * Reporte en Markdown, listo para compartir con quien vaya a revisar el caso.
 * Salvo `conCedulas`, oculta las cédulas de las personas. Función pura.
 */
export function reporteMarkdown(r: ReporteLicitacion, { conCedulas = false } = {}): string {
  const l = r.licitacion;
  const L: string[] = [];
  L.push(`# Reporte de riesgo: ${md(l.titulo ?? l.ocid)}`, "");
  L.push(`> ${AVISO}`, "");
  L.push("## Licitación", "");
  L.push(`- **OCID:** ${md(l.ocid)}${l.id_llamado ? ` (ID de llamado ${md(l.id_llamado)})` : ""}`);
  L.push(`- **Institución:** ${md(l.institucion ?? "sin dato")}`);
  L.push(`- **Modalidad:** ${md(l.modalidad ?? "sin dato")} · **Estado:** ${md(l.estado ?? "sin dato")}`);
  L.push(`- **Publicada:** ${l.fecha_publicacion ?? "sin dato"} · **Monto estimado:** ${l.moneda && l.moneda !== "PYG" ? `${l.monto_estimado ?? "?"} ${l.moneda}` : fmtGs(l.monto_estimado)}`);
  L.push(`- **Fuente:** ${md(l.fuente ?? "DNCP (OCDS)")}`, "");

  L.push("## Puntaje", "");
  if (r.puntaje > 0) {
    L.push(`**${r.puntaje} puntos**, puesto ${r.posicion} de ${r.total_con_puntaje} licitaciones con puntaje. ` +
      `Señales de ${r.familias.length} familia(s): ${r.familias.map((x) => `${x} (${FAMILIAS[x]})`).join(", ")}.`);
  } else {
    L.push("Ninguna señal suma puntos para esta licitación.");
  }
  L.push("", `Cálculo: Σ puntos del detector × factor del nivel (alta ${FACTOR_NIVEL.alta}, media ${FACTOR_NIVEL.media}, baja ${FACTOR_NIVEL.baja}) × alcance. ` +
    `Cada detector suma una vez; los de un mismo grupo (co-ofertas: A3, A4, A6; dominio de la institución: A2, C2; declaraciones: D2, D4, D5) también. ` +
    `Las señales sobre un conjunto de más de ${ALCANCE_PLENO} licitaciones se reparten. Calculado el ${r.calculado?.slice(0, 10) ?? "—"}.`, "");

  if (r.desglose.length) {
    L.push("| Detector | Nivel | Señal | Cuenta | Puntos |", "|---|---|---|---|---|");
    for (const x of r.desglose) {
      L.push(`| ${x.detector} | ${x.nivel} | ${md(x.titulo)} | ${md(x.explicacion)} | ${x.estado === "suma" ? x.puntos : `0 (${ESTADO[x.estado]})`} |`);
    }
    L.push("");
    L.push("## Por qué se activó cada señal", "");
    for (const x of r.desglose) {
      L.push(`### ${x.detector} · ${md(x.titulo)} (${x.nivel})`, "");
      for (const m of x.motivos) L.push(`- ${md(m)}`);
      if (x.n_licitaciones > 1) L.push(`- La señal abarca ${x.n_licitaciones} licitaciones.`);
      if (x.fuentes.length) L.push(`- Fuentes: ${x.fuentes.map(md).join("; ")}.`);
      L.push(`- Alerta: \`${x.alerta.replace(/`/g, "")}\``, "");
    }
  }

  L.push("## Oferentes", "");
  if (r.oferentes.length) {
    L.push("| RUC | Razón social | Ganó | Monto adjudicado |", "|---|---|---|---|");
    for (const o of r.oferentes) L.push(`| ${md(o.ruc)} | ${md(o.razon_social)} | ${o.gano ? "sí" : "no"} | ${o.gano ? fmtGs(o.monto_adjudicado) : ""} |`);
  } else {
    L.push("Sin oferentes en los datos.");
  }
  L.push("");

  if (r.contexto_institucion.length) {
    L.push("## Contexto de la institución (no suma)", "");
    for (const a of r.contexto_institucion) L.push(`- **${a.detector} (${a.nivel}):** ${md(a.titulo)}. ${md(a.motivos[0])}`);
    L.push("");
  }
  if (r.antecedentes_oferentes.length) {
    L.push("## Otras señales de los oferentes (no suman)", "");
    for (const a of r.antecedentes_oferentes) L.push(`- **${a.detector} (${a.nivel})**, ${md(a.empresa)}: ${md(a.titulo)}`);
    L.push("");
  }

  L.push("## Qué verificar", "");
  const dets = new Set(r.desglose.filter((x) => x.estado !== "contexto").map((x) => x.detector));
  for (const [d, texto] of Object.entries(VERIFICAR)) if (dets.has(d)) L.push(`- ${texto}`);
  L.push("- Los documentos del llamado en el portal de la DNCP (pliego, actas de apertura y evaluación, resolución de adjudicación).", "");
  const texto = L.join("\n");
  return conCedulas ? texto : ocultarCedulas(texto);
}

/** Qué mirar en los documentos según el detector. */
export const VERIFICAR: Record<string, string> = {
  A1: "A1: si las empresas que comparten contacto, dirección o persona tienen los mismos dueños o representantes (registro de proveedores).",
  A2: "A2: si el llamado tuvo difusión suficiente y por qué no se presentaron otros oferentes.",
  A3: "A3: el orden de las victorias del grupo y si los precios de los perdedores son de cobertura.",
  A4: "A4: las ofertas de la empresa que pierde siempre: si están completas o son descalificadas por formalidades.",
  A6: "A6: si el rubro tiene de verdad pocos proveedores en el país.",
  A7: "A7: la difusión del llamado, las consultas, quiénes compraron o descargaron el pliego sin ofertar y si los requisitos dejaban afuera a otros.",
  B1: "B1: la justificación del plazo corto y si hubo consultas o aclaraciones.",
  B3: "B3: si los llamados del grupo podían hacerse en uno solo y con qué modalidad.",
  B4: "B4: el estimado del llamado y los precios unitarios frente a compras parecidas.",
  B5: "B5: las adendas o convenios modificatorios y su justificación.",
  B7: "B7: el contenido de la protesta y cómo la resolvió la DNCP.",
  B8: "B8: las especificaciones técnicas de los ítems caros frente a las compras con las que se comparan (calidad, presentación, marca) y si el contrato es abierto.",
  B9: "B9: los contratos, adendas y órdenes de pago de la adjudicación; si hay una ampliación sin cargar o un pago repetido.",
  B10: "B10: el dictamen de estimación de costos frente a cada presupuesto escaneado (fila por fila), quién pidió los presupuestos y a quién, y las propiedades de los archivos (autor, fecha).",
  B11: "B11: las certificaciones de obra y el avance físico a la fecha de la ampliación, la justificación técnica de la ampliación y si hubo anticipos.",
  B12: "B12: los presupuestos que dieron los oferentes frente al referencial, ítem por ítem; a quién más se pidió presupuesto y quién no respondió; las fechas y los correos de cada presupuesto.",
  C1: "C1: la fecha de constitución y la experiencia que acreditó la empresa.",
  C2: "C2: por qué la institución concentra las compras en este proveedor.",
  C3: "C3: si la sanción estaba vigente (y no suspendida) en la fecha de la adjudicación.",
  C4: "C4: la experiencia que acreditó el proveedor en el rubro nuevo y si subcontrató la ejecución.",
  C5: "C5: la resolución que justifica la excepción, a quiénes se invitó y por qué a un proveedor sin ventas previas al Estado.",
  D1: "D1: el cargo del funcionario y si intervino en el llamado.",
  D2: "D2: la declaración jurada y si la persona intervino en el llamado o tiene poder sobre la institución.",
  D4: "D4: las fechas del cargo frente a las adjudicaciones.",
  D5: "D5: si el funcionario se excusó del comité o de la decisión.",
  D6: "D6: de quién es el teléfono o el correo (la operadora o la institución) y quién cargó los datos del proveedor en el registro de la DNCP.",
};

/** Nombre de archivo seguro para el reporte de una licitación. */
export const archivoReporte = (ocid: string) => `${ocid.replace(/[^A-Za-z0-9._-]/g, "_")}.md`;

/** Lista de detectores con su peso, para mostrar en el visor o en la documentación. */
export const tablaPesos = () => Object.entries(PESOS).map(([id, w]) => ({ id, ...w }));
