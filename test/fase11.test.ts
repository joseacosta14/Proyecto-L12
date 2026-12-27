import { test } from "node:test";
import assert from "node:assert/strict";
import { itemsDeAdjudicacion, mapRelease } from "../src/etl/ocds/mapper.js";
import { agruparPorLicitacion, alertaB8, umbralReferencia, type FilaB8, type ItemB8 } from "../src/detectores/b8-precio-unitario.js";
import {
  afinidad, agruparGanadas, alertaC4, calcularAfinidades, evaluarProveedor, PARAMETROS_C4, type GanadaC4,
} from "../src/detectores/c4-fuera-de-rubro.js";
import { listaSegmentos, nombreSegmento } from "../src/detectores/rubros.js";
import { percentiles } from "../src/core/gds.js";
import { alertaA5, type FilaA5 } from "../src/detectores/a5-nodos-puente.js";
import { puntuarLicitacion, type AlertaPuntuable } from "../src/riesgo/puntaje.js";
import { ErrorPeticion, filtrosRanking } from "../src/api/servidor.js";
import { ocidsDeEvidencia } from "../src/api/grafo.js";

// --- Ítems adjudicados ---------------------------------------------------------------

const item = (codigo: string, precio: number, cantidad: number, unidad = "Unidad", extra: Record<string, unknown> = {}) => ({
  id: `${codigo}-${precio}`, quantity: cantidad, unit: { name: unidad, value: { amount: precio, currency: "PYG" } },
  classification: { id: codigo, scheme: "catalogoNivel5DNCP", description: `Item ${codigo}` },
  additionalClassifications: [{ id: codigo.slice(0, 8), scheme: "UNSPSC", description: "UNSPSC" }], ...extra,
});

test("ítems: se suman solo los de mismo código, unidad y precio", () => {
  const rows = itemsDeAdjudicacion("o/1", [
    item("42131606-001", 1000, 2), item("42131606-001", 1000, 3), // mismo ítem en dos lotes
    item("42131606-001", 1500, 1), // mismo código, otro precio
    item("42131606-001", 1000, 1, "Caja"), // otra unidad
    { quantity: 1, unit: { value: { amount: 10 } }, classification: { id: "X", scheme: "UNSPSC" } }, // sin catálogo DNCP
    item("50000000-001", 0, 1), // sin precio
    item("50000000-002", 100, 0), // sin cantidad
  ]);
  assert.equal(rows.length, 3);
  const a = rows.find((r) => r.precio_unitario === 1000 && r.unidad === "Unidad")!;
  assert.deepEqual([a.cantidad, a.monto, a.n_items, a.unspsc], [5, 5000, 2, "42131606"]);
  assert.ok(rows.some((r) => r.precio_unitario === 1500 && r.cantidad === 1));
  assert.ok(rows.some((r) => r.unidad === "Caja"));
});

test("ítems: el mapper los toma de cada adjudicación", () => {
  const b = mapRelease({
    ocid: "ocds-1", tender: { title: "t" },
    awards: [{ id: "a1", suppliers: [], items: [item("56101502-9996", 12_000_000, 1)] }],
  });
  assert.equal(b.items.length, 1);
  assert.equal(b.items[0].id_adjudicacion, "ocds-1/a1");
});

// --- B8 ------------------------------------------------------------------------------

const itemB8 = (p: Partial<ItemB8>): ItemB8 => ({
  codigo: "43211507-001", descripcion: "Notebook", unidad: "Unidad", cantidad: 10, precio_unitario: 30_000_000, mediana: 6_000_000,
  n_referencia: 50, n_instituciones: 12, proveedor: "80000001-1", razon_social: "Proveedor SA", ...p,
});
const filaB8 = (items: ItemB8[]): FilaB8 => ({
  elementId: "4:x:1", ocid: "ocds-b8", titulo: "Compra", institucion: "Ministerio", modalidad: null, estado: null, monto_estimado: null, fecha_publicacion: "2025-03-01", url: null, fuente: "DNCP", items,
});

test("B8: umbral = el mayor entre factor × mediana y la valla de atípicos", () => {
  assert.equal(umbralReferencia({ mediana: 100, p25: 90, p75: 110 }), 200); // 2 × 100 > 110 + 3 × 20
  assert.equal(umbralReferencia({ mediana: 100, p25: 80, p75: 150 }), 360); // 150 + 3 × 70 > 200
});

test("B8: niveles por exceso y veces la mediana; errores de carga aparte", () => {
  const alta = alertaB8(filaB8([itemB8({})]))!;
  assert.equal(alta.nivel, "alta"); // exceso 240 M, 5 veces
  assert.equal(alta.id, "B8:ocds-b8");
  assert.deepEqual(alta.involucra, ["80000001-1"]);
  assert.match(alta.motivos[1], /5 veces la mediana/);

  const media = alertaB8(filaB8([itemB8({ precio_unitario: 15_000_000 })]))!;
  assert.equal(media.nivel, "media", "exceso alto pero solo 2,5 veces la mediana");

  assert.equal(alertaB8(filaB8([itemB8({ cantidad: 1, precio_unitario: 13_000_000 })])), null, "exceso de 7 M: no alcanza");

  const error = alertaB8(filaB8([itemB8({ precio_unitario: 600_000_000, cantidad: 1 })]))!;
  assert.equal(error.nivel, "baja");
  assert.match(error.motivos[0], /error de carga/);
  assert.equal((error.evidencia as { exceso_total: number }).exceso_total, 0, "los errores de carga no suman al exceso");

  const mixto = alertaB8(filaB8([itemB8({}), itemB8({ codigo: "x", precio_unitario: 600_000_000, cantidad: 1, proveedor: "99-9" })]))!;
  assert.equal(mixto.nivel, "alta");
  assert.deepEqual(mixto.involucra, ["80000001-1"], "el proveedor del error de carga no queda involucrado");
  assert.ok(mixto.motivos.some((m) => /Otros 1 ítem/.test(m)));
});

test("B8: agrupa los ítems por licitación", () => {
  const base = { elementId: "e", titulo: null, institucion: null, modalidad: null, estado: null, monto_estimado: null, fecha_publicacion: null, url: null, fuente: null };
  const g = agruparPorLicitacion([
    { ...base, ocid: "a", item: itemB8({}) }, { ...base, ocid: "b", item: itemB8({}) }, { ...base, ocid: "a", item: itemB8({ codigo: "y" }) },
  ]);
  assert.deepEqual(g.map((f) => [f.ocid, f.items.length]), [["a", 2], ["b", 1]]);
});

test("B4 y B8 suman los dos: usan datos distintos (el estimado y otras compras)", () => {
  const al = (id: string, detector: string): AlertaPuntuable => ({ id, detector, nivel: "alta", titulo: id, n_licitaciones: 1 });
  const p = puntuarLicitacion([al("B4:o", "B4"), al("B8:o", "B8")]);
  assert.equal(p.puntaje, 27);
  assert.ok(p.desglose.every((x) => x.estado === "suma"));
});

// --- C4 ------------------------------------------------------------------------------

const g = (ocid: string, fecha: string, rubros: Record<string, number>): GanadaC4 => ({ ocid, fecha, rubros });

/** 30 proveedores de medicamentos (51) y 30 constructoras (72 + 30); una sola farmacéutica hizo obras. */
function afinidadesDePrueba() {
  const portafolios: Set<string>[] = [];
  for (let i = 0; i < 30; i++) portafolios.push(new Set(["51", "42"]));
  for (let i = 0; i < 30; i++) portafolios.push(new Set(["72", "30"]));
  portafolios.push(new Set(["51", "72"])); // la evaluada
  return calcularAfinidades(portafolios);
}

test("C4: afinidad entre rubros, sin contar al proveedor evaluado", () => {
  const a = afinidadesDePrueba();
  assert.equal(afinidad(a, "51", "72", 20), 0, "la única farmacéutica con obras es la evaluada");
  assert.equal(afinidad(a, "72", "30", 20), 29 / 30);
  assert.equal(afinidad(a, "51", "42", 20), 29 / 30);
  assert.equal(afinidad(a, "42", "72", 40), null, "pocos proveedores para medir");
});

test("C4: salto a un rubro sin relación, con historial previo", () => {
  const a = afinidadesDePrueba();
  const historial = Array.from({ length: 10 }, (_, i) => g(`h${i}`, `2024-0${(i % 9) + 1}-10`, { "51": 50_000_000 }));
  const obra = g("obra", "2025-06-01", { "72": 900_000_000, "30": 100_000_000 });
  const despues = g("obra2", "2025-09-01", { "72": 200_000_000 });
  const f = evaluarProveedor([obra, despues, ...historial], a);
  assert.equal(f.length, 1, "la segunda obra ya tiene el rubro en el historial");
  assert.deepEqual([f[0].ocid, f[0].rubro, f[0].nivel, f[0].historial, f[0].rubro_mas_afin], ["obra", "72", "alta", 10, "51"]);
  assert.equal(f[0].parte, 0.9);

  const al = alertaC4({ elementId: "e", ruc: "800-1", razon_social: "Farma SA", fuente: "DNCP", licitaciones: { obra: { titulo: "Ruta", institucion: "MOPC" } } },
    f, [obra, despues, ...historial]);
  assert.equal(al.id, "C4:800-1");
  assert.deepEqual(al.licitaciones, ["obra"]);
  assert.match(al.motivos[0], /10 licitaciones, en medicamentos y productos farmacéuticos \(51\)/);
  assert.match(al.motivos[2], /Solo el 0 %/);
  assert.match(al.motivos[3], /1 licitación\(es\) más en ese rubro/);
});

test("C4: sin historial suficiente, rubro relacionado, monto chico o rubro principal débil, no alerta", () => {
  const a = afinidadesDePrueba();
  const hist = (n: number, rubro = "51") => Array.from({ length: n }, (_, i) => g(`h${i}`, `2024-01-${String(i + 1).padStart(2, "0")}`, { [rubro]: 1 }));
  assert.equal(evaluarProveedor([...hist(4), g("x", "2025-01-01", { "72": 900_000_000 })], a).length, 0, "historial corto");
  assert.equal(evaluarProveedor([...hist(10, "72"), g("x", "2025-01-01", { "30": 900_000_000 })], a).length, 0, "rubro relacionado");
  assert.equal(evaluarProveedor([...hist(10), g("x", "2025-01-01", { "72": 10_000_000 })], a).length, 0, "monto chico");
  assert.equal(evaluarProveedor([...hist(10), g("x", "2025-01-01", { "72": 400, "51": 600 })], a).length, 0, "el rubro nuevo no es el principal");
  assert.equal(evaluarProveedor([...hist(5), g("x", "2024-01-05", { "72": 900_000_000 })], a).length, 0, "lo del mismo día no es historial");
  assert.equal(evaluarProveedor([...hist(5), g("x", "2024-01-06", { "72": 900_000_000 })], a).length, 1);
});

test("C4: el generalista baja un nivel", () => {
  const rubros = ["10", "11", "12", "13", "14", "15", "20", "51"];
  const a = calcularAfinidades([
    ...Array.from({ length: 30 }, () => new Set(rubros)), ...Array.from({ length: 30 }, () => new Set(["72"])), new Set([...rubros, "72"]),
  ]);
  const hist = rubros.flatMap((r, i) => [g(`h${i}a`, `2024-01-${String(i + 1).padStart(2, "0")}`, { [r]: 1 }), g(`h${i}b`, `2024-02-${String(i + 1).padStart(2, "0")}`, { [r]: 1 })]);
  const f = evaluarProveedor([...hist, g("x", "2025-01-01", { "72": 900_000_000 })], a, PARAMETROS_C4);
  assert.equal(f[0].nivel, "media");
});

test("C4: agrupa lo ganado por proveedor y licitación", () => {
  const m = agruparGanadas([
    { ruc: "1", ocid: "a", rubro: "51", fecha: "2024-02-01", monto: 10 },
    { ruc: "1", ocid: "a", rubro: "42", fecha: "2024-01-01", monto: 5 },
    { ruc: "2", ocid: "a", rubro: "51", fecha: "2024-03-01", monto: 1 },
  ]);
  assert.deepEqual(m.get("1"), [{ ocid: "a", fecha: "2024-01-01", rubros: { "51": 10, "42": 5 } }]);
  assert.equal(m.get("2")!.length, 1);
});

test("rubros: nombres y listas", () => {
  assert.equal(nombreSegmento("51"), "medicamentos y productos farmacéuticos (51)");
  assert.equal(nombreSegmento("99"), "segmento 99");
  assert.match(listaSegmentos(["10", "11", "12", "13", "14", "15"]), /y 2 rubro\(s\) más$/);
});

// --- Centralidad ---------------------------------------------------------------------

test("centralidad: percentil = parte de los valores menores o iguales", () => {
  const p = percentiles(new Map([["a", 0], ["b", 0], ["c", 5], ["d", 10]]));
  assert.deepEqual([...p.values()], [0.5, 0.5, 0.75, 1]);
  assert.equal(percentiles(new Map()).size, 0);
});

test("A5: la intermediación destacada se menciona sin cambiar el nivel", () => {
  const fila: FilaA5 = {
    elementId: "e", tipo: "telefono", valor: "0981", co_ofertas: 0, ejemplos_co_ofertas: [], fuente: null,
    empresas: ["1", "2", "3", "4"].map((ruc) => ({ ruc, razon_social: `E${ruc}`, tipo_persona: "juridica", licitaciones_ganadas: 1 })),
  };
  const c = (pct: number) => ({ grado: 3, pagerank: 1, intermediacion: 100, pct_pagerank: 0.5, pct_intermediacion: pct });
  const sin = alertaA5(fila);
  const con = alertaA5(fila, undefined, new Map([["1", c(0.995)], ["2", c(0.5)]]));
  assert.equal(con.nivel, sin.nivel);
  assert.ok(con.motivos.some((m) => /E1 está en el 1 %/.test(m)));
  assert.ok(!sin.motivos.some((m) => /intermediación/.test(m)));
  const ev = con.evidencia as { empresas: { centralidad: { pct_intermediacion: number } | null }[] };
  assert.equal(ev.empresas[0].centralidad!.pct_intermediacion, 0.995);
  assert.equal(ev.empresas[2].centralidad, null);
});

// --- Ranking agrupado por caso ----------------------------------------------------------

test("puntaje: el caso principal es el de la señal que más suma", () => {
  const p = puntuarLicitacion([
    { id: "A1:o", detector: "A1", nivel: "alta", titulo: "", n_licitaciones: 1, caso: "A1:1+2" },
    { id: "B7:o", detector: "B7", nivel: "alta", titulo: "", n_licitaciones: 1 },
  ]);
  assert.equal(p.caso_principal, "A1:1+2");
  assert.equal(puntuarLicitacion([{ id: "B7:o", detector: "B7", nivel: "alta", titulo: "", n_licitaciones: 1 }]).caso_principal, "B7:o");
  assert.equal(puntuarLicitacion([{ id: "A5:x", detector: "A5", nivel: "alta", titulo: "", n_licitaciones: 1 }]).caso_principal, null);
});

test("ranking: ?agrupar= y detectores nuevos", () => {
  const qs = (s: string) => filtrosRanking(new URLSearchParams(s));
  assert.equal(qs("").agrupar, false);
  assert.equal(qs("agrupar=1").agrupar, true);
  assert.equal(qs("agrupar=no").agrupar, false);
  assert.throws(() => qs("agrupar=talvez"), ErrorPeticion);
  assert.equal(qs("detector=b8").detector, "B8");
  assert.equal(qs("detector=C4").detector, "C4");
});

test("subgrafo: C4 cita sus licitaciones fuera de rubro", () => {
  assert.deepEqual(ocidsDeEvidencia({ fuera_de_rubro: [{ ocid: "a" }, { ocid: "b" }] }), ["a", "b"]);
});
