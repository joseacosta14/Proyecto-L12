/**
 * Informe técnico de señales de riesgo de una licitación (Fase 13).
 *
 * Es el documento que una persona identificada adjunta a una denuncia ante la
 * DNCP, la Contraloría o el Ministerio Público: no es la denuncia. Reúne los
 * hechos verificables, las señales con los datos que las activan y su fuente,
 * las explicaciones legítimas posibles y qué verificar. Para que se pueda
 * comprobar que no se alteró, lleva un número, la huella SHA-256 de la
 * evidencia y la versión del código que la calculó.
 *
 * Todo lo de este archivo es puro: recibe el reporte de la licitación
 * (`reporteLicitacion`) y los metadatos de la emisión, y devuelve HTML listo
 * para imprimir. La conversión a PDF está en `pdf.ts`.
 */
import { createHash } from "node:crypto";
import { DETECTORES } from "../detectores/index.js";
import { fmtGs } from "../detectores/umbrales.js";
import { AVISO, ocultarCedulas, VERIFICAR, type AporteDetallado, type ReporteLicitacion } from "./reporte.js";
import { FACTOR_NIVEL } from "./puntaje.js";

/** Datos de la emisión que no salen del grafo. */
export interface MetaInforme {
  /** Momento de emisión, ISO 8601. */
  emitido: string;
  /** Commit del código que generó las alertas y el informe ("abc1234", con "+cambios" si había cambios sin commit). */
  version: string;
}

export interface OpcionesInforme {
  /** Mostrar las cédulas completas (solo para uso interno o a pedido del organismo). */
  conCedulas?: boolean;
}

/** JSON con las claves ordenadas, para que la misma evidencia dé siempre la misma huella. */
export function jsonCanonico(x: unknown): string {
  if (x === null || typeof x !== "object") return JSON.stringify(x ?? null);
  if (Array.isArray(x)) return `[${x.map(jsonCanonico).join(",")}]`;
  const o = x as Record<string, unknown>;
  return `{${Object.keys(o).filter((k) => o[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${jsonCanonico(o[k])}`).join(",")}}`;
}

export const sha256 = (s: string | Uint8Array) => createHash("sha256").update(s).digest("hex");

/**
 * La evidencia del informe: el reporte tal como salió del grafo, sin la
 * posición en el ranking (cambia cuando cambian otras licitaciones) y con las
 * cédulas ocultas salvo que se pidan.
 */
export function evidencia(r: ReporteLicitacion, o: OpcionesInforme = {}): Omit<ReporteLicitacion, "posicion" | "total_con_puntaje"> {
  const { posicion: _p, total_con_puntaje: _t, ...resto } = r;
  return o.conCedulas ? resto : JSON.parse(ocultarCedulas(JSON.stringify(resto)));
}

/** Número del informe: fecha de emisión y los primeros 8 caracteres de la huella de la evidencia. */
export const numeroInforme = (emitido: string, huella: string) => `INF-${emitido.slice(0, 10).replace(/-/g, "")}-${huella.slice(0, 8).toUpperCase()}`;

/** Explicaciones legítimas posibles de cada señal: lo primero que hay que descartar. */
export const LEGITIMAS: Record<string, string> = {
  A1: "Empresas de un mismo grupo familiar o comercial pueden presentarse por separado si la ley lo permite; un estudio contable o un gestor puede dar el mismo teléfono o correo a varios clientes; dos empresas pueden alquilar en el mismo edificio.",
  A2: "En localidades chicas o rubros especializados puede haber un solo proveedor en condiciones; un llamado bien difundido puede no atraer a otros oferentes.",
  A3: "En mercados chicos los mismos proveedores se cruzan siempre; que se alternen puede reflejar capacidad o precios de cada momento.",
  A4: "Una empresa puede perder seguido porque sus precios no son competitivos o porque sus ofertas tienen errores formales, sin acuerdo con nadie.",
  A5: "Un contador, gestor o representante puede atender legítimamente a muchas empresas.",
  A6: "Hay rubros con pocos proveedores en el país (insumos médicos específicos, explosivos, combustibles especiales).",
  A7: "En obras o sistemas muy grandes puede haber pocas empresas capaces en el país; un llamado bien difundido puede recibir una sola oferta.",
  B1: "La urgencia puede estar justificada por una emergencia declarada; algunas modalidades tienen plazos cortos por ley.",
  B2: "Ciertas instituciones contratan por excepción por su función (seguridad, emergencias, bienes de proveedor único).",
  B3: "Necesidades que surgen en distintos momentos del año, o presupuestos que se liberan por partes, pueden explicar llamados separados.",
  B4: "El estimado puede estar desactualizado o mal cargado; los precios pueden haber subido entre la planificación y la adjudicación.",
  B5: "Las ampliaciones pueden responder a necesidades reales no previstas, dentro de los topes legales.",
  B6: "La ejecución presupuestaria se concentra a fin de año en todo el Estado; el pico solo es señal si es muy superior al habitual.",
  B7: "Protestar es un derecho de los oferentes; muchas protestas se rechazan por infundadas.",
  B8: "Un mismo código del catálogo puede abarcar calidades, marcas o presentaciones distintas; el precio puede incluir equipos en comodato, instalación o garantía; en los contratos abiertos la cantidad es un máximo.",
  B9: "Una ampliación o una renovación que no se cargó en la DNCP, un contrato abierto con monto máximo mayor al registrado, o pagos netos y brutos mezclados según el año pueden explicar la diferencia.",
  B10: "La UOC puede pedir presupuestos a quien conoce la obra y tomar el más completo; un presupuesto bien hecho puede quedar en el medio de los otros por casualidad en algunas filas, no en casi todas. Los presupuestos son públicos en el llamado.",
  B11: "La ampliación puede cubrir obras adicionales necesarias desde el principio; los pagos pueden haberse registrado tarde o fuera del SIAF, o haberse pagado un anticipo que no figura como transacción.",
  B12: "La norma permite pedir presupuestos a potenciales oferentes, y en rubros chicos los que saben cotizar son los mismos que compiten. Que den precio no prueba que coordinen: falta ver si el referencial sigue a un presupuesto y si la oferta ganadora queda pegada a él.",
  C1: "Una empresa nueva puede ser la continuación de un negocio anterior o tener socios con experiencia.",
  C2: "Una institución chica puede depender de pocos proveedores locales.",
  C3: "La sanción pudo estar suspendida por una medida judicial o haber vencido antes de la adjudicación.",
  C4: "Las empresas amplían su giro; el proveedor puede haber subcontratado a un especialista o tener experiencia no registrada en la DNCP.",
  C5: "En una emergencia o con un proveedor exclusivo, la institución puede tener que comprar a quien tiene el bien disponible, aunque nunca le haya vendido al Estado.",
  D1: "La persona pudo haber ganado antes de entrar a la función pública, o en una dependencia sin relación con su cargo.",
  D2: "Declarar un vínculo es cumplir la ley; el vínculo pudo terminar antes de la adjudicación o no darle influencia sobre la compra.",
  D4: "Un aumento de compras puede deberse a nuevas necesidades de la institución o a un presupuesto mayor.",
  D6: "La institución pudo cargar sus propios datos al registrar al proveedor, o el proveedor dio el teléfono de un pariente o de un local compartido; en pueblos chicos un mismo número puede servir a varios.",
  D5: "El funcionario pudo excusarse de intervenir; el cruce con la empresa es por razón social y puede ser otra con el mismo nombre.",
};

/** Normativa de referencia. Orientativa: la debe confirmar quien presente la denuncia, con asesoría legal. */
export const NORMATIVA = [
  "Ley N.º 7021/2022 «De suministro y adquisiciones públicas» y su reglamentación.",
  "Ley N.º 7089/2023 (modificada por la Ley N.º 7236/2024), de declaraciones juradas de intereses.",
  "Ley N.º 5282/2014 «De libre acceso ciudadano a la información pública y transparencia gubernamental».",
];

const DESCRIPCION = new Map(DETECTORES.map((d) => [d.id, { nombre: d.nombre, descripcion: d.descripcion }]));

const h = (s: unknown) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const enlace = (url: string | null | undefined, texto?: string) =>
  url && /^https?:\/\//.test(url) ? `<a href="${h(url)}">${h(texto ?? url)}</a>` : h(texto ?? url ?? "sin dato");
const fecha = (s: string | null | undefined) => (s ? s.slice(0, 10) : "sin dato");
const monto = (l: ReporteLicitacion["licitacion"]) => (l.moneda && l.moneda !== "PYG" ? `${l.monto_estimado ?? "?"} ${l.moneda}` : fmtGs(l.monto_estimado));

const ESTADO: Record<string, string> = {
  suma: "suma", ya_contada: "ya contada en otra señal", mismo_grupo: "del mismo grupo de detectores", contexto: "contexto", sin_peso: "sin peso",
};

function senal(x: AporteDetallado, i: number): string {
  const d = DESCRIPCION.get(x.detector);
  return `
  <section class="senal">
    <h3>${i}. ${h(x.detector)} · ${h(d?.nombre ?? x.titulo)} <span class="nivel ${h(x.nivel)}">${h(x.nivel)}</span></h3>
    <p class="mide"><b>Qué mide:</b> ${h(d?.descripcion ?? "")}</p>
    <p><b>Señal:</b> ${h(x.titulo)}</p>
    <p><b>Datos que la activan:</b></p>
    <ul>${x.motivos.map((m) => `<li>${h(m)}</li>`).join("")}${x.n_licitaciones > 1 ? `<li>La señal abarca ${x.n_licitaciones} licitaciones.</li>` : ""}</ul>
    <p><b>Puntos:</b> ${x.estado === "suma" ? `${x.puntos}` : `0 (${h(ESTADO[x.estado] ?? x.estado)})`}. ${h(x.explicacion)}</p>
    ${LEGITIMAS[x.detector] ? `<p class="legitima"><b>Explicaciones legítimas posibles:</b> ${h(LEGITIMAS[x.detector])}</p>` : ""}
    ${VERIFICAR[x.detector] ? `<p><b>Qué verificar:</b> ${h(VERIFICAR[x.detector].replace(/^[A-D]\d: /, ""))}</p>` : ""}
    <p class="fuente"><b>Fuentes:</b> ${x.fuentes.length ? x.fuentes.map((f) => enlace(f)).join("; ") : "DNCP (OCDS)"} · alerta <code>${h(x.alerta)}</code>${x.generada ? ` · calculada el ${h(fecha(x.generada))}` : ""}</p>
  </section>`;
}

/** Una línea por señal, con los RUC de los oferentes que alcanza. */
export function agruparAntecedentes(xs: ReporteLicitacion["antecedentes_oferentes"]) {
  const m = new Map<string, { detector: string; nivel: string; titulo: string; rucs: string[] }>();
  for (const a of xs) {
    const k = `${a.detector}\t${a.nivel}\t${a.titulo}`;
    const v = m.get(k) ?? { detector: a.detector, nivel: a.nivel, titulo: a.titulo, rucs: [] };
    if (!v.rucs.includes(a.empresa)) v.rucs.push(a.empresa);
    m.set(k, v);
  }
  return [...m.values()];
}

const CSS = `
@page { size: A4; margin: 18mm 16mm 20mm 16mm; }
* { box-sizing: border-box; }
body { font-family: "DejaVu Serif", Georgia, serif; font-size: 10.5pt; line-height: 1.45; color: #1a1a1a; margin: 0; }
h1 { font-size: 17pt; margin: 0 0 4pt; }
h2 { font-size: 12.5pt; border-bottom: 1px solid #999; padding-bottom: 2pt; margin: 16pt 0 6pt; break-after: avoid; }
h3 { font-size: 11pt; margin: 10pt 0 4pt; break-after: avoid; }
p, li { margin: 3pt 0; }
ul { margin: 2pt 0 4pt 16pt; padding: 0; }
table { border-collapse: collapse; width: 100%; margin: 4pt 0; font-size: 9.5pt; }
th, td { border: 1px solid #bbb; padding: 3pt 5pt; text-align: left; vertical-align: top; }
th { background: #eee; }
thead { display: table-header-group; }
tr { break-inside: avoid; }
td.mono { white-space: nowrap; }
code, .mono { font-family: "DejaVu Sans Mono", monospace; font-size: 8.5pt; word-break: break-all; }
a { color: #1a1a1a; }
.encabezado { border: 2px solid #1a1a1a; padding: 8pt 10pt; margin-bottom: 10pt; }
.encabezado .numero { font-family: "DejaVu Sans Mono", monospace; font-size: 11pt; }
.aviso { border-left: 4px solid #666; background: #f3f3f3; padding: 6pt 9pt; margin: 8pt 0; font-size: 9.5pt; }
.senal { break-inside: avoid; border-top: 1px dotted #999; padding-top: 4pt; }
.nivel { font-family: sans-serif; font-size: 8pt; text-transform: uppercase; border: 1px solid #1a1a1a; padding: 0 4pt; margin-left: 4pt; }
.nivel.alta { background: #1a1a1a; color: #fff; }
.legitima { font-style: italic; }
.fuente { font-size: 9pt; color: #333; }
.firma { margin-top: 24pt; display: grid; grid-template-columns: 1fr 1fr; gap: 18pt; }
.firma div { border-top: 1px solid #1a1a1a; padding-top: 3pt; font-size: 9pt; }
.pie { font-size: 8.5pt; color: #444; margin-top: 14pt; }
`;

/**
 * Informe en HTML, listo para imprimir o convertir a PDF.
 * `huella` es la SHA-256 de `jsonCanonico(evidencia(r, o))`.
 */
export function informeHtml(r: ReporteLicitacion, meta: MetaInforme, o: OpcionesInforme = {}): { html: string; numero: string; huella: string } {
  const ev = evidencia(r, o);
  const huella = sha256(jsonCanonico(ev));
  const numero = numeroInforme(meta.emitido, huella);
  const l = ev.licitacion;
  const suman = ev.desglose.filter((x) => x.estado === "suma");
  const otras = ev.desglose.filter((x) => x.estado !== "suma");
  const principal = [...suman].sort((a, b) => b.puntos - a.puntos)[0];
  const ganadores = ev.oferentes.filter((x) => x.gano);
  const fuentes = [...new Set([l.fuente ?? "DNCP OCDS", ...ev.desglose.flatMap((x) => x.fuentes)])];

  const html = `<!DOCTYPE html>
<html lang="es">
<head>
<meta charset="utf-8">
<title>${h(numero)} · Informe técnico de señales de riesgo</title>
<style>${CSS}</style>
</head>
<body>
<div class="encabezado">
  <h1>Informe técnico de señales de riesgo</h1>
  <p class="numero">${h(numero)}</p>
  <p>Licitación <b>${h(l.id_llamado ?? l.ocid)}</b> · ${h(l.institucion ?? "institución sin dato")}<br>
  Emitido el ${h(meta.emitido.slice(0, 10))} · Datos calculados el ${h(fecha(ev.calculado))}</p>
</div>

<div class="aviso">
  <p><b>Naturaleza de este documento.</b> ${h(AVISO)}</p>
  <p>Es un anexo técnico: la denuncia, si corresponde, la presenta una persona identificada, que asume la responsabilidad de lo que afirma después de verificar los documentos oficiales.</p>
</div>

<h2>1. Resumen</h2>
<p>${ev.puntaje > 0
    ? `El sistema encontró <b>${suman.length} señal(es) de riesgo</b> que suman <b>${ev.puntaje} puntos</b>${r.posicion ? ` (puesto ${r.posicion} de ${r.total_con_puntaje} licitaciones con puntaje al emitir este informe)` : ""}, de ${ev.familias.length} familia(s) distinta(s).`
    : "Ninguna señal suma puntos para esta licitación."}
  ${principal ? `La de mayor peso es <b>${h(principal.detector)}</b> (${h(principal.titulo)}).` : ""}
  ${ganadores.length ? `Adjudicada a ${ganadores.slice(0, 3).map((g) => `${h(g.razon_social ?? g.ruc)} (RUC ${h(g.ruc)})`).join(", ")}${ganadores.length > 3 ? ` y ${ganadores.length - 3} oferente(s) más` : ""}.` : ""}</p>

<h2>2. Hechos verificables</h2>
<table>
  <tr><th>Título</th><td>${h(l.titulo ?? "sin dato")}</td></tr>
  <tr><th>ID del llamado · OCID</th><td>${h(l.id_llamado ?? "sin dato")} · <span class="mono">${h(l.ocid)}</span></td></tr>
  <tr><th>Institución convocante</th><td>${h(l.institucion ?? "sin dato")}${l.institucion_id ? ` (código ${h(l.institucion_id)})` : ""}</td></tr>
  <tr><th>Modalidad · estado</th><td>${h(l.modalidad ?? "sin dato")} · ${h(l.estado ?? "sin dato")}</td></tr>
  <tr><th>Publicación · monto estimado</th><td>${h(fecha(l.fecha_publicacion))} · ${h(monto(l))}</td></tr>
  <tr><th>Documento oficial</th><td>${enlace(l.url, "Portal de la DNCP")}</td></tr>
  <tr><th>Fuente de los datos</th><td>${h(l.fuente ?? "DNCP OCDS")}${l.fecha_carga ? `, cargada el ${h(fecha(l.fecha_carga))}` : ""}</td></tr>
</table>

<h3>Oferentes</h3>
${ev.oferentes.length ? `<table><thead><tr><th>RUC</th><th>Razón social</th><th>Adjudicada</th><th>Monto adjudicado</th></tr></thead>
${ev.oferentes.map((x) => `<tr><td class="mono">${h(x.ruc)}</td><td>${h(x.razon_social)}</td><td>${x.gano ? "sí" : "no"}</td><td>${x.gano ? h(fmtGs(x.monto_adjudicado)) : ""}</td></tr>`).join("\n")}
</table>` : "<p>Sin oferentes en los datos.</p>"}

<h2>3. Señales que suman</h2>
${suman.length ? suman.map((x, i) => senal(x, i + 1)).join("\n") : "<p>Ninguna.</p>"}

${otras.length ? `<h2>4. Otras señales (no suman)</h2>
<p>Afectan a esta licitación pero no suman puntos: ya están contadas por otra señal del mismo caso, pertenecen al mismo grupo de detectores o son contexto.</p>
${otras.map((x, i) => senal(x, suman.length + i + 1)).join("\n")}` : ""}

${ev.contexto_institucion.length || ev.antecedentes_oferentes.length ? `<h2>${otras.length ? 5 : 4}. Contexto</h2>
${ev.contexto_institucion.length ? `<p><b>Sobre la institución:</b></p><ul>${ev.contexto_institucion.map((a) => `<li>${h(a.detector)} (${h(a.nivel)}): ${h(a.titulo)}. ${h(a.motivos[0] ?? "")}</li>`).join("")}</ul>` : ""}
${ev.antecedentes_oferentes.length ? `<p><b>Otras señales de los oferentes, en otras licitaciones:</b></p><ul>${agruparAntecedentes(ev.antecedentes_oferentes).map((a) => `<li>${h(a.detector)} (${h(a.nivel)}), RUC ${a.rucs.map(h).join(", ")}: ${h(a.titulo)}</li>`).join("")}</ul>` : ""}` : ""}

<h2>Verificación antes de presentar</h2>
<ul>
  <li>Descargar del portal de la DNCP el pliego, las actas de apertura y evaluación, la resolución de adjudicación, el contrato y sus adendas.</li>
  <li>Comprobar cada dato de las señales contra esos documentos y descartar las explicaciones legítimas indicadas en cada una.</li>
  <li>Los cruces de personas se hicieron por número de documento o, en las declaraciones juradas, por razón social exacta: confirmar la identidad en la fuente original.</li>
</ul>

<h2>Normativa de referencia</h2>
<p>Orientativa; la debe confirmar quien presente la denuncia, con asesoría legal.</p>
<ul>${NORMATIVA.map((n) => `<li>${h(n)}</li>`).join("")}</ul>

<h2>Método e integridad</h2>
<p>Las señales las calculan detectores automáticos sobre datos abiertos, cada uno con reglas documentadas. El puntaje es una suma explicable: puntos del detector × factor del nivel (alta ${FACTOR_NIVEL.alta}, media ${FACTOR_NIVEL.media}, baja ${FACTOR_NIVEL.baja}) × alcance. Los pesos son provisionales: todavía no se calibraron contra casos con decisión oficial.</p>
<table>
  <tr><th>Número</th><td class="mono">${h(numero)}</td></tr>
  <tr><th>Huella SHA-256 de la evidencia</th><td class="mono">${h(huella)}</td></tr>
  <tr><th>Versión del código</th><td class="mono">${h(meta.version)}</td></tr>
  <tr><th>Fuentes</th><td>${fuentes.map((f) => enlace(f)).join("<br>")}</td></tr>
  <tr><th>Datos personales</th><td>${o.conCedulas ? "Cédulas completas (uso interno)." : "Las cédulas se muestran parcialmente; el RUC de los proveedores es público."}</td></tr>
</table>
<p>La evidencia completa está en el archivo <code>evidencia.json</code> que acompaña a este informe. Para comprobar que no se alteró, se recalcula la SHA-256 de su contenido canónico (claves ordenadas, sin espacios) y se compara con la huella de arriba. La huella del PDF está en <code>manifiesto.json</code>.</p>

<div class="firma">
  <div>Presentado como anexo por (nombre y documento)</div>
  <div>Firma y fecha</div>
</div>

<p class="pie">${h(numero)} · Generado automáticamente por el motor de grafos de auditoría de contrataciones. Señales de riesgo, no conclusiones.</p>
</body>
</html>
`;
  return { html, numero, huella };
}

/** Manifiesto de los archivos del informe, con su huella. */
export function manifiesto(numero: string, huellaEvidencia: string, meta: MetaInforme, archivos: Record<string, string | Uint8Array>) {
  return {
    numero,
    emitido: meta.emitido,
    version: meta.version,
    huella_evidencia: huellaEvidencia,
    algoritmo: "SHA-256",
    archivos: Object.fromEntries(Object.entries(archivos).map(([n, c]) => [n, sha256(c)])),
  };
}
