import { test, after, before } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import type { Driver } from "neo4j-driver";
import { armarSubgrafo, etiquetaDe, ocidsDeEvidencia, propsPlanas, tipoDe } from "../src/api/grafo.js";
import { escaparLucene } from "../src/api/consultas.js";
import { crearServidor, filtrosAlertas, validarElementId } from "../src/api/servidor.js";

// --- Formato del subgrafo -----------------------------------------------------------

const nodo = (id: string, labels: string[], props: Record<string, unknown> = {}) => ({ elementId: id, labels, properties: props });
const rel = (id: string, a: string, b: string, type = "OFERTO_EN") =>
  ({ elementId: id, type, startNodeElementId: a, endNodeElementId: b, properties: {} });

test("subgrafo: sin nodos repetidos ni aristas sueltas", () => {
  const g = armarSubgrafo(
    [nodo("1", ["Empresa"], { razon_social: "ALFA SA" }), nodo("2", ["Licitacion"], { titulo: "Insumos" }), nodo("1", ["Empresa"])],
    [rel("r1", "1", "2"), rel("r1", "1", "2"), rel("r2", "1", "99")],
  );
  assert.deepEqual(g.nodos.map((n) => [n.id, n.tipo, n.etiqueta]), [["1", "Empresa", "ALFA SA"], ["2", "Licitacion", "Insumos"]]);
  assert.deepEqual(g.aristas.map((a) => a.id), ["r1"]);
});

test("subgrafo: la evidencia de una alerta no viaja en el nodo", () => {
  const g = armarSubgrafo([nodo("a", ["Alerta"], { detector: "A1", nivel: "alta", evidencia: "{...}" })], []);
  assert.equal(g.nodos[0].etiqueta, "A1 · alta");
  assert.equal("evidencia" in g.nodos[0].props, false);
});

test("tipos, etiquetas y fechas", () => {
  assert.equal(tipoDe(["Persona", "Empresa"]), "Empresa");
  assert.equal(etiquetaDe("Licitacion", { titulo: "x".repeat(80) }).length, 48);
  assert.equal(etiquetaDe("Contacto", { valor: "0981111222" }), "0981111222");
  const fecha = { toString: () => "2026-01-01T00:00:00Z" };
  assert.deepEqual(propsPlanas({ f: fecha, l: [1, 2], n: 3 }), { f: "2026-01-01T00:00:00Z", l: [1, 2], n: 3 });
});

test("licitaciones citadas en la evidencia de cada detector", () => {
  assert.deepEqual(ocidsDeEvidencia({ licitacion: { ocid: "o1" } }), ["o1"]);
  assert.deepEqual(ocidsDeEvidencia({ licitaciones: [{ ocid: "o1" }, { ocid: "o2" }, { ocid: "o1" }] }), ["o1", "o2"]);
  assert.deepEqual(ocidsDeEvidencia({ ejemplos_co_ofertas: ["o3", 4] }), ["o3"]);
  assert.equal(ocidsDeEvidencia({ ejemplos_co_ofertas: Array.from({ length: 40 }, (_, i) => `o${i}`) }).length, 25);
});

// --- Validación de parámetros -------------------------------------------------------

test("filtros de alertas: valores por defecto y normalización", () => {
  assert.deepEqual(filtrosAlertas(new URLSearchParams("")), { dominio: "dncp", detector: undefined, nivel: undefined, q: undefined, limite: 50, desde: 0 });
  assert.deepEqual(
    filtrosAlertas(new URLSearchParams("detector=a1&nivel=ALTA&q=%20farma%20&limite=10&desde=20")),
    { dominio: "dncp", detector: "A1", nivel: "alta", q: "farma", limite: 10, desde: 20 },
  );
});

test("filtros de alertas: valores inválidos dan 400", () => {
  for (const qs of ["detector=X", "detector=L1", "dominio=otro", "nivel=urgente", "limite=0", "limite=500", "desde=-1", "limite=abc"]) {
    assert.throws(() => filtrosAlertas(new URLSearchParams(qs)), (e: { estado: number }) => e.estado === 400, qs);
  }
});

test("ids de nodo y búsqueda: no pasa texto arbitrario a la base", () => {
  assert.equal(validarElementId("4:7b3c5a1e-0f2d-4c55-9a1b-3e2f1d0c9b8a:123"), "4:7b3c5a1e-0f2d-4c55-9a1b-3e2f1d0c9b8a:123");
  assert.throws(() => validarElementId("1 OR 1=1"));
  assert.equal(escaparLucene('ALFA (S.A.) "x"*'), 'ALFA \\(S.A.\\) \\"x\\"\\*');
});

// --- Servidor HTTP ------------------------------------------------------------------

let base = "";
let dir = "";
let cerrar: () => Promise<void>;

before(async () => {
  dir = await mkdtemp(join(tmpdir(), "visor-"));
  await writeFile(join(dir, "index.html"), "<!DOCTYPE html><title>ok</title>");
  // Ninguna de estas pruebas llega a la base: un driver que falla si se usa.
  const driver = new Proxy({}, { get: () => { throw new Error("no debería consultar la base"); } }) as Driver;
  const srv = crearServidor({ driver, dirWeb: dir });
  await new Promise<void>((ok) => srv.listen(0, "127.0.0.1", ok));
  base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  cerrar = () => new Promise((ok) => srv.close(() => ok()));
});

after(async () => {
  await cerrar();
  await rm(dir, { recursive: true, force: true });
});

test("servidor: sirve el visor con cabeceras de seguridad", async () => {
  const r = await fetch(`${base}/`);
  assert.equal(r.status, 200);
  assert.match(r.headers.get("content-type")!, /text\/html/);
  assert.match(r.headers.get("content-security-policy")!, /script-src|default-src 'self'/);
  assert.equal(r.headers.get("x-content-type-options"), "nosniff");
});

test("servidor: no sale de la carpeta web", async () => {
  for (const ruta of ["/../package.json", "/%2e%2e/package.json", "/..%2fpackage.json"]) {
    const r = await fetch(`${base}${ruta}`);
    assert.equal(r.status, 404, ruta);
  }
});

test("servidor: solo lectura, rutas desconocidas y parámetros inválidos", async () => {
  assert.equal((await fetch(`${base}/api/alertas`, { method: "POST" })).status, 405);
  assert.equal((await fetch(`${base}/api/no-existe`)).status, 404);
  const r = await fetch(`${base}/api/alertas?nivel=urgente`);
  assert.equal(r.status, 400);
  assert.match((await r.json()).error, /nivel/);
  assert.equal((await fetch(`${base}/api/nodos/no-es-un-id`)).status, 400);
  assert.equal((await fetch(`${base}/api/buscar?q=a`)).status, 400);
});
