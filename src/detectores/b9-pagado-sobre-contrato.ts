/**
 * B9 · Pagado por encima de lo contratado.
 *
 * Los pagos registrados para una adjudicación (SIAF y SICP, en el OCDS de la
 * DNCP) superan lo que suman sus contratos y enmiendas. Puede ser una
 * ampliación que no se cargó, un pago repetido o un pago sin respaldo
 * contractual.
 *
 * Se compara por proveedor dentro de la licitación: todo lo pagado a una empresa
 * frente a todos sus contratos y enmiendas en esa licitación. Así no cuenta como
 * exceso un contrato plurianual o renovado, ni un pago imputado a otro contrato
 * del mismo proveedor (en el llamado 190358 del IPS, LIBRA cobró G. 4.803
 * millones en un contrato de G. 375 millones y menos de lo contratado en otro). Solo se compara si los pagos
 * están en la moneda del contrato, y se descartan los cocientes de más de
 * `maxCociente`: casi siempre es un contrato en dólares cargado como guaraníes.
 * Los pagos ya vienen sin repetidos (ver src/etl/ocds/pagos.ts). Como el monto
 * de un pago no siempre es el de su factura, se compara la menor de las dos
 * cifras: lo pagado y lo facturado (cada factura una vez).
 *
 * También alerta, en nivel medio, si cobra una empresa que no fue adjudicada en
 * ninguna adjudicación de la licitación.
 */
import type { Session } from "neo4j-driver";
import type { Alerta, Detector, Nivel } from "./tipos.js";
import { fmtGs } from "./umbrales.js";

export interface ParametrosB9 {
  /** Pagado / (contratado + enmiendas) a partir del cual se alerta, y para el nivel alto. */
  cocienteMinimo: number;
  cocienteAlto: number;
  /** Exceso mínimo en guaraníes para alertar, y para el nivel alto. */
  excesoMinimo: number;
  excesoAlto: number;
  /** Por encima de esto se asume otra moneda y no se alerta. */
  maxCociente: number;
}

export const PARAMETROS_B9: ParametrosB9 = {
  cocienteMinimo: 1.2, cocienteAlto: 2, excesoMinimo: 50_000_000, excesoAlto: 500_000_000, maxCociente: 50,
};

export interface CobroB9 { ruc: string; razon_social: string | null; adjudicada: boolean; monto: number; monto_facturado: number | null; monedas: string[]; n_pagos: number; primer_pago: string | null; ultimo_pago: string | null; multas: number }

export interface FilaB9 {
  elementId: string;
  ocid: string;
  titulo: string | null;
  institucion: string | null;
  modalidad: string | null;
  fecha_publicacion: string | null;
  /** Adjudicaciones de la empresa en la licitación (0: cobró sin ser adjudicada). */
  n_adjudicaciones: number;
  monto_adjudicado: number | null;
  monto_contratado: number | null;
  monto_enmiendas: number | null;
  n_contratos: number | null;
  moneda: string | null;
  cobros: CobroB9[];
  url: string | null;
  fuente: string | null;
}

const QUERY = `
MATCH (e:Empresa)-[c:COBRO]->(:Adjudicacion)<-[:TIENE_ADJUDICACION]-(l:Licitacion)
WITH l, e, collect(c) AS cs
CALL (l, e) {
  OPTIONAL MATCH (l)-[:TIENE_ADJUDICACION]->(a:Adjudicacion)<-[:ADJUDICADA_EN]-(e)
  RETURN count(a) AS n_adjudicaciones, sum(a.monto_adjudicado) AS monto_adjudicado,
         sum(coalesce(a.monto_contratado, a.monto_adjudicado)) AS monto_contratado,
         sum(coalesce(a.monto_enmiendas, 0)) AS monto_enmiendas, sum(coalesce(a.n_contratos, 0)) AS n_contratos,
         collect(DISTINCT coalesce(a.moneda_contrato, a.moneda))[0] AS moneda
}
WITH l, e, cs, n_adjudicaciones, monto_adjudicado, monto_contratado, monto_enmiendas, n_contratos, moneda,
     reduce(s = 0.0, x IN cs | s + CASE WHEN coalesce(x.monto_facturado, x.monto) < x.monto THEN coalesce(x.monto_facturado, x.monto) ELSE x.monto END) AS pagado
WHERE n_adjudicaciones = 0
   OR (monto_contratado + monto_enmiendas > 0 AND pagado >= (monto_contratado + monto_enmiendas) * $cocienteMinimo
       AND pagado - monto_contratado - monto_enmiendas >= $excesoMinimo)
OPTIONAL MATCH (i:Institucion)-[:CONVOCA]->(l)
RETURN elementId(l) AS elementId, l.ocid AS ocid, l.titulo AS titulo, i.nombre AS institucion, l.modalidad AS modalidad,
       toString(l.fecha_publicacion) AS fecha_publicacion, n_adjudicaciones,
       monto_adjudicado, monto_contratado, monto_enmiendas, n_contratos, moneda,
       [x IN cs | {ruc: e.ruc, razon_social: e.razon_social, adjudicada: n_adjudicaciones > 0,
                   monto: x.monto, monto_facturado: x.monto_facturado, monedas: x.monedas, n_pagos: x.n_pagos, multas: x.multas,
                   primer_pago: toString(x.primer_pago), ultimo_pago: toString(x.ultimo_pago)}] AS cobros,
       l.url AS url, l.fuente AS fuente
`;

/** Alerta de una adjudicación, o null si no corresponde. Función pura. */
export function alertaB9(f: FilaB9, p: ParametrosB9 = PARAMETROS_B9): Alerta | null {
  const moneda = f.moneda ?? "PYG";
  const enMoneda = f.cobros.filter((c) => c.monedas.length === 1 && c.monedas[0] === moneda);
  const pagadoTotal = enMoneda.reduce((s, c) => s + c.monto, 0);
  const facturado = enMoneda.reduce((s, c) => s + (c.monto_facturado ?? c.monto), 0);
  const pagado = Math.min(pagadoTotal, facturado);
  const referencia = (f.monto_contratado ?? f.monto_adjudicado ?? 0) + (f.monto_enmiendas ?? 0);
  const empresa = f.cobros[0]?.razon_social ?? f.cobros[0]?.ruc ?? "la empresa";
  const cociente = referencia > 0 ? pagado / referencia : null;
  const exceso = pagado - referencia;
  const sobrepago = cociente !== null && moneda === "PYG" && cociente >= p.cocienteMinimo && cociente <= p.maxCociente && exceso >= p.excesoMinimo;
  const ajenos = f.cobros.filter((c) => !c.adjudicada);
  if (!sobrepago && !ajenos.length) return null;

  const motivos: string[] = [];
  let nivel: Nivel = "media";
  if (sobrepago) {
    motivos.push(
      `A ${empresa} se le facturaron ${fmtGs(facturado)} y pagaron ${fmtGs(pagadoTotal)}, con ${fmtGs(referencia)} entre contratos y enmiendas ` +
        `(${f.n_contratos ?? 0} contrato(s) de ${f.n_adjudicaciones} adjudicación(es) en esta licitación). ` +
        `Tomando la menor de las dos cifras: ${cociente!.toLocaleString("es-PY", { maximumFractionDigits: 2 })} veces lo contratado, ${fmtGs(exceso)} de más.`,
    );
    if (cociente! >= p.cocienteAlto && exceso >= p.excesoAlto) nivel = "alta";
    else if (cociente! < 1.5 && exceso < p.excesoAlto) nivel = "baja";
  }
  for (const c of ajenos) motivos.push(`Cobró ${c.razon_social ?? c.ruc} (${fmtGs(c.monto)}), que no figura como adjudicada.`);
  const fechas = f.cobros.flatMap((c) => [c.primer_pago, c.ultimo_pago]).filter((x): x is string => !!x).sort();
  if (fechas.length) motivos.push(`Pagos del ${fechas[0]} al ${fechas.at(-1)}, en ${f.cobros.reduce((s, c) => s + c.n_pagos, 0)} transacciones.`);
  const multas = f.cobros.reduce((s, c) => s + (c.multas ?? 0), 0);
  if (multas > 0) motivos.push(`Se retuvieron ${fmtGs(multas)} en multas.`);
  motivos.push(
    "Puede ser una ampliación que no se cargó en la DNCP, un contrato abierto con monto máximo mayor al registrado, o un error de carga: hay que ver los contratos y las órdenes de pago.",
  );

  const { elementId, fuente, cobros, ...licitacion } = f;
  return {
    id: `B9:${f.ocid}|${f.cobros[0]?.ruc ?? "?"}`,
    detector: "B9",
    titulo: sobrepago
      ? `Pagado ${cociente!.toLocaleString("es-PY", { maximumFractionDigits: 1 })} veces lo contratado en ${f.titulo ?? f.ocid}`
      : `Cobra una empresa no adjudicada en ${f.titulo ?? f.ocid}`,
    nivel,
    motivos,
    sujeto: { tipo: "Licitacion", clave: f.ocid, elementId },
    involucra: [...new Set(cobros.map((c) => c.ruc))].sort(),
    evidencia: { licitacion, pagado: pagadoTotal, facturado, comparado: pagado, referencia, cociente, exceso: sobrepago ? exceso : null, cobros },
    fuentes: fuente ? [fuente] : [],
  };
}

export const detectorB9: Detector<ParametrosB9> = {
  id: "B9",
  nombre: "Pagado sobre lo contratado",
  descripcion: "Los pagos de una adjudicación superan sus contratos y enmiendas, o cobra una empresa no adjudicada.",
  parametros: PARAMETROS_B9,
  async ejecutar(session: Session, p: ParametrosB9) {
    const r = await session.run(QUERY, { cocienteMinimo: p.cocienteMinimo, excesoMinimo: p.excesoMinimo });
    // Varias empresas en una licitación: una alerta por licitación, con la de mayor exceso.
    const porLic = new Map<string, Alerta[]>();
    for (const rec of r.records) {
      const a = alertaB9(rec.toObject() as FilaB9, p);
      if (a) porLic.set(a.sujeto.clave, [...(porLic.get(a.sujeto.clave) ?? []), a]);
    }
    return [...porLic.values()].map(unaPorLicitacion);
  },
};

const exceso = (a: Alerta) => (a.evidencia as { exceso: number | null }).exceso ?? 0;

/** De las alertas de una misma licitación queda la de mayor exceso, con las demás contadas. Función pura. */
export function unaPorLicitacion(as: Alerta[]): Alerta {
  const [a, ...resto] = [...as].sort((x, y) => exceso(y) - exceso(x));
  if (!resto.length) return a;
  const total = as.reduce((s, x) => s + exceso(x), 0);
  return {
    ...a,
    id: `B9:${a.sujeto.clave}`,
    motivos: [...a.motivos.slice(0, -1), `Otras ${resto.length} empresas de la licitación también: ${fmtGs(total)} de más en total.`, a.motivos.at(-1)!],
    involucra: [...new Set(as.flatMap((x) => x.involucra))].sort(),
    evidencia: { ...a.evidencia, otras_empresas: resto.map((x) => ({ id: x.id, exceso: exceso(x) })), exceso_total: total },
  };
}
