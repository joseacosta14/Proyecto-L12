/**
 * D6 · Contacto de la convocante.
 *
 * Un proveedor figura en el OCDS con el mismo teléfono o email que la institución
 * que convoca, casi siempre el de su Unidad Operativa de Contrataciones, y oferta
 * en las licitaciones de esa institución. Puede indicar que alguien de la
 * institución arma o gestiona las ofertas del proveedor, o que el proveedor es,
 * en los hechos, parte de la institución.
 *
 * Salió del caso Iruña: un oferente que competía contra los dos contratistas que
 * se turnaban las obras figuraba con el teléfono de la UOC. A1 y A5 no lo veían,
 * porque solo comparan empresas entre sí.
 *
 * Necesita los contactos de las instituciones (`USA_CONTACTO`), que se cargan con
 * `npm run ingest -- <archivo> --solo contactos_institucion`.
 *
 * Un contacto es "específico" si lo usan pocas empresas. Uno que usan muchas (una
 * consultora o un gestor que registra a varios proveedores, o la UOC que cargó con su
 * propio correo a evaluadores extranjeros) es una coincidencia débil.
 * Que el contacto lo usen varias instituciones no lo debilita: si es de un solo
 * proveedor, ese proveedor figura como contacto de varias convocantes (por ejemplo,
 * un asesor externo de varias UOC) y eso pesa más, no menos. El motivo lo dice.
 *
 * Niveles:
 * - alta: contacto específico y el proveedor ganó al menos una licitación de la institución.
 * - media: contacto específico y solo ofertó.
 * - baja: contacto genérico.
 * - Un nivel menos si la institución dio ese contacto en menos de 3 registros
 *   (`minRegistrosInstitucion`): lo más probable es que la UOC haya cargado por error el
 *   teléfono del proveedor como propio (pasa en Itakyry: el número es del proveedor desde
 *   2019 y la municipalidad lo usó en un solo registro de 2025). En Iruña, en cambio, el
 *   número figura en todos los registros de la municipalidad.
 * En cada licitación cuenta el nivel de la alerta si la ganó, y un nivel menos si solo ofertó.
 */
import type { Session } from "neo4j-driver";
import type { Alerta, Detector, Nivel } from "./tipos.js";
import { ADJUDICACION_CANCELADA, bajarNivel, fmtGs } from "./umbrales.js";

export interface ParametrosD6 {
  /** Un contacto es específico si lo usan hasta tantas empresas (sin agrupaciones). */
  maxEmpresas: number;
  /** Registros en los que la institución dio el contacto para considerarlo suyo. */
  minRegistrosInstitucion: number;
}

export const PARAMETROS_D6: ParametrosD6 = { maxEmpresas: 3, minRegistrosInstitucion: 3 };

export interface ContactoD6 {
  tipo: string; // telefono | email
  valor: string;
  /** Empresas (sin agrupaciones) que usan este contacto en todo el grafo. */
  empresas: number;
  /** Instituciones que usan este contacto. */
  instituciones: number;
  /** Registros OCDS en los que esta institución dio el contacto como propio, y el primero y el último. */
  registros_institucion: number;
  primer_registro?: string | null;
  ultimo_registro?: string | null;
  /** Registros OCDS de la institución en total (licitaciones que convoca). */
  registros_total_institucion?: number;
}

export interface LicitacionD6 {
  ocid: string;
  titulo: string | null;
  fecha_publicacion: string | null;
  gano: boolean;
  monto_adjudicado: number | null;
}

export interface FilaD6 {
  elementId: string;
  ruc: string;
  razon_social: string | null;
  tipo_persona: string | null;
  institucion_id: string;
  institucion: string | null;
  contactos: ContactoD6[];
  licitaciones: LicitacionD6[];
  fuente: string | null;
}

const QUERY = `
MATCH (i:Institucion)-[u:USA_CONTACTO]->(c:Contacto)<-[:COMPARTE_CONTACTO]-(e:Empresa)
WHERE coalesce(e.tipo_persona, '') <> 'consorcio' AND coalesce(e.ruc, '') <> coalesce(i.ruc, '-')
  AND EXISTS { (i)-[:CONVOCA]->(:Licitacion)<-[:OFERTO_EN]-(e) }
WITH i, e, collect(DISTINCT {c: c, u: u}) AS cus
CALL (i, cus) {
  UNWIND cus AS cu
  WITH i, cu.c AS c, coalesce(cu.u.ocids, []) AS ocids
  CALL (ocids) {
    MATCH (l:Licitacion) WHERE l.ocid IN ocids
    RETURN toString(min(l.fecha_publicacion)) AS primero, toString(max(l.fecha_publicacion)) AS ultimo
  }
  RETURN collect({
    tipo: c.tipo, valor: c.valor,
    empresas: COUNT { (c)<-[:COMPARTE_CONTACTO]-(x:Empresa) WHERE coalesce(x.tipo_persona, '') <> 'consorcio' },
    instituciones: COUNT { (c)<-[:USA_CONTACTO]-(:Institucion) },
    registros_institucion: size(ocids), primer_registro: primero, ultimo_registro: ultimo,
    registros_total_institucion: COUNT { (i)-[:CONVOCA]->(:Licitacion) }
  }) AS contactos
}
CALL (i, e) {
  MATCH (i)-[:CONVOCA]->(l:Licitacion)<-[:OFERTO_EN]-(e)
  OPTIONAL MATCH (l)-[:TIENE_ADJUDICACION]->(a:Adjudicacion)<-[r:ADJUDICADA_EN]-(e)
  WHERE NOT coalesce(a.estado, '') IN $canceladas
  WITH l, count(a) > 0 AS gano, sum(r.monto) AS monto
  ORDER BY l.fecha_publicacion
  RETURN collect({ocid: l.ocid, titulo: l.titulo, fecha_publicacion: toString(l.fecha_publicacion),
                  gano: gano, monto_adjudicado: CASE WHEN gano THEN monto END}) AS licitaciones
}
RETURN elementId(e) AS elementId, e.ruc AS ruc, e.razon_social AS razon_social, e.tipo_persona AS tipo_persona,
       i.id_dncp AS institucion_id, i.nombre AS institucion, contactos, licitaciones, e.fuente AS fuente
`;

export function esEspecificoD6(c: ContactoD6, p: ParametrosD6 = PARAMETROS_D6): boolean {
  return c.empresas <= p.maxEmpresas;
}

const ETIQUETA: Record<string, string> = { telefono: "teléfono", email: "email" };

/** Convierte una fila del grafo en una alerta con su nivel y sus motivos. Función pura. */
export function alertaD6(f: FilaD6, p: ParametrosD6 = PARAMETROS_D6): Alerta {
  const especifico = f.contactos.some((c) => esEspecificoD6(c, p));
  const ganadas = f.licitaciones.filter((l) => l.gano);
  const especificos = f.contactos.filter((c) => esEspecificoD6(c, p));
  const propio = especificos.some((c) => c.registros_institucion >= p.minRegistrosInstitucion);
  const base: Nivel = especifico ? (ganadas.length ? "alta" : "media") : "baja";
  const nivel: Nivel = especifico && !propio ? bajarNivel(base) : base;

  const nombre = f.razon_social ?? f.ruc;
  const inst = f.institucion ?? f.institucion_id;
  const anio = (s: string | null | undefined) => s?.slice(0, 4);
  const lista = f.contactos
    .map((c) => `${ETIQUETA[c.tipo] ?? c.tipo} ${c.valor} (la institución lo dio en ${c.registros_institucion}` +
      `${c.registros_total_institucion ? ` de sus ${c.registros_total_institucion}` : ""} registros` +
      `${c.primer_registro ? `, ${anio(c.primer_registro)}–${anio(c.ultimo_registro)}` : ""}; lo usan ` +
      `${c.empresas} ${c.empresas === 1 ? "empresa" : "empresas"} y ${c.instituciones} ${c.instituciones === 1 ? "institución" : "instituciones"})`)
    .join("; ");
  const montoGanado = ganadas.reduce((s, l) => s + (l.monto_adjudicado ?? 0), 0);
  const motivos = [
    `${nombre} figura en el OCDS con el mismo contacto que ${inst}, la institución que convoca: ${lista}.`,
    `Ofertó en ${f.licitaciones.length} ${f.licitaciones.length === 1 ? "licitación" : "licitaciones"} de la institución` +
      (ganadas.length ? ` y ganó ${ganadas.length}${montoGanado ? ` (${fmtGs(montoGanado)})` : ""}.` : ", sin ganar ninguna."),
  ];
  const otras = Math.max(...especificos.map((c) => c.instituciones), 0);
  if (otras > 1) motivos.push(`El mismo contacto figura en ${otras} instituciones: puede ser alguien que atiende las compras de varias.`);
  if (especifico && !propio) {
    motivos.push(`La institución dio ese contacto en menos de ${p.minRegistrosInstitucion} registros: puede ser el del proveedor, cargado por error como propio. Se baja un nivel.`);
  }
  if (!especifico) motivos.push("El contacto lo usan varias empresas (gestor, consultora, o la institución que registró a varios proveedores con sus datos): coincidencia débil.");
  motivos.push("Puede ser que la institución cargó sus propios datos al registrar al proveedor, o que un funcionario le prestó el teléfono: hay que preguntar de quién es.");

  const nivelLicitacion: Record<string, Nivel> = {};
  for (const l of f.licitaciones) nivelLicitacion[l.ocid] = l.gano ? nivel : bajarNivel(nivel);

  const { elementId, fuente, ...resto } = f;
  return {
    id: `D6:${f.ruc}@${f.institucion_id}`,
    detector: "D6",
    titulo: `${nombre} usa el contacto de ${inst}`,
    nivel,
    motivos,
    sujeto: { tipo: "Empresa", clave: f.ruc, elementId },
    involucra: [f.ruc],
    licitaciones: f.licitaciones.map((l) => l.ocid),
    nivel_licitacion: nivelLicitacion,
    evidencia: { ...resto, licitaciones: f.licitaciones.slice(-25), n_licitaciones: f.licitaciones.length, n_ganadas: ganadas.length },
    fuentes: fuente ? [fuente] : [],
  };
}

export const detectorD6: Detector<ParametrosD6> = {
  id: "D6",
  nombre: "Contacto de la convocante",
  descripcion: "Proveedor que figura con el teléfono o el email de la institución en cuyas licitaciones oferta.",
  parametros: PARAMETROS_D6,
  async ejecutar(session: Session, p: ParametrosD6) {
    const r = await session.run(QUERY, { canceladas: ADJUDICACION_CANCELADA });
    return r.records.map((rec) => alertaD6(rec.toObject() as FilaD6, p));
  },
};
