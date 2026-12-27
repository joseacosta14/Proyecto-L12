/**
 * L2 · Ciclo de fondos (round-tripping).
 *
 * Plata que sale de una cuenta de un cliente, pasa por cuentas de otros y
 * vuelve a una cuenta del mismo cliente en pocos días, con montos que apenas
 * bajan en cada salto: el recorrido no tiene sentido económico salvo darle
 * otro origen aparente a los fondos.
 *
 * Cada salto tiene que ser posterior al anterior, y conservar entre `retencionMinima` y `crecimientoMaximo` del
 * monto del salto anterior. Los intermediarios no pueden ser cuentas del
 * mismo cliente.
 *
 * Niveles: alta con 2 ciclos o más, o uno de 3 saltos o más que mueve 3
 * umbrales o más; media con 3 saltos o más; baja con 2 (ida y vuelta: puede
 * ser un préstamo devuelto). Los titulares intermediarios, un nivel menos.
 */
import type { Session } from "neo4j-driver";
import { bajarNivel, type Detector, type Nivel, type Senal } from "../../../core/senales.js";
import { dias, fmtGs, PARAMETROS_AML, pct, umbralGs, type ParametrosAml } from "../modelo.js";

export interface ParametrosL2 {
  base: ParametrosAml;
  /** Monto mínimo del primer salto, en umbrales de efectivo. */
  montoMinimoUmbrales: number;
  maxSaltos: number;
  ventanaDias: number;
  retencionMinima: number;
  crecimientoMaximo: number;
  maxCiclosPorCliente: number;
}

export const PARAMETROS_L2: ParametrosL2 = {
  base: PARAMETROS_AML, montoMinimoUmbrales: 1, maxSaltos: 5, ventanaDias: 30, retencionMinima: 0.7, crecimientoMaximo: 1.05, maxCiclosPorCliente: 20,
};

export interface CicloL2 { cuentas: string[]; titulares: string[][]; montos: number[]; fechas: string[]; ids: string[] }
export interface FilaL2 { cliente: string; elementId: string; nombre: string | null; fuente: string | null; ciclos: CicloL2[] }

export interface TransferenciaL2 { id: string; origen: string; destino: string; monto: number; fecha: string }
export interface DatosL2 {
  transferencias: TransferenciaL2[];
  /** Titulares de cada cuenta. */
  titulares: Map<string, string[]>;
  clientes: Map<string, { elementId: string; nombre: string | null; fuente: string | null }>;
}

// Solo las transferencias que pueden ser un salto: los pagos chicos no entran.
const QUERY_TRANSFERENCIAS = `
MATCH (a:Cuenta)-[t:TRANSFIERE]->(b:Cuenta) WHERE t.monto_gs >= $montoSalto AND a <> b
RETURN t.id AS id, a.id AS origen, b.id AS destino, t.monto_gs AS monto, toString(t.fecha) AS fecha`;

const QUERY_TITULARES = `
UNWIND $cuentas AS id
MATCH (c:Cliente)-[:TITULAR_DE]->(x:Cuenta {id: id})
RETURN x.id AS cuenta, c.id AS cliente, elementId(c) AS elementId, c.nombre AS nombre, c.fuente AS fuente`;

/**
 * Busca los ciclos en memoria, con poda en cada salto: orden de fechas,
 * retención y crecimiento respecto del salto anterior, ventana desde el primer
 * salto y sin pasar por cuentas del cliente. Una consulta Cypher de caminos
 * variables no puede podar por la relación entre saltos consecutivos y
 * explota con pocos miles de transferencias. Función pura.
 */
export function buscarCiclos(d: DatosL2, p: ParametrosL2): FilaL2[] {
  const montoMinimo = umbralGs(p.base) * p.montoMinimoUmbrales;
  const salientes = new Map<string, TransferenciaL2[]>();
  for (const t of [...d.transferencias].sort((a, b) => a.fecha.localeCompare(b.fecha))) {
    salientes.set(t.origen, [...(salientes.get(t.origen) ?? []), t]);
  }
  const cuentasDe = new Map<string, Set<string>>();
  for (const [cuenta, ts] of d.titulares) for (const c of ts) cuentasDe.set(c, (cuentasDe.get(c) ?? new Set()).add(cuenta));
  const porCliente = new Map<string, CicloL2[]>();

  for (const [cliente, propias] of cuentasDe) {
    const encontrados: CicloL2[] = [];
    const camino: TransferenciaL2[] = [];
    const visitar = (cuenta: string) => {
      if (encontrados.length >= p.maxCiclosPorCliente) return;
      const previo = camino[camino.length - 1];
      for (const t of salientes.get(cuenta) ?? []) {
        if (previo) {
          if (t.fecha < previo.fecha || t.monto > previo.monto * p.crecimientoMaximo || t.monto < previo.monto * p.retencionMinima) continue;
          if (dias(camino[0].fecha, t.fecha) > p.ventanaDias) continue;
        } else if (t.monto < montoMinimo) continue;
        if (camino.some((x) => x.id === t.id)) continue;
        camino.push(t);
        if (propias.has(t.destino)) {
          if (camino.length >= 2) {
            const cuentas = [camino[0].origen, ...camino.map((x) => x.destino)];
            encontrados.push({
              cuentas, titulares: cuentas.slice(1, -1).map((c) => d.titulares.get(c) ?? []),
              montos: camino.map((x) => x.monto), fechas: camino.map((x) => x.fecha), ids: camino.map((x) => x.id),
            });
          }
        } else if (camino.length < p.maxSaltos) {
          visitar(t.destino);
        }
        camino.pop();
      }
    };
    for (const cuenta of propias) visitar(cuenta);
    if (encontrados.length) porCliente.set(cliente, encontrados);
  }
  return [...porCliente].map(([cliente, ciclos]) => {
    const c = d.clientes.get(cliente);
    return { cliente, elementId: c?.elementId ?? "", nombre: c?.nombre ?? null, fuente: c?.fuente ?? null, ciclos };
  });
}

/** Ciclos sin repetir: el mismo conjunto de transferencias cuenta una vez. Función pura. */
export function ciclosDistintos(cs: CicloL2[]): CicloL2[] {
  const vistos = new Set<string>();
  return cs.filter((c) => {
    const k = [...c.ids].sort().join(",");
    if (vistos.has(k)) return false;
    vistos.add(k);
    return true;
  });
}

export function alertaL2(f: FilaL2, p: ParametrosL2 = PARAMETROS_L2): Senal | null {
  const ciclos = ciclosDistintos(f.ciclos);
  if (!ciclos.length) return null;
  const u = umbralGs(p.base);
  const saltos = Math.max(...ciclos.map((c) => c.montos.length));
  const mayor = Math.max(...ciclos.map((c) => c.montos[0]));
  const principal = ciclos.find((c) => c.montos[0] === mayor)!;
  const retencion = principal.montos[principal.montos.length - 1] / principal.montos[0];
  const motivos = [
    `${ciclos.length === 1 ? "Un ciclo" : `${ciclos.length} ciclos`} de fondos que salen de ${f.nombre ?? f.cliente} y vuelven a una cuenta suya; el mayor, de ${fmtGs(mayor)} en ${principal.montos.length} saltos, regresa con el ${pct(retencion)}.`,
  ];
  let nivel: Nivel;
  if (ciclos.length >= 2) { nivel = "alta"; motivos.push("El recorrido se repite."); }
  else if (saltos >= 3 && mayor >= 3 * u) { nivel = "alta"; motivos.push(`Pasa por ${saltos - 1} cuentas de otros y mueve ${(mayor / u).toFixed(1)} umbrales.`); }
  else if (saltos >= 3) { nivel = "media"; motivos.push(`Pasa por ${saltos - 1} cuentas de otros.`); }
  else { nivel = "baja"; motivos.push("Ida y vuelta con una sola contraparte: puede ser un préstamo devuelto."); }

  const intermediarios = [...new Set(ciclos.flatMap((c) => c.titulares.flat()))].filter((t) => t !== f.cliente).sort();
  const nivelAfecta: Record<string, Nivel> = { [f.cliente]: nivel };
  for (const t of intermediarios) nivelAfecta[t] = bajarNivel(nivel);
  return {
    id: `L2:${f.cliente}`, detector: "L2", titulo: "Ciclo de fondos que vuelve al mismo cliente",
    nivel, motivos, sujeto: { tipo: "Cliente", clave: f.cliente, elementId: f.elementId },
    involucra: [f.cliente, ...intermediarios], afecta: Object.keys(nivelAfecta), nivel_afecta: nivelAfecta,
    evidencia: { cliente: f.cliente, nombre: f.nombre, ciclos: ciclos.slice(0, 10), ciclos_total: ciclos.length, intermediarios },
    fuentes: f.fuente ? [f.fuente] : [],
  };
}

export const detectorL2: Detector<ParametrosL2> = {
  id: "L2",
  nombre: "Ciclo de fondos",
  descripcion: "Fondos que pasan por cuentas de otros y vuelven al mismo cliente en pocos días, con montos que casi no bajan.",
  parametros: PARAMETROS_L2,
  async ejecutar(session: Session, p: ParametrosL2) {
    const montoSalto = umbralGs(p.base) * p.montoMinimoUmbrales * Math.pow(p.retencionMinima, p.maxSaltos - 1);
    const r = await session.run(QUERY_TRANSFERENCIAS, { montoSalto });
    const transferencias = r.records.map((x) => x.toObject() as TransferenciaL2);
    const cuentas = [...new Set(transferencias.flatMap((t) => [t.origen, t.destino]))];
    const tit = await session.run(QUERY_TITULARES, { cuentas });
    const titulares = new Map<string, string[]>();
    const clientes: DatosL2["clientes"] = new Map();
    for (const x of tit.records) {
      const cuenta = x.get("cuenta") as string, cliente = x.get("cliente") as string;
      titulares.set(cuenta, [...(titulares.get(cuenta) ?? []), cliente]);
      clientes.set(cliente, { elementId: x.get("elementId"), nombre: x.get("nombre"), fuente: x.get("fuente") });
    }
    return buscarCiclos({ transferencias, titulares, clientes }, p).map((f) => alertaL2(f, p)).filter((a): a is Senal => a !== null);
  },
};
