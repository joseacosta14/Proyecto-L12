import { test } from "node:test";
import assert from "node:assert/strict";
import { filasPorAltura, montoGs, montosEn, necesitaOcr, renglonesTsv } from "../src/etl/fuentes/ocr.js";

// OCR de los escaneos de la DNCP: partes puras.

test("OCR: un PDF con poco texto por página es un escaneo", () => {
  assert.equal(necesitaOcr("\f\f\f", 3), true);
  assert.equal(necesitaOcr("Pág. 1\f", 2), true);
  assert.equal(necesitaOcr("x".repeat(200), 2), false);
});

test("OCR: montos en guaraníes con puntos de miles", () => {
  assert.equal(montoGs("351.600.000"), 351_600_000);
  assert.equal(montoGs("Gs. 1.234"), 1234);
  assert.equal(montoGs("₲ 12.500,00"), 12_500);
  assert.equal(montoGs("1.5OO.OOO"), 1_500_000);
  assert.equal(montoGs("2l.000"), 21_000);
  assert.equal(montoGs("950"), 950);
  assert.equal(montoGs("1.5"), null);
  assert.equal(montoGs("12.34.5"), null);
  assert.equal(montoGs("m2"), null);
  assert.equal(montoGs("3,430,000"), 3_430_000);
  assert.equal(montoGs("5,750"), 5_750);
  assert.equal(montoGs("123,00"), 123);
  assert.deepEqual(montosEn("Ítem 3 Empedrado m2 1.200 85.000 102.000.000"), [3, 1200, 85_000, 102_000_000]);
  // Fila real del dictamen de la 461292, leída con OCR.
  assert.deepEqual(montosEn("M2 123,00 31.000 32.100 29.900 1D 464591 31.000 3.813.000"), [123, 31_000, 32_100, 29_900, 31_000, 3_813_000]);
  assert.deepEqual(montosEn("M2 113,00 28.000 3.164.00("), [113, 28_000]);
});

const cab = "level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext";
const fila = (b: number, l: number, x: number, y: number, t: string, conf = 90) => `5\t1\t${b}\t1\t${l}\t1\t${x}\t${y}\t40\t20\t${conf}\t${t}`;

test("OCR: renglones del TSV en orden de lectura", () => {
  const tsv = [cab, "1\t1\t0\t0\t0\t0\t0\t0\t2480\t3508\t-1\t", fila(1, 2, 10, 200, "segundo"), fila(1, 1, 60, 100, "mundo", 80), fila(1, 1, 10, 100, "hola"), fila(1, 1, 99, 100, " ")].join("\n");
  const r = renglonesTsv(tsv, 4);
  assert.deepEqual(r.map((x) => x.texto), ["hola mundo", "segundo"]);
  assert.equal(r[0].pagina, 4);
  assert.equal(r[0].confianza, 85);
});

test("OCR: renglones de bloques distintos a la misma altura forman una fila", () => {
  const tsv = [cab, fila(1, 1, 10, 100, "Empedrado"), fila(2, 1, 800, 104, "85.000"), fila(1, 2, 10, 160, "Cordón")].join("\n");
  const filas = filasPorAltura(renglonesTsv(tsv, 1));
  assert.equal(filas.length, 2);
  assert.deepEqual(filas[0].map((r) => r.texto), ["Empedrado", "85.000"]);
});
