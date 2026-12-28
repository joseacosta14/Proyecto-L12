import { test } from "node:test";
import assert from "node:assert/strict";
import { alertaB1, type FilaB1 } from "../src/detectores/b1-plazo-corto.js";
import { alertasB2, type FilaB2 } from "../src/detectores/b2-excepciones.js";
import { alertaB3, gruposFraccionamiento, jaccard, objeto, palabrasClave, type FilaB3 } from "../src/detectores/b3-fraccionamiento.js";
import { alertaB4, type FilaB4 } from "../src/detectores/b4-sobreprecio.js";
import { alertaB5, type FilaB5 } from "../src/detectores/b5-enmiendas.js";
import { alertasB6, type FilaB6 } from "../src/detectores/b6-fin-de-anio.js";
import { alertaB7, protestantesDistintos, type FilaB7 } from "../src/detectores/b7-impugnado.js";
import { alertaC1, fechaDesde, montoMinimo, PARAMETROS_C1, type FilaC1 } from "../src/detectores/c1-proveedor-nuevo.js";
import { alertaC2, type FilaC2 } from "../src/detectores/c2-concentracion.js";
import { DETECTORES } from "../src/detectores/index.js";
import { jornalVigente, mediana, topeModalidad } from "../src/detectores/umbrales.js";
import { alertaD6, type FilaD6 } from "../src/detectores/d6-contacto-convocante.js";

// --- Umbrales ---------------------------------------------------------------

test("umbrales: el tope sigue al jornal vigente en la fecha", () => {
  assert.equal(jornalVigente("2023-06-30"), 98_089);
  assert.equal(jornalVigente("2023-07-01T10:00:00-04:00"), 103_091);
  assert.equal(jornalVigente("2020-01-01"), 84_340, "en 2020 no hubo reajuste");
  assert.equal(topeModalidad("Contratación directa", "2018-08-29"), 162_504_000);
  assert.equal(jornalVigente("2010-12-31"), null);
  // El máximo observado de Contratación directa 2023–2024 es 206.175.022 Gs.
  assert.equal(topeModalidad("Contratación directa", "2024-01-15"), 206_182_000);
  assert.equal(topeModalidad("Menor cuantía nacional", "2024-08-01"), 538_135_000);
  assert.equal(topeModalidad("Licitación pública nacional", "2024-08-01"), null);
});

test("umbrales: mediana", () => {
  assert.equal(mediana([3, 1, 2]), 2);
  assert.equal(mediana([4, 1, 2, 3]), 2.5);
  assert.equal(mediana([]), null);
});

test("todos los detectores tienen id único", () => {
  const ids = DETECTORES.map((d) => d.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.deepEqual(ids, ["A1", "A2", "A3", "A4", "A5", "A6", "A7", "B1", "B2", "B3", "B4", "B5", "B6", "B7", "B8", "B9", "B10", "B11", "B12", "C1", "C2", "C3", "C4", "C5", "D1", "D2", "D4", "D5", "D6"]);
});

// --- B1 ---------------------------------------------------------------------

const filaB1 = (over: Partial<FilaB1> = {}): FilaB1 => ({
  elementId: "4:x:1", ocid: "ocds-1", titulo: "Toner", institucion: "Inst", institucion_id: "I1",
  modalidad: "Contratación directa", estado: "Adjudicada", monto_estimado: 20_000_000,
  fecha_publicacion: "2024-05-17T10:00:00-04:00", fecha_fin_ofertas: "2024-05-20T10:00:00-04:00",
  dias: 3, mediana_modalidad: 9, n_modalidad: 337, numero_oferentes: 2, ganadores: [], url: null, fuente: "f",
  ...over,
});

test("B1: plazo corto con un solo oferente adjudicado → alta", () => {
  const a = alertaB1(filaB1({ numero_oferentes: 1, ganadores: [{ ruc: "80000001-1", razon_social: "ALFA SA" }] }));
  assert.equal(a.nivel, "alta");
  assert.deepEqual(a.involucra, ["80000001-1"]);
  assert.ok(a.motivos[0].includes("3 días") && a.motivos[0].includes("9 días"));
  assert.equal((a.evidencia.licitacion as { ocid: string }).ocid, "ocds-1");
});

test("B1: con varios oferentes el plazo no impidió competir → baja; si no, media", () => {
  assert.equal(alertaB1(filaB1({ numero_oferentes: 4 })).nivel, "baja");
  assert.equal(alertaB1(filaB1({ numero_oferentes: 2 })).nivel, "media");
});

// --- B2 ---------------------------------------------------------------------

const filaB2 = (id: string, n_exc: number, monto_exc: number, over: Partial<FilaB2> = {}): FilaB2 => ({
  elementId: `4:x:${id}`, institucion_id: id, institucion: `Inst ${id}`, nivel_entidad: "Municipalidades",
  n_licitaciones: 100, n_excepcion: n_exc, monto_total: 1000, monto_excepcion: monto_exc, licitaciones: [], fuente: null,
  ...over,
});

test("B2: compara con la mediana de sus pares", () => {
  const filas = [filaB2("a", 0, 0), filaB2("b", 1, 10), filaB2("c", 2, 20), filaB2("x", 10, 500)];
  const alertas = alertasB2(filas);
  assert.deepEqual(alertas.map((a) => a.id), ["B2:x"]);
  assert.equal(alertas[0].nivel, "alta");
  assert.equal(alertas[0].sujeto.tipo, "Institucion");
});

test("B2: muchas excepciones chicas también cuentan (proporción en cantidad)", () => {
  const [a] = alertasB2([filaB2("a", 0, 0), filaB2("x", 20, 10)]);
  assert.equal(a?.nivel, "media");
});

test("B2: si todo el nivel usa excepciones, no destaca", () => {
  const filas = ["a", "b", "c"].map((id) => filaB2(id, 30, 300));
  assert.equal(alertasB2(filas).length, 0);
});

test("B2: pocas excepciones no alertan aunque pesen mucho", () => {
  assert.equal(alertasB2([filaB2("a", 0, 0), filaB2("x", 2, 900)]).length, 0);
});

// --- B3 ---------------------------------------------------------------------

const llamado = (dia: string, monto: number, titulo = "Construcción de empedrado en varias calles", id?: string) => ({
  ocid: `ocds-${dia}-${monto}`, id_llamado: id ?? `${dia}-${monto}`, titulo, fecha_publicacion: `${dia}T10:00:00-04:00`, monto_estimado: monto,
});

const filaB3 = (llamados: FilaB3["llamados"]): FilaB3 => ({
  elementId: "4:x:9", institucion_id: "I9", institucion: "Municipalidad X", categoria: "Obras",
  modalidad: "Contratación directa", llamados, fuente: null,
});

test("B3: palabras clave y parecido de títulos", () => {
  const a = palabrasClave("CONTRATACION DIRECTA N° 19/24 REPARACION DE CAMINOS EN EL KM 17 ACARAY");
  assert.ok(a.has("reparacion") && a.has("caminos") && !a.has("contratacion") && !a.has("19"));
  assert.equal(jaccard(palabrasClave("Empedrado 2do tramo"), palabrasClave("Empedrado 3er tramo")), 1);
});

test("B3: tres llamados parecidos justo bajo el tope que juntos lo superan → alta", () => {
  const f = filaB3([llamado("2024-01-09", 190_000_000), llamado("2024-01-15", 200_000_000), llamado("2024-01-20", 205_000_000)]
    .map((l) => ({ ...l, ganadores: ["80000001-1"] })));
  const [g] = gruposFraccionamiento(f);
  assert.equal(g.llamados.length, 3);
  assert.equal(g.tope, 206_182_000);
  assert.equal(g.cerca_del_tope, 3);
  const a = alertaB3(f, g);
  assert.equal(a.nivel, "alta");
  assert.equal((a.evidencia.licitaciones as unknown[]).length, 3);
  assert.deepEqual(a.involucra, ["80000001-1"]);
  assert.ok(a.motivos.some((m) => m.includes("misma empresa")));
});

test("B3: mismo objeto en lugares distintos, con el mismo ganador (Capiatá, 2017)", () => {
  assert.equal(objeto("REPARACIÓN Y MANTENIMIENTO DE AULAS EN LA ESCUELA BÁSICA N° 6867 \"SAN WENCESLAO\"", 3), "reparacion mantenimiento aula");
  assert.equal(objeto("Refacciones y restauraciones", 3), null);
  const t = ["REPARACIÓN Y MANTENIMIENTO DE AULAS EN LA ESCUELA BÁSICA N° 6867 \"SAN WENCESLAO\" DE LA COMPAÑÍA 1° NARANJATY.",
    "REPARACIÓN Y MANTENIMIENTO DE AULAS EN LA ESCUELA BÁSICA 15378 \"LUIS MARIA ARGAÑA DE LA COMPAÑÍA 7° YVYRARO.",
    "REPARACIÓN Y MANTENIMIENTO DE AULAS EN EL COLEGIO NACIONAL BLANCA SPINZI DE TALAVERA DE LA COMPAÑÍA 17° YATAITY"];
  assert.ok(jaccard(palabrasClave(t[0]), palabrasClave(t[1])) < 0.6);
  const mismo = filaB3(t.map((x, k) => ({ ...llamado(`2017-11-2${k}`, 150_000_000, x), ganadores: ["1539157-4"] })));
  assert.equal(gruposFraccionamiento(mismo)[0]?.llamados.length, 3);
  // Con ganadores distintos, el objeto solo no alcanza: puede ser un reparto legítimo de obras.
  const distintos = filaB3(t.map((x, k) => ({ ...llamado(`2017-11-2${k}`, 150_000_000, x), ganadores: [`R${k}`] })));
  assert.equal(gruposFraccionamiento(distintos).length, 0);
});

test("B3: si la suma no supera el tope, no hay fraccionamiento", () => {
  const f = filaB3([llamado("2024-01-09", 50_000_000), llamado("2024-01-15", 50_000_000), llamado("2024-01-20", 50_000_000)]);
  assert.equal(gruposFraccionamiento(f).length, 0);
});

test("B3: títulos distintos o llamados lejanos en el tiempo no se agrupan", () => {
  const distintos = filaB3([
    llamado("2024-01-09", 200_000_000, "Adquisición de combustible"),
    llamado("2024-01-15", 200_000_000, "Reparación de caminos vecinales"),
    llamado("2024-01-20", 200_000_000, "Servicio de limpieza de oficinas"),
  ]);
  assert.equal(gruposFraccionamiento(distintos).length, 0);
  const lejanos = filaB3([llamado("2024-01-09", 200_000_000), llamado("2024-04-15", 200_000_000), llamado("2024-07-20", 200_000_000)]);
  assert.equal(gruposFraccionamiento(lejanos).length, 0);
});

test("B3: una cadena de llamados se corta en ventanas, y un segundo llamado no cuenta doble", () => {
  // Cada uno a 40 días del anterior: encadenados, pero ninguna ventana de 60 días junta tres.
  const cadena = filaB3(["2024-01-01", "2024-02-10", "2024-03-21", "2024-04-30"].map((d) => llamado(d, 150_000_000)));
  assert.equal(gruposFraccionamiento(cadena).length, 0);
  const repetido = filaB3([
    llamado("2024-01-09", 150_000_000, undefined, "L1"), llamado("2024-01-20", 150_000_000, undefined, "L1"),
    llamado("2024-01-25", 150_000_000, undefined, "L2"),
  ]);
  assert.equal(gruposFraccionamiento(repetido).length, 0);
});

// --- B4 ---------------------------------------------------------------------

const filaB4 = (estimado: number, adjudicado: number): FilaB4 => ({
  elementId: "4:x:4", ocid: "ocds-4", titulo: "Eventos", institucion: "Inst", modalidad: "Contratación directa",
  estado: "Adjudicada", fecha_publicacion: null, monto_estimado: estimado, monto_adjudicado: adjudicado,
  n_adjudicaciones: 1, numero_oferentes: 1, ganadores: [{ ruc: "80000001-1", razon_social: "ALFA SA", monto: adjudicado }],
  url: null, fuente: null,
});

test("B4: nivel según cuánto se pasa del estimado", () => {
  assert.equal(alertaB4(filaB4(100, 130)).nivel, "media");
  assert.equal(alertaB4(filaB4(100, 160)).nivel, "alta");
  const error = alertaB4(filaB4(13_200, 38_766_031));
  assert.equal(error.nivel, "baja");
  assert.ok(error.motivos.some((m) => m.includes("error de carga")));
  assert.deepEqual(error.involucra, ["80000001-1"]);
});

// --- B5 ---------------------------------------------------------------------

const filaB5 = (ampliacion: number, modalidad = "Licitación pública nacional"): FilaB5 => ({
  elementId: "4:x:5", ocid: "ocds-5", titulo: "Obra", institucion: "Inst", modalidad, fecha_publicacion: null,
  monto_estimado: 100, monto_contratado: 100, monto_enmiendas: ampliacion * 100, n_contratos: 1, n_enmiendas: 1,
  max_ampliacion_contrato: ampliacion, ganadores: [], url: null, fuente: null,
});

test("B5: ampliación sobre el 20 % → media; sobre el 50 % → alta", () => {
  assert.equal(alertaB5(filaB5(0.3)).nivel, "media");
  assert.equal(alertaB5(filaB5(0.8)).nivel, "alta");
});

test("B5: alquileres y proyectos con financiamiento externo bajan un nivel", () => {
  const alquiler = alertaB5(filaB5(1, "Locación de inmuebles"));
  assert.equal(alquiler.nivel, "media");
  assert.ok(alquiler.motivos.some((m) => m.includes("renovación")));
  assert.equal(alertaB5(filaB5(0.8, "Bid - licitación internacional")).nivel, "media");
  assert.equal(alertaB5(filaB5(0.3, "Selección basada en la calidad y el costo")).nivel, "baja");
});

// --- B6 ---------------------------------------------------------------------

const filaB6 = (id: string, anio: number, n: number, n_fin: number): FilaB6 => ({
  elementId: `4:x:${id}`, institucion_id: id, institucion: `Inst ${id}`, anio, n, n_fin,
  monto: n * 10, monto_fin: n_fin * 10,
  licitaciones: Array.from({ length: n_fin }, (_, i) => ({ ocid: `o${i}`, titulo: null, fecha_adjudicacion: `${anio}-11-01`, monto: i })),
  fuente: null,
});

test("B6: casi todo el año en el último trimestre → alerta; el año en curso no se evalúa", () => {
  const filas = [
    filaB6("a", 2024, 1000, 400), filaB6("x", 2024, 20, 19), filaB6("y", 2024, 20, 16),
    filaB6("a", 2025, 1000, 400), filaB6("x", 2025, 20, 20),
    filaB6("a", 2026, 200, 0), filaB6("x", 2026, 20, 20),
  ];
  const alertas = alertasB6(filas);
  assert.deepEqual(alertas.map((a) => `${a.id}:${a.nivel}`), ["B6:x:2024:alta", "B6:y:2024:media", "B6:x:2025:alta"]);
  const ev = alertas[0].evidencia as { licitaciones: { monto: number }[] };
  assert.equal(ev.licitaciones[0].monto, 18); // ordenadas de mayor a menor monto
});

test("B6: instituciones con pocas licitaciones no se evalúan", () => {
  assert.equal(alertasB6([filaB6("a", 2024, 1000, 400), filaB6("x", 2024, 5, 5), filaB6("a", 2025, 1000, 400)]).length, 0);
});

// --- B7 ---------------------------------------------------------------------

test("B7: variantes del mismo protestante cuentan una vez", () => {
  const nombres = [
    "CONSTRUPAR S.A.; CONSTRUCTORA HEISECKE S.A. y RAMON C. ALVAREZ S.A. (CONSORCIO YPOA en formación)",
    "Constructora Heisecke S.A.; Construpar S.A.; Ramón C. Alvarez S.A. (Consorcio Ypoa en formación)",
    "VICTORINA MONZON", "VICTORINA MONZON SOSA", "GIZACORP SOCIEDAD ANÓNIMA",
  ];
  assert.equal(protestantesDistintos(nombres).length, 3);
});

const filaB7 = (protestantes: string[]): FilaB7 => ({
  elementId: "4:x:7", ocid: "ocds-7", titulo: "Obra", institucion: "Inst", modalidad: null, estado: "Adjudicada",
  fecha_publicacion: null, monto_estimado: null, n_protestas: protestantes.length || 1, protestantes,
  ganadores: [], url: null, fuente: null,
});

test("B7: nivel según cuántos protestantes distintos hubo", () => {
  assert.equal(alertaB7(filaB7([])).nivel, "baja");
  assert.equal(alertaB7(filaB7(["ALFA SA"])).nivel, "baja");
  assert.equal(alertaB7(filaB7(["ALFA SA", "BETA SRL"])).nivel, "media");
  assert.equal(alertaB7(filaB7(["ALFA SA", "BETA SRL", "GAMMA SA"])).nivel, "alta");
});

// --- C1 ---------------------------------------------------------------------

const filaC1 = (fecha_constitucion: string | null = null): FilaC1 => ({
  elementId: "4:x:8", ruc: "80100001-1", razon_social: "NUEVA SA", tipo_persona: "juridica", fecha_constitucion,
  primera_oferta: "2025-07-03T10:00:00-04:00", monto_ventana: 8_800_000_000,
  licitaciones: [{ ocid: "o1", titulo: "Obra", institucion: "Inst", fecha_adjudicacion: "2025-08-01T00:00:00-04:00", monto: 8_800_000_000 }],
  fuente: null,
});

test("C1: ventana y monto mínimo salen de los parámetros", () => {
  assert.equal(fechaDesde(PARAMETROS_C1), "2025-01-01");
  assert.equal(montoMinimo(PARAMETROS_C1), 10_000 * 107_627);
});

test("C1: sin fecha de constitución el nivel no pasa de medio", () => {
  const a = alertaC1(filaC1());
  assert.equal(a.nivel, "media");
  assert.equal(a.sujeto.tipo, "Empresa");
  assert.ok(a.motivos.some((m) => m.includes("SET")));
});

test("C1: constituida poco antes de ganar → alta; empresa antigua → baja", () => {
  assert.equal(alertaC1(filaC1("2025-03-01")).nivel, "alta");
  assert.equal(alertaC1(filaC1("2010-03-01")).nivel, "baja");
});

// --- C2 ---------------------------------------------------------------------

const filaC2 = (proveedor: number): FilaC2 => ({
  elementId: "4:x:c2", ruc: "1234567-8", razon_social: "Francisco", tipo_persona: "fisica",
  institucion_id: "I1", institucion: "Municipalidad X", monto_proveedor: proveedor, monto_institucion: 100,
  licitaciones_proveedor: 5, licitaciones_institucion: 20, proveedores_institucion: 4,
  licitaciones: [{ ocid: "a", titulo: null, fecha_publicacion: null, monto: 1 }, { ocid: "b", titulo: null, fecha_publicacion: null, monto: 9 }],
  fuente: null,
});

test("C2: nivel según la parte del gasto", () => {
  assert.equal(alertaC2(filaC2(45)).nivel, "media");
  const a = alertaC2(filaC2(88));
  assert.equal(a.nivel, "alta");
  assert.equal(a.id, "C2:1234567-8@I1");
  assert.equal((a.evidencia.licitaciones as { ocid: string }[])[0].ocid, "b");
});

// --- D6 ---------------------------------------------------------------------

const filaD6 = (over: Partial<FilaD6> = {}): FilaD6 => ({
  elementId: "4:x:9", ruc: "6182015-6", razon_social: "PROVEEDOR X", tipo_persona: "fisica",
  institucion_id: "M1", institucion: "Municipalidad de Y",
  contactos: [{ tipo: "telefono", valor: "0986577055", empresas: 1, instituciones: 1, registros_institucion: 31, registros_total_institucion: 31 }],
  licitaciones: [
    { ocid: "ocds-1", titulo: "Obra 1", fecha_publicacion: "2024-09-02", gano: true, monto_adjudicado: 90_000_000 },
    { ocid: "ocds-2", titulo: "Obra 2", fecha_publicacion: "2025-01-10", gano: false, monto_adjudicado: null },
  ],
  fuente: "DNCP OCDS", ...over,
});

test("D6: contacto de la UOC, específico, y ganó → alta; las que solo ofertó, media", () => {
  const a = alertaD6(filaD6());
  assert.equal(a.nivel, "alta");
  assert.equal(a.id, "D6:6182015-6@M1");
  assert.deepEqual(a.licitaciones, ["ocds-1", "ocds-2"]);
  assert.deepEqual(a.nivel_licitacion, { "ocds-1": "alta", "ocds-2": "media" });
  assert.ok(a.motivos[0].includes("teléfono 0986577055"));
  assert.ok(a.motivos[1].includes("ganó 1"));
});

test("D6: solo ofertó → media", () => {
  const a = alertaD6(filaD6({ licitaciones: [{ ocid: "ocds-2", titulo: null, fecha_publicacion: null, gano: false, monto_adjudicado: null }] }));
  assert.equal(a.nivel, "media");
  assert.ok(a.motivos[1].includes("sin ganar ninguna"));
});

test("D6: contacto que usan muchas empresas → baja aunque gane", () => {
  const gestor = filaD6({ contactos: [{ tipo: "email", valor: "gestor@x.com", empresas: 12, instituciones: 1, registros_institucion: 10 }] });
  assert.equal(alertaD6(gestor).nivel, "baja");
  assert.ok(alertaD6(gestor).motivos.some((m) => m.includes("coincidencia débil")));
});

test("D6: contacto de un solo proveedor que figura en varias instituciones → sigue alta y lo dice", () => {
  const asesor = filaD6({ contactos: [{ tipo: "telefono", valor: "0981690021", empresas: 1, instituciones: 3, registros_institucion: 8 }] });
  const a = alertaD6(asesor);
  assert.equal(a.nivel, "alta");
  assert.ok(a.motivos.some((m) => m.includes("figura en 3 instituciones")));
});

test("D6: la institución dio el contacto en un solo registro → un nivel menos (probable error de carga)", () => {
  const unaVez = filaD6({ contactos: [{ tipo: "telefono", valor: "0983531703", empresas: 1, instituciones: 1, registros_institucion: 1, registros_total_institucion: 120 }] });
  const a = alertaD6(unaVez);
  assert.equal(a.nivel, "media");
  assert.ok(a.motivos.some((m) => m.includes("cargado por error")));
  assert.ok(a.motivos[0].includes("lo dio en 1 de sus 120 registros"));
});

// --- B10 · Referencia dirigida ---------------------------------------------------

import { alertaB10, factorAdjudicado, nombreEmpresa, type FilaB10 } from "../src/detectores/b10-referencia-dirigida.js";

function filaB10(over: Partial<FilaB10> = {}, dict: Partial<FilaB10["dictamen"]> = {}): FilaB10 {
  return {
    elementId: "l1", ocid: "ocds-03ad3f-461292-1", id_llamado: "461292", titulo: "Reparación de escuela",
    fecha_publicacion: "2025-07-20", monto_estimado: 198_233_093, numero_oferentes: 1,
    institucion_id: "10", institucion: "Municipalidad de Nueva Toledo",
    dictamen: {
      archivo: "x_461292/DICTAMEN.dictamen.json", sha256: "abc", filas: 30, validas: 29,
      igual: [26, 0, 0], simetricas: [26, 0, 0], nombres_fuente: ["CSE CONSTRUCCIONES", "MF CONSTRUCCIONES", ""],
      cantidades: [123, 394, 862], referenciales: [40_000, 43_333, 28_000], ...dict,
    },
    presupuestos: [
      { columna: 0, nombre: "CSE CONSTRUCCIONES", ruc: "5111973-0", razon_social: "EVER OVELAR AQUINO", cruce: "ruc",
        oferto_aqui: false, gano_aqui: false, ganadas_convocante: 0, monto_convocante: null },
    ],
    ganadores: [{ ruc: "5579648-6", razon_social: "William David Alfonso Posteguillo", monto: 217_065_237 }],
    items: [],
    fuente: "Dictamen",
    ...over,
  };
}

test("B10: referencial igual a una fuente; sube si esa fuente es contratista de la convocante", () => {
  const a = alertaB10(filaB10())!;
  assert.equal(a.nivel, "media");
  assert.equal(a.id, "B10:ocds-03ad3f-461292-1");
  assert.match(a.motivos[0], /EVER OVELAR AQUINO \(«CSE CONSTRUCCIONES»\) en 26 de 29 filas .*90 %/);
  assert.deepEqual(a.involucra, ["5111973-0", "5579648-6"]);

  const contratista = filaB10({ presupuestos: [{ ...filaB10().presupuestos[0], ganadas_convocante: 4, monto_convocante: 1_113_192_439 }] });
  const b = alertaB10(contratista)!;
  assert.equal(b.nivel, "alta");
  assert.ok(b.motivos.some((m) => /contratista de Municipalidad de Nueva Toledo: ganó otras 4 licitaciones/.test(m)));

  const oferto = alertaB10(filaB10({ presupuestos: [{ ...filaB10().presupuestos[0], oferto_aqui: true }] }))!;
  assert.equal(oferto.nivel, "alta");
});

test("B10: sin alerta si el referencial promedia de verdad (control 468362) o hay pocas filas", () => {
  assert.equal(alertaB10(filaB10({}, { validas: 23, igual: [1, 0, 0] })), null);
  assert.equal(alertaB10(filaB10({}, { validas: 4, igual: [4, 0, 0] })), null);
  // Con menos de 10 filas comprobadas baja un nivel.
  assert.equal(alertaB10(filaB10({}, { validas: 6, igual: [5, 0, 0] }))!.nivel, "baja");
});

test("B10: fuente sin empresa en el grafo y nombre de fantasía", () => {
  const a = alertaB10(filaB10({ presupuestos: [] }))!;
  assert.match(a.motivos[0], /«CSE CONSTRUCCIONES» \(sin RUC en el grafo\)/);
  assert.equal(nombreEmpresa({ ruc: "2984725-7", razon_social: "EDGAR ALBERTO SAMUDIO LEON Nombre Fantasia: BEM EMPRENDIMIENTOS" }),
    "EDGAR ALBERTO SAMUDIO LEON (BEM EMPRENDIMIENTOS)");
});

test("B10: factor constante entre el adjudicado y el referencial", () => {
  const cantidades = [123, 394, 862, 17, 50.64];
  const referenciales = [40_000, 43_333, 28_000, 33_600, 26_100];
  const items = [
    { cantidad: 123, precio_unitario: 43_800, n_items: 1 },
    { cantidad: 394, precio_unitario: 47_450, n_items: 1 },
    { cantidad: 862, precio_unitario: 30_660, n_items: 1 },
    { cantidad: 17, precio_unitario: 36_792, n_items: 1 },
    { cantidad: 1000, precio_unitario: 1, n_items: 1 },       // no cruza con ninguna fila
    { cantidad: 50.64, precio_unitario: 99_999, n_items: 3 }, // agrupa renglones: no se usa
  ];
  assert.deepEqual(factorAdjudicado(cantidades, referenciales, items), { factor: 1.095, items: 4, cruzados: 4 });
  const a = alertaB10(filaB10({ items }, { cantidades, referenciales }))!;
  assert.equal(a.nivel, "alta");
  assert.ok(a.motivos.some((m) => /referencial × 1,095 en 4 de 4 ítems/.test(m)));
});
