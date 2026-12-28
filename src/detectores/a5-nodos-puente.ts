/**
 * A5 · Nodos puente.
 *
 * Un mismo teléfono, email, dirección o persona aparece en varias empresas.
 * Por sí solo puede ser legítimo (un gestor, un estudio contable, un edificio
 * de oficinas); pesa cuando esas empresas además se presentan juntas a las
 * mismas licitaciones, porque entonces aparentan competir entre sí.
 *
 * No se cuentan las agrupaciones (consorcios, coaseguros).
 *
 * La evidencia trae la centralidad de cada empresa en el grafo de co-ofertas
 * (PageRank e intermediación, GDS). Una empresa con mucha intermediación une
 * grupos de oferentes que de otro modo no se cruzan; se menciona en los
 * motivos pero no cambia el nivel.
 */
import type { Session } from "neo4j-driver";
import { centralidadCoofertas, centralidadEvidencia, INTERMEDIACION_DESTACADA, type Centralidad } from "./coofertas.js";
import type { Alerta, Detector, Nivel } from "./tipos.js";

export interface ParametrosA5 {
  /** Empresas vinculadas a un mismo nodo a partir de las cuales se alerta (">3" en la especificación). */
  minimoEmpresas: number;
  /** Licitaciones en común (al menos dos de las empresas ofertando juntas) para el nivel alto. */
  minimoCoOfertasAlta: number;
}

export const PARAMETROS_A5: ParametrosA5 = { minimoEmpresas: 4, minimoCoOfertasAlta: 2 };

export interface EmpresaA5 {
  ruc: string;
  razon_social: string | null;
  tipo_persona: string | null;
  licitaciones_ganadas: number;
  centralidad?: ReturnType<typeof centralidadEvidencia>;
}

export interface FilaA5 {
  elementId: string;
  tipo: string; // telefono | email | direccion | persona
  valor: string;
  empresas: EmpresaA5[];
  /** Licitaciones en las que al menos dos de estas empresas ofertaron juntas. */
  co_ofertas: number;
  ejemplos_co_ofertas: string[];
  fuente: string | null;
}

const QUERY = `
MATCH (x)-[:COMPARTE_CONTACTO|UBICADA_EN|ES_TITULAR_DE]-(e:Empresa)
WHERE coalesce(e.tipo_persona, '') <> 'consorcio'
WITH x, collect(DISTINCT e) AS emp
WHERE size(emp) >= $minimo
CALL (emp) {
  UNWIND emp AS a
  MATCH (a)-[:OFERTO_EN]->(l:Licitacion)<-[:OFERTO_EN]-(b:Empresa)
  WHERE b IN emp AND a.ruc < b.ruc
  WITH DISTINCT l
  RETURN count(l) AS co_ofertas, collect(l.ocid)[0..10] AS ejemplos_co_ofertas
}
CALL (emp) {
  UNWIND emp AS e
  RETURN collect({
    ruc: e.ruc, razon_social: e.razon_social, tipo_persona: e.tipo_persona,
    licitaciones_ganadas: COUNT { (e)-[:ADJUDICADA_EN]->(:Adjudicacion)<-[:TIENE_ADJUDICACION]-(:Licitacion) }
  }) AS empresas
}
RETURN elementId(x) AS elementId,
       CASE WHEN x:Contacto THEN x.tipo WHEN x:Direccion THEN 'direccion' ELSE 'persona' END AS tipo,
       coalesce(x.valor, x.texto_normalizado, x.nombre_normalizado, x.documento) AS valor,
       empresas, co_ofertas, ejemplos_co_ofertas, x.fuente AS fuente
`;

/** Etiqueta con artículo y concordancia de género: "el teléfono", "la dirección". */
const ETIQUETA: Record<string, { nombre: string; el: string; o: string }> = {
  telefono: { nombre: "teléfono", el: "El", o: "o" },
  email: { nombre: "email", el: "El", o: "o" },
  direccion: { nombre: "dirección", el: "La", o: "a" },
  persona: { nombre: "persona", el: "La", o: "a" },
};

/** Convierte una fila del grafo en una alerta con su nivel y sus motivos. Función pura. */
export function alertaA5(f: FilaA5, p: ParametrosA5 = PARAMETROS_A5, cent: Map<string, Centralidad> = new Map()): Alerta {
  const et = ETIQUETA[f.tipo] ?? { nombre: f.tipo, el: "El", o: "o" };
  const ganadoras = f.empresas.filter((e) => e.licitaciones_ganadas > 0).length;
  const motivos = [`${et.el} ${et.nombre} ${f.valor} aparece en ${f.empresas.length} empresas distintas.`];

  let nivel: Nivel;
  if (f.co_ofertas >= p.minimoCoOfertasAlta) {
    nivel = "alta";
    motivos.push(`Al menos dos de ellas ofertaron juntas en ${f.co_ofertas} licitaciones: aparentan competir entre sí.`);
  } else if (f.co_ofertas === 1) {
    nivel = "media";
    motivos.push("Al menos dos de ellas ofertaron juntas en una licitación.");
  } else {
    nivel = "baja";
    motivos.push("No ofertaron juntas en ninguna licitación: puede ser un gestor, contador u oficina compartida.");
  }
  motivos.push(`${ganadoras} de las ${f.empresas.length} empresas ganaron al menos una licitación.`);
  const empresas = f.empresas.map((e) => ({ ...e, centralidad: centralidadEvidencia(cent.get(e.ruc)) }));
  const puentes = empresas.filter((e) => (e.centralidad?.pct_intermediacion ?? 0) >= INTERMEDIACION_DESTACADA);
  if (puentes.length) {
    motivos.push(`${puentes.map((e) => e.razon_social ?? e.ruc).slice(0, 3).join(", ")} ${puentes.length > 1 ? "están" : "está"} en el 1 % de empresas ` +
      "con más intermediación del grafo de co-ofertas: une grupos de oferentes que de otro modo no se cruzan (no cambia el nivel).");
  }

  const { elementId, fuente, ...resto } = f;
  return {
    id: `A5:${f.tipo}:${f.valor}`,
    detector: "A5",
    titulo: `${et.nombre.charAt(0).toUpperCase()}${et.nombre.slice(1)} compartid${et.o} por ${f.empresas.length} empresas`,
    nivel,
    motivos,
    sujeto: { tipo: f.tipo === "direccion" ? "Direccion" : f.tipo === "persona" ? "Persona" : "Contacto", clave: f.valor, elementId },
    involucra: f.empresas.map((e) => e.ruc).sort(),
    licitaciones: [],
    evidencia: { ...resto, empresas },
    fuentes: fuente ? [fuente] : [],
  };
}

export const detectorA5: Detector<ParametrosA5> = {
  id: "A5",
  nombre: "Nodos puente",
  descripcion: "Teléfono, email, dirección o persona vinculados a varias empresas, sobre todo si compiten entre sí.",
  parametros: PARAMETROS_A5,
  async ejecutar(session: Session, p: ParametrosA5) {
    const r = await session.run(QUERY, { minimo: p.minimoEmpresas });
    const cent = await centralidadCoofertas(session);
    return r.records.map((rec) => alertaA5(rec.toObject() as FilaA5, p, cent));
  },
};
