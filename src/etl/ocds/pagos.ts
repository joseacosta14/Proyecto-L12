/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * Pagos de los contratos (`contracts[].implementation.transactions` del OCDS de
 * la DNCP), agregados por adjudicación y cobrador.
 *
 * Tres trampas de los datos, vistas en 2011–2026:
 * - **El mismo pago en dos sistemas.** Un pago aparece en SIAF y en SICP con la
 *   factura escrita distinto ("001-001-0015743", "001-001-15743", "8734", y a
 *   veces con errores de tipeo). Cada sistema se suma por separado y queda el
 *   que más pagó: si un sistema tiene pagos que el otro no, se cuenta de menos,
 *   nunca de más.
 * - **Pagos repetidos.** Dentro de un sistema hay transacciones con otro id pero
 *   la misma factura, fecha y monto (8.653 en total). Se cuentan una vez.
 * - **El pago no es la factura.** Según el año, `value` es el monto de la factura,
 *   el monto menos las retenciones, o bastante más que la factura (en el
 *   llamado 417213, 1,87 veces: la orden de pago parece cubrir más que este
 *   contrato). Por eso se guardan dos cifras: lo pagado (`value`) y lo facturado
 *   (cada factura una vez, con su monto). Para comparar con el contrato conviene
 *   la menor.
 *
 * Una adjudicación puede tener varios contratos (plurianuales, renovaciones):
 * lo pagado se compara con la suma de sus contratos y enmiendas, no con uno solo.
 */
import { normalizeRuc, parseAmount, parseDate } from "../normalize.js";
import { SIN_CONTRATOS, type CobroRow, type ContratosAdjudicacion } from "./types.js";

/** "001-001-0015743" → "1-1-15743", para unir la misma factura escrita en dos sistemas. */
export function normalizarFactura(s: unknown): string | null {
  if (typeof s !== "string" || !s.trim()) return null;
  return s.trim().split(/[-\s]+/).map((x) => (/^\d+$/.test(x) ? String(Number(x)) : x.toUpperCase())).join("-");
}

const dia = (s: string | null) => (s ? s.slice(0, 10) : null);
const dias = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / 86_400_000);

/**
 * Lo pagado de un contrato antes de una fecha. Cada sistema (SIAF, SICP) se suma
 * aparte y queda el mayor, como en `cobrosDeContratos`; los pagos repetidos dentro
 * de un sistema no se descartan, así que es una cota alta: nunca hace parecer
 * menos ejecutado un contrato. Función pura.
 */
export function pagadoAntes(transactions: any[], fecha: string): number {
  const porSistema = new Map<string, number>();
  for (const t of transactions ?? []) {
    const d = dia(parseDate(t?.date));
    const m = parseAmount(t?.value?.amount);
    if (!d || m === null || d >= fecha) continue;
    const s = String(t.sourceSystem ?? "?");
    porSistema.set(s, (porSistema.get(s) ?? 0) + m);
  }
  return Math.max(0, ...porSistema.values());
}

/** Contratos, enmiendas y moneda de cada adjudicación (por awardID). Función pura. */
export function contratosPorAdjudicacion(contracts: any[]): Map<string, ContratosAdjudicacion> {
  const out = new Map<string, ContratosAdjudicacion>();
  for (const c of contracts ?? []) {
    if (!c?.awardID) continue;
    const k = String(c.awardID);
    const x = out.get(k) ?? structuredClone(SIN_CONTRATOS);
    x.n_contratos++;
    const v = parseAmount(c.value?.amount);
    if (v !== null) x.monto_contratado = (x.monto_contratado ?? 0) + v;
    x.moneda_contrato ??= c.value?.currency ?? null;
    const txs: any[] = c.implementation?.transactions ?? [];
    for (const am of c.amendments ?? []) {
      const m = parseAmount(am.amendsAmount?.amount);
      if (m === null) continue;
      x.monto_enmiendas = (x.monto_enmiendas ?? 0) + m;
      const fecha = dia(parseDate(am.date));
      if (!fecha || v === null || (am.amendsAmount?.currency && am.amendsAmount.currency !== c.value?.currency)) continue;
      x.enmiendas_fecha.push(fecha);
      x.enmiendas_monto.push(m);
      x.enmiendas_contrato_monto.push(v);
      x.enmiendas_contrato_firma.push(dia(parseDate(c.dateSigned)) ?? "");
      x.enmiendas_pagado_antes.push(pagadoAntes(txs, fecha));
      x.enmiendas_n_pagos_contrato.push(txs.length);
    }
    out.set(k, x);
  }
  return out;
}

interface Tx { fecha: string | null; monto: number; multa: number; moneda: string | null; factura_fecha: string | null }

/**
 * Pagos de los contratos de un registro, uno por adjudicación y cobrador.
 * `idAdjudicacion` arma el id de la adjudicación a partir del awardID. Función pura.
 */
export function cobrosDeContratos(contracts: any[], idAdjudicacion: (awardId: string) => string): CobroRow[] {
  // (adjudicación, cobrador) → sistema → factura → { pagos sin repetir, monto de la factura }
  type Factura = { pagos: Map<string, Tx>; importe: number | null };
  const grupos = new Map<string, { id_adjudicacion: string; ruc: string; razon_social: string | null; contratos: Set<string>; sistemas: Map<string, Map<string, Factura>> }>();
  for (const c of contracts ?? []) {
    if (!c?.awardID) continue;
    const idAdj = idAdjudicacion(String(c.awardID));
    for (const t of c.implementation?.transactions ?? []) {
      const ruc = normalizeRuc(String(t?.payee?.id ?? "").replace(/^PY-RUC-/, ""));
      const monto = parseAmount(t?.value?.amount);
      if (!ruc || monto === null) continue;
      const k = `${idAdj}|${ruc}`;
      const g = grupos.get(k) ?? { id_adjudicacion: idAdj, ruc, razon_social: t.payee?.name?.trim() || null, contratos: new Set(), sistemas: new Map() };
      if (c.id) g.contratos.add(String(c.id));
      const sistema = String(t.sourceSystem ?? "?");
      const facturas = g.sistemas.get(sistema) ?? new Map<string, Factura>();
      const obs: any[] = t.finantialObligations ?? [];
      const ob = obs[0];
      const clave = normalizarFactura(ob?.bill?.id) ?? `tx:${t.id}`;
      const f = facturas.get(clave) ?? { pagos: new Map<string, Tx>(), importe: null };
      let multa = 0;
      for (const o of obs) {
        for (const r of o?.retentions ?? []) if (r?.name === "MULTA") multa += parseAmount(r.amount?.amount) ?? 0;
      }
      const importe = obs.reduce((s: number | null, o) => { const m = parseAmount(o?.bill?.amount?.amount); return m === null ? s : (s ?? 0) + m; }, null);
      if (importe !== null) f.importe = Math.max(f.importe ?? 0, importe);
      const fecha = dia(parseDate(t.date));
      const kp = `${fecha}|${monto}`;
      if (!f.pagos.has(kp)) f.pagos.set(kp, { fecha, monto, multa, moneda: t.value?.currency ?? null, factura_fecha: dia(parseDate(ob?.bill?.date)) });
      facturas.set(clave, f);
      g.sistemas.set(sistema, facturas);
      grupos.set(k, g);
    }
  }

  const out: CobroRow[] = [];
  for (const g of grupos.values()) {
    // Cada sistema por separado; queda el que más pagó. SIAF y SICP registran los mismos pagos
    // con la factura escrita distinto ("001-002-0008734" y "8734"): sumarlos duplicaría.
    const porSistema = [...g.sistemas.values()].map((facturas) => {
      const pagos = [...facturas.values()].flatMap((f) => [...f.pagos.values()]);
      const pagado = pagos.reduce((s, x) => s + x.monto, 0);
      const facturado = [...facturas.values()].reduce((s, f) => s + (f.importe ?? [...f.pagos.values()].reduce((a, x) => a + x.monto, 0)), 0);
      return { pagos, pagado, facturado, n_facturas: facturas.size };
    }).sort((a, b) => b.pagado - a.pagado);
    const elegido = porSistema[0];
    const fechas = elegido.pagos.map((x) => x.fecha).filter((f): f is string => !!f).sort();
    const demoras = elegido.pagos.filter((x) => x.fecha && x.factura_fecha).map((x) => dias(x.factura_fecha!, x.fecha!)).sort((a, b) => a - b);
    const monedas = [...new Set(elegido.pagos.map((x) => x.moneda).filter((m): m is string => !!m))].sort();
    out.push({
      id_adjudicacion: g.id_adjudicacion,
      ruc: g.ruc,
      razon_social: g.razon_social,
      monto_pagado: elegido.pagado,
      monto_facturado: Math.max(...porSistema.map((x) => x.facturado)),
      monedas,
      n_pagos: elegido.pagos.length,
      n_facturas: elegido.n_facturas,
      primer_pago: fechas[0] ?? null,
      ultimo_pago: fechas.at(-1) ?? null,
      multas: elegido.pagos.reduce((s, x) => s + x.multa, 0),
      dias_pago_mediana: demoras.length ? demoras[Math.floor(demoras.length / 2)] : null,
      contratos: [...g.contratos].sort(),
    });
  }
  return out;
}

