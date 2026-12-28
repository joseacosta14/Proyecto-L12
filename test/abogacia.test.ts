import { test } from "node:test";
import assert from "node:assert/strict";
import { documentoAbogacia, fechaAbogacia, vinculoAbogacia } from "../src/etl/fuentes/abogacia.js";

// Socios, directivos y beneficiarios finales de la Abogacía del Tesoro.

test("Abogacía: el documento queda sin puntos ni DV", () => {
  assert.equal(documentoAbogacia("4.461.625"), "4461625");
  assert.equal(documentoAbogacia("80093900-"), "80093900");
  assert.equal(documentoAbogacia("80073594-3"), "80073594");
  assert.equal(documentoAbogacia("Mompox 810"), null);
  assert.equal(documentoAbogacia(""), null);
});

test("Abogacía: fechas d/m/a y que existan", () => {
  assert.equal(fechaAbogacia("24/4/2019"), "2019-04-24");
  assert.equal(fechaAbogacia("11-10-2007"), "2007-10-11");
  assert.equal(fechaAbogacia("31/4/2019"), null);
  assert.equal(fechaAbogacia("1 año"), null);
});

const socio = {
  tipo_identificacion: "Cédula de Identidad", nro_documento: "80073594-3", denominacion_socio: "GLASGOW S.A.",
  porcentaje_capital: "10", ruc_nro: "80029801", nro_tramite: "407780",
};

test("Abogacía: un socio que es una sociedad queda como persona jurídica", () => {
  const v = vinculoAbogacia(socio, "socio")!;
  assert.equal(v.tipo, "juridica");
  assert.equal(v.documento, "80073594");
  assert.equal(v.ruc_numero, "80029801");
  assert.equal(v.porcentaje, 10);
});

test("Abogacía: un beneficiario con 'RUC' de persona física es su cédula", () => {
  const v = vinculoAbogacia({
    tipo_identificacion: "Registro Único del Contribuyente", nro_documento: "298101", nombres_apellidos: "Maria  Perez",
    porcent_particip_sustantiva: "30", fecha_constitucion: "04/10/2010", cadena_control: "PRESIDENTE", ruc_nro: "80022530",
  }, "beneficiario_final")!;
  assert.equal(v.tipo, "fisica");
  assert.equal(v.nombre, "MARIA PEREZ");
  assert.equal(v.desde, "2010-10-04");
  assert.equal(v.detalle, "PRESIDENTE");
});

test("Abogacía: los síndicos y las filas corridas no cuentan", () => {
  const dir = { nro_documento: "3004557", nombres_apellidos: "X", ruc_nro: "80029801" };
  assert.equal(vinculoAbogacia({ ...dir, cargo: "SÍNDICO TITULAR" }, "directivo"), null);
  assert.ok(vinculoAbogacia({ ...dir, cargo: "Director suplente", fecha_asuncion: "24/4/2019" }, "directivo"));
  assert.equal(vinculoAbogacia({ ...socio, ruc_nro: "INSUMOS MEDICOS S.A." }, "socio"), null);
  assert.equal(vinculoAbogacia({ ...socio, nro_documento: "80029801" }, "socio"), null, "la empresa no es socia de sí misma");
});
