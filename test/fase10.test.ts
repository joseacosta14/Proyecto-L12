import { test } from "node:test";
import assert from "node:assert/strict";
import { ident, validarDominios } from "../src/core/dominio.js";
import { puntuar, FACTOR_NIVEL_COMUN, type SenalPuntuable } from "../src/core/puntaje.js";
import { mayorNivelPorClave, unidadesAfectadas } from "../src/core/senales.js";
import { agruparComunidades } from "../src/core/gds.js";
import { DOMINIOS } from "../src/dominios/index.js";
import { parsearClientes, parsearCuentas, parsearMovimientos, referenciasRotas } from "../src/dominios/aml/ingesta.js";
import { generarSintetico } from "../src/dominios/aml/sintetico.js";
import { evaluarEsperado } from "../src/dominios/aml/evaluacion.js";
import { aGs, umbralGs } from "../src/dominios/aml/modelo.js";
import { alertaL1, type DepositoL1 } from "../src/dominios/aml/detectores/l1-estructuracion.js";
import { alertaL2, buscarCiclos, PARAMETROS_L2, type TransferenciaL2 } from "../src/dominios/aml/detectores/l2-ciclo.js";
import { alertaL3, montoPasado, type MovL3 } from "../src/dominios/aml/detectores/l3-cuenta-de-paso.js";
import { alertaL4 } from "../src/dominios/aml/detectores/l4-perfil.js";
import { alertaL5 } from "../src/dominios/aml/detectores/l5-datos-compartidos.js";
import { alertaL6, pagadoresDeSueldo, type PagoL6 } from "../src/dominios/aml/detectores/l6-pep.js";
import { alertaL7, type FilaL7 } from "../src/dominios/aml/detectores/l7-red-cerrada.js";
import { aristasDeFlujos, idsDeEvidenciaAml } from "../src/api/aml.js";
import { filtrosUnidades, validarClave } from "../src/api/servidor.js";

const U = umbralGs(); // 73.000.000 Gs

// --- Núcleo ------------------------------------------------------------------------

test("núcleo: los dominios registrados son válidos y no repiten detectores", () => {
  assert.deepEqual(validarDominios(DOMINIOS), []);
  assert.deepEqual(DOMINIOS.map((d) => d.id), ["dncp", "aml", "societario"]);
  const [dncp, aml] = DOMINIOS;
  const errores = validarDominios([
    dncp,
    { ...aml, id: "otro", detectores: [...aml.detectores, dncp.detectores[0]], pesos: { ...aml.pesos, Z1: { puntos: 1, familia: "Q" } } },
  ]);
  assert.ok(errores.some((e) => /A1 está en dncp y en otro/.test(e)));
  assert.ok(errores.some((e) => /otro: A1 no tiene peso/.test(e)));
  assert.ok(errores.some((e) => /Z1, que no es un detector/.test(e)));
  assert.ok(errores.some((e) => /familia Q/.test(e)));
});

test("núcleo: las etiquetas que se interpolan en Cypher se validan", () => {
  assert.equal(ident("Licitacion"), "`Licitacion`");
  for (const malo of ["Cliente`) DETACH DELETE n //", "a b", "1x", ""]) assert.throws(() => ident(malo));
});

test("núcleo: unidades afectadas y puntaje con la configuración de cada dominio", () => {
  const s = { nivel: "media" as const, sujeto: { tipo: "Cuenta", clave: "c1", elementId: "e" } };
  assert.deepEqual(unidadesAfectadas(s, "Cliente"), [], "el sujeto no es una unidad");
  assert.deepEqual(unidadesAfectadas({ ...s, sujeto: { ...s.sujeto, tipo: "Cliente" } }, "Cliente"), [{ clave: "c1", nivel: "media" }]);
  assert.deepEqual(
    unidadesAfectadas({ ...s, afecta: ["a", "b", "a"], nivel_afecta: { a: "alta", b: "baja" } }, "Cliente"),
    [{ clave: "a", nivel: "media" }, { clave: "b", nivel: "baja" }],
  );
  assert.deepEqual(mayorNivelPorClave([{ clave: "a", nivel: "baja" }, { clave: "a", nivel: "alta" }]), { a: "alta" });

  const sp = (id: string, detector: string, n = 1): SenalPuntuable => ({ id, detector, nivel: "alta", titulo: id, n_afectadas: n });
  const cfg = {
    pesos: { X1: { puntos: 20, familia: "F", grupo: "g", diluye: true }, X2: { puntos: 10, familia: "F", grupo: "g" }, X3: { puntos: 0, familia: "R", contexto: true } },
    factorNivel: FACTOR_NIVEL_COMUN, alcancePleno: 2, plural: "clientes",
  };
  const p = puntuar([sp("a", "X1", 8), sp("b", "X2"), sp("c", "X3")], cfg);
  assert.equal(p.puntaje, 10, "X1 se reparte (20 × √(2/8) = 10) y empata con X2 del mismo grupo: suma uno solo");
  assert.match(p.desglose[0].explicacion, /× 0.50 \(la señal abarca 8 clientes\)/);
  assert.equal(p.desglose.find((x) => x.detector === "X3")!.estado, "contexto");
  assert.deepEqual(agruparComunidades(new Map([["b", 1], ["a", 1], ["c", 2], ["a2", 2]]), new Map([["a2", "a"]])), [["a", "b"], ["a", "c"]]);
});

// --- AML: datos ----------------------------------------------------------------------

test("AML: el generador es reproducible, ficticio y sus CSV se leen sin errores", () => {
  const a = generarSintetico({ semilla: 7 }), b = generarSintetico({ semilla: 7 }), c = generarSintetico({ semilla: 8 });
  assert.deepEqual(a, b);
  assert.notDeepEqual(a.movimientos, c.movimientos);
  for (const cl of a.clientes) {
    assert.match(cl.telefono, /^0000\d+$/, "los teléfonos no existen en Paraguay");
    if (cl.email) assert.match(cl.email, /@ejemplo\.invalid$/);
    assert.match(cl.documento || cl.ruc, /^SINT-/);
    assert.match(cl.nombre, /SINTÉTICA/);
  }
  const clientes = parsearClientes(a.clientes), cuentas = parsearCuentas(a.cuentas), movs = parsearMovimientos(a.movimientos);
  assert.deepEqual([...clientes.errores, ...cuentas.errores, ...movs.errores], []);
  assert.deepEqual(referenciasRotas({ clientes: clientes.items, cuentas: cuentas.items, movimientos: movs.items }), []);
  assert.equal(clientes.items.find((x) => x.id === "T6")!.pep, true);
  assert.ok(a.esperado.length >= 6 && a.esperado.every((e) => e.clientes.every((k) => a.clientes.some((x) => x.id === k))));
});

test("AML: la ingesta normaliza y rechaza filas incompletas", () => {
  const { items: [c] } = parsearClientes([{ id: "1", tipo: "fisica", nombre: "X", documento: "1.234.567", telefono: "0981 123 456", email: "A@B.COM.PY", pep: "Sí", direccion: "Avda. Mcal. López 1234", ciudad: "Asunción" }]);
  assert.equal(c.documento, "1234567");
  assert.deepEqual(c.telefonos, ["0981123456"]);
  assert.equal(c.pep, true);
  assert.match(c.direccion!.texto_normalizado, /^avenida mariscal lopez 1234$/);
  const m = parsearMovimientos([
    { id: "1", tipo: "transferencia", origen: "a", destino: "b", monto: "100", moneda: "USD", fecha: "2026-01-02" },
    { id: "2", tipo: "efectivo", destino: "b", monto: "5", fecha: "2026-01-02" },
    { id: "3", tipo: "transferencia", origen: "a", destino: "b", monto: "5", moneda: "EUR", fecha: "2026-01-02" },
    { id: "4", tipo: "cheque", origen: "a", destino: "b", monto: "5", fecha: "2026-01-02" },
  ]);
  assert.equal(m.items[0].monto_gs, aGs(100, "USD"));
  assert.equal(m.items[0].fecha, "2026-01-02T12:00:00");
  assert.equal(m.errores.length, 3);
  assert.deepEqual(parsearCuentas([{ id: "x", titular: "" }]).items[0].externa, true);
});

// --- AML: detectores -------------------------------------------------------------------

const dep = (depositante: string, monto: number, dia: number, sucursal = "S1"): DepositoL1 =>
  ({ id: `${depositante}-${dia}-${monto}`, depositante, monto, fecha: `2026-03-${String(dia).padStart(2, "0")}T10:00:00`, sucursal });

test("L1: pitufeo, estructuración propia y depósitos que no llegan al umbral", () => {
  const fila = (ds: DepositoL1[]) => ({ cuenta: "C1", elementId: "e", titulares: ["T"], depositos: ds, fuente: "f" });
  const pit = alertaL1(fila([dep("P1", 0.9 * U, 1), dep("P2", 0.9 * U, 2), dep("P3", 0.8 * U, 3)]))!;
  assert.equal(pit.nivel, "alta");
  assert.match(pit.motivos[1], /3 personas que no son titulares/);
  assert.deepEqual(pit.nivel_afecta, { T: "alta", P1: "media", P2: "media", P3: "media" });
  assert.equal(alertaL1(fila([dep("T", 0.8 * U, 1), dep("T", 0.8 * U, 2), dep("T", 0.8 * U, 4)]))!.nivel, "baja");
  assert.equal(alertaL1(fila([dep("T", 0.8 * U, 1), dep("T", 0.8 * U, 2), dep("T", 0.8 * U, 3), dep("T", 0.8 * U, 4)]))!.nivel, "alta", "3,2 umbrales");
  assert.equal(alertaL1(fila([dep("T", 0.8 * U, 1), dep("T", 0.8 * U, 9), dep("T", 0.8 * U, 18)])), null, "fuera de la ventana de 7 días");
});

test("L2: ciclos con orden de fechas, retención y sin cuentas propias en el medio", () => {
  const t = (id: string, origen: string, destino: string, monto: number, dia: number): TransferenciaL2 =>
    ({ id, origen, destino, monto, fecha: `2026-02-${String(dia).padStart(2, "0")}T10:00:00` });
  const titulares = new Map([["a1", ["C"]], ["a2", ["C"]], ["x", ["X"]], ["y", ["Y"]]]);
  const clientes = new Map([["C", { elementId: "e", nombre: "Cliente C", fuente: "f" }]]);
  const transferencias = [
    t("1", "a1", "x", 3 * U, 1), t("2", "x", "y", 2.9 * U, 3), t("3", "y", "a2", 2.8 * U, 5), // ciclo de 3 saltos
    t("4", "a1", "y", 2 * U, 10), t("5", "y", "a1", 0.5 * U, 11), // vuelve con el 25 %: no
    t("6", "a1", "x", 2 * U, 20), t("7", "x", "a1", 2 * U, 19), // la vuelta es anterior: no
  ];
  const [f] = buscarCiclos({ transferencias, titulares, clientes }, PARAMETROS_L2);
  assert.equal(f.ciclos.length, 1);
  assert.deepEqual(f.ciclos[0].cuentas, ["a1", "x", "y", "a2"]);
  const a = alertaL2(f)!;
  assert.equal(a.nivel, "alta", "3 saltos y 3 umbrales");
  assert.deepEqual(a.nivel_afecta, { C: "alta", X: "media", Y: "media" });
  const ida = buscarCiclos({ transferencias: [t("8", "a1", "x", 2 * U, 1), t("9", "x", "a2", 1.9 * U, 4)], titulares, clientes }, PARAMETROS_L2);
  assert.equal(alertaL2(ida[0])!.nivel, "baja", "ida y vuelta: puede ser un préstamo");
});

test("L3: lo que sale es lo que acaba de llegar; niveles por cuenta nueva y orígenes", () => {
  const m = (id: string, monto: number, dia: number, hora: number, contraparte = id): MovL3 =>
    ({ id, monto, fecha: `2026-03-${String(dia).padStart(2, "0")}T${String(hora).padStart(2, "0")}:00:00`, contraparte });
  // Entra 100 y sale 96 el mismo día, cinco veces: con FIFO el 4 % sobrante se comería la salida siguiente.
  const entradas = [1, 5, 9, 13, 17].map((d, i) => m(`o${i}`, 100e6, d, 10));
  const salidas = [1, 5, 9, 13, 17].map((d) => m(`s${d}`, 96e6, d, 16, "EXT"));
  assert.equal(montoPasado(entradas, salidas, 2), 480e6);
  const fila = { cuenta: "M", elementId: "e", apertura: "2026-02-20", titulares: ["M"], entradas, salidas, fuente: "f" };
  const a = alertaL3(fila)!;
  assert.equal(a.nivel, "alta");
  assert.equal(alertaL3({ ...fila, apertura: "2019-01-01", entradas: entradas.map((e) => ({ ...e, contraparte: "J1" })) })!.nivel, "baja");
  assert.equal(alertaL3({ ...fila, salidas: salidas.map((s) => ({ ...s, fecha: s.fecha.replace("-03-", "-04-") })) }), null, "no reenvía en dos días");
});

test("L4, L5 y L6: perfil, datos compartidos y PEP", () => {
  const l4 = (total: number) => alertaL4({ cliente: "C", elementId: "e", nombre: "C", tipo: "fisica", actividad: "asalariado", ingreso_mensual: 4e6, meses: [{ mes: "2026-05", total, n: 3 }], fuente: "f" });
  assert.equal(l4(350e6)!.nivel, "alta");
  assert.equal(l4(75e6)!.nivel, "media");
  assert.equal(l4(50e6), null, "bajo el umbral");

  const l5 = (n: number, t: number, comunes = 0) => alertaL5({
    elementId: "e", tipo: "direccion", valor: "calle 1", clientes: Array.from({ length: n }, (_, i) => ({ id: `c${i}`, nombre: null, tipo: "fisica" })),
    transferencias_internas: t, cuentas_comunes: comunes, fuente: null,
  });
  assert.equal(l5(3, 0).nivel, "baja");
  assert.equal(l5(3, 1).nivel, "media");
  assert.equal(l5(3, 0, 1).nivel, "alta");
  assert.equal(l5(3, 0).titulo, "Dirección compartida por 3 clientes");

  const pago = (cliente: string, monto: number, mes: number, extra: Partial<PagoL6> = {}): PagoL6 =>
    ({ cliente, nombre: cliente, tipo: "juridica", monto, fecha: `2026-${String(mes).padStart(2, "0")}-05T10:00:00`, proveedor_estado: null, adjudicaciones: 0, ...extra });
  const sueldo = [1, 2, 3, 4].map((m) => pago("EMPLEADOR", 20e6, m));
  assert.deepEqual([...pagadoresDeSueldo(sueldo)], ["EMPLEADOR"]);
  const fila = { cliente: "P", elementId: "e", nombre: "P", pep_declarado: false, pep_djci: true, cargos_pep: ["Intendente"], fuente: "f" };
  assert.equal(alertaL6({ ...fila, pagos: sueldo }), null, "el sueldo no cuenta");
  const prov = alertaL6({ ...fila, pagos: [...sueldo, pago("E", U, 5, { proveedor_estado: "80000001-1", adjudicaciones: 4 })] })!;
  assert.equal(prov.nivel, "alta");
  assert.match(prov.motivos.join(" "), /proveedores del Estado \(RUC 80000001-1\)/);
  assert.ok(prov.fuentes.includes("DNCP (OCDS)") && prov.fuentes.some((x) => /Contraloría/.test(x)));
  assert.equal(alertaL6({ ...fila, pagos: [pago("E", 3 * U, 5)] })!.nivel, "media");
});

test("L7: cerramiento del grupo y niveles", () => {
  const f: FilaL7 = {
    cuentas: ["a", "b", "c"], titulares: [{ id: "A", nombre: null }, { id: "B", nombre: null }, { id: "C", nombre: null }],
    interno: 9 * U, total: 20 * U, transferencias_internas: 12, datos_compartidos: [{ tipo: "telefono", valor: "0000999", clientes: 3 }],
    aperturas: ["2020-01-01", "2020-01-01", "2020-01-01"], ultima_fecha: "2026-06-01T00:00:00", fuentes: ["f"],
  };
  const a = alertaL7(f)!;
  assert.equal(a.evidencia.cerramiento, 0.9);
  assert.equal(a.nivel, "alta");
  assert.match(a.motivos[1], /teléfono \(0000999\)/);
  assert.equal(alertaL7({ ...f, datos_compartidos: [] })!.nivel, "media");
  assert.equal(alertaL7({ ...f, total: 40 * U }), null, "cerramiento de 45 %");
  assert.equal(alertaL7({ ...f, cuentas: ["a", "b"] }), null, "menos de 3 cuentas");
});

test("AML: evaluación contra lo plantado", () => {
  const p = (puntaje: number) => ({ puntaje, familias: [], detectores: puntaje ? ["L1"] : [], desglose: [], caso_principal: null });
  const ev = evaluarEsperado(
    [{ tipologia: "t", detectores: ["L1", "L2"], clientes: ["A", "B"], descripcion: "" }],
    new Map([["A", p(30)], ["B", p(10)], ["X", p(20)]]),
    new Map([["A", [{ id: "1", detector: "L1", nivel: "alta", titulo: "", n_afectadas: 1 }]]]),
    10, 2,
  );
  // A le gana a todos los negativos (X y 7 ceros); B pierde con X y le gana a los ceros.
  assert.equal(ev.auc, (8 + 7) / 16);
  assert.equal(ev.en_top, 1);
  assert.deepEqual(ev.casos[0].faltan, ["L2"]);
  assert.deepEqual(ev.falsos_top.map((x) => x.id), ["X"]);
});

// --- Visor AML -----------------------------------------------------------------------

test("visor AML: cuentas y clientes que cita la evidencia de cada detector", () => {
  assert.deepEqual(idsDeEvidenciaAml({ cuenta: "CTA-1", ventana: [{ depositante: "C1" }, { depositante: "C2" }, { depositante: "C1" }] }),
    { cuentas: ["CTA-1"], clientes: ["C1", "C2"] });
  assert.deepEqual(idsDeEvidenciaAml({ ciclos: [{ cuentas: ["A", "B", "A"] }, { cuentas: ["C"] }] }).cuentas, ["A", "B", "C"]);
  // L3: la contraparte de una entrada puede ser una cuenta o el cliente que deposita; se buscan en los dos.
  const l3 = idsDeEvidenciaAml({ cuenta: "M", entradas: [{ contraparte: "X" }], salidas: [{ contraparte: "Y" }] });
  assert.deepEqual(l3.cuentas, ["M", "X", "Y"]);
  assert.deepEqual(idsDeEvidenciaAml({ pagos: [{ cliente: "P" }], cuentas: [3, null, "Z"] }), { cuentas: ["Z"], clientes: ["P"] });
  assert.equal(idsDeEvidenciaAml({ cuentas: Array.from({ length: 99 }, (_, i) => `C${i}`) }, 10).cuentas.length, 10);
  assert.deepEqual(idsDeEvidenciaAml({}), { cuentas: [], clientes: [] });
});

test("visor AML: los movimientos se resumen en una arista por par y sentido", () => {
  const [t, e] = aristasDeFlujos([
    { a: "1", b: "2", tipo: "TRANSFIERE", n: 12, total: 5_000_000 },
    { a: "3", b: "2", tipo: "DEPOSITA_EFECTIVO", n: 1, total: null },
  ]);
  assert.deepEqual(t, { elementId: "tr:1:2", type: "TRANSFIERE", startNodeElementId: "1", endNodeElementId: "2", properties: { movimientos: 12, monto_gs: 5_000_000 } });
  assert.equal(e.elementId, "ef:3:2");
  assert.equal(e.type, "DEPOSITA_EFECTIVO");
});

test("visor AML: filtros del ranking por dominio y claves de unidad", () => {
  const ids = ["L1", "L2"];
  assert.deepEqual(filtrosUnidades(new URLSearchParams("detector=l1&familias=2&limite=10"), ids),
    { detector: "L1", familias: 2, limite: 10, desde: 0 });
  assert.deepEqual(filtrosUnidades(new URLSearchParams(""), ids), { detector: undefined, familias: undefined, limite: 50, desde: 0 });
  assert.throws(() => filtrosUnidades(new URLSearchParams("detector=A1"), ids), /detector inválido/);
  assert.throws(() => filtrosUnidades(new URLSearchParams("familias=99"), ids));
  assert.equal(validarClave("SINT-T1"), "SINT-T1");
  assert.equal(validarClave("ocds-03ad3f-123456-1"), "ocds-03ad3f-123456-1");
  for (const malo of ["", "a b", "x'}) RETURN 1 //", "a".repeat(101)]) assert.throws(() => validarClave(malo), /clave inválida/);
});
