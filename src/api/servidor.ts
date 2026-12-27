/**
 * API REST de solo lectura y servidor del visor.
 *
 *   GET /api/salud
 *   GET /api/estadisticas
 *   GET /api/alertas?detector=A1&nivel=alta&q=texto|ruc&limite=50&desde=0
 *   GET /api/alertas/:id
 *   GET /api/alertas/:id/subgrafo
 *   GET /api/nodos/:elementId
 *   GET /api/nodos/:elementId/vecindario?limite=60
 *   GET /api/buscar?q=texto
 *   GET /api/riesgo?limite=50&desde=0&detector=A1&familias=2&anio=2025&institucion=id
 *   GET /api/riesgo/pesos
 *   GET /api/licitaciones/:ocid/riesgo
 *   GET /api/licitaciones/:ocid/reporte.md
 *   GET /api/licitaciones/:ocid/cronologia
 *   GET /api/dominios
 *   GET /api/dominios/:id/riesgo?limite=50&desde=0&detector=L1&familias=2
 *   GET /api/dominios/:id/unidades/:clave
 *
 * Las rutas de alertas y estadísticas son de la DNCP salvo que se pase
 * ?dominio=aml.
 *
 * Todo lo demás se sirve como archivo estático desde web/.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize, resolve } from "node:path";
import type { Driver } from "neo4j-driver";
import {
  buscar, estadisticas, listarAlertas, obtenerAlerta, obtenerNodo, subgrafoAlerta, vecindario,
  type FiltrosAlertas,
} from "./consultas.js";
import { cronologiaLicitacion, type OpcionesOcds } from "./cronologia.js";
import { archivoReporte, ranking, reporteLicitacion, reporteMarkdown, tablaPesos, type FiltrosRanking } from "../riesgo/reporte.js";
import { ALCANCE_PLENO, FACTOR_NIVEL } from "../riesgo/puntaje.js";
import { detalleUnidad, rankingUnidades } from "../core/calculo.js";
import { configPuntaje } from "../core/dominio.js";
import { DOMINIOS } from "../dominios/index.js";

export class ErrorPeticion extends Error {
  constructor(public estado: number, mensaje: string) { super(mensaje); }
}

/** Detectores de la DNCP (el ranking de /api/riesgo es de licitaciones). */
const DETECTORES = /^[A-D]\d{1,2}$/;
const NIVELES = new Set(["alta", "media", "baja"]);

function entero(v: string | null, def: number, min: number, max: number, nombre: string): number {
  if (v === null || v === "") return def;
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > max) throw new ErrorPeticion(400, `${nombre} debe ser un entero entre ${min} y ${max}`);
  return n;
}

/** "1"/"true"/"si" → true, "0"/"false"/"no" o vacío → false. */
function booleano(v: string | null, nombre: string): boolean {
  if (v === null || v === "") return false;
  const x = v.toLowerCase();
  if (["1", "true", "si", "sí"].includes(x)) return true;
  if (["0", "false", "no"].includes(x)) return false;
  throw new ErrorPeticion(400, `${nombre} debe ser 1 o 0`);
}

/** Dominio de ?dominio= (por omisión la DNCP). */
export function dominioDe(id: string | null) {
  const d = DOMINIOS.find((x) => x.id === (id || "dncp"));
  if (!d) throw new ErrorPeticion(400, `dominio desconocido (disponibles: ${DOMINIOS.map((x) => x.id).join(", ")})`);
  return d;
}

/** Valida los filtros de /api/alertas. Función pura. */
export function filtrosAlertas(qs: URLSearchParams): FiltrosAlertas {
  const dom = dominioDe(qs.get("dominio"));
  const detector = qs.get("detector")?.toUpperCase() || undefined;
  if (detector && !dom.detectores.some((d) => d.id === detector)) {
    throw new ErrorPeticion(400, `detector inválido para ${dom.id} (disponibles: ${dom.detectores.map((d) => d.id).join(", ")})`);
  }
  const nivel = qs.get("nivel")?.toLowerCase() || undefined;
  if (nivel && !NIVELES.has(nivel)) throw new ErrorPeticion(400, "nivel debe ser alta, media o baja");
  const q = qs.get("q")?.trim().slice(0, 100) || undefined;
  return {
    dominio: dom.id, detector, nivel, q,
    limite: entero(qs.get("limite"), 50, 1, 200, "limite"),
    desde: entero(qs.get("desde"), 0, 0, 1_000_000, "desde"),
  };
}

/** Filtros del ranking genérico de un dominio. Función pura. */
export function filtrosUnidades(qs: URLSearchParams, detectores: string[]) {
  const detector = qs.get("detector")?.toUpperCase() || undefined;
  if (detector && !detectores.includes(detector)) throw new ErrorPeticion(400, `detector inválido (disponibles: ${detectores.join(", ")})`);
  const familias = entero(qs.get("familias"), 0, 0, 10, "familias");
  return {
    detector, familias: familias || undefined,
    limite: entero(qs.get("limite"), 50, 1, 200, "limite"),
    desde: entero(qs.get("desde"), 0, 0, 1_000_000, "desde"),
  };
}

/** Clave de una unidad (id de cliente, ocid…): sin espacios ni caracteres raros. */
export function validarClave(s: string): string {
  if (!/^[\w.:-]{1,100}$/.test(s)) throw new ErrorPeticion(400, "clave inválida");
  return s;
}

/** elementId de Neo4j 5: "4:uuid:número". Se valida para no pasar cualquier texto a la base. */
export function validarElementId(s: string): string {
  if (!/^\d+:[0-9a-f-]{36}:\d+$/i.test(s)) throw new ErrorPeticion(400, "id de nodo inválido");
  return s;
}

/** Valida los filtros de /api/riesgo. Función pura. */
export function filtrosRanking(qs: URLSearchParams): FiltrosRanking {
  const detector = qs.get("detector")?.toUpperCase() || undefined;
  if (detector && !DETECTORES.test(detector)) throw new ErrorPeticion(400, "detector inválido (ejemplo: A1)");
  const institucion = qs.get("institucion")?.trim() || undefined;
  if (institucion && !/^[\w.-]{1,40}$/.test(institucion)) throw new ErrorPeticion(400, "institucion inválida");
  const familias = entero(qs.get("familias"), 0, 0, 4, "familias");
  const anio = entero(qs.get("anio"), 0, 0, 2100, "anio");
  return {
    detector, institucion,
    familias: familias || undefined,
    anio: anio || undefined,
    agrupar: booleano(qs.get("agrupar"), "agrupar"),
    limite: entero(qs.get("limite"), 50, 1, 200, "limite"),
    desde: entero(qs.get("desde"), 0, 0, 1_000_000, "desde"),
  };
}

/** ocid del OCDS ("ocds-03ad3f-388443-1"). */
export function validarOcid(s: string): string {
  if (!/^[A-Za-z0-9][\w.-]{0,99}$/.test(s)) throw new ErrorPeticion(400, "ocid inválido");
  return s;
}

/** Lo que algunas rutas necesitan además de la base: dónde están los datos crudos de la DNCP. */
interface Contexto { ocds: OpcionesOcds }

type Ruta = { re: RegExp; fn: (driver: Driver, m: RegExpMatchArray, qs: URLSearchParams, ctx: Contexto) => Promise<unknown> };

const RUTAS: Ruta[] = [
  { re: /^\/api\/salud$/, fn: async (d) => { await d.verifyConnectivity(); return { ok: true }; } },
  { re: /^\/api\/estadisticas$/, fn: (d, _m, qs) => estadisticas(d, dominioDe(qs.get("dominio")).id) },
  { re: /^\/api\/alertas$/, fn: (d, _m, qs) => listarAlertas(d, filtrosAlertas(qs)) },
  { re: /^\/api\/alertas\/([^/]+)\/subgrafo$/, fn: (d, m) => subgrafoAlerta(d, m[1]) },
  { re: /^\/api\/alertas\/([^/]+)$/, fn: (d, m) => obtenerAlerta(d, m[1]) },
  {
    re: /^\/api\/nodos\/([^/]+)\/vecindario$/,
    fn: (d, m, qs) => vecindario(d, validarElementId(m[1]), entero(qs.get("limite"), 60, 1, 300, "limite")),
  },
  { re: /^\/api\/nodos\/([^/]+)$/, fn: (d, m) => obtenerNodo(d, validarElementId(m[1])) },
  { re: /^\/api\/riesgo$/, fn: (d, _m, qs) => ranking(d, filtrosRanking(qs)) },
  { re: /^\/api\/riesgo\/pesos$/, fn: async () => ({ pesos: tablaPesos(), factor_nivel: FACTOR_NIVEL, alcance_pleno: ALCANCE_PLENO }) },
  { re: /^\/api\/licitaciones\/([^/]+)\/riesgo$/, fn: (d, m) => reporteLicitacion(d, validarOcid(m[1])) },
  { re: /^\/api\/licitaciones\/([^/]+)\/cronologia$/, fn: (d, m, _qs, ctx) => cronologiaLicitacion(d, validarOcid(m[1]), ctx.ocds) },
  {
    re: /^\/api\/licitaciones\/([^/]+)\/reporte\.md$/,
    fn: async (d, m) => {
      const r = await reporteLicitacion(d, validarOcid(m[1]));
      return r && new Texto(reporteMarkdown(r), "text/markdown; charset=utf-8", archivoReporte(r.licitacion.ocid));
    },
  },
  {
    re: /^\/api\/dominios$/,
    fn: async () => DOMINIOS.map((x) => ({
      id: x.id, nombre: x.nombre, descripcion: x.descripcion, unidad: x.unidad, involucrado: x.involucrado, familias: x.familias,
      detectores: x.detectores.map((det) => ({ id: det.id, nombre: det.nombre, descripcion: det.descripcion, peso: x.pesos[det.id] })),
      factor_nivel: configPuntaje(x).factorNivel, alcance_pleno: configPuntaje(x).alcancePleno,
    })),
  },
  {
    re: /^\/api\/dominios\/([a-z0-9_]+)\/riesgo$/,
    fn: (d, m, qs) => {
      const dom = dominioDe(m[1]);
      return rankingUnidades(d, dom, filtrosUnidades(qs, dom.detectores.map((x) => x.id)));
    },
  },
  {
    re: /^\/api\/dominios\/([a-z0-9_]+)\/unidades\/([^/]+)$/,
    fn: (d, m) => detalleUnidad(d, dominioDe(m[1]), validarClave(m[2])),
  },
  {
    re: /^\/api\/buscar$/,
    fn: (d, _m, qs) => {
      const q = qs.get("q")?.trim() ?? "";
      if (q.length < 2 || q.length > 100) throw new ErrorPeticion(400, "q debe tener entre 2 y 100 caracteres");
      return buscar(d, q);
    },
  },
];

const TIPOS_MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".json": "application/json",
};

const CABECERAS = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Content-Security-Policy": "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
};

/** Respuesta que no es JSON (el reporte en Markdown). */
class Texto {
  constructor(public cuerpo: string, public tipo: string, public archivo: string) {}
}

function enviarJson(res: ServerResponse, estado: number, cuerpo: unknown) {
  res.writeHead(estado, { ...CABECERAS, "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(JSON.stringify(cuerpo));
}

export interface OpcionesServidor {
  driver: Driver;
  dirWeb: string;
  /** Archivos fuera de web/ que el visor necesita (por ejemplo, Cytoscape desde node_modules). */
  extras?: Record<string, string>;
  /** Registros OCDS: carpeta (por omisión data/raw/dncp) y, en las pruebas, cómo descargarlos. */
  ocds?: Partial<OpcionesOcds>;
}

export function crearServidor({ driver, dirWeb, extras = {}, ocds = {} }: OpcionesServidor): Server {
  const raiz = resolve(dirWeb);
  const ctx: Contexto = { ocds: { dir: ocds.dir ?? "data/raw/dncp", descargar: ocds.descargar } };

  async function estatico(ruta: string, res: ServerResponse) {
    let archivo = extras[ruta];
    if (!archivo) {
      const rel = normalize(ruta === "/" ? "/index.html" : ruta);
      archivo = join(raiz, rel);
      if (!archivo.startsWith(raiz + "/")) throw new ErrorPeticion(404, "no encontrado");
    }
    try {
      const cuerpo = await readFile(archivo);
      res.writeHead(200, { ...CABECERAS, "Content-Type": TIPOS_MIME[extname(archivo)] ?? "application/octet-stream" });
      res.end(cuerpo);
    } catch {
      throw new ErrorPeticion(404, "no encontrado");
    }
  }

  return createServer(async (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    try {
      if (req.method !== "GET" && req.method !== "HEAD") throw new ErrorPeticion(405, "solo lectura: use GET");
      if (!url.pathname.startsWith("/api/")) return await estatico(url.pathname, res);
      const ruta = decodeURIComponent(url.pathname);
      for (const r of RUTAS) {
        const m = ruta.match(r.re);
        if (!m) continue;
        const datos = await r.fn(driver, m, url.searchParams, ctx);
        if (datos === null) throw new ErrorPeticion(404, "no encontrado");
        if (datos instanceof Texto) {
          res.writeHead(200, {
            ...CABECERAS, "Content-Type": datos.tipo, "Cache-Control": "no-store",
            "Content-Disposition": `attachment; filename="${datos.archivo}"`,
          });
          return res.end(datos.cuerpo);
        }
        return enviarJson(res, 200, datos);
      }
      throw new ErrorPeticion(404, "ruta desconocida");
    } catch (e) {
      if (e instanceof ErrorPeticion) return enviarJson(res, e.estado, { error: e.message });
      console.error(`${req.method} ${url.pathname}:`, e);
      return enviarJson(res, 500, { error: "error interno" });
    }
  });
}
