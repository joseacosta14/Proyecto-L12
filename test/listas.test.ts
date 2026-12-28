import { test } from "node:test";
import assert from "node:assert/strict";
import { causaRelevante, coincidenciaNombre, palabrasNombre } from "../src/etl/fuentes/csj.js";
import { claveNombre, documentoPy, entradaParaguaya, leerCsv } from "../src/etl/fuentes/listas.js";

const w = palabrasNombre;
test("Causas: solo delitos relacionados", () => {
  assert.equal(causaRelevante({ hechoPunible: "Lesión de confianza", caratula: null }), true);
  assert.equal(causaRelevante({ hechoPunible: "Coacción", caratula: "A S/ LAVADO DE DINERO" }), true);
  assert.equal(causaRelevante({ hechoPunible: "Coacción grave", caratula: "A S/COACCIÓN GRAVE" }), false);
});
test("Causas: comparación de nombres", () => {
  assert.equal(coincidenciaNombre(w("PEREZ GOMEZ , JUAN"), w("Juan Pérez Gómez")), "exacto");
  assert.equal(coincidenciaNombre(w("Juan Pérez Gómez"), w("Juan José Pérez Gómez")), "parcial");
  assert.equal(coincidenciaNombre(w("Juan Pérez"), w("Juan Pérez Gómez")), null);
  assert.equal(coincidenciaNombre(w("Víctor Manuel Pérez Mazo"), w("Víctor Manuel Pérez Pérez")), null);
});
test("Listas: CSV, país y documento", () => {
  const [a, b] = leerCsv('"id","name","countries","identifiers","sanctions"\n"1","X, ""Y"" SA","py","80028331-7;RG-1","P - 2021-08-24"\n"2","Z","ae","1272054",""\n');
  assert.equal(a.name, 'X, "Y" SA');
  const e = entradaParaguaya(a, "us_ofac_sdn")!;
  assert.deepEqual([e.documentos, e.desde, e.hasta], [["80028331"], "2021-08-24", null]);
  assert.equal(entradaParaguaya(b, "us_ofac_sdn"), null);
  assert.equal(documentoPy("2.121.948"), "2121948");
  assert.equal(claveNombre("KUARAHY INGENIERIA S.A.C.I.A."), claveNombre("KUARAHY INGENIERIA S.A.."));
});
