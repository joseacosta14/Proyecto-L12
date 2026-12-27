/**
 * C2 · Concentración del gasto.
 *
 * Un proveedor se lleva una parte desproporcionada de lo que adjudica una
 * institución. Puede indicar captura de la institución por un proveedor.
 *
 * El monto de cada empresa solo se conoce cuando la adjudicación tiene un
 * único proveedor (ver docs/DATOS_OCDS.md); el total de la institución
 * incluye todas sus adjudicaciones en guaraníes.
 */
import type { Session } from "neo4j-driver";
import type { Alerta, Detector, Nivel } from "./tipos.js";
import { ADJUDICACION_CANCELADA, fmtGs, pct } from "./umbrales.js";

export interface ParametrosC2 {
  /** Parte del monto de la institución a partir de la cual se alerta, y para el nivel alto. */
  proporcionMedia: number;
  proporcionAlta: number;
  /** Licitaciones adjudicadas mínimas de la institución, y ganadas por el proveedor. */
  minimoInstitucion: number;
  minimoProveedor: number;
}

export const PARAMETROS_C2: ParametrosC2 = { proporcionMedia: 0.4, proporcionAlta: 0.6, minimoInstitucion: 10, minimoProveedor: 3 };

export interface FilaC2 {
  elementId: string;
  ruc: string;
  razon_social: string | null;
  tipo_persona: string | null;
  institucion_id: string;
  institucion: string | null;
  monto_proveedor: number;
  monto_institucion: number;
  licitaciones_proveedor: number;
  licitaciones_institucion: number;
  proveedores_institucion: number;
  /** Las licitaciones de mayor monto del proveedor en la institución (hasta 25). */
  licitaciones: { ocid: string; titulo: string | null; fecha_publicacion: string | null; monto: number }[];
  fuente: string | null;
}

const QUERY = `
MATCH (i:Institucion)-[:CONVOCA]->(l:Licitacion)-[:TIENE_ADJUDICACION]->(a:Adjudicacion)
WHERE a.moneda = 'PYG' AND a.monto_adjudicado > 0 AND NOT coalesce(a.estado, '') IN $canceladas
WITH i, sum(a.monto_adjudicado) AS monto_institucion, count(DISTINCT l) AS licitaciones_institucion
WHERE licitaciones_institucion >= $minimoInst
MATCH (i)-[:CONVOCA]->(l:Licitacion)-[:TIENE_ADJUDICACION]->(a:Adjudicacion)<-[r:ADJUDICADA_EN]-(e:Empresa)
WHERE a.moneda = 'PYG' AND r.monto > 0 AND NOT coalesce(a.estado, '') IN $canceladas
WITH i, monto_institucion, licitaciones_institucion, e, l, sum(r.monto) AS monto
WITH i, monto_institucion, licitaciones_institucion, e, sum(monto) AS monto_proveedor, count(l) AS licitaciones_proveedor,
     collect({ocid: l.ocid, titulo: l.titulo, fecha_publicacion: toString(l.fecha_publicacion), monto: monto}) AS lics
WITH i, monto_institucion, licitaciones_institucion,
     collect({e: e, monto: monto_proveedor, n: licitaciones_proveedor, lics: lics}) AS provs
UNWIND provs AS p
WITH i, monto_institucion, licitaciones_institucion, size(provs) AS proveedores_institucion, p
WHERE p.monto >= monto_institucion * $proporcion AND p.n >= $minimoProv
RETURN elementId(p.e) AS elementId, p.e.ruc AS ruc, p.e.razon_social AS razon_social, p.e.tipo_persona AS tipo_persona,
       i.id_dncp AS institucion_id, i.nombre AS institucion, p.monto AS monto_proveedor, monto_institucion,
       p.n AS licitaciones_proveedor, licitaciones_institucion, proveedores_institucion,
       p.lics AS licitaciones, p.e.fuente AS fuente
`;

/** Convierte una fila del grafo en una alerta con su nivel y sus motivos. Función pura. */
export function alertaC2(f: FilaC2, p: ParametrosC2 = PARAMETROS_C2): Alerta {
  const prop = f.monto_proveedor / f.monto_institucion;
  const nivel: Nivel = prop >= p.proporcionAlta ? "alta" : "media";
  const motivos = [
    `${f.razon_social ?? f.ruc} recibió ${pct(prop)} del monto adjudicado por ${f.institucion ?? f.institucion_id}: ` +
      `${fmtGs(f.monto_proveedor)} de ${fmtGs(f.monto_institucion)}.`,
    `Ganó ${f.licitaciones_proveedor} de las ${f.licitaciones_institucion} licitaciones adjudicadas de la institución, ` +
      `que tuvo ${f.proveedores_institucion} proveedores con monto conocido.`,
  ];
  if (f.tipo_persona === "consorcio") motivos.push("Es una agrupación (consorcio): reúne a varias empresas.");
  motivos.push("Una institución chica o con un solo contrato grande (una obra) puede concentrar de forma legítima.");

  const { elementId, fuente, licitaciones, ...resto } = f;
  const mayores = [...licitaciones].sort((a, b) => b.monto - a.monto).slice(0, 25);
  return {
    id: `C2:${f.ruc}@${f.institucion_id}`,
    detector: "C2",
    titulo: `Concentración: ${f.razon_social ?? f.ruc} tiene ${pct(prop)} de ${f.institucion ?? f.institucion_id}`,
    nivel,
    motivos,
    sujeto: { tipo: "Empresa", clave: f.ruc, elementId },
    involucra: [f.ruc],
    licitaciones: licitaciones.map((l) => l.ocid),
    evidencia: { ...resto, proporcion: prop, licitaciones: mayores },
    fuentes: fuente ? [fuente] : [],
  };
}

export const detectorC2: Detector<ParametrosC2> = {
  id: "C2",
  nombre: "Concentración del gasto",
  descripcion: "Proveedor que recibe una parte desproporcionada del monto adjudicado por una institución.",
  parametros: PARAMETROS_C2,
  async ejecutar(session: Session, p: ParametrosC2) {
    const r = await session.run(QUERY, {
      canceladas: ADJUDICACION_CANCELADA, minimoInst: p.minimoInstitucion, minimoProv: p.minimoProveedor, proporcion: p.proporcionMedia,
    });
    return r.records.map((rec) => alertaC2(rec.toObject() as FilaC2, p));
  },
};
