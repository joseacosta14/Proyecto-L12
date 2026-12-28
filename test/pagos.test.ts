import { test } from "node:test";
import assert from "node:assert/strict";
import { cobrosDeContratos, contratosPorAdjudicacion, normalizarFactura } from "../src/etl/ocds/pagos.js";
import { mapRelease } from "../src/etl/ocds/mapper.js";

const tx = (id: string, sistema: string, factura: string, fecha: string, monto: number, extra: Record<string, unknown> = {}) => ({
  id, sourceSystem: sistema, date: `${fecha}T00:00:00-04:00`,
  payee: { id: "PY-RUC-80012224-0", name: "ASUNCION COMUNICACIONES S.A" },
  value: { amount: monto, currency: "PYG" },
  finantialObligations: [{ id: factura, bill: { id: factura, date: "2011-11-23T00:00:00-04:00", amount: { amount: monto } }, retentions: [] }],
  ...extra,
});

test("pagos: la factura se normaliza para unir SIAF y SICP", () => {
  assert.equal(normalizarFactura("001-001-0015743"), "1-1-15743");
  assert.equal(normalizarFactura("001-001-15743"), "1-1-15743");
  assert.equal(normalizarFactura(""), null);
});

test("pagos: el mismo pago en SIAF y SICP cuenta una vez", () => {
  const c = [{ id: "C1", awardID: "a1", value: { amount: 74990000 }, implementation: { transactions: [
    tx("t1", "SIAF", "001-001-0015743", "2011-12-07", 74990000),
    tx("t2", "SICP", "001-001-15743", "2011-12-20", 74990000),
  ] } }];
  const [r] = cobrosDeContratos(c, (a) => `o/${a}`);
  assert.equal(r.monto_pagado, 74990000);
  assert.equal(r.n_pagos, 1);
  assert.equal(r.id_adjudicacion, "o/a1");
  assert.equal(r.ruc, "80012224-0");
  assert.equal(r.dias_pago_mediana, 14);
});

test("pagos: un pago repetido con otro id cuenta una vez; las cuotas de una factura se suman", () => {
  const c = [{ id: "C1", awardID: "a1", implementation: { transactions: [
    tx("t1", "SIAF", "F1", "2026-02-05", 85807387),
    tx("t2", "SIAF", "F1", "2026-02-05", 85807387), // repetido
    tx("t3", "SIAF", "F2", "2026-02-05", 100),
    tx("t4", "SIAF", "F2", "2026-03-05", 100), // segunda cuota de la misma factura
  ] } }];
  const [r] = cobrosDeContratos(c, (a) => a);
  assert.equal(r.monto_pagado, 85807387 + 200);
  assert.equal(r.n_pagos, 3);
  assert.equal(r.n_facturas, 2);
  assert.equal(r.primer_pago, "2026-02-05");
  assert.equal(r.ultimo_pago, "2026-03-05");
});

test("pagos: multas, varios contratos de una adjudicación y cobradores aparte", () => {
  const multa = { finantialObligations: [{ id: "F9", bill: { id: "F9" }, retentions: [{ name: "MULTA", amount: { amount: 500 } }, { name: "IVA", amount: { amount: 99 } }] }] };
  const c = [
    { id: "C1", awardID: "a1", value: { amount: 1000, currency: "PYG" }, amendments: [{ amendsAmount: { amount: 200 } }], implementation: { transactions: [tx("t1", "SIAF", "F9", "2024-01-01", 900, multa)] } },
    { id: "C2", awardID: "a1", value: { amount: 300, currency: "PYG" }, implementation: { transactions: [tx("t2", "SIAF", "F10", "2025-01-01", 300, { payee: { id: "PY-RUC-555-1", name: "OTRO" } })] } },
  ];
  const k = contratosPorAdjudicacion(c).get("a1")!;
  assert.equal(k.n_contratos, 2);
  assert.equal(k.monto_contratado, 1300);
  assert.equal(k.monto_enmiendas, 200);
  assert.equal(k.moneda_contrato, "PYG");
  const rs = cobrosDeContratos(c, (a) => a);
  assert.equal(rs.length, 2);
  const a = rs.find((r) => r.ruc === "80012224-0")!;
  assert.equal(a.multas, 500);
  assert.deepEqual(a.contratos, ["C1"]);
  assert.equal(rs.find((r) => r.ruc === "555-1")!.razon_social, "OTRO");
});

test("pagos: el mapper los agrega por adjudicación con el monto contratado", () => {
  const b = mapRelease({
    ocid: "ocds-x-1", tender: { title: "T" },
    awards: [{ id: "a1", value: { amount: 1000 }, suppliers: [{ id: "PY-RUC-80012224-0", name: "X" }] }],
    contracts: [{ id: "C1", awardID: "a1", value: { amount: 1000, currency: "PYG" }, implementation: { transactions: [tx("t1", "SIAF", "F1", "2024-01-01", 1500)] } }],
  });
  assert.equal(b.adjudicaciones[0].monto_contratado, 1000);
  assert.equal(b.cobros[0].id_adjudicacion, "ocds-x-1/a1");
  assert.equal(b.cobros[0].monto_pagado, 1500);
});

import { alertaB9, unaPorLicitacion, type FilaB9 } from "../src/detectores/b9-pagado-sobre-contrato.js";

const fila = (cobros: Partial<FilaB9["cobros"][number]>[], extra: Partial<FilaB9> = {}): FilaB9 => ({
  elementId: "e1", ocid: "ocds-1", titulo: "Mantenimiento", institucion: "Ministerio", modalidad: "Licitación Pública Nacional",
  fecha_publicacion: "2022-01-01", n_adjudicaciones: 1, monto_adjudicado: 1_000_000_000, monto_contratado: 1_000_000_000,
  monto_enmiendas: 0, n_contratos: 1, moneda: "PYG", url: null, fuente: "DNCP",
  cobros: cobros.map((c) => ({ ruc: "80000001-1", razon_social: "X S.A.", adjudicada: true, monto: 0, monto_facturado: null, monedas: ["PYG"], n_pagos: 3, primer_pago: "2022-02-01", ultimo_pago: "2022-12-01", multas: 0, ...c })),
  ...extra,
});

test("B9: pagado sobre lo contratado, por niveles", () => {
  assert.equal(alertaB9(fila([{ monto: 1_100_000_000 }])), null); // 1,1 veces: no
  assert.equal(alertaB9(fila([{ monto: 1_300_000_000 }]))!.nivel, "baja");
  assert.equal(alertaB9(fila([{ monto: 1_600_000_000 }]))!.nivel, "media");
  const a = alertaB9(fila([{ monto: 2_500_000_000, multas: 1000 }]))!;
  assert.equal(a.nivel, "alta");
  assert.equal(a.id, "B9:ocds-1|80000001-1");
  assert.equal((a.evidencia as { exceso: number }).exceso, 1_500_000_000);
  assert.ok(a.motivos.some((m) => m.includes("multas")));
  // Las enmiendas cuentan como contratado.
  assert.equal(alertaB9(fila([{ monto: 1_600_000_000 }], { monto_enmiendas: 400_000_000 })), null);
  // Poco dinero: no.
  assert.equal(alertaB9(fila([{ monto: 30_000_000 }], { monto_contratado: 10_000_000, monto_adjudicado: 10_000_000 })), null);
});

test("B9: otra moneda o contrato en dólares cargado como guaraníes no se comparan", () => {
  assert.equal(alertaB9(fila([{ monto: 5_000_000_000, monedas: ["USD"] }])), null);
  assert.equal(alertaB9(fila([{ monto: 46_429_605_580 }], { monto_contratado: 6_035_995, monto_adjudicado: 6_035_995 })), null); // ×7.692
});

test("B9: cobra una empresa no adjudicada", () => {
  const a = alertaB9(fila([{ ruc: "555-1", razon_social: "OTRO", adjudicada: false, monto: 50_000_000 }], { n_adjudicaciones: 0, monto_contratado: 0, monto_adjudicado: 0 }))!;
  assert.equal(a.nivel, "media");
  assert.match(a.titulo, /no adjudicada/);
  assert.deepEqual(a.involucra, ["555-1"]);
});

test("B9: una alerta por licitación, con la de mayor exceso", () => {
  const a1 = alertaB9(fila([{ monto: 2_500_000_000 }]))!;
  const a2 = alertaB9(fila([{ monto: 1_600_000_000, ruc: "2-2" }]))!;
  const u = unaPorLicitacion([a2, a1]);
  assert.equal(u.id, "B9:ocds-1");
  assert.equal(u.nivel, "alta");
  assert.equal((u.evidencia as { exceso_total: number }).exceso_total, 2_100_000_000);
  assert.deepEqual(u.involucra, ["2-2", "80000001-1"]);
});

test("B9: si lo facturado no supera lo contratado, no alerta aunque el pago sí (caso 417213)", () => {
  assert.equal(alertaB9(fila([{ monto: 19_799_887_750, monto_facturado: 10_791_628_000 }], { monto_contratado: 13_986_000_000, monto_adjudicado: 13_986_000_000 })), null);
  const a = alertaB9(fila([{ monto: 3_000_000_000, monto_facturado: 2_500_000_000 }]))!;
  assert.equal((a.evidencia as { exceso: number }).exceso, 1_500_000_000);
});

test("pagos: lo facturado cuenta cada factura una vez, aunque el pago sea mayor", () => {
  const conFactura = (id: string, fecha: string, valor: number) => tx(id, "SIAF", "001-001-0001727", fecha, valor,
    { finantialObligations: [{ id: "x", bill: { id: "001-001-0001727", date: "2023-06-15", amount: { amount: 658560000 } }, retentions: [] }] });
  const c = [{ id: "C1", awardID: "a1", implementation: { transactions: [conFactura("t1", "2024-01-10", 1229199104), conFactura("t2", "2024-02-10", 5)] } }];
  const [r] = cobrosDeContratos(c, (a) => a);
  assert.equal(r.monto_facturado, 658560000);
  assert.equal(r.monto_pagado, 1229199104 + 5);
});

test("pagos: SICP con solo el número de factura no duplica lo de SIAF", () => {
  const c = [{ id: "C1", awardID: "a1", implementation: { transactions: [
    tx("t1", "SIAF", "001-002-0008734", "2018-02-01", 365700059),
    tx("t2", "SICP", "8734", "2018-02-01", 365700059),
    tx("t3", "SICP", "32220", "2018-02-01", 10), // solo en SICP: queda SICP, el que más pagó, sin sumar SIAF
  ] } }];
  const [r] = cobrosDeContratos(c, (a) => a);
  assert.equal(r.monto_pagado, 365700069);
  assert.equal(r.monto_facturado, 365700069);
});

test("enmiendas: fecha, contrato y lo pagado antes de cada una (el mayor sistema)", () => {
  const c = [{
    id: "C1", awardID: "a1", dateSigned: "2016-03-31T12:00:00-04:00", value: { amount: 1000, currency: "PYG" },
    amendments: [
      { date: "2017-12-21T00:00:00-04:00", amendsAmount: { amount: 340, currency: "PYG" } },
      { date: "2019-12-17T00:00:00-04:00", amendsAmount: { amount: 1 } },
      { amendsAmount: { amount: 5 } }, // sin fecha: suma al total, no a la lista
    ],
    implementation: { transactions: [
      tx("t1", "SIAF", "F1", "2016-06-13", 40),
      tx("t2", "SICP", "F1", "2016-06-20", 40),
      tx("t3", "SIAF", "F2", "2017-11-01", 26),
      tx("t4", "SIAF", "F3", "2018-02-23", 180),
    ] },
  }];
  const k = contratosPorAdjudicacion(c).get("a1")!;
  assert.equal(k.monto_enmiendas, 346);
  assert.deepEqual(k.enmiendas_fecha, ["2017-12-21", "2019-12-17"]);
  assert.deepEqual(k.enmiendas_monto, [340, 1]);
  assert.deepEqual(k.enmiendas_contrato_monto, [1000, 1000]);
  assert.deepEqual(k.enmiendas_contrato_firma, ["2016-03-31", "2016-03-31"]);
  assert.deepEqual(k.enmiendas_pagado_antes, [66, 246]); // SIAF 66 > SICP 40
  assert.deepEqual(k.enmiendas_n_pagos_contrato, [4, 4]);
});
