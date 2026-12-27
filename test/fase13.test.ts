import { test } from "node:test";
import assert from "node:assert/strict";
import { agruparAntecedentes, evidencia, informeHtml, jsonCanonico, LEGITIMAS, manifiesto, numeroInforme, sha256 } from "../src/riesgo/informe.js";
import { PESOS } from "../src/riesgo/puntaje.js";
import type { ReporteLicitacion } from "../src/riesgo/reporte.js";

// Fase 13: informe técnico con número, huella de la evidencia y versión del código.

const reporte = (p: Partial<ReporteLicitacion> = {}): ReporteLicitacion => ({
  licitacion: {
    ocid: "ocds-x-1", elementId: "e1", id_llamado: "1", titulo: "Compra de <b>sillas</b>", modalidad: "Licitación pública nacional",
    estado: "Adjudicada", fecha_publicacion: "2024-03-01", monto_estimado: 1_000_000, moneda: "PYG",
    institucion: "Municipalidad X", institucion_id: "M1", fuente: "DNCP OCDS", url: "https://www.contrataciones.gov.py/x", fecha_carga: "2026-12-27T00:00:00Z",
  },
  puntaje: 25, familias: ["D"], posicion: 7, total_con_puntaje: 100, calculado: "2026-12-27T10:00:00Z",
  desglose: [{
    alerta: "D1:123", detector: "D1", nivel: "alta", titulo: "Funcionario proveedor", puntos: 25, bruto: 25, alcance: 1, estado: "suma",
    explicacion: "25 × 1", motivos: ["JUAN PEREZ (cédula 1234567) cobra en la institución."], fuentes: ["SFP"], n_licitaciones: 1,
  }],
  oferentes: [{ ruc: "80000001-1", razon_social: "Sillas SA", gano: true, monto_adjudicado: 900_000 }],
  contexto_institucion: [], antecedentes_oferentes: [], aviso: "",
  ...p,
});
const meta = { emitido: "2026-12-27T19:00:00.000Z", version: "abc1234" };

test("informe: el JSON canónico no depende del orden de las claves", () => {
  assert.equal(jsonCanonico({ b: 1, a: { d: [2, { z: 1, y: 2 }], c: null } }), jsonCanonico({ a: { c: null, d: [2, { y: 2, z: 1 }] }, b: 1 }));
  assert.equal(jsonCanonico({ a: undefined, b: 1 }), '{"b":1}');
});

test("informe: misma evidencia, misma huella y mismo número; la posición en el ranking no cuenta", () => {
  const a = informeHtml(reporte(), meta);
  const b = informeHtml(reporte({ posicion: 3, total_con_puntaje: 900 }), meta);
  assert.equal(a.huella, b.huella);
  assert.equal(a.numero, numeroInforme(meta.emitido, a.huella));
  assert.match(a.numero, /^INF-20261227-[0-9A-F]{8}$/);
  assert.equal(a.huella, sha256(jsonCanonico(evidencia(reporte()))));
  assert.notEqual(informeHtml(reporte({ puntaje: 30 }), meta).huella, a.huella, "si cambia un dato, cambia la huella");
  assert.ok(a.html.includes(a.huella) && a.html.includes("abc1234"));
});

test("informe: oculta las cédulas salvo que se pidan, también en la evidencia", () => {
  const { html } = informeHtml(reporte(), meta);
  assert.ok(!html.includes("1234567") && html.includes("****567"));
  assert.ok(!JSON.stringify(evidencia(reporte())).includes("1234567"));
  assert.ok(informeHtml(reporte(), meta, { conCedulas: true }).html.includes("1234567"));
});

test("informe: escapa el HTML de los datos y solo enlaza URL http(s)", () => {
  const { html } = informeHtml(reporte({ licitacion: { ...reporte().licitacion, url: "javascript:alert(1)" } }), meta);
  assert.ok(html.includes("Compra de &lt;b&gt;sillas&lt;/b&gt;"));
  assert.ok(!html.includes('href="javascript:'));
});

test("informe: incluye explicaciones legítimas y qué verificar de cada señal", () => {
  const { html } = informeHtml(reporte(), meta);
  assert.ok(html.includes(LEGITIMAS.D1));
  assert.match(html, /Qué verificar:<\/b> el cargo del funcionario/);
  for (const d of Object.keys(PESOS)) assert.ok(LEGITIMAS[d], `falta la explicación legítima de ${d}`);
});

test("informe: agrupa las señales de los oferentes y el manifiesto lleva la huella de cada archivo", () => {
  const a = { id: "A1:x", detector: "A1", nivel: "alta", titulo: "Oferentes vinculados", motivos: [], fuentes: [], sujeto_tipo: "", sujeto_clave: "" };
  const g = agruparAntecedentes([{ ...a, empresa: "1" }, { ...a, empresa: "2" }, { ...a, empresa: "2" }]);
  assert.deepEqual(g.map((x) => x.rucs), [["1", "2"]]);
  const m = manifiesto("INF-1", "h", meta, { "a.txt": "hola" });
  assert.equal(m.archivos["a.txt"], sha256("hola"));
});
