/**
 * L1 · Estructuración de efectivo.
 *
 * Varios depósitos en efectivo justo por debajo del umbral de reporte, en la
 * misma cuenta y en pocos días, que juntos lo superan: partir una operación
 * para que ninguna llegue al reporte. Si los hacen varias personas distintas
 * del titular es "pitufeo".
 *
 * Niveles: alta si hay al menos 2 depositantes que no son titulares o si la
 * ventana suma 3 umbrales o más; media con 4 depósitos o más; baja con 3.
 * Los depositantes que no son titulares reciben un nivel menos.
 */
import type { Session } from "neo4j-driver";
import { bajarNivel, type Detector, type Nivel, type Senal } from "../../../core/senales.js";
import { dias, fmtGs, PARAMETROS_AML, pct, umbralGs, type ParametrosAml } from "../modelo.js";

export interface ParametrosL1 {
  base: ParametrosAml;
  /** Desde qué fracción del umbral un depósito cuenta como "justo debajo". */
  fraccionMinima: number;
  ventanaDias: number;
  minimoDepositos: number;
}

export const PARAMETROS_L1: ParametrosL1 = { base: PARAMETROS_AML, fraccionMinima: 0.7, ventanaDias: 7, minimoDepositos: 3 };

export interface DepositoL1 { id: string; depositante: string; monto: number; fecha: string; sucursal: string | null }
export interface FilaL1 { cuenta: string; elementId: string; titulares: string[]; depositos: DepositoL1[]; fuente: string | null }

const QUERY = `
MATCH (d:Cliente)-[r:DEPOSITA_EFECTIVO]->(x:Cuenta)
WHERE r.monto_gs >= $minimo AND r.monto_gs < $umbral
WITH x, collect({id: r.id, depositante: d.id, monto: r.monto_gs, fecha: toString(r.fecha), sucursal: r.sucursal}) AS depositos
WHERE size(depositos) >= $minimoDepositos
RETURN x.id AS cuenta, elementId(x) AS elementId, [(c:Cliente)-[:TITULAR_DE]->(x) | c.id] AS titulares, depositos, x.fuente AS fuente`;

/** La ventana de `ventanaDias` con más monto que cumple el mínimo de depósitos y supera el umbral. Función pura. */
export function mejorVentana(ds: DepositoL1[], p: ParametrosL1): DepositoL1[] | null {
  const s = [...ds].sort((a, b) => a.fecha.localeCompare(b.fecha));
  let mejor: DepositoL1[] | null = null, mejorTotal = 0;
  for (let i = 0; i < s.length; i++) {
    const v: DepositoL1[] = [];
    for (let j = i; j < s.length && dias(s[i].fecha, s[j].fecha) <= p.ventanaDias; j++) v.push(s[j]);
    const total = v.reduce((t, d) => t + d.monto, 0);
    if (v.length >= p.minimoDepositos && total >= umbralGs(p.base) && total > mejorTotal) { mejor = v; mejorTotal = total; }
  }
  return mejor;
}

export function alertaL1(f: FilaL1, p: ParametrosL1 = PARAMETROS_L1): Senal | null {
  const v = mejorVentana(f.depositos, p);
  if (!v) return null;
  const u = umbralGs(p.base);
  const total = v.reduce((t, d) => t + d.monto, 0);
  const terceros = [...new Set(v.map((d) => d.depositante).filter((d) => !f.titulares.includes(d)))].sort();
  const sucursales = new Set(v.map((d) => d.sucursal).filter(Boolean)).size;
  const span = Math.max(1, Math.ceil(dias(v[0].fecha, v[v.length - 1].fecha)));
  const motivos = [
    `${v.length} depósitos en efectivo de entre ${pct(Math.min(...v.map((d) => d.monto)) / u)} y ${pct(Math.max(...v.map((d) => d.monto)) / u)} del umbral de reporte (${fmtGs(u)}) en ${span} días, que suman ${fmtGs(total)}.`,
  ];
  let nivel: Nivel;
  if (terceros.length >= 2) {
    nivel = "alta";
    motivos.push(`Los hacen ${terceros.length} personas que no son titulares de la cuenta (pitufeo).`);
  } else if (total >= 3 * u) {
    nivel = "alta";
    motivos.push(`Juntos suman ${(total / u).toFixed(1)} veces el umbral.`);
  } else if (v.length >= 4) {
    nivel = "media";
    motivos.push("Cuatro depósitos o más bajo el umbral en la misma semana.");
  } else {
    nivel = "baja";
    motivos.push("Tres depósitos: puede ser la recaudación de un comercio.");
  }
  if (sucursales >= 3) motivos.push(`En ${sucursales} sucursales distintas.`);
  const nivelAfecta: Record<string, Nivel> = {};
  for (const t of f.titulares) nivelAfecta[t] = nivel;
  for (const t of terceros) nivelAfecta[t] = bajarNivel(nivel);
  const { elementId, fuente, ...resto } = f;
  return {
    id: `L1:${f.cuenta}`, detector: "L1", titulo: terceros.length >= 2 ? "Pitufeo de efectivo bajo el umbral" : "Depósitos en efectivo fraccionados bajo el umbral",
    nivel, motivos, sujeto: { tipo: "Cuenta", clave: f.cuenta, elementId },
    involucra: [...new Set([...f.titulares, ...terceros])].sort(),
    afecta: Object.keys(nivelAfecta), nivel_afecta: nivelAfecta,
    evidencia: { ...resto, ventana: v, total_ventana: total, umbral: u, depositantes_terceros: terceros, depositos: undefined, depositos_bajo_umbral: f.depositos.length },
    fuentes: fuente ? [fuente] : [],
  };
}

export const detectorL1: Detector<ParametrosL1> = {
  id: "L1",
  nombre: "Estructuración de efectivo",
  descripcion: "Depósitos en efectivo justo bajo el umbral de reporte, en pocos días, que juntos lo superan; pitufeo si los hacen varias personas.",
  parametros: PARAMETROS_L1,
  async ejecutar(session: Session, p: ParametrosL1) {
    const u = umbralGs(p.base);
    const r = await session.run(QUERY, { minimo: u * p.fraccionMinima, umbral: u, minimoDepositos: p.minimoDepositos });
    return r.records.map((x) => alertaL1(x.toObject() as FilaL1, p)).filter((a): a is Senal => a !== null);
  },
};
