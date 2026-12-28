import { test } from "node:test";
import assert from "node:assert/strict";
import { coincideConPadron, identificar, leerSemillas, proponenteNombra } from "../src/casos/ampliar.js";
import { parsearMades, urlBusquedaMades } from "../src/etl/fuentes/mades.js";

test("Semillas: nombres, documentos y notas", () => {
  const [a, b, c] = leerSemillas("# encabezado\nJuan Pérez Gómez # imputación 2023\n80.031.037-3\n\n 1234567 \n");
  assert.deepEqual([a.texto, a.documento, a.nota], ["Juan Pérez Gómez", null, "imputación 2023"]);
  assert.deepEqual(a.palabras, ["GOMEZ", "JUAN", "PEREZ"]);
  assert.equal(b.documento, "80031037");
  assert.equal(c.documento, "1234567");
});

test("Padrón: un nombre lleva a una cédula solo si es único", () => {
  const [s] = leerSemillas("Juan Pérez Gómez");
  const c1 = { numero: "111", dv: "1", nombre: "PEREZ GOMEZ, JUAN", estado: "ACTIVO" };
  const c2 = { numero: "222", dv: "2", nombre: "PEREZ GOMEZ, JUAN", estado: "ACTIVO" };
  const c3 = { numero: "333", dv: "3", nombre: "PEREZ GOMEZ, JUAN JOSE", estado: "ACTIVO" };
  assert.equal(coincideConPadron(s, c1), "exacto");
  assert.equal(coincideConPadron(s, c3), "parcial");
  const uno = identificar(s, [{ ...c1, coincidencia: "exacto" }, { ...c3, coincidencia: "parcial" }]);
  assert.deepEqual([uno.confianza, uno.documento], ["nombre_unico", "111"]);
  const dos = identificar(s, [{ ...c1, coincidencia: "exacto" }, { ...c2, coincidencia: "exacto" }]);
  assert.deepEqual([dos.confianza, dos.documento], ["homonimos", null]);
  assert.equal(identificar(s, [{ ...c3, coincidencia: "parcial" }]).documento, null);
});

test("Padrón: sociedades sin forma societaria; dos palabras de persona no alcanzan", () => {
  const [s, p] = leerSemillas("Grupo Tapyracuai S.A.\nNair Chimenes");
  assert.equal(coincideConPadron(s, { numero: "80031037", dv: "3", nombre: "GRUPO TAPYRACUAI SOCIEDAD ANONIMA", estado: "ACTIVO" }), "exacto");
  assert.equal(coincideConPadron(p, { numero: "999", dv: "1", nombre: "CHIMENES, NAIR", estado: "ACTIVO" }), null);
});

test("MADES: el proponente nombra a la semilla", () => {
  assert.equal(proponenteNombra("Juan Pérez Gómez", "AGRO X S.A., y su representante legal el Señor JUAN PEREZ GOMEZ", false), true);
  assert.equal(proponenteNombra("Juan Pérez Gómez", "JUAN PEREZ", false), false);
  assert.equal(proponenteNombra("VILLA LOMA S.A.", "VILLA LOMA S.A, LAURA MARCELA CASUSO", true), true);
  assert.equal(proponenteNombra("ALFA S.A.", "ALFA OMEGA S.A.", true), false);
});

test("MADES: lectura de la página de resultados", () => {
  const html = `<p>14.598 registros encontrados &mdash; pagina 1 de 730</p>
  <div>Nro. DIA:</div><div>Vencimiento:</div><div>2026-11-27</div><div>Año:</div><div>2026</div>
  <div>Proponente:</div><div>VAMER E.A.S., y su Representante legal</div><div>Proyecto:</div><div>LOTEAMIENTO</div>
  <div>Ubicación:</div><div>Distrito de Cambyreta</div><a href="https://www.mades.gov.py/expediente/loteamiento-1158/">Ver</a>
  <div>Nro. DIA:</div><div>Vencimiento:</div><div>Año:</div><div>2025</div>
  <div>Proponente:</div><div>RODAN S.R.L.</div><div>Proyecto:</div><div>FRACCION &#8211; 2</div>
  <div>Ubicación:</div><div>Minga Guazú</div><a href="https://www.mades.gov.py/expediente/fraccion-2/">Ver</a>`;
  const r = parsearMades(html);
  assert.equal(r.total, 14598);
  assert.deepEqual(r.filas.map((f) => [f.proponente, f.proyecto, f.anio, f.vencimiento]), [
    ["VAMER E.A.S., y su Representante legal", "LOTEAMIENTO", "2026", "2026-11-27"],
    ["RODAN S.R.L.", "FRACCION – 2", "2025", null],
  ]);
  assert.equal(r.filas[1].expediente, "https://www.mades.gov.py/expediente/fraccion-2/");
  assert.match(urlBusquedaMades("proponente", "VILLA LOMA", 2), /proponente=VILLA\+LOMA&pag=2$/);
});
