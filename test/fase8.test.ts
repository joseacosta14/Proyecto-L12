import { test } from "node:test";
import assert from "node:assert/strict";
import { agruparComunidades, identificadorComun, idGrupo, metricasGrupo, type DatosCoofertas, type LicitacionCo } from "../src/detectores/coofertas.js";
import { alertaA3, alertasNucleos, nucleosCandidatos } from "../src/detectores/a3-rotacion.js";
import { alertasA4 } from "../src/detectores/a4-cobertura.js";
import { alertaA6 } from "../src/detectores/a6-comunidades-cerradas.js";

let n = 0;
const lic = (oferentes: string[], ganadores: string[], institucion = "Municipalidad de X", fecha?: string): LicitacionCo => {
  n++;
  return { ocid: `o${n}`, titulo: `Obra ${n}`, institucion, fecha: fecha ?? `2025-${String((n % 12) + 1).padStart(2, "0")}-01`, oferentes, ganadores, monto_adjudicado: 100 };
};
function datos(licitaciones: LicitacionCo[], vinculos: DatosCoofertas["vinculos"] = []): DatosCoofertas {
  const empresas = new Map<string, { ruc: string; razon_social: string; elementId: string; fuente: string }>();
  for (const l of licitaciones) for (const r of l.oferentes) empresas.set(r, { ruc: r, razon_social: `EMPRESA ${r}`, elementId: `e-${r}`, fuente: "DNCP" });
  return { licitaciones, empresas, vinculos };
}

test("co-ofertas: métricas de un grupo", () => {
  const ls = [
    lic(["A", "B"], ["A"], "M1", "2025-01-01"),
    lic(["A", "B", "Z"], ["B"], "M1", "2025-02-01"),
    lic(["A", "B"], ["A"], "M2", "2025-03-01"),
    lic(["A", "B"], ["A", "B"], "M1", "2025-04-01"), // dos lotes
    lic(["A", "Z"], ["Z"], "M3", "2025-05-01"), // un solo miembro: no es compartida
  ];
  const m = metricasGrupo(["B", "A"], datos(ls));
  assert.deepEqual(m.miembros, ["A", "B"]);
  assert.equal(m.compartidas.length, 4);
  assert.equal(m.cerramiento, 8 / 9);
  assert.equal(m.exclusividad, 8 / 9);
  assert.equal(m.ganadas_por_miembros, 4);
  assert.equal(m.unicas.length, 3);
  assert.deepEqual(m.victorias, { A: 2, B: 1 });
  assert.equal(m.cambios_de_ganador, 2);
  assert.deepEqual(m.externos, [{ ruc: "Z", ofertas: 1 }]);
  assert.deepEqual(m.institucion_principal, { nombre: "M1", parte: 0.75 });
});

test("co-ofertas: identificadores de una misma empresa extranjera y grupos", () => {
  const comun = identificadorComun([
    { ruc: "E-00016351", razon_social: "CMA SMALL SYSTEMS AB * * *", elementId: "1", fuente: null },
    { ruc: "CMA-SMALL-SYSTEMS-AKTIEBOLAG", razon_social: "CMA Small Systems Aktiebolag", elementId: "2", fuente: null },
    { ruc: "80000001-1", razon_social: "ALFA BETA GAMA SA", elementId: "3", fuente: null },
    { ruc: "80000002-2", razon_social: "ALFA BETA GAMA SA", elementId: "4", fuente: null }, // RUC paraguayos: no se unen
  ]);
  assert.deepEqual([...comun], [["E-00016351", "CMA-SMALL-SYSTEMS-AKTIEBOLAG"]]);
  const d = { empresas: new Map([["CMA-SMALL-SYSTEMS-AKTIEBOLAG", { ruc: "CMA-SMALL-SYSTEMS-AKTIEBOLAG", razon_social: null, elementId: "2", fuente: null, alias: ["E-00016351"] }]]) };
  assert.deepEqual(agruparComunidades(new Map([["E-00016351", 1], ["CMA-SMALL-SYSTEMS-AKTIEBOLAG", 1], ["X", 2]]), d), [["CMA-SMALL-SYSTEMS-AKTIEBOLAG"], ["X"]]);
  assert.equal(idGrupo(["B", "A"]), idGrupo(["A", "B"]));
});

test("A3: se turnan para ganar en la misma institución", () => {
  const ls = [
    lic(["A", "B"], ["A"]), lic(["A", "B"], ["B"]), lic(["A", "B", "C"], ["A"]), lic(["A", "B"], ["B"]),
    lic(["A", "B"], ["A"]), lic(["A", "B"], ["B"]), lic(["A", "B"], ["A"]), lic(["A", "B"], ["B"]),
  ];
  const a = alertaA3(["A", "B"], datos(ls))!;
  assert.equal(a.nivel, "alta");
  assert.equal(a.evidencia.licitaciones_un_ganador, 8);
  assert.deepEqual(a.involucra, ["A", "B"]);
  assert.match(a.id, /^A3:[0-9a-f]{12}$/);
  // Si uno gana casi todo, no es rotación.
  const dominante = [...Array.from({ length: 7 }, () => lic(["A", "B"], ["A"])), lic(["A", "B"], ["B"]), lic(["A", "B"], ["B"])]; // 7 de 9
  assert.equal(alertaA3(["A", "B"], datos(dominante)), null);
  // Si gana gente de afuera, tampoco.
  const afuera = [lic(["A", "B", "Z"], ["Z"]), lic(["A", "B", "Z"], ["Z"]), lic(["A", "B"], ["A"]), lic(["A", "B"], ["B"]), lic(["A", "B"], ["A"]), lic(["A", "B"], ["B"])];
  assert.equal(alertaA3(["A", "B"], datos(afuera)), null);
});

test("A3: núcleos de una comunidad grande (caso Minga Guazú)", () => {
  // Un trío que se turna en una municipalidad, metido en una comunidad grande con un mercado aparte.
  const trio = ["N", "B", "C"];
  const ls: LicitacionCo[] = [];
  for (let i = 0; i < 9; i++) ls.push(lic(i % 2 ? ["N", "B", "C"] : [trio[i % 3], trio[(i + 1) % 3]], [trio[i % 3]], "Municipalidad de Minga Guazú"));
  ls.push(lic(["N", "B", "Z"], ["Z"], "Municipalidad de Minga Guazú"));
  // Mercado nacional: P y Q se turnan pero en muchas instituciones (no se concentra).
  for (let i = 0; i < 10; i++) ls.push(lic(["P", "Q", "N"], [i % 2 ? "P" : "Q"], `Ministerio ${i}`));
  // Par suelto en una municipalidad con solo 5 licitaciones: no alcanza.
  for (let i = 0; i < 5; i++) ls.push(lic(["R", "S"], [i % 2 ? "R" : "S"], "Municipalidad de Y"));
  const grupo = ["N", "B", "C", "Z", "P", "Q", "R", "S", "T1", "T2"];
  const cands = nucleosCandidatos(grupo, ls);
  assert.ok(cands.some((n) => n.length === 3 && [...n].sort().join() === "B,C,N"));
  const as = alertasNucleos(grupo, datos(ls));
  assert.equal(as.length, 1);
  assert.deepEqual(as[0].involucra, ["B", "C", "N"]);
  assert.equal(as[0].evidencia.nucleo_de_comunidad, 10);
  assert.ok(as[0].motivos.some((m) => m.includes("comunidad de 10 empresas")));
  // El par R-S alcanza con 8 licitaciones.
  for (let i = 0; i < 3; i++) ls.push(lic(["R", "S"], [i % 2 ? "R" : "S"], "Municipalidad de Y"));
  assert.equal(alertasNucleos(grupo, datos(ls)).length, 2);
});

test("A6: grupo cerrado; concentrado en una institución o vinculado sube el nivel", () => {
  const cerrado = (inst: (i: number) => string) => Array.from({ length: 9 }, (_, i) => lic(["A", "B", "C"], [["A", "B", "C"][i % 3]], inst(i)));
  assert.equal(alertaA6(["A", "B", "C"], datos(cerrado(() => "M1")))!.nivel, "alta");
  const repartido = cerrado((i) => `M${i}`);
  const r = alertaA6(["A", "B", "C"], datos(repartido))!;
  assert.equal(r.nivel, "media"); // cerramiento 100 %
  assert.ok(r.motivos.some((m) => m.includes("repartidas en 9 instituciones")));
  const conVinculo = alertaA6(["A", "B", "C"], datos(repartido, [{ a: "A", b: "C", tipo: "telefono", valor: "0981000000" }]))!;
  assert.equal(conVinculo.nivel, "alta");
  // Dos empresas no son una comunidad, y si compiten mucho afuera tampoco.
  assert.equal(alertaA6(["A", "B"], datos(cerrado(() => "M1"))), null);
  const abiertas = [...cerrado(() => "M1"), ...Array.from({ length: 20 }, () => lic(["A", "Z"], ["Z"]))];
  assert.equal(alertaA6(["A", "B", "C"], datos(abiertas)), null);
});

test("A4: pierde siempre contra la misma empresa", () => {
  const ls = [
    ...Array.from({ length: 8 }, () => lic(["X", "B"], ["B"])),
    lic(["X", "C"], ["C"]),
  ];
  const [a] = alertasA4(datos(ls));
  assert.equal(a.id, "A4:X");
  assert.equal(a.nivel, "alta"); // nunca ganó y B ganó 8 de 9
  assert.deepEqual(a.involucra, ["X", "B"]);
  assert.equal(a.evidencia.ganadas_por_beneficiario, 8);
  // Gana seguido: no es cobertura.
  const gana = [...ls, lic(["X", "B"], ["X"]), lic(["X", "B"], ["X"])];
  assert.equal(alertasA4(datos(gana)).find((x) => x.id === "A4:X"), undefined);
  // Pierde contra muchos distintos: tampoco.
  const variados = Array.from({ length: 8 }, (_, i) => lic(["X", `G${i}`], [`G${i}`]));
  assert.equal(alertasA4(datos(variados)).length, 0);
  // Con un vínculo con el beneficiario, alta aunque haya ganado alguna.
  const vinc = [...Array.from({ length: 6 }, () => lic(["X", "B"], ["B"])), lic(["X", "B"], ["X"]), ...Array.from({ length: 3 }, (_, i) => lic(["X", `H${i}`], [`H${i}`]))];
  const [v] = alertasA4(datos(vinc, [{ a: "B", b: "X", tipo: "direccion", valor: "calle 1" }]));
  assert.equal(v.nivel, "alta");
});

test("A4 por par: gana en otro lado, pero nunca le gana a la misma empresa", () => {
  const fecha = (i: number) => `2022-${String(i + 1).padStart(2, "0")}-01`;
  const contraT = Array.from({ length: 10 }, (_, i) => lic(["X", "T"], ["T"], "M1", fecha(i)));
  const otras = Array.from({ length: 10 }, (_, i) => lic(["X", `G${i}`], ["X"], "M2"));
  const alertas = alertasA4(datos([...contraT, ...otras]));
  assert.equal(alertas.length, 1); // por empresa no salta: X gana la mitad de sus ofertas
  const [a] = alertas;
  assert.equal(a.id, "A4:X>T");
  assert.equal(a.nivel, "media");
  assert.deepEqual(a.involucra, ["X", "T"]);
  assert.equal(a.licitaciones?.length, 10);
  assert.equal(a.evidencia.fecha_umbral, fecha(9));
  assert.equal(a.evidencia.ganadas, 10);
  // Con un vínculo, alta.
  assert.equal(alertasA4(datos([...contraT, ...otras], [{ a: "T", b: "X", tipo: "persona", valor: "555" }]))[0].nivel, "alta");
  // Nueve co-ofertas no alcanzan; una victoria de X, tampoco.
  assert.equal(alertasA4(datos([...contraT.slice(1), ...otras])).length, 0);
  assert.equal(alertasA4(datos([...contraT, lic(["X", "T"], ["X"]), ...otras])).length, 0);
  // Un lote que ganan los dos rompe el "nunca".
  assert.equal(alertasA4(datos([...contraT, lic(["X", "T"], ["X", "T"]), ...otras])).length, 0);
});

test("A4 por par: no repite el par que ya salió por empresa", () => {
  const ls = Array.from({ length: 10 }, () => lic(["X", "B"], ["B"]));
  const alertas = alertasA4(datos(ls));
  assert.deepEqual(alertas.map((a) => a.id), ["A4:X"]);
});
