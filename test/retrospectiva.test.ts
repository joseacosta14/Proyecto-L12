import { test } from "node:test";
import assert from "node:assert/strict";
import { alertaA7, PARAMETROS_A7, type FilaA7 } from "../src/detectores/a7-oferente-unico-grande.js";
import { alertaC5, type FilaC5 } from "../src/detectores/c5-excepcion-sin-historial.js";
import { alertaB11, type FilaB11 } from "../src/detectores/b11-ampliacion-sin-ejecucion.js";
import { DETECTORES } from "../src/detectores/index.js";
import { PESOS, puntuarLicitacion } from "../src/riesgo/puntaje.js";

// --- A7 ---------------------------------------------------------------------

const filaA7 = (over: Partial<FilaA7> = {}): FilaA7 => ({
  elementId: "4:x:7", ocid: "ocds-03ad3f-291192-1", titulo: "Sistema troncal BTR", institucion: "MOPC",
  modalidad: "Bid - licitación internacional", estado: "Adjudicada", fecha_publicacion: "2015-09-30",
  monto_estimado: 322_628_664_000, monto_adjudicado: 300_417_120_672, duracion_ofertas_dias: 76,
  ruc: "80091449-0", razon_social: "MOTA-ENGIL", url: null, fuente: null, ...over,
});

test("A7: llamado de más de un millón de jornales con una sola oferta → alta", () => {
  const a = alertaA7(filaA7())!;
  assert.equal(a.nivel, "alta");
  assert.equal(a.id, "A7:ocds-03ad3f-291192-1");
  assert.deepEqual(a.involucra, ["80091449-0"]);
  assert.ok(a.motivos.some((m) => m.includes("financiamiento externo")));
});

test("A7: entre el umbral y el nivel alto → media; bajo el umbral, nada", () => {
  // 2015: jornal de 70.156 Gs. 200.000 jornales ≈ 14.031 millones.
  assert.equal(alertaA7(filaA7({ monto_estimado: 14_031_200_000, monto_adjudicado: null }))!.nivel, "media");
  assert.equal(alertaA7(filaA7({ monto_estimado: 5_000_000_000, monto_adjudicado: 5_000_000_000 })), null);
});

test("A7: el umbral se mide en jornales de la fecha", () => {
  // 7.500 millones: 117.600 jornales en 2011, 67.300 en 2025.
  const monto = 7_500_000_000;
  assert.ok(alertaA7(filaA7({ fecha_publicacion: "2011-06-01", monto_estimado: monto, monto_adjudicado: null })));
  assert.equal(alertaA7(filaA7({ fecha_publicacion: "2025-09-01", monto_estimado: monto, monto_adjudicado: null })), null);
  assert.ok(PARAMETROS_A7.jornalesAlta > PARAMETROS_A7.jornalesMedia);
});

// --- C5 ---------------------------------------------------------------------

const filaC5 = (over: Partial<FilaC5> = {}): FilaC5 => ({
  elementId: "4:x:5", ocid: "ocds-03ad3f-382262-1", titulo: "Adquisición de mascarillas en el marco de emergencia sanitaria COVID-19",
  institucion: "DINAC", modalidad: "Contratación por excepción", fecha_publicacion: "2020-04-01", numero_oferentes: 1,
  ruc: "80099912-6", razon_social: "Proyectos Global SA", tipo_persona: "juridica", fecha_registro: "2017-10-12",
  monto: 119_960_000, ofertas_posteriores: 0, url: null, fuente: null, ...over,
});

test("C5: primera oferta por excepción, sociedad registrada hace menos de 3 años → alta", () => {
  const a = alertaC5(filaC5())!;
  assert.equal(a.nivel, "alta");
  assert.equal(a.sujeto.tipo, "Licitacion");
  assert.ok(a.motivos.some((m) => m.includes("emergencia")));
  assert.ok(a.motivos.some((m) => m.includes("única oferente")));
  assert.ok(a.motivos.some((m) => m.includes("No volvió a ofertar")));
});

test("C5: sin fecha de registro o registro antiguo → media", () => {
  assert.equal(alertaC5(filaC5({ fecha_registro: null }))!.nivel, "media");
  assert.equal(alertaC5(filaC5({ fecha_registro: "2001-01-01" }))!.nivel, "media");
});

test("C5: bajo 1.000 jornales no alerta", () => {
  assert.equal(alertaC5(filaC5({ monto: 50_000_000 })), null);
});

test("C5: con historial en el Estado pero nuevo para la institución, en emergencia → media, sin subir por la fecha", () => {
  const a = alertaC5(filaC5({
    ocid: "ocds-03ad3f-382100-1", institucion: "PETROPAR", razon_social: "SOLUMEDIC S.A.", ruc: "80023913-0",
    titulo: "Adquisición de productos por emergencia sanitaria", monto: 359_700_000, fecha_registro: "2018-07-25",
    ofertas_posteriores: 60,
    historial: { ofertas_previas: 150, instituciones: [{ institucion: "MSPBS", n: 80 }, { institucion: "IPS", n: 40 }] },
  }))!;
  assert.equal(a.nivel, "media");
  assert.ok(a.titulo.startsWith("Proveedor nuevo para la institución"));
  assert.ok(a.motivos[0].includes("nunca le había ofertado a PETROPAR"));
  assert.ok(a.motivos[0].includes("MSPBS (80)"));
  assert.ok(!a.motivos.some((m) => m.includes("días antes del llamado")));
});

// --- Registro y puntaje -----------------------------------------------------

test("A7 y C5 están registrados y comparten grupo con A2 y C1", () => {
  const ids = DETECTORES.map((d) => d.id);
  assert.ok(ids.includes("A7") && ids.includes("C5"));
  assert.equal(PESOS.A7.grupo, PESOS.A2.grupo);
  assert.equal(PESOS.C5.grupo, PESOS.C1.grupo);
  const p = puntuarLicitacion([
    { id: "A2:x", detector: "A2", nivel: "alta", titulo: "", n_licitaciones: 1 },
    { id: "A7:y", detector: "A7", nivel: "alta", titulo: "", n_licitaciones: 1 },
  ]);
  assert.equal(p.puntaje, 10);
});

// --- B11 --------------------------------------------------------------------


const filaB11 = (enmiendas: FilaB11["enmiendas"]): FilaB11 => ({
  elementId: "4:x:11", ocid: "ocds-03ad3f-291192-1", titulo: "Sistema troncal BTR", institucion: "MOPC",
  modalidad: "Bid - licitación internacional", fecha_publicacion: "2015-09-30", enmiendas,
  pagado_total: 73_891_701_595, monto_contratado: 300_417_120_672,
  ganadores: [{ ruc: "80091449-0", razon_social: "MOTA-ENGIL" }], url: null, fuente: null,
});
const metrobus = { fecha: "2017-12-21", monto: 103_483_670_390, contrato_monto: 300_417_120_672, contrato_firma: "2016-03-31", pagado_antes: 19_841_000_000 };

test("B11: Metrobús, +34 % con 6,6 % pagado → alta, con los motivos", () => {
  const a = alertaB11(filaB11([metrobus]))!;
  assert.equal(a.nivel, "alta");
  assert.equal(a.id, "B11:ocds-03ad3f-291192-1");
  assert.deepEqual(a.involucra, ["80091449-0"]);
  assert.ok(a.motivos[0].includes("21 meses"));
  assert.ok(a.motivos[1].includes("7 %") || a.motivos[1].includes("6,6"));
  assert.ok(a.motivos.some((m) => m.includes("financiamiento externo")));
});

test("B11: ampliación chica → media; bajo el mínimo de jornales, nada", () => {
  assert.equal(alertaB11(filaB11([{ ...metrobus, monto: 2_000_000_000 }]))!.nivel, "media");
  assert.equal(alertaB11(filaB11([{ ...metrobus, monto: 500_000_000 }])), null);
});
