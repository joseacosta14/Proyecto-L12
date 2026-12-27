/**
 * B6 · Pico de fin de año.
 *
 * Una institución concentra al final del año casi todas sus adjudicaciones.
 * Apurar compras para ejecutar el presupuesto antes del cierre reduce los
 * controles.
 *
 * En Paraguay el apuro es en octubre y noviembre, no en diciembre: en 2024
 * hubo 1.775 y 1.691 licitaciones adjudicadas esos meses contra 135 en
 * diciembre. Por eso se mide el último trimestre (`meses`), y como todo el
 * Estado se concentra ahí (mediana 40 %), los umbrales son altos.
 *
 * Cada licitación cuenta en el mes de su primera adjudicación no cancelada.
 * La consulta trae los totales por institución y año; la comparación con todo
 * el Estado se hace en `alertasB6`, que es pura.
 */
import type { Session } from "neo4j-driver";
import type { Alerta, Detector, Nivel } from "./tipos.js";
import { ADJUDICACION_CANCELADA, fmtGs, pct } from "./umbrales.js";

export interface ParametrosB6 {
  /** Primer año con datos completos: antes, solo están los procesos que se actualizaron después. */
  desdeAnio: number;
  /** Adjudicaciones mínimas de todo el Estado en el año siguiente para dar el año por completo. */
  minimoAnioSiguiente: number;
  /** Licitaciones adjudicadas mínimas de la institución en el año. */
  minimoAnual: number;
  /** Meses que cuentan como fin de año. */
  meses: number[];
  /** Parte del año en esos meses a partir de la cual se alerta, y para el nivel alto. */
  proporcionMedia: number;
  proporcionAlta: number;
  /** Además, al menos estas veces la proporción de todo el Estado ese año. */
  vecesGeneral: number;
}

export const PARAMETROS_B6: ParametrosB6 = {
  desdeAnio: 2024, minimoAnioSiguiente: 100, minimoAnual: 10, meses: [10, 11, 12], proporcionMedia: 0.8, proporcionAlta: 0.9, vecesGeneral: 1.5,
};

export interface FilaB6 {
  elementId: string;
  institucion_id: string;
  institucion: string | null;
  anio: number;
  n: number;
  n_fin: number;
  monto: number;
  monto_fin: number;
  /** Las licitaciones adjudicadas a fin de año (la alerta guarda las 25 de mayor monto). */
  licitaciones: { ocid: string; titulo: string | null; fecha_adjudicacion: string; monto: number | null }[];
  fuente: string | null;
}

const QUERY = `
MATCH (i:Institucion)-[:CONVOCA]->(l:Licitacion)-[:TIENE_ADJUDICACION]->(a:Adjudicacion)
WHERE a.fecha_adjudicacion IS NOT NULL AND NOT coalesce(a.estado, '') IN $canceladas
WITH i, l, min(a.fecha_adjudicacion) AS fecha,
     sum(CASE WHEN a.moneda = 'PYG' THEN a.monto_adjudicado ELSE 0 END) AS monto
WITH i, fecha.year AS anio, l, fecha, monto, fecha.month IN $meses AS fin
WITH i, anio, count(l) AS n, count(CASE WHEN fin THEN 1 END) AS n_fin,
     sum(monto) AS monto, sum(CASE WHEN fin THEN monto ELSE 0 END) AS monto_fin,
     collect(CASE WHEN fin THEN {ocid: l.ocid, titulo: l.titulo, fecha_adjudicacion: toString(fecha), monto: monto} END) AS fins
RETURN elementId(i) AS elementId, i.id_dncp AS institucion_id, i.nombre AS institucion, anio, n, n_fin, monto, monto_fin,
       fins AS licitaciones, i.fuente AS fuente
`;

const MESES = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];
const nombreMeses = (ms: number[]) => `${MESES[ms[0] - 1]} y ${MESES[ms[ms.length - 1] - 1]}`;

/** Compara cada institución-año con la proporción de fin de año de todo el Estado. Función pura. */
export function alertasB6(filas: FilaB6[], p: ParametrosB6 = PARAMETROS_B6): Alerta[] {
  const general = new Map<number, { n: number; fin: number }>();
  for (const f of filas) {
    const g = general.get(f.anio) ?? { n: 0, fin: 0 };
    g.n += f.n;
    g.fin += f.n_fin;
    general.set(f.anio, g);
  }
  const out: Alerta[] = [];
  for (const f of filas) {
    const g = general.get(f.anio)!;
    // Un año está completo si hay datos del año siguiente: el año en curso no se evalúa.
    // (Hay fechas futuras sueltas por errores de carga, por eso un mínimo y no "alguna".)
    const completo = (general.get(f.anio + 1)?.n ?? 0) >= p.minimoAnioSiguiente;
    if (f.anio < p.desdeAnio || !completo || f.n < p.minimoAnual) continue;
    const prop = f.n_fin / f.n;
    const propGeneral = g.fin / g.n;
    if (prop < p.proporcionMedia || prop < p.vecesGeneral * propGeneral) continue;

    const nivel: Nivel = prop >= p.proporcionAlta ? "alta" : "media";
    const motivos = [
      `${f.n_fin} de las ${f.n} licitaciones que ${f.institucion ?? f.institucion_id} adjudicó en ${f.anio} ` +
        `(${pct(prop)}) se adjudicaron entre ${nombreMeses(p.meses)}.`,
      `En todo el Estado, ese año, esos meses fueron el ${pct(propGeneral)} de las adjudicaciones.`,
    ];
    if (f.monto > 0) motivos.push(`En monto: ${fmtGs(f.monto_fin)} de ${fmtGs(f.monto)} (${pct(f.monto_fin / f.monto)}).`);
    motivos.push("Puede deberse a la llegada tardía de fondos: revisar las fechas de la planificación y del presupuesto.");

    const { elementId, fuente, licitaciones, ...resto } = f;
    const mayores = [...licitaciones].sort((a, b) => (b.monto ?? 0) - (a.monto ?? 0)).slice(0, 25);
    out.push({
      id: `B6:${f.institucion_id}:${f.anio}`,
      detector: "B6",
      titulo: `${pct(prop)} de las adjudicaciones de ${f.anio} a fin de año en ${f.institucion ?? f.institucion_id}`,
      nivel,
      motivos,
      sujeto: { tipo: "Institucion", clave: f.institucion_id, elementId },
      involucra: [],
      licitaciones: [],
      evidencia: { ...resto, proporcion: prop, proporcion_general: propGeneral, licitaciones: mayores },
      fuentes: fuente ? [fuente] : [],
    });
  }
  return out;
}

export const detectorB6: Detector<ParametrosB6> = {
  id: "B6",
  nombre: "Pico de fin de año",
  descripcion: "Institución que adjudica casi todo su año en el último trimestre.",
  parametros: PARAMETROS_B6,
  async ejecutar(session: Session, p: ParametrosB6) {
    const r = await session.run(QUERY, { canceladas: ADJUDICACION_CANCELADA, meses: p.meses });
    return alertasB6(r.records.map((rec) => rec.toObject() as FilaB6), p);
  },
};
