import { test } from "node:test";
import assert from "node:assert/strict";
import { mapRelease } from "../src/etl/ocds/mapper.js";

/** Registro reducido con la misma forma que los de la DNCP (montos como texto, ids PY-RUC). */
const release = {
  ocid: "ocds-03ad3f-999999-1",
  planning: { identifier: "999999" },
  buyer: { id: "DNCP-SICP-CODE-317", name: "Institución de prueba" },
  tender: {
    title: "Adquisición de insumos",
    statusDetails: "Adjudicada",
    value: { amount: "300000000", currency: "PYG" },
    datePublished: "2026-06-17T07:31:42-04:00",
    procurementMethod: "open",
    procurementMethodDetails: "Menor cuantía nacional",
    tenderPeriod: { durationInDays: "12", endDate: "2026-06-29T08:30:00-04:00" },
    numberOfTenderers: "3",
    tenderers: [
      { id: "PY-RUC-80000001-1", name: "ALFA SA" },
      { id: "PY-RUC-80000002-2", name: "BETA SRL" },
      { id: "PY-RUC-1794381-7", name: "JUAN PEREZ" },
    ],
    documents: [{ documentType: "tenderNotice", url: "https://www.contrataciones.gov.py/x" }],
  },
  parties: [
    {
      id: "DNCP-SICP-CODE-317", name: "Institución de prueba", roles: ["buyer", "procuringEntity"],
      details: { level: "Entes Autónomos y Autárquicos", entityType: "Entidades Descentralizadas" },
      additionalIdentifiers: [{ id: "2026.23.18", scheme: "PY-PGN", legalName: "Servicio Nacional de Calidad y Sanidad Vegetal y de Semillas" }],
      contactPoint: { name: "UOC", email: "uoc@inst.gov.py", telephone: "(021) 555-123" },
    },
    {
      id: "PY-RUC-80000001-1", name: "ALFA SA", roles: ["tenderer", "supplier"],
      identifier: { id: "80000001-1", scheme: "PY-RUC", legalName: "ALFA S.A." },
      address: { streetAddress: "Avda. España 123 c/ Brasil", locality: "Asunción", region: "Capital" },
      contactPoint: { name: "Ana Gómez", email: "VENTAS@alfa.com.py", telephone: "0981-111-222" },
      details: { legalEntityTypeDetail: "S.A." },
    },
    {
      id: "PY-RUC-80000002-2", name: "BETA SRL", roles: ["tenderer"],
      identifier: { id: "80000002-2", scheme: "PY-RUC", legalName: "BETA S.R.L." },
      // Misma dirección y teléfono que ALFA, escritos distinto: deben converger al mismo nodo.
      address: { streetAddress: "Av España N° 123 casi Brasil", locality: "ASUNCION", region: "Capital" },
      contactPoint: { email: "beta@gmail.com", telephone: "+595 981 111222" },
      details: { legalEntityTypeDetail: "S.R.L." },
    },
    {
      id: "PY-RUC-1794381-7", name: "JUAN PEREZ", roles: ["tenderer"],
      identifier: { id: "1794381-7", scheme: "PY-RUC", legalName: "JUAN PÉREZ" },
      address: { streetAddress: "No aplica" },
      contactPoint: { email: "juan@hotmail.com" },
      details: { legalEntityTypeDetail: "Persona Física - Bienes y Servicios" },
    },
  ],
  awards: [
    {
      id: "aw-1", date: "2026-07-20T00:00:00-04:00", statusDetails: "Adjudicado",
      value: { amount: "71000000", currency: "PYG" },
      suppliers: [{ id: "PY-RUC-80000001-1", name: "ALFA SA" }],
    },
  ],
  contracts: [
    {
      awardID: "aw-1", value: { amount: "71000000", currency: "PYG" },
      amendments: [{ description: "Ampliación de Monto", amendsAmount: { amount: 7100000, currency: "PYG" } }],
    },
  ],
  complaints: [{
    id: "1",
    intervenients: [
      { id: "x", name: "BETA SRL", roles: ["claimant"] },
      { id: "y", name: "Juez Pérez", roles: ["judge"] },
    ],
  }],
};

test("mapea la licitación con sus agregados", () => {
  const b = mapRelease(release);
  assert.equal(b.licitaciones.length, 1);
  const l = b.licitaciones[0];
  assert.equal(l.ocid, "ocds-03ad3f-999999-1");
  assert.equal(l.id_llamado, "999999");
  assert.equal(l.monto_estimado, 300000000);
  assert.equal(l.modalidad, "Menor cuantía nacional");
  assert.equal(l.duracion_ofertas_dias, 12);
  assert.equal(l.numero_oferentes, 3);
  assert.equal(l.n_protestas, 1);
  assert.equal(l.monto_contratado, 71000000);
  assert.equal(l.n_enmiendas, 1);
  assert.equal(l.monto_enmiendas, 7100000);
  assert.equal(l.max_ampliacion_contrato, 0.1);
  assert.deepEqual(l.protestantes, ["BETA SRL"]);
  assert.equal(l.institucion_id, "DNCP-SICP-CODE-317");
});

test("institución, empresas y ofertas", () => {
  const b = mapRelease(release);
  assert.deepEqual(b.instituciones.map((i) => i.id_dncp), ["DNCP-SICP-CODE-317"]);
  assert.equal(b.instituciones[0].codigo_pgn, "23.18");
  assert.deepEqual(b.empresas.map((e) => e.ruc).sort(), ["1794381-7", "80000001-1", "80000002-2"]);
  assert.deepEqual(b.ofertas.map((o) => o.ruc).sort(), ["1794381-7", "80000001-1", "80000002-2"]);
  assert.equal(b.empresas.find((e) => e.ruc === "80000001-1")!.contacto_nombre, "Ana Gómez");
});

test("dirección y teléfono escritos distinto convergen al mismo nodo", () => {
  const b = mapRelease(release);
  const dirs = b.direcciones.filter((d) => ["80000001-1", "80000002-2"].includes(d.ruc));
  assert.equal(dirs.length, 2);
  assert.equal(dirs[0].hash_direccion, dirs[1].hash_direccion);
  const tels = b.contactos.filter((c) => c.tipo === "telefono");
  assert.deepEqual(new Set(tels.map((t) => t.valor)), new Set(["0981111222"]));
  assert.equal(tels.length, 2);
});

test("dirección genérica no crea nodo", () => {
  const b = mapRelease(release);
  assert.equal(b.direcciones.some((d) => d.ruc === "1794381-7"), false);
});

test("persona física: titular por cédula; empresas sin persona", () => {
  const b = mapRelease(release);
  assert.deepEqual(b.titulares, [{ documento: "1794381", ruc: "1794381-7", nombre_normalizado: "JUAN PEREZ" }]);
});

test("adjudicación con su proveedor y monto", () => {
  const b = mapRelease(release);
  const id = "ocds-03ad3f-999999-1/aw-1";
  assert.deepEqual(b.adjudicaciones.map((a) => [a.id_adjudicacion, a.id_original]), [[id, "aw-1"]]);
  assert.deepEqual(b.adjudicados, [{ id_adjudicacion: id, ruc: "80000001-1", monto: 71000000 }]);
  assert.equal(b.adjudicaciones[0].fecha_firma_contrato, null); // el contrato no trae dateSigned
});

test("adjudicación con la primera firma de sus contratos", () => {
  const r = { ...release, contracts: [
    { awardID: "aw-1", dateSigned: "2026-08-10T12:00:00-04:00" },
    { awardID: "aw-1", dateSigned: "2026-08-01T12:00:00-04:00" },
    { awardID: "otro", dateSigned: "2026-07-01T12:00:00-04:00" },
  ] };
  assert.equal(mapRelease(r).adjudicaciones[0].fecha_firma_contrato, "2026-08-01T12:00:00-04:00");
});

test("quien gana pero no figura en tenderers igual cuenta como oferente", () => {
  const r = structuredClone(release);
  r.tender.tenderers = [];
  const b = mapRelease(r);
  assert.deepEqual(b.ofertas.map((o) => o.ruc), ["80000001-1"]);
});

test("registro sin ocid se ignora", () => {
  const b = mapRelease({ tender: {} });
  assert.equal(b.licitaciones.length, 0);
});

test("oferente que no está en parties igual crea su empresa", () => {
  const r = structuredClone(release);
  r.tender.tenderers.push({ id: "PY-RUC-3811527-1", name: "ALDO OSCAR ACUÑA " });
  const b = mapRelease(r);
  const e = b.empresas.find((x) => x.ruc === "3811527-1");
  assert.ok(e);
  assert.equal(e!.razon_social, "ALDO OSCAR ACUÑA");
  assert.equal(e!.tipo_persona, "desconocido");
  assert.ok(b.ofertas.some((o) => o.ruc === "3811527-1"));
});

test("coaseguros se clasifican como agrupación aunque figuren como S.A.", () => {
  const r = structuredClone(release);
  r.parties[1].identifier!.legalName = "COASEGURO ASEGURADORA YACYRETA S.A./LA CONSOLIDADA S.A. DE SEGUROS.-";
  const b = mapRelease(r);
  assert.equal(b.empresas.find((e) => e.ruc === "80000001-1")!.tipo_persona, "consorcio");
});

test("contactos de la institución convocante: mismos nodos de contacto, otra relación", () => {
  const b = mapRelease(release);
  assert.deepEqual(b.contactos_institucion.map((c) => [c.tipo, c.id_dncp]).sort(), [["email", "DNCP-SICP-CODE-317"], ["telefono", "DNCP-SICP-CODE-317"]]);
  assert.ok(b.contactos_institucion.some((c) => c.valor === "uoc@inst.gov.py"));
  assert.ok(!b.contactos.some((c) => c.valor === "uoc@inst.gov.py"), "no se mezclan con los de los proveedores");
});
