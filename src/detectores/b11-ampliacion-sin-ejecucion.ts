/**
 * B11 · Ampliación antes de ejecutar.
 *
 * Un contrato se amplía en una parte grande de su monto cuando casi no se pagó
 * nada de lo original, meses después de firmado. Ampliar lo que todavía no se
 * ejecuta es raro: la ampliación suele cubrir obra o bienes adicionales
 * cuando el contrato ya avanzó. Puede indicar un contrato adjudicado barato
 * para ganar y "corregido" después, o certificaciones que no reflejan el
 * avance real.
 *
 * Es el patrón del Metrobús (291192, MOPC / Mota-Engil): +34 % (G. 103.484
 * millones) el 2017-12-21, con el 6,6 % del contrato pagado en 21 meses. En
 * todo el OCDS 2011–2026, de 29.515 ampliaciones con pagos registrados, solo
 * 3 de G. 10.000 millones o más cumplen las condiciones, y el Metrobús es la
 * mayor.
 *
 * Datos: las listas `enmiendas_*` de cada (:Adjudicacion), que arma el ETL
 * (src/etl/ocds/pagos.ts) con la fecha de cada enmienda y lo pagado del
 * contrato antes de esa fecha. Lo pagado es una cota alta (no descarta
 * repetidos), así que nunca hace parecer menos ejecutado un contrato. Solo se
 * evalúan contratos que ya tenían algún pago antes de la ampliación: si no
 * hay pagos previos, el contrato puede no haber empezado o tener los pagos
 * cargados en otro contrato (pasa en los contratos abiertos de medicamentos del
 * IPS, que se amplían el 20 % de rutina). Se excluye la locación de inmuebles,
 * donde las renovaciones se cargan como ampliaciones.
 */
import type { Session } from "neo4j-driver";
import type { Alerta, Detector, Nivel } from "./tipos.js";
import { fmtGs, jornalVigente, JORNAL_MINIMO, pct } from "./umbrales.js";

export interface ParametrosB11 {
  /** Ampliación mínima, como fracción del monto del contrato. */
  ampliacionMinima: number;
  /** Lo pagado antes de la ampliación tiene que ser menos que esta fracción del contrato. */
  pagadoMaximo: number;
  /** Meses mínimos entre la firma del contrato y la ampliación (antes, es normal no haber pagado). */
  mesesMinimos: number;
  /** Monto de la ampliación, en jornales mínimos de su fecha, para alertar y para el nivel alto. */
  jornalesMinimo: number;
  jornalesAlta: number;
  /** Modalidades donde las renovaciones se cargan como ampliaciones. */
  modalidadesExcluidas: string[];
}

export const PARAMETROS_B11: ParametrosB11 = {
  ampliacionMinima: 0.2,
  pagadoMaximo: 0.1,
  mesesMinimos: 6,
  jornalesMinimo: 12_000,
  jornalesAlta: 100_000,
  modalidadesExcluidas: ["Locación de inmuebles"],
};

export interface EnmiendaB11 {
  fecha: string;
  monto: number;
  contrato_monto: number;
  contrato_firma: string;
  pagado_antes: number;
}

export interface FilaB11 {
  elementId: string;
  ocid: string;
  titulo: string | null;
  institucion: string | null;
  modalidad: string | null;
  fecha_publicacion: string | null;
  enmiendas: EnmiendaB11[];
  /** Lo pagado en total a los proveedores de la licitación (COBRO), para contexto. */
  pagado_total: number | null;
  monto_contratado: number | null;
  ganadores: { ruc: string; razon_social: string | null }[];
  url: string | null;
  fuente: string | null;
}

const QUERY = `
MATCH (i:Institucion)-[:CONVOCA]->(l:Licitacion)-[:TIENE_ADJUDICACION]->(a:Adjudicacion)
WHERE size(coalesce(a.enmiendas_fecha, [])) > 0 AND coalesce(a.moneda_contrato, 'PYG') = 'PYG'
  AND NOT coalesce(l.modalidad, '') IN $excluidas
UNWIND range(0, size(a.enmiendas_fecha) - 1) AS k
WITH i, l, a, k
WHERE a.enmiendas_monto[k] >= $minimo
  AND a.enmiendas_monto[k] >= $ampliacion * a.enmiendas_contrato_monto[k]
  AND a.enmiendas_pagado_antes[k] > 0
  AND a.enmiendas_pagado_antes[k] < $pagado * a.enmiendas_contrato_monto[k]
  AND a.enmiendas_contrato_firma[k] <> ''
  AND date(a.enmiendas_fecha[k]) >= date(a.enmiendas_contrato_firma[k]) + duration({months: $meses})
WITH i, l, collect({fecha: a.enmiendas_fecha[k], monto: a.enmiendas_monto[k], contrato_monto: a.enmiendas_contrato_monto[k],
                    contrato_firma: a.enmiendas_contrato_firma[k], pagado_antes: a.enmiendas_pagado_antes[k]}) AS enmiendas
CALL (l) {
  OPTIONAL MATCH (:Empresa)-[c:COBRO]->(:Adjudicacion)<-[:TIENE_ADJUDICACION]-(l)
  RETURN sum(c.monto) AS pagado_total
}
RETURN elementId(l) AS elementId, l.ocid AS ocid, l.titulo AS titulo, i.nombre AS institucion, l.modalidad AS modalidad,
       toString(date(l.fecha_publicacion)) AS fecha_publicacion, enmiendas, pagado_total,
       l.monto_contratado AS monto_contratado,
       COLLECT { MATCH (l)-[:TIENE_ADJUDICACION]->(:Adjudicacion)<-[:ADJUDICADA_EN]-(e:Empresa)
                 RETURN DISTINCT {ruc: e.ruc, razon_social: e.razon_social} } AS ganadores,
       l.url AS url, l.fuente AS fuente
`;

const jornalesDe = (e: EnmiendaB11) => e.monto / (jornalVigente(e.fecha) ?? JORNAL_MINIMO[0].gs);
const meses = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / (30.44 * 86_400_000));

/** Convierte una licitación con sus ampliaciones tempranas en una alerta, o null si ninguna llega. Función pura. */
export function alertaB11(f: FilaB11, p: ParametrosB11 = PARAMETROS_B11): Alerta | null {
  const validas = f.enmiendas.filter((e) => jornalesDe(e) >= p.jornalesMinimo).sort((a, b) => b.monto - a.monto);
  if (!validas.length) return null;
  const top = validas[0];
  const nivel: Nivel = jornalesDe(top) >= p.jornalesAlta ? "alta" : "media";

  const motivos = [
    `El ${top.fecha} un contrato de ${fmtGs(top.contrato_monto)} se amplió en ${fmtGs(top.monto)} (${pct(top.monto / top.contrato_monto)} de su monto), ` +
      `${meses(top.contrato_firma, top.fecha)} meses después de firmado.`,
    `Hasta esa fecha se había pagado ${fmtGs(top.pagado_antes)}: el ${pct(top.pagado_antes / top.contrato_monto)} del contrato original.`,
  ];
  if (validas.length > 1) motivos.push(`Hay ${validas.length - 1} ampliación(es) más con el mismo patrón.`);
  if (f.pagado_total !== null && f.monto_contratado) {
    motivos.push(`En total se pagaron ${fmtGs(f.pagado_total)}, el ${pct(f.pagado_total / f.monto_contratado)} de lo contratado.`);
  }
  if (f.modalidad?.startsWith("Bid") || f.modalidad?.startsWith("Bm")) {
    motivos.push("Llamado con financiamiento externo: los pagos pueden registrarse con atraso o fuera del SIAF.");
  }
  motivos.push("Los pagos del OCDS no son el avance físico: revisar las certificaciones de obra, la justificación de la ampliación y si se pagaron anticipos fuera de los registros.");

  const { elementId, fuente, ganadores, enmiendas: _e, ...licitacion } = f;
  return {
    id: `B11:${f.ocid}`,
    detector: "B11",
    titulo: `Ampliación antes de ejecutar en ${f.titulo ?? f.ocid}`,
    nivel,
    motivos,
    sujeto: { tipo: "Licitacion", clave: f.ocid, elementId },
    involucra: ganadores.map((g) => g.ruc).sort(),
    evidencia: { licitacion, ganadores, enmiendas: validas.map((e) => ({ ...e, pagado_fraccion: e.pagado_antes / e.contrato_monto, jornales: Math.round(jornalesDe(e)) })) },
    fuentes: fuente ? [fuente] : [],
  };
}

export const detectorB11: Detector<ParametrosB11> = {
  id: "B11",
  nombre: "Ampliación antes de ejecutar",
  descripcion: "Contrato ampliado en una parte grande de su monto cuando casi no se había pagado lo original.",
  parametros: PARAMETROS_B11,
  async ejecutar(session: Session, p: ParametrosB11) {
    // Prefiltro con el jornal más bajo de la tabla; el umbral de cada fecha se aplica en alertaB11.
    const minimo = p.jornalesMinimo * Math.min(...JORNAL_MINIMO.map((j) => j.gs));
    const r = await session.run(QUERY, { minimo, ampliacion: p.ampliacionMinima, pagado: p.pagadoMaximo, meses: p.mesesMinimos, excluidas: p.modalidadesExcluidas });
    return r.records.map((rec) => alertaB11(rec.toObject() as FilaB11, p)).filter((a): a is Alerta => a !== null);
  },
};
