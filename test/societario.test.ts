import { test } from "node:test";
import assert from "node:assert/strict";
import { capitalAbogacia, entidadAbogacia, fechaAbogacia, vinculoAbogacia } from "../src/etl/fuentes/abogacia.js";
import {
  clasesDe, evaluar, montoVerosimil, nivelDeEmpresa, ocupacionSinIngresos, rasgosPropios, redes,
  type Dueno, type EmpresaSocietaria, type Nexo, type SenalDncp,
} from "../src/dominios/societario/evaluacion.js";

const MM = 1_000_000_000;
const adj = (fecha: string, monto: number) => ({ ocid: `o-${fecha}`, titulo: "Obra", institucion: "Muni", fecha, monto });
const dueno = (ocupacion: string | null, porcentaje: number | null = 60, rol = "socio", documento = "1"): Dueno => ({ documento, nombre: `P${documento}`, rol, porcentaje, ocupacion });
const dncp = (detector: string, nivel: SenalDncp["nivel"] = "media"): SenalDncp => ({ id: `${detector}:x`, detector, nivel, titulo: detector });
const nexo = (entidades = 3, tipo: Nexo["tipo"] = "persona", clave = "9"): Nexo => ({ elementId: `n${clave}`, tipo, clave, nombre: "Dueña", entidades });
const emp = (x: Partial<EmpresaSocietaria> = {}): EmpresaSocietaria => ({
  elementId: "e", ruc: "80000001-1", razon_social: "Prueba SA", capital: null, fecha_registro: null, fecha_presentacion: "2020-02-20",
  primera_oferta: null, duenos: [], adjudicaciones: [adj("2020-06-01", 2 * MM)], dncp: [], nexos: [], ...x,
});

test("Abogacía: fechas con barras, capital y datos de la entidad", () => {
  assert.equal(fechaAbogacia("2019/08/22 00:00:00.000"), "2019-08-22");
  assert.equal(capitalAbogacia({ capital_suscrito: "50000000", capital_integrado: "9000000" }), 50_000_000, "el mayor: favorece a la empresa");
  assert.equal(capitalAbogacia({ capital_suscrito_empresa: "0", capital_integrado_empresa: "SOCIEDADES ANONIMAS" }), null);
  const e = entidadAbogacia({ ruc_nro: "80000001", pers_jurid_fecha: "2002/04/03 00:00:00.000", rpc_fecha: "1996/11/21 00:00:00.000", fecha_inscripcion: "2017/07/21", correo_empresa: "A@Empresa.com" });
  assert.deepEqual(e, { ruc_numero: "80000001", fecha_registro_publico: "1996-11-21", fecha_inscripcion: "2017-07-21", emails: ["a@empresa.com"] });
  assert.equal(entidadAbogacia({ ruc_nro: "80000001", rpc_fecha: "2030/01/01" }, "2026-12-28")!.fecha_registro_publico, null, "fecha futura: error de carga");
  assert.equal(entidadAbogacia({ ruc_nro: "SOCIEDADES" }), null);
  assert.equal(vinculoAbogacia({ ruc_nro: "80000001", nro_documento: "123456", denominacion_socio: "Ana", ocupacion: " Ama  de casa " }, "socio")!.ocupacion, "AMA DE CASA");
});

test("S1: ocupación, participación, rol y ventana", () => {
  for (const o of ["ESTUDIANTE", "Estudiante universitaria", "AMA DE CASA", "Empleada doméstica"]) assert.ok(ocupacionSinIngresos(o), o);
  for (const o of ["EMPLEADO", "COMERCIANTE", "JUBILADA BANCARIA", null]) assert.ok(!ocupacionSinIngresos(o), String(o));
  assert.ok(rasgosPropios(emp({ duenos: [dueno("ESTUDIANTE")] })).S1);
  assert.ok(rasgosPropios(emp({ duenos: [dueno("ESTUDIANTE", null)] })).S1, "sin participación informada, se acepta");
  assert.ok(!rasgosPropios(emp({ duenos: [dueno("ESTUDIANTE", 5)] })).S1);
  assert.ok(!rasgosPropios(emp({ duenos: [dueno("ESTUDIANTE", 60, "directivo")] })).S1);
  assert.ok(!rasgosPropios(emp({ duenos: [dueno("ESTUDIANTE")], adjudicaciones: [adj("2012-06-01", 9 * MM)] })).S1, "ganó ocho años antes de declarar");
});

test("S1: con otro dueño que explica el negocio no hay alerta", () => {
  const con = (otro: Dueno) => evaluar([emp({ duenos: [dueno("AMA DE CASA", 50), otro] })]).map((s) => s.detector);
  assert.deepEqual(con(dueno("COMERCIANTE", 50, "socio", "2")), [], "empresa familiar");
  assert.deepEqual(con(dueno("COMERCIANTE", 5, "socio", "2")), ["S1"], "el otro dueño es minoritario");
  assert.deepEqual(con(dueno(null, 50, "socio", "2")), ["S1"], "la ocupación del otro no consta");
  assert.deepEqual(con(dueno("COMERCIANTE", 80, "socio", "1")), [], "la misma persona declaró otra ocupación en otro trámite");
});

test("S2: compara el mejor año cercano con el capital", () => {
  assert.equal(rasgosPropios(emp({ capital: 100_000_000 })).S2!.veces, 20);
  assert.ok(!rasgosPropios(emp({ capital: 101_000_000 })).S2);
  assert.ok(!rasgosPropios(emp({ capital: 1_000_000, adjudicaciones: [adj("2020-06-01", 9e8)] })).S2, "bajo el monto mínimo");
  assert.ok(!rasgosPropios(emp({ capital: 100_000_000, adjudicaciones: [adj("2020-06-01", MM), adj("2021-06-01", MM)] })).S2, "por año, no la suma");
});

test("montos: se descartan los errores de carga", () => {
  assert.ok(!montoVerosimil({ monto: 2_658_257_769_756, estimado: null }));
  assert.ok(!montoVerosimil({ monto: 2 * MM, estimado: 100_000_000 }));
  assert.ok(montoVerosimil({ monto: 2 * MM, estimado: 3 }), "el estimado es de relleno");
  assert.ok(montoVerosimil({ monto: 2 * MM, estimado: null }));
});

test("S3: una oferta anterior a la inscripción la descarta", () => {
  const e = { fecha_registro: "2020-01-01", primera_oferta: "2020-03-01" };
  assert.equal(rasgosPropios(emp(e)).S3!.dias, 152);
  assert.ok(!rasgosPropios(emp({ ...e, primera_oferta: "2015-03-01" })).S3);
  assert.ok(!rasgosPropios(emp({ ...e, fecha_registro: "2018-01-01" })).S3);
  assert.ok(!rasgosPropios(emp({ fecha_registro: "2011-06-01", adjudicaciones: [adj("2011-08-01", 5 * MM)] })).S3, "sin historia previa en los datos");
});

test("S4: exige dos proveedoras y descarta correos de contadores", () => {
  const a = emp({ nexos: [nexo()] }), b = emp({ ruc: "80000002-2", nexos: [nexo()] });
  assert.equal(redes([a, b]).length, 1);
  assert.equal(redes([a]).length, 0);
  const c = [a, b].map((e) => ({ ...e, nexos: [nexo(11, "correo", "x@y.com")] }));
  assert.equal(redes(c).length, 0);
});

test("nivel: cuenta rasgos independientes, no uno solo", () => {
  const n = (x: Partial<EmpresaSocietaria>, red = false) => {
    const e = emp(x), r = rasgosPropios(e);
    if (red) r.S4 = { nexos: [nexo()] };
    return nivelDeEmpresa(e, r);
  };
  const perfil = { capital: 1_000_000 };
  assert.equal(n(perfil), "baja");
  assert.equal(n({ ...perfil, fecha_registro: "2020-01-01" }), "baja", "S2 y S3 son la misma clase");
  assert.equal(n({ ...perfil, dncp: [dncp("C3")] }), "media");
  assert.equal(n({ ...perfil, dncp: [dncp("A2", "media")] }), "baja", "A2 media no respalda");
  assert.equal(n({ ...perfil, dncp: [dncp("A2", "alta")] }, true), "media", "A2 sola no llega a alta");
  assert.equal(n({ ...perfil, dncp: [dncp("C3")] }, true), "alta");
  assert.equal(n({ ...perfil, dncp: [dncp("A1", "alta")] }, true), "media", "con S4, A1 es el mismo vínculo");
  assert.equal(n({ dncp: [dncp("C3")] }, true), "baja", "un grupo económico que vende al Estado es normal");
  assert.equal(n({ ...perfil, duenos: [dueno("ESTUDIANTE")], dncp: [dncp("D1")] }), "alta");
});

test("evaluar: S4 lleva el nivel de cada empresa y afecta a todas", () => {
  const a = emp({ capital: 1_000_000, nexos: [nexo()] }), b = emp({ ruc: "80000002-2", razon_social: "Otra SA", nexos: [nexo()] });
  const s = evaluar([a, b]).find((x) => x.detector === "S4")!;
  assert.equal(s.nivel, "media");
  assert.deepEqual(s.nivel_afecta, { "80000001-1": "media", "80000002-2": "baja" });
  assert.deepEqual(s.afecta, ["80000001-1", "80000002-2"]);
});
