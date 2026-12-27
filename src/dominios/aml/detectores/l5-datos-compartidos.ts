/**
 * L5 · Clientes con datos compartidos.
 *
 * Un mismo teléfono, email o dirección declarado por varios clientes. Una
 * familia puede compartir domicilio; pesa cuando esos clientes además se
 * transfieren plata entre sí o depositan en la misma cuenta: entonces parecen
 * una red que se presenta como clientes independientes.
 *
 * Es el mismo patrón que A5 (nodos puente) en la DNCP, sobre otros nodos.
 *
 * Niveles: alta si se transfieren entre sí 3 veces o más o depositan en una
 * misma cuenta; media si son 5 clientes o más o hay alguna transferencia
 * entre ellos; baja si no.
 */
import type { Session } from "neo4j-driver";
import type { Detector, Nivel, Senal } from "../../../core/senales.js";

export interface ParametrosL5 { minimoClientes: number; transferenciasAlta: number }

export const PARAMETROS_L5: ParametrosL5 = { minimoClientes: 3, transferenciasAlta: 3 };

export interface FilaL5 {
  elementId: string; tipo: string; valor: string;
  clientes: { id: string; nombre: string | null; tipo: string }[];
  transferencias_internas: number; cuentas_comunes: number; fuente: string | null;
}

const QUERY = `
MATCH (k)<-[:TIENE_CONTACTO|RESIDE_EN]-(c:Cliente)
WITH k, collect(DISTINCT c) AS cs WHERE size(cs) >= $minimo
CALL (cs) {
  UNWIND cs AS a
  MATCH (a)-[:TITULAR_DE]->(:Cuenta)-[t:TRANSFIERE]->(:Cuenta)<-[:TITULAR_DE]-(b:Cliente)
  WHERE b IN cs AND b <> a
  RETURN count(DISTINCT t) AS transferencias_internas
}
CALL (cs) {
  UNWIND cs AS a
  MATCH (a)-[:DEPOSITA_EFECTIVO]->(x:Cuenta)
  WITH x, count(DISTINCT a) AS n WHERE n >= 2
  RETURN count(x) AS cuentas_comunes
}
RETURN elementId(k) AS elementId, CASE WHEN k:Contacto THEN k.tipo ELSE 'direccion' END AS tipo,
       coalesce(k.valor, k.texto_normalizado) AS valor,
       [c IN cs | {id: c.id, nombre: c.nombre, tipo: c.tipo}] AS clientes,
       transferencias_internas, cuentas_comunes, k.fuente AS fuente`;

const NOMBRE: Record<string, string> = { telefono: "teléfono", email: "email", direccion: "dirección" };

export function alertaL5(f: FilaL5, p: ParametrosL5 = PARAMETROS_L5): Senal {
  const n = f.clientes.length;
  const et = NOMBRE[f.tipo] ?? f.tipo;
  const motivos = [`${n} clientes declaran ${f.tipo === "direccion" ? "la misma dirección" : `el mismo ${et}`} (${f.valor}).`];
  let nivel: Nivel;
  if (f.transferencias_internas >= p.transferenciasAlta || f.cuentas_comunes > 0) {
    nivel = "alta";
    if (f.transferencias_internas) motivos.push(`Se hicieron ${f.transferencias_internas} transferencias entre ellos.`);
    if (f.cuentas_comunes) motivos.push(`Al menos dos de ellos depositan efectivo en ${f.cuentas_comunes === 1 ? "una misma cuenta" : `${f.cuentas_comunes} cuentas en común`}.`);
  } else if (n >= 5 || f.transferencias_internas > 0) {
    nivel = "media";
    motivos.push(f.transferencias_internas ? `Hubo ${f.transferencias_internas} transferencia${f.transferencias_internas === 1 ? "" : "s"} entre ellos.` : "Son cinco clientes o más.");
  } else {
    nivel = "baja";
    motivos.push("No se mueven plata entre ellos: puede ser una familia o una oficina compartida.");
  }
  const ids = f.clientes.map((c) => c.id).sort();
  const { elementId, fuente, ...resto } = f;
  return {
    id: `L5:${f.tipo}:${f.valor}`, detector: "L5", titulo: `${et.charAt(0).toUpperCase()}${et.slice(1)} compartid${f.tipo === "direccion" ? "a" : "o"} por ${n} clientes`,
    nivel, motivos, sujeto: { tipo: f.tipo === "direccion" ? "Direccion" : "Contacto", clave: f.valor, elementId },
    involucra: ids, afecta: ids, evidencia: resto, fuentes: fuente ? [fuente] : [],
  };
}

export const detectorL5: Detector<ParametrosL5> = {
  id: "L5",
  nombre: "Datos compartidos",
  descripcion: "Teléfono, email o dirección declarados por varios clientes, sobre todo si se mueven plata entre ellos.",
  parametros: PARAMETROS_L5,
  async ejecutar(session: Session, p: ParametrosL5) {
    const r = await session.run(QUERY, { minimo: p.minimoClientes });
    return r.records.map((x) => alertaL5(x.toObject() as FilaL5, p));
  },
};
