import { test } from "node:test";
import assert from "node:assert/strict";
import {
  documentoDesdeRuc, hashAddress, normalizeAddress, normalizeEmails, normalizeModalidad,
  normalizeName, normalizePhones, normalizeRuc, parseAmount, parseBool,
} from "../src/etl/normalize.js";

test("RUC: formatos variados quedan iguales", () => {
  assert.equal(normalizeRuc("80000519-8"), "80000519-8");
  assert.equal(normalizeRuc(" 80.000.519-8 "), "80000519-8");
  assert.equal(normalizeRuc("080000519-8"), "80000519-8");
  assert.equal(normalizeRuc("DNCP-002506"), "DNCP-002506"); // consorcio: id propio de la DNCP
  assert.equal(normalizeRuc(""), null);
  assert.equal(normalizeRuc(undefined), null);
});

test("cédula desde RUC de persona física", () => {
  assert.equal(documentoDesdeRuc("1794381-7"), "1794381");
  assert.equal(documentoDesdeRuc("DNCP-002506"), null);
  assert.equal(documentoDesdeRuc(null), null);
});

test("teléfonos: los formatos reales de la DNCP coinciden", () => {
  const esperado = ["0982230067"];
  for (const f of ["0982-230-067", "0982 230 067", "0982230067", "(0982) 230 - 067", "+595 982 230067", "595982230067", "0982/230-067", "0982-230.067"]) {
    assert.deepEqual(normalizePhones(f), esperado, f);
  }
  assert.deepEqual(normalizePhones("0982 230 067 / 021 496 170"), ["0982230067", "021496170"]);
  assert.deepEqual(normalizePhones("000000"), []);
  assert.deepEqual(normalizePhones("0000000000"), []);
  assert.deepEqual(normalizePhones(null), []);
});

test("emails: minúsculas, varios por campo, inválidos fuera", () => {
  assert.deepEqual(normalizeEmails("Licitaciones@Empresa.com.py"), ["licitaciones@empresa.com.py"]);
  assert.deepEqual(normalizeEmails("ana@x.com; b@empresa.com.py"), ["ana@x.com", "b@empresa.com.py"]);
  assert.deepEqual(normalizeEmails("no tiene"), []);
});

test("direcciones: abreviaturas y puntuación no impiden coincidir", () => {
  const a = normalizeAddress("Avda. Aviadores del Chaco casi López Moreira (Edificio The Top) Piso 10-Oficina 02");
  const b = normalizeAddress("AV AVIADORES DEL CHACO C/ LOPEZ MOREIRA, EDIF. THE TOP PISO 10 OF. 02");
  assert.equal(a, b);
  assert.equal(hashAddress(a!, "Asunción"), hashAddress(b!, "ASUNCION"));
  assert.equal(normalizeAddress("Paraíso N° 999 esq. Yuasy'y."), normalizeAddress("paraiso 999 esquina yuasyy"));
  // Sin número pero con calles: sí identifica un lugar.
  assert.equal(normalizeAddress("De la Conquista c/ Ruiz Díaz de Guzmán"), "de la conquista casi ruiz diaz de guzman");
});

test("direcciones genéricas no generan nodo", () => {
  for (const d of ["", "No aplica.-", "S/D", "Paraguay", "Asunción", "x", "1234", "Coronel Oviedo", "Santa Rita", "Pettirossi"]) {
    assert.equal(normalizeAddress(d), null, d);
  }
});

test("montos y booleanos que vienen como texto", () => {
  assert.equal(parseAmount("83483325"), 83483325);
  assert.equal(parseAmount(149900000), 149900000);
  assert.equal(parseAmount(""), null);
  assert.equal(parseAmount("abc"), null);
  assert.equal(parseBool("False"), false);
  assert.equal(parseBool("True"), true);
  assert.equal(parseBool("quizas"), null);
});

test("modalidad sin tabulaciones ni espacios extra", () => {
  assert.equal(normalizeModalidad("Especiales\tSubasta a la baja electrónica internacional"), "Subasta a la baja electrónica internacional");
  assert.equal(normalizeModalidad("Selección basada en la calidad y el costo "), "Selección basada en la calidad y el costo");
  assert.equal(normalizeModalidad("Licitación pública internacional"), normalizeModalidad("Licitación Pública Internacional"));
});

test("nombres normalizados", () => {
  assert.equal(normalizeName("  Eduardo Agustín  Duarte-Rojas "), "EDUARDO AGUSTIN DUARTE ROJAS");
});
