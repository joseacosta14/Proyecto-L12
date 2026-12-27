/**
 * L4 · Movimiento incompatible con el perfil.
 *
 * Lo que recibe un cliente en un mes (transferencias de terceros y depósitos
 * en efectivo) muy por encima del ingreso o la facturación que declaró al
 * abrir la relación. Es la señal más clásica de la debida diligencia: no dice
 * de dónde viene la plata, dice que no cuadra con quien la recibe.
 *
 * Niveles por el peor mes: alta con 20 veces el ingreso declarado o más, media
 * con 10, baja con 5. Tiene que superar además un umbral de efectivo.
 */
import type { Session } from "neo4j-driver";
import type { Detector, Nivel, Senal } from "../../../core/senales.js";
import { fmtGs, PARAMETROS_AML, umbralGs, type ParametrosAml } from "../modelo.js";

export interface ParametrosL4 { base: ParametrosAml; veces: Record<Nivel, number> }

export const PARAMETROS_L4: ParametrosL4 = { base: PARAMETROS_AML, veces: { alta: 20, media: 10, baja: 5 } };

export interface MesL4 { mes: string; total: number; n: number }
export interface FilaL4 { cliente: string; elementId: string; nombre: string | null; tipo: string; actividad: string | null; ingreso_mensual: number; meses: MesL4[]; fuente: string | null }

const QUERY = `
MATCH (c:Cliente)-[:TITULAR_DE]->(x:Cuenta)<-[r:TRANSFIERE|DEPOSITA_EFECTIVO]-(o)
WHERE c.ingreso_mensual > 0 AND NOT (c)-[:TITULAR_DE]->(o)
WITH c, substring(toString(r.fecha), 0, 7) AS mes, sum(r.monto_gs) AS total, count(r) AS n
WITH c, collect({mes: mes, total: total, n: n}) AS meses
WHERE any(m IN meses WHERE m.total >= c.ingreso_mensual * $vecesMinimo AND m.total >= $umbral)
RETURN c.id AS cliente, elementId(c) AS elementId, c.nombre AS nombre, c.tipo AS tipo, c.actividad AS actividad,
       c.ingreso_mensual AS ingreso_mensual, meses, c.fuente AS fuente`;

export function alertaL4(f: FilaL4, p: ParametrosL4 = PARAMETROS_L4): Senal | null {
  const u = umbralGs(p.base);
  const fuera = f.meses.filter((m) => m.total >= u && m.total >= f.ingreso_mensual * p.veces.baja).sort((a, b) => b.total - a.total);
  if (!fuera.length) return null;
  const peor = fuera[0];
  const veces = peor.total / f.ingreso_mensual;
  const nivel: Nivel = veces >= p.veces.alta ? "alta" : veces >= p.veces.media ? "media" : "baja";
  const motivos = [
    `En ${peor.mes} recibió ${fmtGs(peor.total)} en ${peor.n} movimientos: ${veces.toFixed(0)} veces el ingreso mensual declarado (${fmtGs(f.ingreso_mensual)}${f.actividad ? `, ${f.actividad}` : ""}).`,
  ];
  if (fuera.length > 1) motivos.push(`Pasa lo mismo en ${fuera.length} meses.`);
  const { elementId, fuente, ...resto } = f;
  return {
    id: `L4:${f.cliente}`, detector: "L4", titulo: "Movimiento incompatible con el perfil declarado",
    nivel, motivos, sujeto: { tipo: "Cliente", clave: f.cliente, elementId },
    involucra: [f.cliente], evidencia: { ...resto, meses_fuera_de_perfil: fuera, veces },
    fuentes: fuente ? [fuente] : [],
  };
}

export const detectorL4: Detector<ParametrosL4> = {
  id: "L4",
  nombre: "Perfil inconsistente",
  descripcion: "Lo que recibe un cliente en un mes supera varias veces el ingreso o la facturación que declaró.",
  parametros: PARAMETROS_L4,
  async ejecutar(session: Session, p: ParametrosL4) {
    const r = await session.run(QUERY, { vecesMinimo: p.veces.baja, umbral: umbralGs(p.base) });
    return r.records.map((x) => alertaL4(x.toObject() as FilaL4, p)).filter((a): a is Senal => a !== null);
  },
};
