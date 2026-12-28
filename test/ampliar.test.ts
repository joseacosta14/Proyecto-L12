import { test } from "node:test";
import assert from "node:assert/strict";
import { coincideConPadron, identificar, indiceHermanas, leerSemillas, proponenteNombra, raicesNombre, type SociedadRegistro } from "../src/casos/ampliar.js";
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

test("Hermanas: mismo correo, raíz rara del nombre, y no los correos de estudio", () => {
  const sa = "SOCIEDADES ANONIMAS";
  const soc = (ruc: string, nombre: string, correo: string | null, fechaRegistro: string | null = null, tipo = sa): SociedadRegistro => ({ ruc, nombre, tipo, correo, fechaRegistro });
  const registro = [
    soc("80061977", "ITAPOPO MATERIALES DE CONSTRUCCIÓN SOCIEDAD ANÓNIMA", "itapopohome@hotmail.com", "2019-06-04"),
    soc("80061978", "LOGÍSTICA ITAPOPO SOCIEDAD ANÓNIMA", "ITAPOPOHOME@hotmail.com", "2019-06-04"),
    soc("80061994", "CANTERA ITAPOPO SOCIEDAD ANONIMA", "itapopohome@hotmail.com", "2019-06-04"),
    soc("80016165", "CERÁMICA ITAPOPO SOCIEDAD ANÓNIMA", "ceramica@hotmail.com", "2019-06-11"),
    soc("80097857", "COMISION VECINAL COLONIA ITAPOPO", null, null, "ASOCIACIONES QUE TENGAN POR OBJETO EL BIEN COMUN"),
    // Misma palabra, pero inscripta años después y con otro correo: no es hermana.
    soc("80120000", "ITAPOPO AGRO S.A.", "agro@gmail.com", "2023-02-01"),
    // RUC seguido y el mismo día, pero sin correo ni nombre en común: no es hermana.
    soc("80061980", "TRANSPORTES DEL NORTE S.A.", "otro@gmail.com", "2019-06-04"),
    // Un estudio contable con 25 clientes: ni su correo ni la palabra «CLIENTE» (en 25 nombres) arman grupos.
    ...Array.from({ length: 25 }, (_, i) => soc(String(80070000 + i * 100), `CLIENTE ${String.fromCharCode(65 + i)}${String.fromCharCode(65 + i)}ZE S.R.L.`, "estudio@gmail.com", null, "SOCIEDADES DE RESPONSABILIDAD LIMITADA")),
  ];
  const { hermanas, correoCompartido } = indiceHermanas(registro);
  const h = hermanas("80061977");
  assert.deepEqual(h.map((x) => x.ruc), ["80061978", "80061994", "80016165"]);
  assert.equal(h[0].fuerte, true);
  assert.ok(h[0].razones.includes("RUC casi seguido"));
  assert.ok(h[0].razones.includes("inscriptas el mismo día (2019-06-04)"));
  assert.ok(h[1].razones.includes("RUC casi seguido")); // 80061994: a 17 de distancia
  assert.equal(h[2].fuerte, false); // Cerámica: «ITAPOPO» e inscripta una semana después
  assert.ok(h[2].razones.includes("inscriptas con 7 días de diferencia"));
  assert.deepEqual(hermanas("80070000"), []);
  assert.equal(correoCompartido("80070000"), 25);
  assert.deepEqual(hermanas("80097857"), []); // no es una sociedad comercial
});

test("Hermanas: raíces del nombre sin forma societaria ni palabras genéricas", () => {
  assert.deepEqual(raicesNombre("Grupo Itapopo Import Export S.A."), ["ITAPOPO"]);
  assert.deepEqual(raicesNombre("SOCIEDAD ANÓNIMA DEL SUR"), []);
});
