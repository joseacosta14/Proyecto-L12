import { test } from "node:test";
import assert from "node:assert/strict";
import { alertaA1, type FilaA1, type ParA1 } from "../src/detectores/a1-falsa-competencia.js";
import { alertaA2, type FilaA2 } from "../src/detectores/a2-oferente-unico.js";
import { alertaA5, type FilaA5 } from "../src/detectores/a5-nodos-puente.js";
import { ordenarAlertas } from "../src/detectores/tipos.js";
import { esEmailDeRelleno, normalizeEmails } from "../src/etl/normalize.js";

// --- A1 ---------------------------------------------------------------------

const par = (over: Partial<ParA1> = {}): ParA1 => ({
  a: { ruc: "80000001-1", razon_social: "ALFA SA", tipo_persona: "juridica", adjudicada: true },
  b: { ruc: "80000002-2", razon_social: "BETA SRL", tipo_persona: "juridica", adjudicada: false },
  compartidos: [{ tipo: "telefono", valor: "0981111222", grado: 2 }],
  co_ofertas: 1,
  ...over,
});

const filaA1 = (pares: ParA1[]): FilaA1 => ({
  elementId: "4:x:1", ocid: "ocds-03ad3f-1-1", titulo: "Insumos", institucion: "Inst", modalidad: "Menor cuantía nacional",
  estado: "Adjudicada", monto_estimado: 1000, fecha_publicacion: "2026-01-01", url: null,
  fuente: "DNCP OCDS · 2026.jsonl.gz", n_oferentes: 3, pares,
});

test("A1: contacto poco común en un par aislado → media, aunque uno haya ganado", () => {
  const a = alertaA1(filaA1([par()]));
  assert.equal(a.nivel, "media");
  assert.equal(a.id, "A1:ocds-03ad3f-1-1");
  assert.deepEqual(a.involucra, ["80000001-1", "80000002-2"]);
  assert.equal(a.sujeto.tipo, "Licitacion");
  assert.ok(a.motivos.some((m) => m.includes("ALFA SA fue adjudicada")));
  assert.deepEqual(a.fuentes, ["DNCP OCDS · 2026.jsonl.gz"]);
});

test("A1: si las dos empresas del par ganaron, el motivo lo dice", () => {
  const ambos = par({ b: { ruc: "80000002-2", razon_social: "BETA SRL", tipo_persona: "juridica", adjudicada: true } });
  const m = alertaA1(filaA1([ambos])).motivos.join(" ");
  assert.ok(m.includes("las dos fueron adjudicadas"));
  assert.ok(!m.includes("ALFA SA fue adjudicada"));
});

test("A1: el par se repite en varias licitaciones → alta", () => {
  assert.equal(alertaA1(filaA1([par({ co_ofertas: 3 })])).nivel, "alta");
});

test("A1: lo compartido lo usan muchas empresas → baja aunque se repita", () => {
  const generico = par({ compartidos: [{ tipo: "email", valor: "gestor@x.com", grado: 20 }], co_ofertas: 5 });
  assert.equal(alertaA1(filaA1([generico])).nivel, "baja");
});

test("A1: una dirección compartida por 4 empresas ya no es específica", () => {
  const dir = par({ compartidos: [{ tipo: "direccion", valor: "aviadores del chaco 1690", grado: 4 }] });
  assert.equal(alertaA1(filaA1([dir])).nivel, "baja");
});

test("A1: el mismo nombre de contacto aparece como pista y no sube el nivel", () => {
  const conNombre = par({
    a: { ruc: "80000001-1", razon_social: "ALFA SA", tipo_persona: "juridica", adjudicada: true, contacto_nombre: "Juan Pérez" },
    b: { ruc: "80000002-2", razon_social: "BETA SRL", tipo_persona: "juridica", adjudicada: false, contacto_nombre: "JUAN PEREZ" },
  });
  const a = alertaA1(filaA1([conNombre]));
  assert.equal(a.nivel, "media");
  assert.ok(a.motivos.some((m) => m.includes("dan como contacto a Juan Pérez")));
});

test("A1: el nombre de contacto no cuenta si es la razón social de una de las dos", () => {
  const razon = par({
    a: { ruc: "80000001-1", razon_social: "ALFA SA", tipo_persona: "juridica", adjudicada: true, contacto_nombre: "Alfa S.A." },
    b: { ruc: "80000002-2", razon_social: "BETA SRL", tipo_persona: "juridica", adjudicada: false, contacto_nombre: "ALFA SA" },
  });
  assert.ok(!alertaA1(filaA1([razon])).motivos.some((m) => m.includes("como contacto")));
  assert.ok(!alertaA1(filaA1([par()])).motivos.some((m) => m.includes("como contacto")));
});

// --- A2 ---------------------------------------------------------------------

const lic = (anio: number, monto: number | null) => ({
  ocid: `ocds-${anio}-${monto}`, titulo: "x", modalidad: "Menor cuantía nacional",
  fecha_publicacion: `${anio}-03-01T00:00:00Z`, monto_estimado: null, monto_adjudicado: monto,
});

const filaA2 = (n: number, over: Partial<FilaA2> = {}): FilaA2 => ({
  elementId: "4:x:2", ruc: "80000001-1", razon_social: "ALFA SA", tipo_persona: "juridica",
  institucion_id: "DNCP-SICP-CODE-1", institucion: "Ministerio X",
  licitaciones: Array.from({ length: n }, (_, i) => lic(2024 + (i % 2), i === 0 ? null : 100)),
  ofertas_en_institucion: n + 2, adjudicadas_institucion: 50, unico_oferente_institucion: 10, fuente: null,
  ...over,
});

test("A2: 3 licitaciones sin competencia → media, con montos y años en la evidencia", () => {
  const a = alertaA2(filaA2(3));
  assert.equal(a.nivel, "media");
  assert.equal(a.id, "A2:80000001-1@DNCP-SICP-CODE-1");
  assert.equal((a.evidencia as { monto_adjudicado_total: number }).monto_adjudicado_total, 200);
  assert.ok(a.motivos[0].includes("(2024, 2025)"));
});

test("A2: el doble del umbral → alta", () => {
  assert.equal(alertaA2(filaA2(6)).nivel, "alta");
});

test("A2: si casi toda la institución es de oferente único, baja un nivel", () => {
  assert.equal(alertaA2(filaA2(3, { adjudicadas_institucion: 20, unico_oferente_institucion: 18 })).nivel, "baja");
  assert.equal(alertaA2(filaA2(6, { adjudicadas_institucion: 20, unico_oferente_institucion: 18 })).nivel, "media");
  // Con pocas licitaciones en la institución la tasa no es concluyente: no se ajusta.
  assert.equal(alertaA2(filaA2(3, { adjudicadas_institucion: 5, unico_oferente_institucion: 5 })).nivel, "media");
});

// --- A5 ---------------------------------------------------------------------

const filaA5 = (co: number): FilaA5 => ({
  elementId: "4:x:3", tipo: "telefono", valor: "0981111222", co_ofertas: co, ejemplos_co_ofertas: [], fuente: null,
  empresas: ["1", "2", "3", "4"].map((r, i) => ({ ruc: `8000000${r}-${r}`, razon_social: `E${r}`, tipo_persona: "juridica", licitaciones_ganadas: i })),
});

test("A5: el nivel depende de si las empresas vinculadas compiten entre sí", () => {
  assert.equal(alertaA5(filaA5(0)).nivel, "baja");
  assert.equal(alertaA5(filaA5(1)).nivel, "media");
  assert.equal(alertaA5(filaA5(2)).nivel, "alta");
  const a = alertaA5(filaA5(2));
  assert.equal(a.sujeto.tipo, "Contacto");
  assert.equal(a.involucra.length, 4);
  assert.ok(a.motivos.at(-1)!.startsWith("3 de las 4"));
  assert.equal(a.titulo, "Teléfono compartido por 4 empresas");
  const dir = alertaA5({ ...filaA5(0), tipo: "direccion", valor: "yatytay km 16" });
  assert.equal(dir.titulo, "Dirección compartida por 4 empresas");
  assert.ok(dir.motivos[0].startsWith("La dirección yatytay km 16"));
});

// --- Comunes ----------------------------------------------------------------

test("las alertas se ordenan por nivel, de alta a baja", () => {
  const orden = ordenarAlertas([alertaA5(filaA5(0)), alertaA5(filaA5(2)), alertaA5(filaA5(1))]).map((a) => a.nivel);
  assert.deepEqual(orden, ["alta", "media", "baja"]);
});

test("emails de relleno no vinculan empresas", () => {
  for (const e of ["a@b.com", "g@g.com", "notiene@gmail.com", "x@y.com.py"]) assert.equal(esEmailDeRelleno(e), true, e);
  for (const e of ["if@if.com.py", "ventas@alfa.com.py", "a@empresa.com"]) assert.equal(esEmailDeRelleno(e), false, e);
  assert.deepEqual(normalizeEmails("a@b.com; ventas@alfa.com.py"), ["ventas@alfa.com.py"]);
});
