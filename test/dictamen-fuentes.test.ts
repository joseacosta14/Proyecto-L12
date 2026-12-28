import { test } from "node:test";
import assert from "node:assert/strict";
import {
  aUnitarios, cruzarFuente, fuentesConRuc, fuentesDerivadas, indiceEmpresas, leerDictamen, nombreDePresupuesto, nombresDeColumnas,
  quitarColumnaCopia, resumirDictamen, rucsParaFuente, type FilaDictamen,
} from "../src/etl/fuentes/dictamen.js";
import { alertaB10, factorAdjudicado, type FilaB10 } from "../src/detectores/b10-referencia-dirigida.js";
import type { Renglon } from "../src/etl/fuentes/ocr.js";

// Casos de la revisión de la ANNP (474763), la Policía (464541) y Yguazú (459905), 2026-12-28.

let id = 0;
function renglon(y: number, palabras: [string, number][], ancho = 60): Renglon {
  id++;
  return {
    pagina: 1, bloque: id, parrafo: 1, linea: 1, texto: palabras.map((p) => p[0]).join(" "), confianza: 90,
    palabras: palabras.map(([texto, x]) => ({ texto, x, y, ancho, alto: 40, confianza: 90 })),
  };
}

function fila(fuentes: number[], referencial: number, estado: FilaDictamen["estado"] = "valida", cantidad = 1): FilaDictamen {
  return { pagina: 1, y: 0, grupo: null, item: null, descripcion: "", unidad: null, cantidad, fuentes, referencial, total: referencial * cantidad, estado };
}

test("Dictamen: unitario y total por fuente, con una fuente en 0 (Policía, 464541)", () => {
  // Planilla de la convocante, contrato 450223, contrato 456151 (vacío), CMGV, CR y promedio.
  assert.deepEqual(
    aUnitarios(30, [184_050, 5_521_500, 184_000, 5_520_000, 0, 184_100, 5_523_000, 184_050, 5_521_500, 184_050, 5_521_500]),
    [184_050, 184_000, 184_100, 184_050, 184_050],
  );
  assert.equal(aUnitarios(30, [40_000, 63_000, 27_000, 43_333, 5_329_959]), null); // una planilla de unitarios solos
  assert.equal(aUnitarios(NaN, [1, 1, 2, 2, 3, 3]), null);

  const renglones = [renglon(100, [["3", 50], ["m2", 300], ["30,00", 400],
    ...["184.050", "5.521.500", "184.000", "5.520.000", "0", "184.100", "5.523.000", "184.050", "5.521.500", "184.050", "5.521.500"]
      .map((t, k) => [t, 500 + 150 * k] as [string, number])])];
  const [f] = leerDictamen([{ pagina: 1, renglones }]);
  // La primera columna es la planilla de la convocante (copia el referencial, como la de CR): se quita.
  assert.equal(f.estado, "valida");
  assert.deepEqual(f.fuentes, [184_000, 184_100, 184_050]);
});

test("Dictamen: se quita la columna de la convocante que copia el referencial", () => {
  const filas = [1_495_050, 230_050, 184_050, 97_800, 23_050].map((x) => fila([x, x - 50, x + 50, x], x));
  const sin = quitarColumnaCopia(filas);
  assert.deepEqual(sin[0].fuentes, [1_495_000, 1_495_100, 1_495_050]);
  assert.ok(sin.every((f) => f.estado === "valida"));
  // Con una sola columna igual al referencial no se toca: es lo que busca B10 (Nueva Toledo).
  const nt = [40_000, 25_000, 28_000, 50_000, 60_000].map((x) => fila([x, x - 1000, x + 1000], x));
  assert.deepEqual(quitarColumnaCopia(nt), nt);
});

test("Dictamen: el \"promedio\" declarado que es una fuente y no promedia (ANNP, 474763)", () => {
  const renglones = [
    renglon(100, [["17", 50], ["Base", 150], ["1.764.000", 900], ["1.848.000", 1100], ["2.016.000", 1300], ["1.848.000", 1500]]),
    // Renglón de un presupuesto: mano de obra + materiales = unitario, con cantidad 1 el total es igual.
    renglon(200, [["57", 50], ["Puesta", 150], ["174.960", 900], ["262.440", 1100], ["437.400", 1300], ["437.400", 1500]]),
    // Lista de ofertas: un número de ítem entre los precios.
    renglon(300, [["24", 50], ["Cambio", 150], ["125.000", 900], ["1", 1000], ["4.163.000", 1100], ["4.163.000", 1300]]),
  ];
  const filas = leerDictamen([{ pagina: 1, renglones }]);
  assert.equal(filas[0].estado, "no_promedia");
  assert.deepEqual([filas[0].fuentes, filas[0].referencial], [[1_764_000, 1_848_000, 2_016_000], 1_848_000]);
  assert.equal(filas[1].estado, "invalida");
  assert.equal(filas[2].estado, "invalida");
});

test("Dictamen: fuentes que salen de otra por una diferencia o un factor constante", () => {
  const base = [1_495_000, 230_000, 184_000, 57_500, 97_750, 23_000, 1_725_000, 690_000, 172_500, 2_800];
  const policia = base.map((x) => fila([x, x + 100, x + 50], x + 50));
  assert.deepEqual(fuentesDerivadas(policia, 3).map((d) => [d.columna, d.base, d.tipo, d.valor, d.filas]),
    [[1, 0, "diferencia", 100, 10], [2, 0, "diferencia", 50, 10]]);

  const fenar = [2_016_000, 503_820, 287_468, 750_594, 21_395, 52_945, 98_400, 45_209, 92_400, 213_840, 1_300_538, 824_350];
  const annp = fenar.map((x) => fila([Math.round(x * 0.875), Math.round((x * 11) / 12), x], Math.round((x * 11) / 12), "no_promedia"));
  const d = fuentesDerivadas(annp, 3);
  assert.ok(d.some((x) => x.columna === 0 && x.base === 2 && x.tipo === "factor" && x.valor === 0.875));
  assert.ok(d.some((x) => x.columna === 1 && x.base === 2 && x.tipo === "factor" && x.valor === 0.9167));
  const r = resumirDictamen(annp);
  assert.deepEqual([r.validas, r.noPromedia, r.igualNoPromedia], [0, 12, [0, 12, 0]]);

  // Precios redondos con la misma diferencia (30.000, 40.000, 50.000) pueden ser casualidad.
  const redondos = [20_000, 30_000, 40_000, 50_000, 60_000, 70_000, 80_000, 90_000, 100_000].map((x) => fila([x - 10_000, x, x + 10_000], x));
  assert.deepEqual(fuentesDerivadas(redondos, 3), []);
});

test("Dictamen: nombres de las fuentes en el encabezado de la planilla", () => {
  const renglones = [renglon(50, [["Ítem", 50], ["Descripción", 120], ["de", 190], ["bien,", 220], ["obra", 290], ["o", 360], ["servicio", 380],
    ["JEROVIAPY", 900], ["LEMURIA", 1100], ["FENAR", 1300], ["PROMEDIO", 1500], ["DE", 1570], ["LOS", 1600]], 50)];
  assert.deepEqual(nombresDeColumnas([{ renglones }], 3), ["JEROVIAPY", "LEMURIA", "FENAR"]);
  assert.equal(nombresDeColumnas([{ renglones }], 4), null);
});

test("Dictamen: nombre de la fuente por el archivo y cruce por una palabra propia", () => {
  assert.equal(nombreDePresupuesto("5. Presupuesto_Trece Representaciones y Servicios_ok.ocr.txt"), "Trece Representaciones y Servicios");
  assert.equal(nombreDePresupuesto("CMGV PRECIOS REFERENCIAL -"), "CMGV");
  const indice = indiceEmpresas([
    { ruc: "80048624-2", razon_social: "CORPORACION LEMURIA S.A." },
    { ruc: "80046192-4", razon_social: "JEROVIAPY S.R.L." },
    { ruc: "1-1", razon_social: "CONSTRUCCIONES DEL SUR S.A." },
    { ruc: "2-2", razon_social: "CONSTRUCCIONES DEL NORTE S.A." },
  ]);
  assert.deepEqual(cruzarFuente({ nombre_fuente: "LEMURIA", rucs: ["20048624-2"], rucs_solicitud: [] }, indice), { ruc: "80048624-2", cruce: "palabra" });
  assert.equal(cruzarFuente({ nombre_fuente: "CONSTRUCCIONES", rucs: [], rucs_solicitud: [] }, indice), null);
});

function filaB10(over: Partial<FilaB10> = {}, dict: Partial<FilaB10["dictamen"]> = {}): FilaB10 {
  return {
    elementId: "l1", ocid: "ocds-03ad3f-474763-1", id_llamado: "474763", titulo: "Reparaciones menores en la terminal de Pedro Juan Caballero",
    fecha_publicacion: "2025-09-30", monto_estimado: 1_003_158_277, numero_oferentes: 5,
    institucion_id: "169", institucion: "Administración Nacional de Navegación y Puertos (ANNP)",
    dictamen: {
      archivo: "x_474763/antecedentes.dictamen.json", sha256: "abc", filas: 314, validas: 26,
      igual: [0, 26, 0], simetricas: [0, 26, 0], nombres_fuente: ["JEROVIAPY", "LEMURIA", "FENAR"],
      no_promedia: 48, igual_no_promedia: [1, 45, 2],
      derivadas: JSON.stringify([{ columna: 1, base: 2, tipo: "factor", valor: 0.9167, filas: 42, de: 74 }]),
      cantidades: [], referenciales: [], ...dict,
    },
    presupuestos: [
      { columna: 0, nombre: "JEROVIAPY", ruc: "80046192-4", razon_social: "JEROVIAPY S.R.L.", cruce: "palabra",
        oferto_aqui: true, gano_aqui: true, ganadas_convocante: 8, monto_convocante: 4_426_932_861 },
    ],
    ganadores: [{ ruc: "80046192-4", razon_social: "JEROVIAPY S.R.L.", monto: 794_339_911 }],
    items: [],
    fuente: "Dictamen",
    ...over,
  };
}

test("B10: cuentan las filas que no promedian; suben las fuentes derivadas y el presupuestista ganador", () => {
  const a = alertaB10(filaB10())!;
  assert.equal(a.nivel, "alta");
  assert.match(a.motivos[0], /71 de 74 filas/);
  assert.match(a.motivos[0], /45 de 48 filas en que el "promedio" declarado ni siquiera es el promedio/);
  assert.ok(a.motivos.some((m) => /no son independientes: «LEMURIA» .* × 0,9167 en 42 de 74 filas/.test(m)));
  assert.ok(a.motivos.some((m) => /JEROVIAPY S\.R\.L\., que dio otro de los presupuestos de la referencia, ganó este llamado/.test(m)));

  // Sin derivadas ni presupuestista ganador, y sin empresa en la columna del referencial: media.
  const b = alertaB10(filaB10({ presupuestos: [] }, { derivadas: "[]" }))!;
  assert.equal(b.nivel, "media");
});

test("B10: sin alerta si dos columnas empatan con el referencial (cuadro de ofertas iguales)", () => {
  assert.equal(alertaB10(filaB10({ presupuestos: [] }, { validas: 8, igual: [8, 8], simetricas: [0, 0], no_promedia: 0, igual_no_promedia: [0, 0], derivadas: "[]" })), null);
});

// --- Yguazú, 459905 ---------------------------------------------------------------

test("Dictamen: RUC de las fuentes en el texto del dictamen (\"… con RUC N° …\")", () => {
  const texto = [
    "a) Trece Representaciones y Servicios de Mirna Mercedes Narvaja O. con RUC 5259393-2",
    "b) Constructora San Francisco de Francisco Medina con RUC N* 1190525-5",
    "al oferente Macro Business con RUC 2050847-6, según Contrato de Obras N*01/2022",
    "MUNICIPALIDAD DE YGUAZÚ RUC: 80024013-8", // sin "con": no es una fuente
  ].join("\n");
  const citadas = fuentesConRuc(texto);
  assert.equal(citadas.length, 3);
  assert.deepEqual(rucsParaFuente("Trece Representaciones y Servicios", citadas), ["5259393-2"]);
  assert.deepEqual(rucsParaFuente("Constructora San Francisco", citadas), ["1190525-5"]);
  assert.deepEqual(rucsParaFuente("MACRO BUSINESS", citadas), ["2050847-6"]);
  assert.deepEqual(rucsParaFuente("Constructora", citadas), []); // sin palabras propias
});

test("Dictamen: códigos de ítem antes de los precios y referencial sin su total", () => {
  // "4 Retiro de puertas 6,00 un 12 0 0 71.652 429.912 50.000 300.000 28.348 170.088 50.000 300.0001"
  assert.deepEqual(aUnitarios(6, [12, 0, 0, 71_652, 429_912, 50_000, 300_000, 28_348, 170_088, 50_000, 300_000]), [71_652, 50_000, 28_348, 50_000]);
  const montos = [12, 0, 0, 71_652, 429_912, 50_000, 300_000, 28_348, 170_088, 50_000];
  assert.equal(aUnitarios(6, montos), null);
  assert.deepEqual(aUnitarios(6, montos, true), [71_652, 50_000, 28_348, 50_000]);
  const renglones = [renglon(100, [["4", 50], ["Retiro", 150], ["6,00", 400], ["un", 450],
    ...["12", "0", "0", "71.652", "429.912", "50.000", "300.000", "28.348", "170.088", "50.000", "300.0001"].map((t, k) => [t, 500 + 150 * k] as [string, number])])];
  const [f] = leerDictamen([{ pagina: 1, renglones }]);
  assert.deepEqual([f.estado, f.fuentes, f.referencial, f.total], ["promedio", [71_652, 50_000, 28_348], 50_000, null]);
});

test("B10: factor constante con las cantidades truncadas del OCDS", () => {
  // Dictamen: 64,30 m2 a 45.000; 16,85 m2 a 115.000; 2 un a 850.000 y a 2.500.000; 9 un a 50.000.
  const cantidades = [64.3, 16.85, 2, 2, 9, 1, 1];
  const referenciales = [45_000, 115_000, 850_000, 2_500_000, 50_000, 1_300_000, 350_000];
  // Adjudicado: el OCDS trunca a 64 y 16, y redondea el unitario (45.000 × 1,097 = 49.365 → 49.400).
  const items = [
    { cantidad: 64, precio_unitario: 49_400, n_items: 1 }, { cantidad: 16, precio_unitario: 126_200, n_items: 1 },
    { cantidad: 2, precio_unitario: 932_450, n_items: 1 }, { cantidad: 2, precio_unitario: 2_742_500, n_items: 1 },
    { cantidad: 9, precio_unitario: 54_850, n_items: 1 }, { cantidad: 1, precio_unitario: 1_426_100, n_items: 1 },
    { cantidad: 1, precio_unitario: 383_950, n_items: 1 },
  ];
  const f = factorAdjudicado(cantidades, referenciales, items)!;
  assert.equal(f.factor, 1.097);
  assert.equal(f.aproximado, true);
  assert.ok(f.items >= 6, `items: ${f.items}`);
});

test("B10: un descuento parejo no agrava, y hacen falta filas comprobadas", () => {
  const cantidades = [1, 2, 3, 4], referenciales = [100_000, 200_000, 300_000, 400_000];
  const items = cantidades.map((c, k) => ({ cantidad: c, precio_unitario: referenciales[k] * 0.8, n_items: 1 }));
  const base = filaB10({ presupuestos: [], ganadores: [] }, { derivadas: "[]", cantidades, referenciales });
  assert.equal(alertaB10({ ...base, items })!.nivel, "media"); // × 0,8: reajuste de la subasta a la baja
  const caro = items.map((it) => ({ ...it, precio_unitario: it.precio_unitario / 0.8 * 1.097 }));
  assert.equal(alertaB10({ ...base, items: caro })!.nivel, "alta");
  // Solo filas que no promedian (456371 de Iruña): sin alerta.
  assert.equal(alertaB10(filaB10({}, { validas: 0, igual: [0, 0, 0], no_promedia: 8, igual_no_promedia: [0, 2, 6] })), null);
});

// --- San Joaquín, 476140 ----------------------------------------------------------

test("B10: un presupuesto espejo de un precio adjudicado sube a alta", () => {
  // CSE = referencial; MF = 2 × CSE − adjudicados (559.000 / 590.000 / 528.000) en 26 de 31 filas.
  const dict = {
    validas: 31, igual: [26, 0, 0], simetricas: [26, 0, 0], derivadas: "[]", no_promedia: 0, igual_no_promedia: [0, 0, 0],
    nombres_fuente: ["CSE CONSTRUCCIONES", "MF CONSTRUCCIONES", "Precios adjudicados (ID 455141, 455765, 466596)"],
    tipos_fuente: ["presupuesto", "presupuesto", "adjudicado"],
  };
  const pres = (columna: number, ruc: string, razon_social: string, cruce: string) =>
    ({ columna, nombre: dict.nombres_fuente[columna], ruc, razon_social, cruce, oferto_aqui: false, gano_aqui: false, ganadas_convocante: 0, monto_convocante: 0 });
  const presupuestos = [pres(1, "3938422-5", "Mario Fleitas", "ruc"), pres(2, "4066000-1", "Jonathan Francisco Sanchez Vera", "adjudicado"),
    pres(2, "2984725-7", "EDGAR ALBERTO SAMUDIO LEON", "adjudicado")];
  const a = alertaB10(filaB10({ presupuestos, ganadores: [] }, dict))!;
  assert.equal(a.nivel, "alta");
  assert.ok(a.motivos.some((m) => /El presupuesto de Mario Fleitas .* se calculó con los otros dos: es 2 × «CSE CONSTRUCCIONES» .* − los precios adjudicados a Jonathan Francisco Sanchez Vera, EDGAR ALBERTO SAMUDIO LEON .* en 26 de 31/.test(m)), a.motivos.join("\n"));
  assert.deepEqual(a.evidencia.espejo, { presupuesto: 1, base: 0, adjudicado: 2, filas: 26 });
  // Sin saber cuál columna es el precio adjudicado, la simetría sola no alcanza.
  const sinTipos = alertaB10(filaB10({ presupuestos: [], ganadores: [] }, { ...dict, tipos_fuente: ["", "", ""] }))!;
  assert.equal(sinTipos.nivel, "media");
  assert.equal(sinTipos.evidencia.espejo, null);
  // Si el presupuesto ya sale como derivado (Policía, 464541), el espejo no se repite.
  const derivada = alertaB10(filaB10({ presupuestos: [], ganadores: [] },
    { ...dict, derivadas: JSON.stringify([{ columna: 1, base: 2, tipo: "diferencia", valor: 100, filas: 26, de: 31 }]) }))!;
  assert.equal(derivada.evidencia.espejo, null);
});

test("B10: el factor cuenta las filas cuya cantidad no se leyó", () => {
  // Filas con la cantidad sin leer (0) y un ítem por fila a × 1,04.
  const cantidades = [0, 0, 0, 0, 15.7, 4];
  const referenciales = [173_967, 718_000, 24_333, 61_000, 6_000, 559_000];
  const items = [
    { cantidad: 28, precio_unitario: 180_926, n_items: 1 }, { cantidad: 1, precio_unitario: 746_720, n_items: 1 },
    { cantidad: 85, precio_unitario: 25_306, n_items: 1 }, { cantidad: 25, precio_unitario: 63_440, n_items: 1 },
    { cantidad: 15, precio_unitario: 6_240, n_items: 1 }, { cantidad: 4, precio_unitario: 581_360, n_items: 1 },
  ];
  const f = factorAdjudicado(cantidades, referenciales, items)!;
  assert.deepEqual([f.factor, f.items, f.cruzados], [1.04, 6, 6]);
});
