import { test } from "node:test";
import assert from "node:assert/strict";
import { cantidad, leerDictamen, resumirDictamen, validarFila } from "../src/etl/fuentes/dictamen.js";
import type { Renglon } from "../src/etl/fuentes/ocr.js";

// Planilla de comparación de precios de los dictámenes de estimación de costos.
// Las filas de ejemplo son de la 461292 (Nueva Toledo), tal como las leyó el OCR.

test("Dictamen: cantidades con coma decimal", () => {
  assert.equal(cantidad("123,00"), 123);
  assert.equal(cantidad("|176,02"), 176.02);
  assert.equal(cantidad("1.250,50"), 1250.5);
  assert.equal(cantidad("40.000"), null);
});

test("Dictamen: una fila se valida con su aritmética", () => {
  assert.equal(validarFila(123, [40_000, 63_000, 27_000], 43_333, 5_329_959).estado, "valida");
  assert.equal(validarFila(123, [180_000, 202_414, 157_586], 180_000, 22_140_001).estado, "valida"); // 1 Gs de redondeo
  assert.equal(validarFila(123, [25_000, 24_067, 25_933], 25_000, 3_000_000).estado, "promedio");
  assert.equal(validarFila(123, [25_000, 24_067, 25_933], 25_500, 3_136_500).estado, "total");
  assert.equal(validarFila(123, [1, 2, 3], 9, 9).estado, "invalida");
  assert.equal(validarFila(NaN, [2016], 2017, 2018).estado, "invalida"); // años de un cuadro financiero
  assert.equal(validarFila(10, [5_000], 5_000, 50_000).estado, "valida"); // una sola fuente, confirmada por el total
});

test("Dictamen: una sola fuente mal leída se despeja del promedio", () => {
  const r = validarFila(50.64, [28_000, 56_000, 29_900], 28_000, 1_417_920);
  assert.equal(r.estado, "reparada");
  assert.deepEqual(r.correccion, { columna: 1, leido: 56_000, despejado: 26_100 });
});

let id = 0;
function renglon(y: number, palabras: [string, number][]): Renglon {
  id++;
  return {
    pagina: 1, bloque: id, parrafo: 1, linea: 1, texto: palabras.map((p) => p[0]).join(" "), confianza: 90,
    palabras: palabras.map(([texto, x]) => ({ texto, x, y, ancho: 60, alto: 40, confianza: 90 })),
  };
}

test("Dictamen: filas de ítems con la descripción partida, IDs y total cortado", () => {
  const renglones = [
    renglon(2137, [["GRUPO", 298], ["1", 450], ["REPARACIÓN", 483], ["DE", 746], ["COCINA", 806]]),
    renglon(2244, [["Demonte", 320], ["de", 507]]),
    renglon(2305, [["1", 238], ["Techo", 339], ["con", 464], ["M2|", 627], ["123,00", 764], ["40.000", 1013], ["63.000", 1310], ["27.000", 1589], ["|ID464591", 1793], ["|", 2001], ["43.333", 2058], ["5.329.959", 2295]]),
    renglon(2363, [["Recuperación", 308]]),
    renglon(2515, [["2", 234], ["|", 270], ["Asfaltica", 324], ["M2", 603], ["123,00", 764], ["25.000", 1014], [":", 1157], ["24.067", 1309], ["25.933", 1588], ["1D", 1793], ["464591", 1850], ["25.000", 2059], ["3.075.000", 2294]]),
    renglon(2700, [["ladrillo", 330], ["M2", 625], ["113,00", 763], ["28.000", 1012], ["26.100", 1307], ["29.900", 1586], ["1D", 1790], ["464591", 1850], ["28.000", 2057], ["3.164.00(", 2290]]),
  ];
  const filas = leerDictamen([{ pagina: 2, renglones }]);
  assert.equal(filas.length, 3);
  assert.equal(filas[0].grupo, "GRUPO 1 REPARACIÓN DE COCINA");
  assert.equal(filas[0].unidad, "M2");
  assert.equal(filas[0].descripcion, "Demonte de Techo con Recuperación");
  assert.deepEqual(filas[0].fuentes, [40_000, 63_000, 27_000]);
  assert.equal(filas[0].estado, "valida");
  assert.deepEqual([filas[1].fuentes, filas[1].referencial, filas[1].estado], [[25_000, 24_067, 25_933], 25_000, "valida"]);
  assert.deepEqual([filas[2].total, filas[2].estado], [null, "promedio"]);

  const r = resumirDictamen(filas);
  assert.equal(r.columnas, 3);
  assert.deepEqual(r.referencialIgualAFuente, [2, 0, 0]);
  assert.deepEqual(r.simetricas, [2, 0, 0]);
});

test("Dictamen: el número de proceso en la columna de adjudicados no es un precio", () => {
  // 476140 (San Joaquín): la columna trae "466.596" sin "ID" adelante.
  const renglones = [
    renglon(1651, [["Limpieza", 243], ["M2", 793], ["|15,70", 900], ["6.000", 1089], ["7.000", 1603], ["466.596", 1787], ["|", 1934], ["6.000", 1998], ["94.200", 2216]]),
    renglon(1801, [["3", 175], ["Replanteo", 242], ["M2", 794], ["|15,70", 900], ["6.000", 1089], ["6.500", 1361], ["5.500", 1603], ["466.596", 1782], ["6.000", 1998], ["94.200", 2216]]),
  ];
  const sinIds = leerDictamen([{ pagina: 2, renglones }]);
  const conIds = leerDictamen([{ pagina: 2, renglones }], [466_596]);
  assert.deepEqual(conIds[1].fuentes, [6_000, 6_500, 5_500]);
  assert.equal(conIds[1].estado, "valida");
  assert.notEqual(sinIds[1].estado, "valida");
});

// --- Del dictamen al grafo -----------------------------------------------------

import { cruzarFuente, idLlamadoDeRuta, indiceEmpresas, nombreDePresupuesto, rucsEnTexto } from "../src/etl/fuentes/dictamen.js";

test("Dictamen: RUC de los presupuestos y solicitudes, con las variantes del OCR", () => {
  assert.deepEqual(rucsEnTexto("DR. IGNACIO A PANE - C. Oviedo                R.U.C: 5111973-0"), ["5111973-0"]);
  assert.deepEqual(rucsEnTexto("R.U.C. 3.938.422-4 · RUC N* 4066000-1 · RUC: 4086000 - 1 · RUC. N* 80025022-2"),
    ["3938422-4", "4066000-1", "4086000-1", "80025022-2"]);
  assert.deepEqual(rucsEnTexto("Rucio 1234567-8 · Cel: (0985) 725 218"), []);
});

test("Dictamen: número de llamado por la carpeta y nombre de la fuente por el archivo", () => {
  assert.equal(idLlamadoDeRuta("data/raw/dncp/nueva-toledo/x_461292/DICTAMEN UOC.dictamen.json"), "461292");
  assert.equal(idLlamadoDeRuta("data/raw/dncp/iruna/407034/docs/dictamen.json"), "407034");
  assert.equal(idLlamadoDeRuta("data/raw/dncp/nueva-toledo/docs/473601_A_informe.dictamen.json"), null);
  assert.equal(nombreDePresupuesto("PRESUPUESTO Y SOLICITUD DE PRESUPUESTO MF CONSTRUCCIONES"), "MF CONSTRUCCIONES");
  assert.equal(nombreDePresupuesto("PRESUPUESTO DE LA EMPRESA CSE CONSTRUCCIONES.txt"), "CSE CONSTRUCCIONES");
  assert.equal(nombreDePresupuesto("PRESUPUESTO DE MARIO FLEITAS"), "MARIO FLEITAS");
});

test("Dictamen: cruce de la fuente con la Empresa del grafo", () => {
  const indice = indiceEmpresas([
    { ruc: "5111973-0", razon_social: "EVER OVELAR AQUINO" },
    { ruc: "3938422-5", razon_social: "Mario Fleitas" },
    { ruc: "2984725-7", razon_social: "EDGAR ALBERTO SAMUDIO LEON Nombre Fantasia: BEM EMPRENDIMIENTOS" },
    { ruc: "80006017-2", razon_social: "OTRA EMPRESA SA" },
    { ruc: "1111111-1", razon_social: "JUAN PEREZ" },
    { ruc: "2222222-2", razon_social: "JUAN PEREZ" },
  ]);
  const f = (nombre_fuente: string, rucs: string[] = [], rucs_solicitud: string[] = []) => ({ nombre_fuente, rucs, rucs_solicitud });
  assert.deepEqual(cruzarFuente(f("CSE CONSTRUCCIONES", ["5111973-0"]), indice), { ruc: "5111973-0", cruce: "ruc" });
  // DV mal escrito en el documento: cruza por el número y lo deja dicho.
  assert.deepEqual(cruzarFuente(f("MF CONSTRUCCIONES", [], ["3938422-4"]), indice), { ruc: "3938422-5", cruce: "ruc", ruc_documento: "3938422-4" });
  // El RUC de la convocante en la solicitud no cuenta.
  assert.deepEqual(cruzarFuente(f("MF CONSTRUCCIONES", [], ["80006017-2", "3938422-4"]), indice, "80006017-2")?.ruc, "3938422-5");
  // Por nombre: razón social o nombre de fantasía, y solo si es una sola empresa.
  assert.deepEqual(cruzarFuente(f("MARIO FLEITAS-MF CONSTRUCCIONES"), indice), { ruc: "3938422-5", cruce: "nombre" });
  assert.deepEqual(cruzarFuente(f("BEM EMPRENDIMIENTOS"), indice), { ruc: "2984725-7", cruce: "nombre" });
  assert.equal(cruzarFuente(f("JUAN PEREZ"), indice), null);
  assert.equal(cruzarFuente(f("MF CONSTRUCCIONES"), indice), null);
});
