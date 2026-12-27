/**
 * A2 · Oferente único recurrente.
 *
 * Una empresa gana varias licitaciones de la misma institución en las que fue
 * la única oferente. Puede indicar pliegos dirigidos o falta de difusión.
 *
 * Se excluyen las modalidades que por definición tienen un solo proveedor
 * (alquiler de un inmueble, contratación por vía de la excepción): su abuso
 * se mide aparte, con el detector B2.
 */
import type { Session } from "neo4j-driver";
import type { Alerta, Detector, Nivel } from "./tipos.js";

export interface ParametrosA2 {
  /** Licitaciones ganadas sin competencia, en la misma institución, a partir de las cuales se alerta. */
  minimo: number;
  /** Modalidades en las que tener un solo oferente es lo esperado. */
  modalidadesExcluidas: string[];
}

export const PARAMETROS_A2: ParametrosA2 = {
  minimo: 3,
  modalidadesExcluidas: ["Locación de inmuebles", "Contratación por excepción", "Cve con difusión previa"],
};

export interface LicitacionA2 {
  ocid: string;
  titulo: string | null;
  modalidad: string | null;
  fecha_publicacion: string | null;
  monto_estimado: number | null;
  /** Suma de lo adjudicado a la empresa en esta licitación, cuando se conoce. */
  monto_adjudicado: number | null;
}

export interface FilaA2 {
  elementId: string;
  ruc: string;
  razon_social: string | null;
  tipo_persona: string | null;
  institucion_id: string;
  institucion: string | null;
  licitaciones: LicitacionA2[];
  /** Licitaciones de la institución en las que la empresa ofertó (con o sin competencia). */
  ofertas_en_institucion: number;
  /** Licitaciones adjudicadas de la institución, y cuántas de ellas tuvieron un solo oferente. */
  adjudicadas_institucion: number;
  unico_oferente_institucion: number;
  fuente: string | null;
}

/**
 * Oferentes de una licitación: se toma el mayor entre lo que informa la DNCP
 * (numberOfTenderers) y los OFERTO_EN del grafo, para no marcar como "único"
 * un proceso que sí tuvo competencia.
 */
const QUERY = `
MATCH (i:Institucion)-[:CONVOCA]->(l:Licitacion)-[:TIENE_ADJUDICACION]->(:Adjudicacion)<-[:ADJUDICADA_EN]-(e:Empresa)
WHERE NOT coalesce(l.modalidad, '') IN $excluidas
WITH DISTINCT i, l, e
WITH i, l, e, COUNT { (:Empresa)-[:OFERTO_EN]->(l) } AS n_rel
WHERE CASE WHEN coalesce(l.numero_oferentes, 0) > n_rel THEN l.numero_oferentes ELSE n_rel END = 1
CALL (l, e) {
  MATCH (l)-[:TIENE_ADJUDICACION]->(:Adjudicacion)<-[r:ADJUDICADA_EN]-(e)
  RETURN sum(r.monto) AS monto_adjudicado, count(r.monto) AS con_monto
}
WITH i, e, collect(l {
  .ocid, .titulo, .modalidad, .monto_estimado,
  fecha_publicacion: toString(l.fecha_publicacion),
  monto_adjudicado: CASE WHEN con_monto > 0 THEN monto_adjudicado ELSE null END
}) AS licitaciones
WHERE size(licitaciones) >= $minimo
CALL (i) {
  MATCH (i)-[:CONVOCA]->(x:Licitacion)
  WHERE EXISTS { (x)-[:TIENE_ADJUDICACION]->() } AND NOT coalesce(x.modalidad, '') IN $excluidas
  WITH x, COUNT { (:Empresa)-[:OFERTO_EN]->(x) } AS n_rel
  RETURN count(x) AS adjudicadas_institucion,
         count(CASE WHEN CASE WHEN coalesce(x.numero_oferentes, 0) > n_rel THEN x.numero_oferentes ELSE n_rel END = 1 THEN 1 END) AS unico_oferente_institucion
}
RETURN elementId(e) AS elementId, e.ruc AS ruc, e.razon_social AS razon_social, e.tipo_persona AS tipo_persona,
       i.id_dncp AS institucion_id, i.nombre AS institucion, licitaciones,
       COUNT { (e)-[:OFERTO_EN]->(:Licitacion)<-[:CONVOCA]-(i) } AS ofertas_en_institucion,
       adjudicadas_institucion, unico_oferente_institucion, e.fuente AS fuente
`;

const fmt = (n: number) => n.toLocaleString("es-PY", { maximumFractionDigits: 0 });

/** Convierte una fila del grafo en una alerta con su nivel y sus motivos. Función pura. */
export function alertaA2(f: FilaA2, p: ParametrosA2 = PARAMETROS_A2): Alerta {
  const n = f.licitaciones.length;
  const anios = [...new Set(f.licitaciones.map((l) => l.fecha_publicacion?.slice(0, 4)).filter(Boolean))].sort();
  const montos = f.licitaciones.map((l) => l.monto_adjudicado).filter((m): m is number => m !== null);
  const total = montos.reduce((s, m) => s + m, 0);
  const tasaInstitucion = f.adjudicadas_institucion ? f.unico_oferente_institucion / f.adjudicadas_institucion : 0;

  const motivos = [
    `${f.razon_social ?? f.ruc} ganó ${n} licitaciones de ${f.institucion ?? f.institucion_id} siendo la única oferente` +
      (anios.length ? ` (${anios.join(", ")})` : "") + ".",
    `Ofertó en ${f.ofertas_en_institucion} licitaciones de esa institución en total.`,
    `En la institución, ${f.unico_oferente_institucion} de ${f.adjudicadas_institucion} licitaciones adjudicadas ` +
      `(${(tasaInstitucion * 100).toFixed(0)} %) tuvieron un solo oferente.`,
  ];
  if (montos.length) motivos.push(`Monto adjudicado conocido: ${fmt(total)} en ${montos.length} de ${n} licitaciones.`);

  let nivel: Nivel = "media";
  if (n >= 2 * p.minimo) {
    nivel = "alta";
    motivos.unshift(`Repetición alta: ${n} veces o más el doble del umbral (${p.minimo}).`);
  }
  // Si casi todo en la institución es de oferente único, el patrón es de la institución más que de la empresa.
  if (tasaInstitucion >= 0.8 && f.adjudicadas_institucion >= 10) {
    nivel = nivel === "alta" ? "media" : "baja";
    motivos.push("Casi todas las licitaciones de la institución tienen un solo oferente: el patrón no es propio de esta empresa.");
  }

  const { elementId, fuente, ...resto } = f;
  return {
    id: `A2:${f.ruc}@${f.institucion_id}`,
    detector: "A2",
    titulo: `Oferente único recurrente: ${f.razon_social ?? f.ruc} en ${f.institucion ?? f.institucion_id}`,
    nivel,
    motivos,
    sujeto: { tipo: "Empresa", clave: f.ruc, elementId },
    involucra: [f.ruc],
    licitaciones: f.licitaciones.map((l) => l.ocid),
    evidencia: { ...resto, monto_adjudicado_total: montos.length ? total : null },
    fuentes: fuente ? [fuente] : [],
  };
}

export const detectorA2: Detector<ParametrosA2> = {
  id: "A2",
  nombre: "Oferente único recurrente",
  descripcion: "Empresa que gana varias licitaciones de una institución sin competencia.",
  parametros: PARAMETROS_A2,
  async ejecutar(session: Session, p: ParametrosA2) {
    const r = await session.run(QUERY, { minimo: p.minimo, excluidas: p.modalidadesExcluidas });
    return r.records.map((rec) => alertaA2(rec.toObject() as FilaA2, p));
  },
};
