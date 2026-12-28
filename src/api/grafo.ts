/**
 * Formato de subgrafo que la API entrega al visor: nodos y aristas planos,
 * independientes de Neo4j. Las funciones de este archivo son puras.
 */

export interface NodoVisor {
  id: string; // elementId de Neo4j
  tipo: string; // etiqueta principal: Empresa, Licitacion…
  etiqueta: string; // texto corto para dibujar
  props: Record<string, unknown>;
}

export interface AristaVisor {
  id: string;
  origen: string;
  destino: string;
  tipo: string;
  props: Record<string, unknown>;
}

export interface Subgrafo {
  nodos: NodoVisor[];
  aristas: AristaVisor[];
}

/** Forma mínima de un nodo y una relación del driver, para no depender de sus clases en los tests. */
export interface NodoNeo4j { elementId: string; labels: string[]; properties: Record<string, unknown> }
export interface RelacionNeo4j {
  elementId: string; type: string; startNodeElementId: string; endNodeElementId: string;
  properties: Record<string, unknown>;
}

/** Orden de preferencia cuando un nodo tiene varias etiquetas. */
const TIPOS = ["Alerta", "Licitacion", "Empresa", "Institucion", "Persona", "Contacto", "Direccion", "Adjudicacion", "EntidadPublica", "Sancion", "ListaInternacional", "DeclaracionJurada", "Cliente", "Cuenta"];

export function tipoDe(labels: string[]): string {
  return TIPOS.find((t) => labels.includes(t)) ?? labels[0] ?? "Nodo";
}

function corto(s: unknown, max = 48): string {
  const t = String(s ?? "").replace(/\s+/g, " ").trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

export function etiquetaDe(tipo: string, p: Record<string, unknown>): string {
  switch (tipo) {
    case "Empresa": return corto(p.razon_social ?? p.ruc);
    case "Licitacion": return corto(p.titulo ?? p.ocid);
    case "Institucion": return corto(p.nombre ?? p.id_dncp);
    case "Persona": return corto(p.nombre_normalizado ?? p.documento);
    case "Contacto": return corto(p.valor);
    case "Direccion": return corto(p.texto_normalizado ?? p.texto_original);
    case "Alerta": return `${p.detector} · ${p.nivel}`;
    case "EntidadPublica": return corto(p.nombre_sfp ?? p.nombre ?? p.codigo);
    case "Sancion": return corto(`${p.tipo_original ?? p.tipo} desde ${p.desde}`);
    case "ListaInternacional": return corto(p.lista);
    case "Cliente": return corto(p.nombre ?? p.id);
    case "Cuenta": return corto(p.id);
    case "DeclaracionJurada": return corto(`${p.tipo ?? "DJ"} ${p.fecha_presentacion ?? ""}`);
    default: return corto(Object.values(p)[0]);
  }
}

/** Neo4j devuelve fechas como objetos: se pasan a texto ISO para el JSON. */
export function propsPlanas(p: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(p)) {
    if (v !== null && typeof v === "object" && !Array.isArray(v)) out[k] = String(v);
    else out[k] = v;
  }
  return out;
}

export function nodoVisor(n: NodoNeo4j): NodoVisor {
  const tipo = tipoDe(n.labels);
  const props = propsPlanas(n.properties);
  // La evidencia de una alerta es JSON en texto: se entrega aparte (/api/alertas/:id), no en cada nodo.
  if (tipo === "Alerta") delete props.evidencia;
  // Los cargos de una declaración también son JSON en texto: la evidencia de la alerta ya los trae.
  if (tipo === "DeclaracionJurada") delete props.cargos_json;
  // El desglose del puntaje se entrega en /api/licitaciones/:ocid/riesgo.
  if (tipo === "Licitacion" || tipo === "Empresa") delete props.riesgo_desglose;
  return { id: n.elementId, tipo, etiqueta: etiquetaDe(tipo, props), props };
}

export function aristaVisor(r: RelacionNeo4j): AristaVisor {
  return {
    id: r.elementId, origen: r.startNodeElementId, destino: r.endNodeElementId, tipo: r.type,
    props: propsPlanas(r.properties),
  };
}

/** Une nodos y aristas sin repetir, y descarta aristas cuyos extremos no están en el subgrafo. */
export function armarSubgrafo(nodos: NodoNeo4j[], relaciones: RelacionNeo4j[]): Subgrafo {
  const ns = new Map<string, NodoVisor>();
  for (const n of nodos) if (n && !ns.has(n.elementId)) ns.set(n.elementId, nodoVisor(n));
  const as = new Map<string, AristaVisor>();
  for (const r of relaciones) {
    if (!r || as.has(r.elementId)) continue;
    if (ns.has(r.startNodeElementId) && ns.has(r.endNodeElementId)) as.set(r.elementId, aristaVisor(r));
  }
  return { nodos: [...ns.values()], aristas: [...as.values()] };
}

/**
 * Licitaciones que cita la evidencia de una alerta, para dibujarlas en su subgrafo.
 * Los detectores sobre una licitación la citan en `licitacion`; los que abarcan varias
 * (A2, B2, B3, B6, C1, C2) las listan en `licitaciones`, A5 da ejemplos de co-ofertas
 * C3, D1, D2 y D5 citan las adjudicaciones que coinciden en `coincidencias` (D4 las lista en `licitaciones`)
 * y C4, las que ganó fuera de su rubro en `fuera_de_rubro`.
 */
export function ocidsDeEvidencia(evidencia: Record<string, unknown>, max = 25): string[] {
  const out = new Set<string>();
  const lic = evidencia.licitacion as { ocid?: string } | undefined;
  if (lic?.ocid) out.add(lic.ocid);
  for (const l of (evidencia.licitaciones as { ocid?: string }[] | undefined) ?? []) if (l?.ocid) out.add(l.ocid);
  for (const o of (evidencia.ejemplos_co_ofertas as string[] | undefined) ?? []) if (typeof o === "string") out.add(o);
  for (const c of (evidencia.coincidencias as { ocid?: string }[] | undefined) ?? []) if (c?.ocid) out.add(c.ocid);
  for (const c of (evidencia.fuera_de_rubro as { ocid?: string }[] | undefined) ?? []) if (c?.ocid) out.add(c.ocid);
  return [...out].slice(0, max);
}
