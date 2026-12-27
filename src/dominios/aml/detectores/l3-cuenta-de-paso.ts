/**
 * L3 · Cuenta de paso (mula).
 *
 * Una cuenta que recibe fondos y los reenvía casi enteros en uno o dos días:
 * no los usa, solo los hace pasar. Es la forma típica de las cuentas "mula"
 * que se alquilan para mover plata de estafas o de otros delitos.
 *
 * Las entradas se emparejan con las salidas en orden (lo primero que entra es
 * lo primero que sale) y solo cuenta como "pasado" lo que sale dentro de
 * `diasPaso`. Una empresa que cobra y paga sueldos también reenvía rápido:
 * por eso pesan las cuentas nuevas y las que reciben de muchos orígenes.
 *
 * Niveles: alta si pasa al menos el 90 % y la cuenta es nueva o recibe de 5
 * orígenes o más; media si cumple una de las dos cosas; baja si no.
 */
import type { Session } from "neo4j-driver";
import type { Detector, Nivel, Senal } from "../../../core/senales.js";
import { dias, fmtGs, PARAMETROS_AML, pct, umbralGs, type ParametrosAml } from "../modelo.js";

export interface ParametrosL3 {
  base: ParametrosAml;
  diasPaso: number;
  /** Parte de lo que entra que tiene que salir en `diasPaso`. */
  pasoMinimo: number;
  /** Volumen mínimo de entradas, en umbrales de efectivo. */
  volumenMinimoUmbrales: number;
  minimoEntradas: number;
  /** Una cuenta es nueva si su primera entrada llega a menos de estos días de la apertura. */
  diasCuentaNueva: number;
  origenesMuchos: number;
}

export const PARAMETROS_L3: ParametrosL3 = {
  base: PARAMETROS_AML, diasPaso: 2, pasoMinimo: 0.8, volumenMinimoUmbrales: 1, minimoEntradas: 4, diasCuentaNueva: 90, origenesMuchos: 5,
};

export interface MovL3 { id: string; monto: number; fecha: string; contraparte: string }
export interface FilaL3 { cuenta: string; elementId: string; apertura: string | null; titulares: string[]; entradas: MovL3[]; salidas: MovL3[]; fuente: string | null }

const QUERY = `
MATCH (x:Cuenta) WHERE NOT coalesce(x.externa, false) AND COUNT { (x)-[:TRANSFIERE]->() } >= 1
CALL (x) {
  MATCH (o)-[r:TRANSFIERE|DEPOSITA_EFECTIVO]->(x)
  RETURN collect({id: r.id, monto: r.monto_gs, fecha: toString(r.fecha), contraparte: o.id}) AS entradas
}
WITH x, entradas WHERE size(entradas) >= $minimoEntradas
CALL (x) {
  MATCH (x)-[r:TRANSFIERE]->(d)
  RETURN collect({id: r.id, monto: r.monto_gs, fecha: toString(r.fecha), contraparte: d.id}) AS salidas
}
RETURN x.id AS cuenta, elementId(x) AS elementId, toString(x.apertura) AS apertura,
       [(c:Cliente)-[:TITULAR_DE]->(x) | c.id] AS titulares, entradas, salidas, x.fuente AS fuente`;

/**
 * Cuánto de lo que entra sale dentro de `diasPaso`. Cada salida se empareja
 * con las entradas de los `diasPaso` anteriores todavía no usadas, de la más
 * nueva a la más vieja: lo que sale es lo que acaba de llegar. (Con FIFO, el
 * resto de una entrada vieja se come la salida siguiente y el paso sale bajo.)
 * Función pura.
 */
export function montoPasado(entradas: MovL3[], salidas: MovL3[], diasPaso: number): number {
  const pendientes = [...entradas].sort((a, b) => a.fecha.localeCompare(b.fecha)).map((e) => ({ fecha: e.fecha, resto: e.monto }));
  let pasado = 0;
  for (const s of [...salidas].sort((a, b) => a.fecha.localeCompare(b.fecha))) {
    let falta = s.monto;
    for (let i = pendientes.length - 1; i >= 0 && falta > 0; i--) {
      const e = pendientes[i];
      if (e.fecha > s.fecha || e.resto <= 0) continue;
      if (dias(e.fecha, s.fecha) > diasPaso) break;
      const usado = Math.min(e.resto, falta);
      e.resto -= usado;
      falta -= usado;
      pasado += usado;
    }
  }
  return pasado;
}

export function alertaL3(f: FilaL3, p: ParametrosL3 = PARAMETROS_L3): Senal | null {
  const u = umbralGs(p.base);
  // Las transferencias entre cuentas del mismo titular no cuentan como entradas ni salidas.
  const entradas = f.entradas.filter((e) => !f.titulares.includes(e.contraparte));
  const total = entradas.reduce((t, e) => t + e.monto, 0);
  if (entradas.length < p.minimoEntradas || total < p.volumenMinimoUmbrales * u) return null;
  const paso = montoPasado(entradas, f.salidas, p.diasPaso) / total;
  if (paso < p.pasoMinimo) return null;
  const origenes = new Set(entradas.map((e) => e.contraparte)).size;
  const destinos = new Set(f.salidas.map((s) => s.contraparte)).size;
  const primera = [...entradas].sort((a, b) => a.fecha.localeCompare(b.fecha))[0].fecha;
  const nueva = f.apertura !== null && dias(f.apertura, primera) <= p.diasCuentaNueva;
  const muchos = origenes >= p.origenesMuchos;
  const motivos = [`Recibió ${fmtGs(total)} en ${entradas.length} entradas y reenvió el ${pct(paso)} en ${p.diasPaso} días o menos.`];
  if (muchos) motivos.push(`Los fondos vienen de ${origenes} orígenes distintos y salen a ${destinos} destino${destinos === 1 ? "" : "s"}.`);
  if (nueva) motivos.push(`La cuenta se abrió el ${f.apertura!.slice(0, 10)}, ${Math.round(dias(f.apertura!, primera))} días antes de la primera entrada.`);
  let nivel: Nivel;
  if (paso >= 0.9 && (nueva || muchos)) nivel = "alta";
  else if (nueva || muchos) nivel = "media";
  else { nivel = "baja"; motivos.push("Cuenta antigua con pocos orígenes: puede ser una cuenta operativa que cobra y paga."); }
  const { elementId, fuente, entradas: _e, salidas: _s, ...resto } = f;
  return {
    id: `L3:${f.cuenta}`, detector: "L3", titulo: "Cuenta de paso: reenvía casi todo lo que recibe",
    nivel, motivos, sujeto: { tipo: "Cuenta", clave: f.cuenta, elementId },
    involucra: [...f.titulares].sort(), afecta: f.titulares,
    evidencia: {
      ...resto, total_entradas: total, paso, origenes, destinos, cuenta_nueva: nueva,
      entradas: entradas.slice(0, 20), salidas: f.salidas.slice(0, 20),
    },
    fuentes: fuente ? [fuente] : [],
  };
}

export const detectorL3: Detector<ParametrosL3> = {
  id: "L3",
  nombre: "Cuenta de paso",
  descripcion: "Cuenta que reenvía casi todo lo que recibe en uno o dos días, sobre todo si es nueva o recibe de muchos orígenes (mula).",
  parametros: PARAMETROS_L3,
  async ejecutar(session: Session, p: ParametrosL3) {
    const r = await session.run(QUERY, { minimoEntradas: p.minimoEntradas });
    return r.records.map((x) => alertaL3(x.toObject() as FilaL3, p)).filter((a): a is Senal => a !== null);
  },
};
