/**
 * A3 · Rotación de ganadores.
 *
 * Las mismas empresas se presentan juntas y se turnan para ganar: cada una gana
 * algunas y casi nunca gana alguien de afuera. Es el patrón clásico de un
 * reparto de licitaciones ("hoy te toca a vos").
 *
 * El grupo sale de Louvain (GDS) sobre el grafo de co-ofertas (ver
 * coofertas.ts). La rotación se mide solo en las licitaciones compartidas con
 * un único ganador: en las de varios lotes, que ganen varias es lo normal.
 *
 * Comunidades grandes (2026-12-28): Louvain puede meter a un grupo chico que se
 * turna dentro de una comunidad de cientos de empresas (en Minga Guazú, Noreste,
 * Bernal y La Compañía quedaron en una de 360). Por eso, en cada comunidad con
 * más de `maxMiembros` empresas se buscan además núcleos: pares que comparten
 * `minUnicas` licitaciones de un solo ganador o más, y los tríos que forman
 * esos pares. Cada núcleo se evalúa con la misma regla, y además tiene que
 * concentrarse en una institución, con cerramiento de `minCerramientoNucleo` o
 * más; un par suelto necesita `minUnicasParNucleo` licitaciones (ver
 * `alertasNucleos`).
 *
 * Se alerta si el grupo tiene entre 2 y `maxMiembros` empresas, comparte
 * `minUnicas` licitaciones de un solo ganador o más, los miembros ganan al menos
 * `minGanadas` de ellas, al menos dos miembros ganan `minVictoriasCada` veces o
 * más, y ninguno se lleva más de `maxParteGanador` de las victorias.
 *
 * Niveles:
 * - alta: dos miembros comparten un contacto poco común, o hay 8 licitaciones o
 *   más, cerramiento de 85 % o más y el grupo se concentra en una institución
 *   (60 % o más de sus licitaciones compartidas).
 * - media: 6 licitaciones o más, o se concentra en una institución.
 * - baja: el resto.
 */
import type { Session } from "neo4j-driver";
import {
  agruparComunidades, cargarCoofertas, CONCENTRACION_MINIMA, comunidadesLouvain, idGrupo, licitacionEvidencia, metricasGrupo, PARAMETROS_COOFERTAS,
  textoVinculos, type DatosCoofertas, type LicitacionCo, type ParametrosCoofertas,
} from "./coofertas.js";
import type { Alerta, Detector, Nivel } from "./tipos.js";
import { pct } from "./umbrales.js";

export interface ParametrosA3 extends ParametrosCoofertas {
  maxMiembros: number;
  minUnicas: number;
  minGanadas: number;
  minVictoriasCada: number;
  maxParteGanador: number;
  /** Cerramiento mínimo de un núcleo de una comunidad grande. */
  minCerramientoNucleo: number;
  /** Licitaciones de un solo ganador que necesita un par suelto (sin trío) dentro de una comunidad grande. */
  minUnicasParNucleo: number;
}

export const PARAMETROS_A3: ParametrosA3 = {
  ...PARAMETROS_COOFERTAS, maxMiembros: 8, minUnicas: 4, minGanadas: 0.8, minVictoriasCada: 2, maxParteGanador: 0.75, minCerramientoNucleo: 0.6, minUnicasParNucleo: 8,
};

/** Alerta de un grupo (o null si no hay rotación). Función pura. */
export function alertaA3(miembros: string[], d: DatosCoofertas, p: ParametrosA3 = PARAMETROS_A3): Alerta | null {
  if (miembros.length < 2 || miembros.length > p.maxMiembros) return null;
  const m = metricasGrupo(miembros, d);
  const n = m.unicas.length;
  if (n < p.minUnicas || m.unicas_ganadas / n < p.minGanadas) return null;
  const ganadores = Object.entries(m.victorias).filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]);
  if (ganadores.filter(([, v]) => v >= p.minVictoriasCada).length < 2) return null;
  const parteMayor = ganadores[0][1] / m.unicas_ganadas;
  if (parteMayor > p.maxParteGanador) return null;

  const nombre = (r: string) => d.empresas.get(r)?.razon_social ?? r;
  const nInst = m.instituciones.length;
  const { nombre: inst, parte } = m.institucion_principal;
  const concentrada = parte >= CONCENTRACION_MINIMA;
  const motivos = [
    `${m.miembros.length} empresas ofertaron juntas en ${n} licitaciones de un solo ganador, y ganó una de ellas en ${m.unicas_ganadas} (${pct(m.unicas_ganadas / n)}).`,
    `Se reparten las victorias: ${ganadores.map(([r, v]) => `${nombre(r)} ${v}`).join(", ")}. El ganador cambió ${m.cambios_de_ganador} vez/veces en orden de fecha.`,
    `En esas licitaciones, ${pct(m.cerramiento)} de las ofertas son del grupo. ${pct(parte)} de las compartidas son de ${inst}${nInst > 1 ? ` (en total, ${nInst} instituciones)` : ""}.`,
  ];
  let nivel: Nivel;
  if (m.vinculos.length) {
    nivel = "alta";
    motivos.push(`Hay vínculos entre miembros: ${textoVinculos(m.vinculos, nombre)}.`);
  } else if (n >= 8 && m.cerramiento >= 0.85 && concentrada) nivel = "alta";
  else if (n >= 6 || concentrada) nivel = "media";
  else nivel = "baja";
  motivos.push("Turnarse también ocurre en mercados chicos con pocos proveedores: lo que lo vuelve sospechoso es que sean siempre los mismos, en la misma institución, y que nadie más gane.");

  const set = new Set(m.miembros);
  const sujeto = ganadores[0][0];
  return {
    id: `A3:${idGrupo(m.miembros)}`,
    detector: "A3",
    titulo: `Rotación de ganadores: ${ganadores.slice(0, 2).map(([r]) => nombre(r)).join(" y ")}${ganadores.length > 2 ? "…" : ""}`,
    nivel,
    motivos,
    sujeto: { tipo: "Empresa", clave: sujeto, elementId: d.empresas.get(sujeto)!.elementId },
    involucra: m.miembros,
    licitaciones: m.unicas.map((l) => l.ocid),
    evidencia: {
      miembros: m.miembros.map((r) => ({ ruc: r, razon_social: nombre(r), victorias_unicas: m.victorias[r] ?? 0 })),
      licitaciones_un_ganador: n, ganadas_por_miembros: m.unicas_ganadas, cambios_de_ganador: m.cambios_de_ganador,
      cerramiento: m.cerramiento, instituciones: m.instituciones, institucion_principal: m.institucion_principal, vinculos: m.vinculos,
      externos: m.externos.map((x) => ({ ...x, razon_social: nombre(x.ruc) })),
      licitaciones: m.unicas.slice(-40).map((l) => licitacionEvidencia(l, set)),
    },
    fuentes: [...new Set(m.miembros.map((r) => d.empresas.get(r)?.fuente).filter((x): x is string => !!x))],
  };
}

/**
 * Núcleos de una comunidad grande: pares con `minUnicas` licitaciones de un solo
 * ganador compartidas o más, y los tríos en que los tres pares cumplen. Función pura.
 */
export function nucleosCandidatos(grupo: string[], licitaciones: LicitacionCo[], p: ParametrosA3 = PARAMETROS_A3): string[][] {
  const m = new Set(grupo);
  const peso = new Map<string, number>();
  for (const l of licitaciones) {
    if (l.ganadores.length !== 1) continue;
    const propios = [...new Set(l.oferentes.filter((r) => m.has(r)))].sort();
    for (let i = 0; i < propios.length; i++) for (let j = i + 1; j < propios.length; j++) {
      const k = `${propios[i]}|${propios[j]}`;
      peso.set(k, (peso.get(k) ?? 0) + 1);
    }
  }
  const vecinos = new Map<string, Set<string>>();
  const pares: string[][] = [];
  for (const [k, w] of peso) {
    if (w < p.minUnicas) continue;
    const [a, b] = k.split("|");
    pares.push([a, b]);
    if (!vecinos.has(a)) vecinos.set(a, new Set());
    vecinos.get(a)!.add(b);
  }
  const trios: string[][] = [];
  for (const [a, b] of pares) for (const c of vecinos.get(b) ?? []) if (vecinos.get(a)?.has(c)) trios.push([a, b, c]);
  return [...trios, ...pares];
}

/**
 * Alertas de los núcleos de una comunidad grande. Fuera de una comunidad chica,
 * turnarse puede ser solo un mercado con pocos proveedores grandes; por eso un
 * núcleo además tiene que concentrarse en una institución y tener un
 * cerramiento de `minCerramientoNucleo` o más. Los núcleos que alertan y
 * comparten dos empresas se juntan: se evalúa el grupo unido (hasta
 * `maxMiembros`) y, si no alerta, quedan los núcleos de más licitaciones que no
 * se pisan.
 */
export function alertasNucleos(grupo: string[], d: DatosCoofertas, p: ParametrosA3 = PARAMETROS_A3, porRuc = indicePorRuc(d.licitaciones)): Alerta[] {
  const propias = (rucs: string[]) => [...new Set(rucs.flatMap((r) => porRuc.get(r) ?? []))];
  const evaluar = (n: string[]) => {
    const a = alertaA3(n, { ...d, licitaciones: propias(n) }, p);
    if (!a) return null;
    const e = a.evidencia as { cerramiento: number; institucion_principal: { parte: number }; licitaciones_un_ganador: number };
    if (e.institucion_principal.parte < CONCENTRACION_MINIMA || e.cerramiento < p.minCerramientoNucleo) return null;
    if (n.length === 2 && e.licitaciones_un_ganador < p.minUnicasParNucleo) return null;
    return a;
  };
  const pasan = nucleosCandidatos(grupo, propias(grupo), p)
    .map((n) => ({ n, a: evaluar(n) }))
    .filter((x): x is { n: string[]; a: Alerta } => x.a !== null);
  // Componentes: núcleos que comparten dos empresas.
  const padre = pasan.map((_, i) => i);
  const raiz = (i: number): number => (padre[i] === i ? i : (padre[i] = raiz(padre[i])));
  for (let i = 0; i < pasan.length; i++) for (let j = i + 1; j < pasan.length; j++) {
    if (pasan[i].n.filter((r) => pasan[j].n.includes(r)).length >= 2) padre[raiz(i)] = raiz(j);
  }
  const componentes = new Map<number, typeof pasan>();
  pasan.forEach((x, i) => { const k = raiz(i); if (!componentes.has(k)) componentes.set(k, []); componentes.get(k)!.push(x); });
  const unicas = (a: Alerta) => (a.evidencia as { licitaciones_un_ganador: number }).licitaciones_un_ganador;
  const out: Alerta[] = [];
  for (const comp of componentes.values()) {
    const union = [...new Set(comp.flatMap((x) => x.n))];
    const unida = union.length > 3 && union.length <= p.maxMiembros ? evaluar(union) : null;
    const elegidas: Alerta[] = [];
    if (unida) elegidas.push(unida);
    else {
      const usados: string[][] = [];
      for (const x of [...comp].sort((a, b) => unicas(b.a) - unicas(a.a) || b.n.length - a.n.length)) {
        if (usados.some((u) => u.filter((r) => x.n.includes(r)).length >= 2)) continue;
        usados.push(x.n);
        elegidas.push(x.a);
      }
    }
    for (const a of elegidas) {
      a.evidencia.nucleo_de_comunidad = grupo.length;
      a.motivos.splice(3, 0, `Louvain los ubica en una comunidad de ${grupo.length} empresas; este núcleo se evaluó aparte.`);
      out.push(a);
    }
  }
  return out;
}

function indicePorRuc(ls: LicitacionCo[]): Map<string, LicitacionCo[]> {
  const out = new Map<string, LicitacionCo[]>();
  for (const l of ls) for (const r of l.oferentes) {
    if (!out.has(r)) out.set(r, []);
    out.get(r)!.push(l);
  }
  return out;
}

export const detectorA3: Detector<ParametrosA3> = {
  id: "A3",
  nombre: "Rotación de ganadores",
  descripcion: "Las mismas empresas se presentan juntas y se turnan para ganar (Louvain sobre co-ofertas, y núcleos de 2 o 3 empresas dentro de las comunidades grandes).",
  parametros: PARAMETROS_A3,
  async ejecutar(session: Session, p: ParametrosA3) {
    const d = await cargarCoofertas(session, p);
    const grupos = agruparComunidades(await comunidadesLouvain(session, p), d);
    const porRuc = indicePorRuc(d.licitaciones);
    const vistos = new Set<string>();
    const out: Alerta[] = [];
    for (const g of grupos) {
      const alertas = g.length > p.maxMiembros ? alertasNucleos(g, d, p, porRuc) : [alertaA3(g, d, p)];
      for (const a of alertas) if (a && !vistos.has(a.id)) { vistos.add(a.id); out.push(a); }
    }
    return out;
  },
};
