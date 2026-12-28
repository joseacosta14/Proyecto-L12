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
