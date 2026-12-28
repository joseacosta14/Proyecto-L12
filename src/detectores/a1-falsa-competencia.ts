/**
 * A1 · Falsa competencia.
 *
 * Dos oferentes distintos de la misma licitación comparten teléfono, email,
 * dirección o titular. Puede indicar que una misma persona controla varias
 * ofertas para simular competencia.
 *
 * No se cuentan las agrupaciones (consorcios, coaseguros): comparten contactos
 * con sus miembros de forma legítima.
 */
import type { Session } from "neo4j-driver";
import { normalizeName } from "../etl/normalize.js";
import type { Alerta, Detector, Nivel } from "./tipos.js";

export interface ParametrosA1 {
  /** Un elemento compartido por más empresas que esto se considera genérico (oficina compartida, gestor…). */
  maxGradoEspecifico: number;
  /** Las direcciones se consideran específicas solo si las comparten hasta tantas empresas. */
  maxGradoDireccion: number;
  /** Licitaciones en las que el par vinculado ofertó junto (contando esta) para el nivel alto. */
  minimoCoOfertasAlta: number;
}

export const PARAMETROS_A1: ParametrosA1 = { maxGradoEspecifico: 5, maxGradoDireccion: 3, minimoCoOfertasAlta: 3 };

export interface ElementoCompartido {
  tipo: string; // telefono | email | direccion | persona
  valor: string;
  /** Cuántas empresas (sin contar agrupaciones) usan este mismo elemento en todo el grafo. */
  grado: number;
}

export interface EmpresaA1 {
  ruc: string;
  razon_social: string | null;
  tipo_persona: string | null;
  adjudicada: boolean;
  /** `contactPoint.name` del OCDS: un nombre sin documento, solo una pista. */
  contacto_nombre?: string | null;
}

export interface ParA1 {
  a: EmpresaA1;
  b: EmpresaA1;
  compartidos: ElementoCompartido[];
  /** Licitaciones, en todo el grafo, en las que este par ofertó junto. */
  co_ofertas: number;
}

export interface FilaA1 {
  elementId: string;
  ocid: string;
  titulo: string | null;
  institucion: string | null;
  modalidad: string | null;
  estado: string | null;
  monto_estimado: number | null;
  fecha_publicacion: string | null;
  url: string | null;
  fuente: string | null;
  n_oferentes: number;
  pares: ParA1[];
}

const QUERY = `
MATCH (a:Empresa)-[:OFERTO_EN]->(l:Licitacion)<-[:OFERTO_EN]-(b:Empresa)
WHERE a.ruc < b.ruc
  AND coalesce(a.tipo_persona, '') <> 'consorcio' AND coalesce(b.tipo_persona, '') <> 'consorcio'
MATCH (a)-[:COMPARTE_CONTACTO|UBICADA_EN|ES_TITULAR_DE]-(x)-[:COMPARTE_CONTACTO|UBICADA_EN|ES_TITULAR_DE]-(b)
WITH l, a, b, collect(DISTINCT x) AS xs
CALL (xs) {
  UNWIND xs AS x
  CALL (x) {
    MATCH (x)--(e:Empresa) WHERE coalesce(e.tipo_persona, '') <> 'consorcio'
    RETURN count(DISTINCT e) AS grado
  }
  RETURN collect({
    tipo: CASE WHEN x:Contacto THEN x.tipo WHEN x:Direccion THEN 'direccion' ELSE 'persona' END,
    valor: coalesce(x.valor, x.texto_normalizado, x.nombre_normalizado, x.documento),
    grado: grado
  }) AS compartidos
}
WITH l, a, b, compartidos,
     COUNT { (a)-[:OFERTO_EN]->(:Licitacion)<-[:OFERTO_EN]-(b) } AS co_ofertas,
     EXISTS { (a)-[:ADJUDICADA_EN]->(:Adjudicacion)<-[:TIENE_ADJUDICACION]-(l) } AS gano_a,
     EXISTS { (b)-[:ADJUDICADA_EN]->(:Adjudicacion)<-[:TIENE_ADJUDICACION]-(l) } AS gano_b
WITH l, collect({
  a: {ruc: a.ruc, razon_social: a.razon_social, tipo_persona: a.tipo_persona, adjudicada: gano_a, contacto_nombre: a.contacto_nombre},
  b: {ruc: b.ruc, razon_social: b.razon_social, tipo_persona: b.tipo_persona, adjudicada: gano_b, contacto_nombre: b.contacto_nombre},
  compartidos: compartidos, co_ofertas: co_ofertas
}) AS pares
OPTIONAL MATCH (i:Institucion)-[:CONVOCA]->(l)
RETURN elementId(l) AS elementId, l.ocid AS ocid, l.titulo AS titulo, i.nombre AS institucion,
       l.modalidad AS modalidad, l.estado AS estado, l.monto_estimado AS monto_estimado,
       toString(l.fecha_publicacion) AS fecha_publicacion, l.url AS url, l.fuente AS fuente,
       COUNT { (:Empresa)-[:OFERTO_EN]->(l) } AS n_oferentes, pares
`;

/** Un elemento compartido es "específico" si lo usan pocas empresas: una oficina o un gestor común no cuentan. */
export function esEspecifico(c: ElementoCompartido, p: ParametrosA1): boolean {
  const max = c.tipo === "direccion" ? p.maxGradoDireccion : p.maxGradoEspecifico;
  return c.grado <= max;
}

/**
 * Nombre de contacto que repiten las dos empresas del par, o null. No cuenta si es la
 * razón social de alguna de las dos (pasa en el 20 % de los registros): eso no vincula a nadie.
 */
export function contactoComun(par: ParA1): string | null {
  const na = normalizeName(par.a.contacto_nombre), nb = normalizeName(par.b.contacto_nombre);
  if (!na || na !== nb) return null;
  if (na === normalizeName(par.a.razon_social) || na === normalizeName(par.b.razon_social)) return null;
  return par.a.contacto_nombre!.trim();
}

const ETIQUETA: Record<string, string> = { telefono: "teléfono", email: "email", direccion: "dirección", persona: "titular" };

/** Convierte una fila del grafo en una alerta con su nivel y sus motivos. Función pura. */
export function alertaA1(f: FilaA1, p: ParametrosA1 = PARAMETROS_A1): Alerta {
  const motivos: string[] = [];
  const especificos = f.pares.filter((par) => par.compartidos.some((c) => esEspecifico(c, p)));
  // Ganar no sube el nivel (en casi toda licitación alguien gana); repetir el patrón sí.
  const recurrentes = especificos.filter((par) => par.co_ofertas >= p.minimoCoOfertasAlta);

  let nivel: Nivel;
  if (recurrentes.length) {
    nivel = "alta";
    motivos.push(`Oferentes que comparten un contacto poco común y se presentaron juntos en ${p.minimoCoOfertasAlta} licitaciones o más.`);
  } else if (especificos.length) {
    nivel = "media";
    motivos.push("Oferentes que comparten un contacto poco común.");
  } else {
    nivel = "baja";
    motivos.push("Lo compartido lo usan muchas empresas (oficina o gestor común): coincidencia débil.");
  }

  for (const par of f.pares) {
    const lista = par.compartidos
      .map((c) => `${ETIQUETA[c.tipo] ?? c.tipo} ${c.valor} (lo usan ${c.grado} empresas)`)
      .join("; ");
    const extras: string[] = [];
    const contacto = contactoComun(par);
    // Solo un nombre, sin documento: se muestra como pista y no sube el nivel.
    if (contacto) extras.push(`las dos dan como contacto a ${contacto} (nombre sin documento: pista, no vínculo confirmado)`);
    if (par.co_ofertas >= 2) extras.push(`ofertaron juntas en ${par.co_ofertas} licitaciones`);
    if (par.a.adjudicada && par.b.adjudicada) extras.push("las dos fueron adjudicadas");
    else {
      const ganadora = par.a.adjudicada ? par.a : par.b.adjudicada ? par.b : null;
      if (ganadora) extras.push(`${ganadora.razon_social ?? ganadora.ruc} fue adjudicada`);
    }
    motivos.push(
      `${par.a.razon_social ?? par.a.ruc} y ${par.b.razon_social ?? par.b.ruc} comparten ${lista}` +
        (extras.length ? `; ${extras.join("; ")}` : "") + ".",
    );
  }

  const involucra = [...new Set(f.pares.flatMap((par) => [par.a.ruc, par.b.ruc]))].sort();
  const { elementId, fuente, pares, ...licitacion } = f;
  return {
    id: `A1:${f.ocid}`,
    detector: "A1",
    titulo: `Oferentes vinculados en ${f.titulo ?? f.ocid}`,
    nivel,
    motivos,
    sujeto: { tipo: "Licitacion", clave: f.ocid, elementId },
    involucra,
    evidencia: { licitacion, pares },
    fuentes: fuente ? [fuente] : [],
  };
}

export const detectorA1: Detector<ParametrosA1> = {
  id: "A1",
  nombre: "Falsa competencia",
  descripcion: "Oferentes de una misma licitación que comparten teléfono, email, dirección o titular.",
  parametros: PARAMETROS_A1,
  async ejecutar(session: Session, p: ParametrosA1) {
    const r = await session.run(QUERY);
    return r.records.map((rec) => alertaA1(rec.toObject() as FilaA1, p));
  },
};
