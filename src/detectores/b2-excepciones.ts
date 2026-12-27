/**
 * B2 · Abuso de excepciones.
 *
 * Una institución contrata por vía de la excepción (sin concurso) una parte
 * de su gasto mucho mayor que instituciones de su mismo nivel. La excepción
 * es legal para urgencias o proveedores únicos; usarla de forma habitual
 * evita la competencia.
 *
 * La consulta trae los totales de cada institución; la comparación con sus
 * pares (mismo `nivel_entidad`) se hace en `alertasB2`, que es pura.
 */
import type { Session } from "neo4j-driver";
import type { Alerta, Detector, Nivel } from "./tipos.js";
import { fmtGs, mediana, MODALIDADES_EXCEPCION, pct } from "./umbrales.js";

export interface ParametrosB2 {
  modalidades: string[];
  /** Licitaciones mínimas de la institución para compararla. */
  minimoLicitaciones: number;
  /** Licitaciones por excepción mínimas para alertar. */
  minimoExcepciones: number;
  /** Parte del monto o de las licitaciones por excepción a partir de la cual se alerta, y para el nivel alto. */
  proporcionMedia: number;
  proporcionAlta: number;
  /** Además, la proporción debe ser al menos estas veces la mediana de sus pares. */
  vecesPares: number;
}

export const PARAMETROS_B2: ParametrosB2 = {
  modalidades: MODALIDADES_EXCEPCION,
  minimoLicitaciones: 10,
  minimoExcepciones: 3,
  proporcionMedia: 0.15,
  proporcionAlta: 0.4,
  vecesPares: 3,
};

export interface LicitacionB2 {
  ocid: string;
  titulo: string | null;
  modalidad: string;
  fecha_publicacion: string | null;
  monto_estimado: number | null;
}

export interface FilaB2 {
  elementId: string;
  institucion_id: string;
  institucion: string | null;
  nivel_entidad: string | null;
  n_licitaciones: number;
  n_excepcion: number;
  monto_total: number;
  monto_excepcion: number;
  /** Las licitaciones por excepción de mayor monto (hasta 25). */
  licitaciones: LicitacionB2[];
  fuente: string | null;
}

const QUERY = `
MATCH (i:Institucion)-[:CONVOCA]->(l:Licitacion)
WHERE NOT coalesce(l.estado, '') IN ['planning', 'Anulada o Cancelada']
WITH i, l, CASE WHEN l.moneda = 'PYG' AND l.monto_estimado > 0 THEN l.monto_estimado ELSE 0 END AS monto,
     l.modalidad IN $modalidades AS exc
WITH i, count(l) AS n_licitaciones, sum(monto) AS monto_total,
     count(CASE WHEN exc THEN 1 END) AS n_excepcion, sum(CASE WHEN exc THEN monto ELSE 0 END) AS monto_excepcion,
     collect(CASE WHEN exc THEN l END) AS excs
WHERE n_licitaciones >= $minimo
CALL (excs) {
  UNWIND excs AS l
  WITH l ORDER BY l.monto_estimado DESC LIMIT 25
  RETURN collect(l {.ocid, .titulo, .modalidad, .monto_estimado, fecha_publicacion: toString(l.fecha_publicacion)}) AS licitaciones
}
RETURN elementId(i) AS elementId, i.id_dncp AS institucion_id, i.nombre AS institucion, i.nivel_entidad AS nivel_entidad,
       n_licitaciones, n_excepcion, monto_total, monto_excepcion, licitaciones, i.fuente AS fuente
`;

const proporcionMonto = (f: FilaB2) => (f.monto_total > 0 ? f.monto_excepcion / f.monto_total : 0);
const proporcionCantidad = (f: FilaB2) => (f.n_licitaciones > 0 ? f.n_excepcion / f.n_licitaciones : 0);
/** La mayor de las dos: una institución puede abusar con muchas excepciones chicas o con pocas muy grandes. */
const proporcion = (f: FilaB2) => Math.max(proporcionMonto(f), proporcionCantidad(f));

/** Compara cada institución con las de su mismo nivel y devuelve las alertas. Función pura. */
export function alertasB2(filas: FilaB2[], p: ParametrosB2 = PARAMETROS_B2): Alerta[] {
  const porNivel = new Map<string, FilaB2[]>();
  for (const f of filas) {
    const k = f.nivel_entidad ?? "sin nivel";
    porNivel.set(k, [...(porNivel.get(k) ?? []), f]);
  }
  const out: Alerta[] = [];
  for (const f of filas) {
    const prop = proporcion(f);
    // Pares: las otras instituciones del mismo nivel (sin contarse a sí misma).
    const pares = (porNivel.get(f.nivel_entidad ?? "sin nivel") ?? []).filter((x) => x !== f).map(proporcion);
    const medPares = mediana(pares) ?? 0;
    if (f.n_excepcion < p.minimoExcepciones || prop < p.proporcionMedia) continue;
    if (medPares > 0 && prop < p.vecesPares * medPares) continue;

    const nivel: Nivel = prop >= p.proporcionAlta ? "alta" : "media";
    const motivos = [
      `${f.institucion ?? f.institucion_id} contrató por vía de la excepción ${f.n_excepcion} de sus ${f.n_licitaciones} ` +
        `licitaciones (${pct(proporcionCantidad(f))}) y ${pct(proporcionMonto(f))} del monto estimado ` +
        `(${fmtGs(f.monto_excepcion)} de ${fmtGs(f.monto_total)}).`,
      `La mediana de las otras ${pares.length} instituciones de su nivel (${f.nivel_entidad ?? "sin nivel"}) es ${pct(medPares)}.`,
    ];
    if (nivel === "alta") motivos.unshift(`${pct(p.proporcionAlta)} o más sin concurso, en monto o en cantidad.`);
    motivos.push("La excepción es legal en urgencias o con un proveedor único: revisar la justificación de cada una.");

    const { elementId, fuente, ...resto } = f;
    out.push({
      id: `B2:${f.institucion_id}`,
      detector: "B2",
      titulo: `Contratación por excepción frecuente en ${f.institucion ?? f.institucion_id}`,
      nivel,
      motivos,
      sujeto: { tipo: "Institucion", clave: f.institucion_id, elementId },
      involucra: [],
      licitaciones: [],
      evidencia: { ...resto, proporcion_monto: proporcionMonto(f), proporcion_cantidad: proporcionCantidad(f), mediana_pares: medPares, n_pares: pares.length },
      fuentes: fuente ? [fuente] : [],
    });
  }
  return out;
}

export const detectorB2: Detector<ParametrosB2> = {
  id: "B2",
  nombre: "Abuso de excepciones",
  descripcion: "Institución que contrata por vía de la excepción mucho más que sus pares.",
  parametros: PARAMETROS_B2,
  async ejecutar(session: Session, p: ParametrosB2) {
    const r = await session.run(QUERY, { modalidades: p.modalidades, minimo: p.minimoLicitaciones });
    return alertasB2(r.records.map((rec) => rec.toObject() as FilaB2), p);
  },
};
