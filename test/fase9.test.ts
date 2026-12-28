import { test } from "node:test";
import assert from "node:assert/strict";
import { licitacionesAfectadas, nivelPorLicitacion, type Alerta } from "../src/detectores/tipos.js";
import { alcance, pesosSin, puntuarLicitacion, puntuarTodas, type AlertaPuntuable } from "../src/riesgo/puntaje.js";
import {
  auc, coocurrencia, dominancia, evaluarCasos, ordenarRanking, parsearCasos, percentiles, repeticion, sensibilidad, tasaPorDetector,
} from "../src/riesgo/calibracion.js";
import { percentil, resumir } from "../src/riesgo/calculo.js";
import { ocultarCedulas, reporteMarkdown, type ReporteLicitacion } from "../src/riesgo/reporte.js";
import { ErrorPeticion, filtrosRanking, validarOcid } from "../src/api/servidor.js";

const al = (id: string, detector: string, nivel: AlertaPuntuable["nivel"] = "alta", n = 1, caso?: string): AlertaPuntuable =>
  ({ id, detector, nivel, titulo: `Señal ${id}`, n_licitaciones: n, caso });

const alerta = (p: Partial<Alerta>): Alerta => ({
  id: "X:1", detector: "X", titulo: "t", nivel: "alta", motivos: [], involucra: [], evidencia: {}, fuentes: [],
  sujeto: { tipo: "Licitacion", clave: "o1", elementId: "4:x:1" }, ...p,
});

test("licitaciones afectadas: el sujeto si es una licitación, o la lista declarada", () => {
  assert.deepEqual(licitacionesAfectadas(alerta({})), [{ ocid: "o1", nivel: "alta" }]);
  assert.deepEqual(licitacionesAfectadas(alerta({ sujeto: { tipo: "Empresa", clave: "1-1", elementId: "e" } })), []);
  assert.deepEqual(
    licitacionesAfectadas(alerta({ nivel: "media", licitaciones: ["a", "b", "a"], nivel_licitacion: { a: "alta", b: "baja" } })),
    [{ ocid: "a", nivel: "media" }, { ocid: "b", nivel: "baja" }],
    "el nivel por licitación nunca supera el de la alerta y los ocid no se repiten",
  );
  assert.deepEqual(nivelPorLicitacion([{ ocid: "a", nivel: "baja" }, { ocid: "a", nivel: "alta" }, { ocid: "b", nivel: "media" }]), { a: "alta", b: "media" });
});

test("puntaje: suma de puntos × nivel, un aporte por detector", () => {
  const p = puntuarLicitacion([al("A1:o1", "A1"), al("B4:o1", "B4", "media"), al("B7:o1", "B7", "baja")]);
  assert.equal(p.puntaje, 33.4); // 25 + 12 × 0,6 + 4 × 0,3
  assert.deepEqual(p.familias, ["A", "B"]);
  assert.deepEqual(p.detectores, ["A1", "B4", "B7"]);
  assert.match(p.desglose[1].explicacion, /12 puntos de B4 × nivel media \(×0.6\) = 7.2/);

  const dos = puntuarLicitacion([al("D1:x", "D1", "baja"), al("D1:y", "D1", "alta")]);
  assert.equal(dos.puntaje, 25, "cuenta el D1 de mayor aporte");
  assert.equal(dos.desglose.find((x) => x.alerta === "D1:x")!.estado, "ya_contada");
});

test("puntaje: los detectores de un grupo no se suman y el contexto no suma", () => {
  const p = puntuarLicitacion([al("A3:g", "A3", "alta", 4), al("A6:g", "A6", "alta", 4), al("B2:i", "B2"), al("Z9:x", "Z9")]);
  assert.equal(p.puntaje, 20);
  const estado = Object.fromEntries(p.desglose.map((x) => [x.detector, x.estado]));
  assert.deepEqual(estado, { A3: "suma", A6: "mismo_grupo", B2: "contexto", Z9: "sin_peso" });
  assert.match(p.desglose.find((x) => x.detector === "A6")!.explicacion, /mide lo mismo que A3/);
  // A2 y C2 también forman grupo.
  assert.equal(puntuarLicitacion([al("A2:e", "A2"), al("C2:e", "C2")]).puntaje, 10);
});

test("puntaje: las señales de conjunto se reparten más allá de 5 licitaciones", () => {
  assert.equal(alcance(5, true), 1);
  assert.equal(alcance(20, true), 0.5);
  assert.equal(alcance(20, false), 1);
  const p = puntuarLicitacion([al("A2:e", "A2", "alta", 20)]);
  assert.equal(p.puntaje, 5);
  assert.match(p.desglose[0].explicacion, /× 0.50 \(la señal abarca 20 licitaciones\)/);
  // D1 no se reparte: cada adjudicación al funcionario es una señal propia.
  assert.equal(puntuarLicitacion([al("D1:x", "D1", "alta", 30)]).puntaje, 25);
});

test("puntaje: pesosSin deja afuera un detector y resumir da percentiles", () => {
  const por = new Map([["o1", [al("C3:e", "C3"), al("B7:o1", "B7")]], ["o2", [al("B2:i", "B2")]]]);
  const base = puntuarTodas(por);
  assert.equal(base.get("o1")!.puntaje, 34);
  assert.equal(base.get("o2")!.puntaje, 0, "solo contexto: aparece pero con 0");
  assert.equal(puntuarTodas(por, pesosSin(["C3"])).get("o1")!.puntaje, 4);
  const r = resumir(base, "2026-12-27");
  assert.equal(r.licitaciones_con_alertas, 2);
  assert.equal(r.licitaciones_con_puntaje, 1);
  assert.equal(percentil([1, 2, 3, 4], 0.5), 3);
  assert.equal(percentil([], 0.5), 0);
});

test("calibración: coocurrencia, dominancia, repetición y sensibilidad", () => {
  const por = new Map<string, AlertaPuntuable[]>([
    ["o1", [al("A1:o1", "A1", "alta", 1, "A1:x+y"), al("B7:o1", "B7")]],
    ["o2", [al("A1:o2", "A1", "alta", 1, "A1:x+y"), al("B7:o2", "B7")]],
    ["o3", [al("B7:o3", "B7")]],
    ["o4", [al("B4:o4", "B4")]],
  ]);
  const co = coocurrencia(por, 10, 1);
  assert.equal(co.length, 1);
  assert.deepEqual({ a: co[0].a, b: co[0].b, ambas: co[0].ambas, solapamiento: co[0].solapamiento }, { a: "A1", b: "B7", ambas: 2, solapamiento: 1 });
  assert.equal(co[0].lift, (2 * 10) / (2 * 3));

  const pts = puntuarTodas(por);
  assert.deepEqual(ordenarRanking(pts), ["o1", "o2", "o4", "o3"]);
  const dom = dominancia(pts, 2);
  assert.equal(dom[0].detector, "A1");
  assert.equal(dom[0].licitaciones, 2);
  assert.deepEqual(repeticion(pts, 2)[0], { caso: "A1:x+y", licitaciones: 2, parte: 1 });

  const sen = sensibilidad(por, 2);
  const sinA1 = sen.find((x) => x.detector === "A1")!;
  assert.equal(sinA1.salen, 1, "sin A1, o4 (B4) entra al top 2");
});

test("calibración: AUC y percentiles con empates y licitaciones sin alertas", () => {
  assert.equal(auc([3, 2], [1, 0]), 1);
  assert.equal(auc([1], [1]), 0.5);
  assert.equal(auc([], [1]), null);
  const pct = percentiles(new Map([["a", 10], ["b", 5]]), 4);
  assert.equal(pct(10), 1);
  assert.equal(pct(0), (0 + (2 - 1) / 2) / 3, "los dos ceros comparten el percentil medio");
});

test("calibración: evaluar casos conocidos", () => {
  const por = new Map([["o1", [al("A1:o1", "A1")]], ["o2", [al("B7:o2", "B7")]]]);
  const universo = ["o1", "o2", "o3", "o4"];
  const ev = evaluarCasos(puntuarTodas(por), universo, [
    { ocid: "o1", etiqueta: "positivo", fuente: "causa X" },
    { ocid: "o3", etiqueta: "positivo", fuente: "causa Y" },
    { ocid: "o2", etiqueta: "negativo", fuente: "auditoría" },
  ]);
  assert.equal(ev.positivos, 2);
  assert.equal(ev.negativos, 1);
  assert.equal(ev.positivos_sin_puntaje, 1);
  assert.equal(ev.auc_contra, "negativos");
  assert.equal(ev.auc, 0.5, "o1 le gana a o2; o3 (0 puntos) pierde");
  assert.equal(ev.detalle[0].ocid, "o1");

  const sinNeg = evaluarCasos(puntuarTodas(por), universo, [{ ocid: "o1", etiqueta: "positivo", fuente: "x" }]);
  assert.equal(sinNeg.auc_contra, "resto");
  assert.equal(sinNeg.auc, 1);
});

test("calibración: el CSV de casos exige tipo, etiqueta, clave y fuente", () => {
  const { casos, errores } = parsearCasos([
    { tipo: "licitacion", clave: "ocds-1", etiqueta: "positivo", fuente: "Causa 123/2024", nota: "" },
    { tipo: "Empresa", clave: "80000000-1", etiqueta: "NEGATIVO", fuente: "Auditoría CGR" },
    { tipo: "persona", clave: "1", etiqueta: "positivo", fuente: "x" },
    { tipo: "empresa", clave: "1", etiqueta: "positivo", fuente: "" },
  ]);
  assert.equal(casos.length, 2);
  assert.deepEqual(casos[1], { tipo: "empresa", clave: "80000000-1", etiqueta: "negativo", fuente: "Auditoría CGR", nota: undefined });
  assert.deepEqual(errores, ["línea 4: tipo debe ser licitacion o empresa", "línea 5: falta la fuente (sin fuente pública no es un caso conocido)"]);
});

const reporte = (): ReporteLicitacion => ({
  licitacion: {
    ocid: "ocds-1", elementId: "4:x:1", id_llamado: "123", titulo: "Obra | con *barra*", modalidad: "Concurso de ofertas",
    estado: "Adjudicada", fecha_publicacion: "2025-03-01", monto_estimado: 1_000_000, moneda: "PYG",
    institucion: "Municipalidad de X", institucion_id: "9", fuente: "DNCP",
  },
  puntaje: 25, familias: ["D"], posicion: 3, total_con_puntaje: 100, calculado: "2026-12-27T10:00:00Z",
  desglose: [{
    alerta: "D1:1", detector: "D1", nivel: "alta", titulo: "Funcionario proveedor: JUAN", puntos: 25, bruto: 25, alcance: 1,
    estado: "suma", explicacion: "25 puntos de D1 × nivel alta (×1) = 25.",
    motivos: ["JUAN (cédula 1234567) figura en la nómina."], fuentes: ["SFP"], n_licitaciones: 2,
  }],
  oferentes: [{ ruc: "1234567-0", razon_social: "JUAN", gano: true, monto_adjudicado: 900_000 }],
  contexto_institucion: [], antecedentes_oferentes: [], aviso: "aviso",
});

test("reporte: Markdown con desglose, oferentes, qué verificar y cédulas ocultas", () => {
  const md = reporteMarkdown(reporte());
  assert.match(md, /^# Reporte de riesgo: Obra \\\| con \\\*barra\\\*/);
  assert.match(md, /\*\*25 puntos\*\*, puesto 3 de 100/);
  assert.match(md, /\| D1 \| alta \| Funcionario proveedor: JUAN \| 25 puntos de D1/);
  assert.match(md, /cédula \*\*\*\*567/);
  assert.doesNotMatch(md, /1234567\)/);
  assert.match(md, /\| 1234567-0 \| JUAN \| sí \| 900\.000 Gs \|/, "el RUC es público y queda");
  assert.match(md, /- D1: el cargo del funcionario/);
  assert.match(reporteMarkdown(reporte(), { conCedulas: true }), /cédula 1234567/);
  assert.equal(ocultarCedulas("cédula 4.198.657 y Cedula 12"), "cédula ****657 y Cedula *12");
});

test("API: filtros del ranking y validación del ocid", () => {
  assert.deepEqual(filtrosRanking(new URLSearchParams("detector=d1&familias=2&anio=2025")),
    { detector: "D1", institucion: undefined, familias: 2, anio: 2025, agrupar: false, limite: 50, desde: 0 });
  assert.throws(() => filtrosRanking(new URLSearchParams("familias=5")), ErrorPeticion);
  assert.throws(() => filtrosRanking(new URLSearchParams("institucion=a b")), ErrorPeticion);
  assert.equal(validarOcid("ocds-03ad3f-388443-1"), "ocds-03ad3f-388443-1");
  assert.throws(() => validarOcid("x y"), ErrorPeticion);
  assert.throws(() => validarOcid("../etc"), ErrorPeticion);
});

test("calibración: tasa de cada detector en un grupo contra un control", () => {
  const por = new Map([
    ["g1", [al("B8:g1", "B8"), al("C3:g1", "C3")]], ["g2", [al("B8:g2", "B8")]],
    ["c1", [al("B8:c1", "B8")]], ["c2", [al("A2:c2", "A2")]], ["c3", []], ["c4", []],
  ]);
  const t = tasaPorDetector(por, ["g1", "g2"], ["c1", "c2", "c3", "c4"], ["C3"]);
  const b8 = t.find((x) => x.detector === "B8")!;
  assert.equal(b8.tasa_grupo, 1);
  assert.equal(b8.tasa_control, 0.25);
  assert.equal(b8.razon, 4);
  assert.equal(t.find((x) => x.detector === "A2")!.razon, 0, "A2 no sale en el grupo");
  assert.ok(!t.some((x) => x.detector === "C3"), "C3 se excluye");
});
