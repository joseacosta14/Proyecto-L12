import { test } from "node:test";
import assert from "node:assert/strict";
import { alertaB8, PARAMETROS_B8, type FilaB8, type ItemB8 } from "../src/detectores/b8-precio-unitario.js";

// Fase 12: con el histórico 2011–2026, B8 compara cada ítem con compras de años cercanos.

const item = (p: Partial<ItemB8>): ItemB8 => ({
  codigo: "43211507-001", descripcion: "Notebook", unidad: "Unidad", cantidad: 10, precio_unitario: 30_000_000, mediana: 6_000_000,
  n_referencia: 50, n_instituciones: 12, proveedor: "80000001-1", razon_social: "Proveedor SA", ...p,
});
const fila = (items: ItemB8[]): FilaB8 => ({
  elementId: "e", ocid: "ocds-b8", titulo: "Notebooks", institucion: "Inst", modalidad: null, estado: null,
  monto_estimado: null, fecha_publicacion: null, url: null, fuente: null, items,
});

test("B8: la ventana por defecto es de un año a cada lado", () => {
  assert.equal(PARAMETROS_B8.ventanaAnios, 1);
});

test("B8: los motivos dicen de qué años es la referencia", () => {
  const a = alertaB8(fila([item({ anio: 2015 })]))!;
  assert.match(a.motivos[1], /entre 2014 y 2016/);
  const b = alertaB8(fila([item({ anio: 2015 })]), { ...PARAMETROS_B8, ventanaAnios: 0 })!;
  assert.match(b.motivos[1], /instituciones de 2015\)/);
  assert.doesNotMatch(alertaB8(fila([item({})]))!.motivos[1], /entre/, "sin año no se inventa la ventana");
});
