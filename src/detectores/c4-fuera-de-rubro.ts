/**
 * C4 · Fuera de rubro.
 *
 * Un proveedor con historial en ciertos rubros gana una adjudicación grande en
 * un rubro en el que nunca había ganado y que casi ningún proveedor de sus
 * rubros toca. Puede ser una empresa usada de intermediaria o de pantalla para
 * un contrato, o un proveedor que acredita experiencia que no tiene.
 *
 * Rubro = segmento UNSPSC de los ítems adjudicados (ver rubros.ts). Que dos
 * rubros "tengan relación" no se decide a mano sino con los datos: la
 * afinidad de un rubro t con un rubro s es la parte de los proveedores que
 * ganaron en s que también ganaron en t (sin contar al proveedor evaluado).
 * Una constructora (72) que vende materiales (30) es común; una farmacéutica
 * (51) que gana una obra vial (72), no.
 *
 * Para cada licitación que gana un proveedor se mira:
 *   - el historial: las licitaciones que ganó antes (por fecha de adjudicación);
 *   - el rubro principal de lo que ganó (al menos `partePrincipal` del monto);
 *   - si nunca ganó en ese rubro y su afinidad con todos los rubros de su
 *     historial está bajo `afinidadMaxima`.
 * Cada proveedor da una sola alerta, con todas sus licitaciones fuera de rubro.
 *
 * Límites: el historial son los procesos cargados (los que tuvieron movimiento
 * desde 2024, algunos adjudicados antes): lo que vendió fuera de ellos no se ve; un
 * proveedor que amplía su giro de forma legítima también salta. Los
 * proveedores con muchos rubros (comerciales generales) bajan de nivel.
 */
import type { Session } from "neo4j-driver";
import { listaSegmentos, nombreSegmento } from "./rubros.js";
import { nivelPorLicitacion, type Alerta, type Detector, type Nivel } from "./tipos.js";
import { ADJUDICACION_CANCELADA, bajarNivel, fmtGs, pct } from "./umbrales.js";

export interface ParametrosC4 {
  /** Licitaciones ganadas antes para que haya historial. */
  minimoHistorial: number;
  /** Con al menos esto, y el resto de las condiciones, el nivel puede ser alto. */
  historialAlta: number;
  /** Parte del monto ganado en la licitación que tiene que caer en un rubro para que sea el principal. */
  partePrincipal: number;
  /** Afinidad máxima con los rubros del historial para considerar el rubro "sin relación", y para el nivel alto. */
  afinidadMaxima: number;
  afinidadAlta: number;
  /** Proveedores mínimos en un rubro del historial para que su afinidad cuente. */
  minimoProveedoresRubro: number;
  /** Monto ganado en el rubro nuevo para alertar, y para los niveles medio y alto. */
  montoMinimo: number;
  montoMedia: number;
  montoAlta: number;
  /** Con tantos rubros en el historial el proveedor es generalista: baja un nivel. */
  rubrosGeneralista: number;
}

export const PARAMETROS_C4: ParametrosC4 = {
  minimoHistorial: 5,
  historialAlta: 10,
  partePrincipal: 0.5,
  afinidadMaxima: 0.03,
  afinidadAlta: 0.02,
  minimoProveedoresRubro: 20,
  montoMinimo: 50_000_000,
  montoMedia: 100_000_000,
  montoAlta: 500_000_000,
  rubrosGeneralista: 8,
};

/** Monto que ganó un proveedor en una licitación, por rubro. */
export interface GanadaC4 {
  ocid: string;
  /** Primera fecha de adjudicación al proveedor en la licitación (ISO). */
  fecha: string;
  rubros: Record<string, number>;
}

/** Proveedores que ganaron en cada rubro y en cada par de rubros. */
export interface Afinidades {
  proveedores: Map<string, number>;
  pares: Map<string, number>;
}

const par = (s: string, t: string) => `${s}|${t}`;

/** Cuenta proveedores por rubro y por par (ordenado) de rubros. Función pura. */
export function calcularAfinidades(portafolios: Iterable<Set<string>>): Afinidades {
  const proveedores = new Map<string, number>(), pares = new Map<string, number>();
  for (const rubros of portafolios) {
    const rs = [...rubros].sort();
    for (const s of rs) proveedores.set(s, (proveedores.get(s) ?? 0) + 1);
    for (let i = 0; i < rs.length; i++) for (let j = i + 1; j < rs.length; j++) pares.set(par(rs[i], rs[j]), (pares.get(par(rs[i], rs[j])) ?? 0) + 1);
  }
  return { proveedores, pares };
}

/**
 * Parte de los proveedores de `s` que también ganaron en `t`, sin contar al
 * proveedor evaluado (que está en `s` y, al final de los datos, en `t`).
 * Null si `s` tiene pocos proveedores para medir. Función pura.
 */
export function afinidad(a: Afinidades, s: string, t: string, minimoProveedores: number): number | null {
  const ns = (a.proveedores.get(s) ?? 0) - 1;
  if (ns < minimoProveedores) return null;
  const nst = (a.pares.get(s < t ? par(s, t) : par(t, s)) ?? 0) - 1;
  return Math.max(0, nst) / ns;
}

export interface FueraDeRubro {
  ocid: string;
  fecha: string;
  rubro: string;
  monto: number;
  parte: number;
  historial: number;
  /** Rubros del historial, de más a menos licitaciones. */
  rubros_historial: string[];
  /** Mayor afinidad del rubro nuevo con un rubro del historial, y con cuál. */
  afinidad: number;
  rubro_mas_afin: string | null;
  nivel: Nivel;
}

/** Licitaciones que un proveedor ganó fuera de su rubro. `ganadas` en cualquier orden. Función pura. */
export function evaluarProveedor(ganadas: GanadaC4[], a: Afinidades, p: ParametrosC4 = PARAMETROS_C4): FueraDeRubro[] {
  const orden = [...ganadas].sort((x, y) => x.fecha.localeCompare(y.fecha) || x.ocid.localeCompare(y.ocid));
  const out: FueraDeRubro[] = [];
  for (const g of orden) {
    // Historial: lo ganado en fechas anteriores (no el mismo día: puede ser el mismo acto).
    const antes = orden.filter((x) => x.fecha.slice(0, 10) < g.fecha.slice(0, 10));
    if (antes.length < p.minimoHistorial) continue;
    const cuenta = new Map<string, number>();
    for (const x of antes) for (const r of Object.keys(x.rubros)) cuenta.set(r, (cuenta.get(r) ?? 0) + 1);
    const historial = new Set(cuenta.keys());
    const total = Object.values(g.rubros).reduce((s, x) => s + x, 0);
    const [rubro, monto] = Object.entries(g.rubros).sort((x, y) => y[1] - x[1] || x[0].localeCompare(y[0]))[0] ?? [];
    if (!rubro || total <= 0 || monto / total < p.partePrincipal || monto < p.montoMinimo || historial.has(rubro)) continue;

    let max = -1, masAfin: string | null = null;
    for (const s of historial) {
      const af = afinidad(a, s, rubro, p.minimoProveedoresRubro);
      if (af !== null && af > max) { max = af; masAfin = s; }
    }
    if (max < 0 || max >= p.afinidadMaxima) continue; // sin rubros medibles, o rubro relacionado

    let nivel: Nivel = monto >= p.montoAlta && max < p.afinidadAlta && antes.length >= p.historialAlta ? "alta"
      : monto >= p.montoMedia ? "media" : "baja";
    if (historial.size >= p.rubrosGeneralista && nivel !== "baja") nivel = bajarNivel(nivel);
    out.push({
      ocid: g.ocid, fecha: g.fecha, rubro, monto, parte: monto / total, historial: antes.length,
      rubros_historial: [...cuenta].sort((x, y) => y[1] - x[1] || x[0].localeCompare(y[0])).map(([r]) => r), afinidad: max, rubro_mas_afin: masAfin, nivel,
    });
  }
  return out;
}

export interface EmpresaC4 {
  elementId: string;
  ruc: string;
  razon_social: string | null;
  fuente: string | null;
  licitaciones: Record<string, { titulo: string | null; institucion: string | null }>;
}

const ORDEN_NIVEL: Record<Nivel, number> = { alta: 0, media: 1, baja: 2 };

/** Alerta de un proveedor con sus licitaciones fuera de rubro. Función pura. */
export function alertaC4(e: EmpresaC4, fuera: FueraDeRubro[], ganadas: GanadaC4[], p: ParametrosC4 = PARAMETROS_C4): Alerta {
  const casos = [...fuera].sort((x, y) => ORDEN_NIVEL[x.nivel] - ORDEN_NIVEL[y.nivel] || y.monto - x.monto);
  const nivel = casos[0].nivel;
  const c = casos[0];
  const nombre = e.razon_social ?? e.ruc;
  const lic = e.licitaciones[c.ocid];
  const motivos = [
    `${nombre} había ganado ${c.historial} licitaciones, en ${listaSegmentos(c.rubros_historial)}.`,
    `El ${c.fecha.slice(0, 10)} ganó ${fmtGs(c.monto)} en ${nombreSegmento(c.rubro)}${lic?.titulo ? ` («${lic.titulo}»${lic.institucion ? `, ${lic.institucion}` : ""})` : ""}, un rubro en el que nunca había ganado.`,
    c.rubro_mas_afin
      ? `Solo el ${pct(c.afinidad)} de los proveedores de ${nombreSegmento(c.rubro_mas_afin)} ganó también en ${nombreSegmento(c.rubro)}: es una combinación poco común.`
      : "Ninguno de sus rubros tiene suficientes proveedores para medir la relación.",
  ];
  // Lo que ganó después en el rubro nuevo.
  const despues = ganadas.filter((g) => g.fecha > c.fecha && g.rubros[c.rubro]);
  if (despues.length) {
    motivos.push(`Después ganó ${despues.length} licitación(es) más en ese rubro, por ${fmtGs(despues.reduce((s, g) => s + g.rubros[c.rubro], 0))}.`);
  }
  if (casos.length > 1) motivos.push(`En total, ${casos.length} licitaciones fuera de su rubro.`);
  if (c.rubros_historial.length >= p.rubrosGeneralista) motivos.push(`Tiene ${c.rubros_historial.length} rubros: parece un comercial general, el salto es menos llamativo.`);
  motivos.push("El historial solo abarca los procesos cargados (los que tuvieron movimiento desde 2024) y una empresa puede ampliar su giro de forma legítima: revisar la experiencia que acreditó en el llamado.");

  return {
    id: `C4:${e.ruc}`,
    detector: "C4",
    titulo: `Gana fuera de su rubro: ${nombre}`,
    nivel,
    motivos,
    sujeto: { tipo: "Empresa", clave: e.ruc, elementId: e.elementId },
    involucra: [e.ruc],
    licitaciones: casos.map((x) => x.ocid),
    nivel_licitacion: nivelPorLicitacion(casos.map((x) => ({ ocid: x.ocid, nivel: x.nivel }))),
    evidencia: {
      ruc: e.ruc, razon_social: e.razon_social,
      fuera_de_rubro: casos.slice(0, 20).map((x) => ({
        ...x, rubro_nombre: nombreSegmento(x.rubro), titulo: e.licitaciones[x.ocid]?.titulo ?? null, institucion: e.licitaciones[x.ocid]?.institucion ?? null,
      })),
    },
    fuentes: e.fuente ? [e.fuente] : [],
  };
}

const QUERY_GANADAS = `
MATCH (e:Empresa)-[:ADJUDICADA_EN]->(a:Adjudicacion)-[i:INCLUYE_ITEM]->(c:ItemCatalogo)
WHERE coalesce(e.tipo_persona, '') <> 'consorcio' AND i.moneda = 'PYG' AND a.fecha_adjudicacion IS NOT NULL
  AND NOT coalesce(a.estado, '') IN $canceladas
MATCH (l:Licitacion)-[:TIENE_ADJUDICACION]->(a)
WITH e.ruc AS ruc, l.ocid AS ocid, c.segmento AS rubro, min(a.fecha_adjudicacion) AS fecha, sum(i.monto) AS monto
RETURN ruc, ocid, rubro, toString(fecha) AS fecha, monto
`;

const QUERY_EMPRESAS = `
UNWIND $casos AS caso
MATCH (e:Empresa {ruc: caso.ruc})
RETURN elementId(e) AS elementId, e.ruc AS ruc, e.razon_social AS razon_social, e.fuente AS fuente,
       COLLECT { UNWIND caso.ocids AS ocid MATCH (l:Licitacion {ocid: ocid}) OPTIONAL MATCH (i:Institucion)-[:CONVOCA]->(l)
                 RETURN {ocid: ocid, titulo: l.titulo, institucion: i.nombre} } AS lics
`;

/** Agrupa las filas (proveedor, licitación, rubro) en lo ganado por cada proveedor. Función pura. */
export function agruparGanadas(filas: { ruc: string; ocid: string; rubro: string; fecha: string; monto: number }[]): Map<string, GanadaC4[]> {
  const m = new Map<string, Map<string, GanadaC4>>();
  for (const f of filas) {
    let porOcid = m.get(f.ruc);
    if (!porOcid) m.set(f.ruc, (porOcid = new Map()));
    let g = porOcid.get(f.ocid);
    if (!g) porOcid.set(f.ocid, (g = { ocid: f.ocid, fecha: f.fecha, rubros: {} }));
    if (f.fecha < g.fecha) g.fecha = f.fecha;
    g.rubros[f.rubro] = (g.rubros[f.rubro] ?? 0) + f.monto;
  }
  return new Map([...m].map(([ruc, x]) => [ruc, [...x.values()]]));
}

export const detectorC4: Detector<ParametrosC4> = {
  id: "C4",
  nombre: "Fuera de rubro",
  descripcion: "Proveedor con historial que gana una adjudicación grande en un rubro sin relación con lo que vendía.",
  parametros: PARAMETROS_C4,
  async ejecutar(session: Session, p: ParametrosC4) {
    const filas = (await session.run(QUERY_GANADAS, { canceladas: ADJUDICACION_CANCELADA })).records
      .map((r) => r.toObject() as { ruc: string; ocid: string; rubro: string; fecha: string; monto: number });
    const porProveedor = agruparGanadas(filas);
    const afinidades = calcularAfinidades([...porProveedor.values()].map((gs) => new Set(gs.flatMap((g) => Object.keys(g.rubros)))));
    const resultados = new Map<string, FueraDeRubro[]>();
    for (const [ruc, gs] of porProveedor) {
      const f = evaluarProveedor(gs, afinidades, p);
      if (f.length) resultados.set(ruc, f);
    }
    if (!resultados.size) return [];
    const r = await session.run(QUERY_EMPRESAS, { casos: [...resultados].map(([ruc, f]) => ({ ruc, ocids: f.map((x) => x.ocid) })) });
    return r.records.map((rec) => {
      const o = rec.toObject() as Omit<EmpresaC4, "licitaciones"> & { lics: { ocid: string; titulo: string | null; institucion: string | null }[] };
      const { lics, ...e } = o;
      const licitaciones = Object.fromEntries(lics.map((l) => [l.ocid, { titulo: l.titulo, institucion: l.institucion }]));
      return alertaC4({ ...e, licitaciones }, resultados.get(e.ruc)!, porProveedor.get(e.ruc)!, p);
    });
  },
};
