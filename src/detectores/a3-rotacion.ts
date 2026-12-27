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
  textoVinculos, type DatosCoofertas, type ParametrosCoofertas,
} from "./coofertas.js";
import type { Alerta, Detector, Nivel } from "./tipos.js";
import { pct } from "./umbrales.js";

export interface ParametrosA3 extends ParametrosCoofertas {
  maxMiembros: number;
  minUnicas: number;
  minGanadas: number;
  minVictoriasCada: number;
  maxParteGanador: number;
}

export const PARAMETROS_A3: ParametrosA3 = {
  ...PARAMETROS_COOFERTAS, maxMiembros: 8, minUnicas: 4, minGanadas: 0.8, minVictoriasCada: 2, maxParteGanador: 0.75,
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

export const detectorA3: Detector<ParametrosA3> = {
  id: "A3",
  nombre: "Rotación de ganadores",
  descripcion: "Las mismas empresas se presentan juntas y se turnan para ganar (Louvain sobre co-ofertas).",
  parametros: PARAMETROS_A3,
  async ejecutar(session: Session, p: ParametrosA3) {
    const d = await cargarCoofertas(session, p);
    const grupos = agruparComunidades(await comunidadesLouvain(session, p), d);
    return grupos.map((g) => alertaA3(g, d, p)).filter((a): a is Alerta => a !== null);
  },
};
