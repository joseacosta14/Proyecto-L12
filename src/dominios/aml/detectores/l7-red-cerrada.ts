/**
 * L7 · Red cerrada de cuentas.
 *
 * Un grupo de cuentas que se transfieren mucho entre sí y poco con el resto:
 * la plata gira adentro del grupo. Las comunidades salen de Louvain (GDS) con
 * el proyector del núcleo (src/core/gds.ts), el mismo que usa la DNCP para las
 * comunidades de co-ofertas (A6), sobre el grafo de transferencias.
 *
 * Cerramiento: de todo lo que mueven las cuentas del grupo (entradas y
 * salidas), qué parte es entre ellas.
 *
 * Niveles: alta con cerramiento de 80 % o más y titulares que comparten
 * teléfono, email o dirección, o la mitad de las cuentas abiertas hace menos de
 * un año; media con 80 % o más; baja con `cerramientoMinimo` o más.
 */
import type { Session } from "neo4j-driver";
import neo4j from "neo4j-driver";
import { createHash } from "node:crypto";
import { agruparComunidades, comunidadesLouvain } from "../../../core/gds.js";
import type { Detector, Nivel, Senal } from "../../../core/senales.js";
import { dias, fmtGs, PARAMETROS_AML, pct, umbralGs, type ParametrosAml } from "../modelo.js";

export interface ParametrosL7 {
  base: ParametrosAml;
  /** Transferencias entre dos cuentas para unirlas en el grafo proyectado. */
  minimoTransferencias: number;
  minimoCuentas: number;
  maximoCuentas: number;
  cerramientoMinimo: number;
  /** Volumen interno mínimo, en umbrales de efectivo. */
  volumenMinimoUmbrales: number;
}

export const PARAMETROS_L7: ParametrosL7 = { base: PARAMETROS_AML, minimoTransferencias: 2, minimoCuentas: 3, maximoCuentas: 15, cerramientoMinimo: 0.6, volumenMinimoUmbrales: 3 };

export interface FilaL7 {
  cuentas: string[];
  titulares: { id: string; nombre: string | null }[];
  interno: number;
  total: number;
  transferencias_internas: number;
  datos_compartidos: { tipo: string; valor: string; clientes: number }[];
  aperturas: (string | null)[];
  ultima_fecha: string | null;
  fuentes: string[];
}

const PARES = `
MATCH (a:Cuenta)-[t:TRANSFIERE]-(b:Cuenta)
WHERE a.id < b.id AND NOT coalesce(a.externa, false) AND NOT coalesce(b.externa, false)
WITH a, b, count(t) AS w WHERE w >= $minimo`;

const QUERY_GRUPOS = `
UNWIND $grupos AS g
CALL (g) {
  MATCH (a:Cuenta)-[t:TRANSFIERE]->(b:Cuenta) WHERE a.id IN g OR b.id IN g
  RETURN sum(CASE WHEN a.id IN g AND b.id IN g THEN t.monto_gs ELSE 0 END) AS interno,
         sum(CASE WHEN a.id IN g AND b.id IN g THEN 2 * t.monto_gs ELSE t.monto_gs END) AS total,
         sum(CASE WHEN a.id IN g AND b.id IN g THEN 1 ELSE 0 END) AS transferencias_internas,
         toString(max(t.fecha)) AS ultima_fecha
}
CALL (g) {
  MATCH (c:Cliente)-[:TITULAR_DE]->(x:Cuenta) WHERE x.id IN g
  RETURN collect(DISTINCT c) AS cs
}
CALL (g) {
  MATCH (y:Cuenta) WHERE y.id IN g
  RETURN collect(toString(y.apertura)) AS aperturas
}
CALL (cs) {
  UNWIND cs AS c
  MATCH (c)-[:TIENE_CONTACTO|RESIDE_EN]->(k)
  WITH k, count(DISTINCT c) AS n WHERE n >= 2
  RETURN collect({tipo: CASE WHEN k:Contacto THEN k.tipo ELSE 'direccion' END, valor: coalesce(k.valor, k.texto_normalizado), clientes: n}) AS datos_compartidos
}
RETURN g AS cuentas, [c IN cs | {id: c.id, nombre: c.nombre}] AS titulares, interno, total, transferencias_internas,
       datos_compartidos, aperturas, ultima_fecha,
       apoc.coll.toSet([c IN cs | c.fuente]) AS fuentes`;

const NOMBRE: Record<string, string> = { telefono: "teléfono", email: "email", direccion: "dirección" };

export function alertaL7(f: FilaL7, p: ParametrosL7 = PARAMETROS_L7): Senal | null {
  const u = umbralGs(p.base);
  // interno se cuenta una vez y total cuenta cada transferencia interna en sus dos extremos.
  const cerramiento = f.total ? (2 * f.interno) / f.total : 0;
  if (f.cuentas.length < p.minimoCuentas || f.cuentas.length > p.maximoCuentas) return null;
  if (cerramiento < p.cerramientoMinimo || f.interno < p.volumenMinimoUmbrales * u) return null;
  const ref = f.ultima_fecha ?? new Date().toISOString();
  const nuevas = f.aperturas.filter((a) => a && dias(a, ref) <= 365).length;
  const motivos = [
    `${f.cuentas.length} cuentas de ${f.titulares.length} titulares se transfirieron ${fmtGs(f.interno)} entre sí en ${f.transferencias_internas} transferencias: el ${pct(cerramiento)} de lo que mueven.`,
  ];
  if (f.datos_compartidos.length) motivos.push(`Los titulares comparten ${f.datos_compartidos.map((d) => `${NOMBRE[d.tipo] ?? d.tipo} (${d.valor})`).slice(0, 3).join(", ")}.`);
  if (nuevas * 2 >= f.cuentas.length) motivos.push(`${nuevas} de las ${f.cuentas.length} cuentas tienen menos de un año.`);
  let nivel: Nivel;
  if (cerramiento >= 0.8 && (f.datos_compartidos.length > 0 || nuevas * 2 >= f.cuentas.length)) nivel = "alta";
  else if (cerramiento >= 0.8) nivel = "media";
  else nivel = "baja";
  const titulares = f.titulares.map((t) => t.id).sort();
  const id = createHash("sha1").update([...f.cuentas].sort().join(",")).digest("hex").slice(0, 12);
  return {
    id: `L7:${id}`, detector: "L7", titulo: `Red cerrada de ${f.cuentas.length} cuentas`,
    nivel, motivos,
    // El sujeto es la primera cuenta; la señal es sobre todo el grupo.
    sujeto: { tipo: "Cuenta", clave: [...f.cuentas].sort()[0], elementId: "" },
    involucra: titulares, afecta: titulares,
    evidencia: { ...f, cerramiento, cuentas_nuevas: nuevas, fuentes: undefined },
    fuentes: f.fuentes,
  };
}

export const detectorL7: Detector<ParametrosL7> = {
  id: "L7",
  nombre: "Red cerrada de cuentas",
  descripcion: "Comunidad de cuentas (Louvain) que mueve la mayor parte de su dinero entre ellas.",
  parametros: PARAMETROS_L7,
  async ejecutar(session: Session, p: ParametrosL7) {
    const com = await comunidadesLouvain(session, { prefijo: "aml_transferencias", clave: "id", pares: PARES, parametros: { minimo: neo4j.int(p.minimoTransferencias) } });
    const grupos = agruparComunidades(com).filter((g) => g.length >= p.minimoCuentas && g.length <= p.maximoCuentas);
    if (!grupos.length) return [];
    const r = await session.run(QUERY_GRUPOS, { grupos });
    const alertas = r.records.map((x) => alertaL7(x.toObject() as FilaL7, p)).filter((a): a is Senal => a !== null);
    // El elementId del sujeto se busca aparte, para no arrastrarlo en la consulta de métricas.
    if (alertas.length) {
      const ids = await session.run("UNWIND $ids AS id MATCH (x:Cuenta {id: id}) RETURN x.id AS id, elementId(x) AS e", { ids: alertas.map((a) => a.sujeto.clave) });
      const e = new Map(ids.records.map((x) => [x.get("id") as string, x.get("e") as string]));
      for (const a of alertas) a.sujeto.elementId = e.get(a.sujeto.clave) ?? "";
    }
    return alertas;
  },
};
