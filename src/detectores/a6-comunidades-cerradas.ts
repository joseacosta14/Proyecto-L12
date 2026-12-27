/**
 * A6 · Comunidades cerradas.
 *
 * Un grupo chico de empresas que se presentan juntas una y otra vez y casi
 * nadie más compite con ellas. El grupo sale de Louvain (GDS) sobre el grafo de
 * co-ofertas (ver coofertas.ts). Un mercado cerrado puede ser legítimo (pocos
 * proveedores de oxígeno medicinal o de explosivos en el país): pesa más cuando
 * el grupo se concentra en una o dos instituciones o cuando sus miembros
 * comparten contactos.
 *
 * Se alerta si el grupo tiene entre `minMiembros` y `maxMiembros` empresas,
 * ofertaron juntas (al menos dos) en `minCompartidas` licitaciones o más,
 * en ellas las ofertas de los miembros son al menos `minCerramiento` del total
 * y al menos `minExclusividad` de las ofertas de los miembros son en esas
 * licitaciones (casi no compiten en otro lado).
 *
 * Niveles:
 * - alta: dos miembros comparten un teléfono, email, dirección o titular poco
 *   común, o el grupo se concentra en una institución (60 % o más de sus
 *   licitaciones compartidas) con 8 licitaciones o más y un cerramiento de 90 % o más.
 * - media: se concentra en una institución, o cerramiento de 90 % o más.
 * - baja: el resto (grupo repartido en varias instituciones: puede ser un
 *   mercado con pocos proveedores).
 */
import type { Session } from "neo4j-driver";
import {
  agruparComunidades, cargarCoofertas, centralidadCoofertas, centralidadEvidencia, INTERMEDIACION_DESTACADA, type Centralidad, CONCENTRACION_MINIMA, comunidadesLouvain, idGrupo, licitacionEvidencia, metricasGrupo, PARAMETROS_COOFERTAS,
  textoVinculos, type DatosCoofertas, type ParametrosCoofertas,
} from "./coofertas.js";
import type { Alerta, Detector, Nivel } from "./tipos.js";
import { pct } from "./umbrales.js";

export interface ParametrosA6 extends ParametrosCoofertas {
  minMiembros: number;
  maxMiembros: number;
  minCompartidas: number;
  minCerramiento: number;
  minExclusividad: number;
}

export const PARAMETROS_A6: ParametrosA6 = {
  ...PARAMETROS_COOFERTAS, minMiembros: 3, maxMiembros: 8, minCompartidas: 5, minCerramiento: 0.8, minExclusividad: 0.7,
};

/** Alerta de un grupo (o null si no es un grupo cerrado). Función pura. */
export function alertaA6(miembros: string[], d: DatosCoofertas, p: ParametrosA6 = PARAMETROS_A6, cent: Map<string, Centralidad> = new Map()): Alerta | null {
  if (miembros.length < p.minMiembros || miembros.length > p.maxMiembros) return null;
  const m = metricasGrupo(miembros, d);
  if (m.compartidas.length < p.minCompartidas || m.cerramiento < p.minCerramiento || m.exclusividad < p.minExclusividad) return null;

  const nombre = (r: string) => d.empresas.get(r)?.razon_social ?? r;
  const nInst = m.instituciones.length;
  const { nombre: inst, parte } = m.institucion_principal;
  const concentrada = parte >= CONCENTRACION_MINIMA;
  let nivel: Nivel;
  const motivos = [
    `${m.miembros.length} empresas ofertaron juntas (al menos dos de ellas) en ${m.compartidas.length} licitaciones; en ellas, ${pct(m.cerramiento)} de las ofertas son del grupo.`,
    `${pct(m.exclusividad)} de las ofertas de estas empresas son en esas licitaciones: casi no compiten en otro lado.`,
    `Los miembros ganaron ${m.ganadas_por_miembros} de las ${m.compartidas.length} licitaciones compartidas.`,
  ];
  if (m.vinculos.length) {
    nivel = "alta";
    motivos.push(`Hay vínculos entre miembros: ${textoVinculos(m.vinculos, nombre)}.`);
  } else if (concentrada && m.compartidas.length >= 8 && m.cerramiento >= 0.9) {
    nivel = "alta";
  } else if (concentrada || m.cerramiento >= 0.9) {
    nivel = "media";
  } else {
    nivel = "baja";
  }
  motivos.push(concentrada
    ? `${pct(parte)} de las licitaciones compartidas son de ${inst}${nInst > 1 ? ` (en total, ${nInst} instituciones)` : ""}.`
    : `Las licitaciones están repartidas en ${nInst} instituciones (la principal, ${inst}, con ${pct(parte)}): puede ser un mercado con pocos proveedores en el país. Comparar con el rubro.`);
  const puentes = m.miembros.filter((r) => (cent.get(r)?.pct_intermediacion ?? 0) >= INTERMEDIACION_DESTACADA);
  if (puentes.length) {
    motivos.push(`${puentes.map(nombre).join(", ")} ${puentes.length > 1 ? "están" : "está"} en el 1 % de empresas con más intermediación ` +
      "del grafo de co-ofertas: conecta(n) al grupo con otros oferentes (no cambia el nivel).");
  }
  if (m.externos.length) motivos.push(`Quien más compite desde afuera: ${nombre(m.externos[0].ruc)} (${m.externos[0].ofertas} oferta(s)).`);
  motivos.push("El grupo sale del algoritmo de comunidades (Louvain) sobre quién oferta con quién: es una agrupación estadística, no prueba un acuerdo.");

  const sujeto = [...m.miembros].sort((a, b) => (m.victorias[b] ?? 0) - (m.victorias[a] ?? 0))[0];
  const e = d.empresas.get(sujeto)!;
  const set = new Set(m.miembros);
  return {
    id: `A6:${idGrupo(m.miembros)}`,
    detector: "A6",
    titulo: `Comunidad cerrada de ${m.miembros.length} empresas: ${m.miembros.slice(0, 2).map(nombre).join(", ")}…`,
    nivel,
    motivos,
    sujeto: { tipo: "Empresa", clave: sujeto, elementId: e.elementId },
    involucra: m.miembros,
    licitaciones: m.compartidas.map((l) => l.ocid),
    evidencia: {
      miembros: m.miembros.map((r) => ({ ruc: r, razon_social: nombre(r), victorias_unicas: m.victorias[r] ?? 0, centralidad: centralidadEvidencia(cent.get(r)) })),
      compartidas: m.compartidas.length, cerramiento: m.cerramiento, exclusividad: m.exclusividad,
      ganadas_por_miembros: m.ganadas_por_miembros, instituciones: m.instituciones, institucion_principal: m.institucion_principal,
      externos: m.externos.map((x) => ({ ...x, razon_social: nombre(x.ruc) })),
      vinculos: m.vinculos,
      licitaciones: m.compartidas.slice(-40).map((l) => licitacionEvidencia(l, set)),
    },
    fuentes: [...new Set(m.miembros.map((r) => d.empresas.get(r)?.fuente).filter((x): x is string => !!x))],
  };
}

export const detectorA6: Detector<ParametrosA6> = {
  id: "A6",
  nombre: "Comunidad cerrada",
  descripcion: "Grupo chico de empresas (Louvain sobre co-ofertas) que compiten casi solo entre ellas.",
  parametros: PARAMETROS_A6,
  async ejecutar(session: Session, p: ParametrosA6) {
    const d = await cargarCoofertas(session, p);
    const grupos = agruparComunidades(await comunidadesLouvain(session, p), d);
    const cent = await centralidadCoofertas(session, p);
    return grupos.map((g) => alertaA6(g, d, p, cent)).filter((a): a is Alerta => a !== null);
  },
};
