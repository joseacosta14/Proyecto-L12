/**
 * D4 · Cambio de poder.
 *
 * Una empresa vinculada a una autoridad (PEP, por el cargo que declaró a la
 * Contraloría) empieza a ganar, o gana mucho más, en la institución de esa
 * autoridad después de que asume. Compara las adjudicaciones de la empresa en
 * esa institución en los `mesesVentana` meses antes y después de la fecha de
 * inicio del cargo.
 *
 * Solo se evalúan los cargos cuya ventana anterior entra entera en el período
 * cubierto por los datos cargados: sin datos de antes, "no ganaba" no se puede
 * afirmar. Con el OCDS de 2024 a 2026 eso deja afuera a las autoridades que
 * asumieron antes de 2025 (por ejemplo, las municipales de 2021 y las
 * nacionales de 2023); cargar el histórico 2011–2023 amplía el detector.
 * Como los años pueden estar cargados a medias, además se exige que la propia
 * institución tenga adjudicaciones antes: si su ritmo mensual antes es menor que
 * `minActividadAntes` veces el de después, faltan datos (o es un gasto nuevo) y
 * no se compara.
 *
 * Niveles:
 * - alta: no ganaba nada antes y después ganó al menos `minAdjudicacionesAlta`
 *   veces; la autoridad (o el propio proveedor) es dueña, socia o directiva.
 * - media: no ganaba antes (vínculo de un familiar o menos adjudicaciones), o
 *   el ritmo mensual se multiplicó por `factor` con un vínculo propio.
 * - baja: el ritmo se multiplicó por `factor` con el vínculo de un familiar.
 * Baja un nivel si la razón social tiene una sola palabra distintiva.
 */
import type { Session } from "neo4j-driver";
import { esControl } from "../etl/fuentes/contraloria.js";
import {
  cargosDe, QUERY_DECLARANTES, relacionDe, textoVinculo, vinculoPrincipal,
  type AdjudicacionD, type CargoD, type FilaDeclarante, type VinculoD,
} from "./declaraciones.js";
import type { Alerta, Detector, Nivel } from "./tipos.js";
import { ADJUDICACION_CANCELADA, bajarNivel, fmtGs } from "./umbrales.js";

export interface ParametrosD4 {
  mesesVentana: number;
  /** Meses mínimos observados después de asumir. */
  mesesMinimosDespues: number;
  factor: number;
  minAdjudicacionesDespues: number;
  minAdjudicacionesAlta: number;
  /** Monto mínimo adjudicado después de asumir, en guaraníes. */
  montoMinimoDespues: number;
  /** Ritmo mínimo de adjudicaciones de la institución antes, como parte del de después. */
  minActividadAntes: number;
}

export const PARAMETROS_D4: ParametrosD4 = {
  mesesVentana: 12,
  mesesMinimosDespues: 6,
  factor: 3,
  minAdjudicacionesDespues: 2,
  minAdjudicacionesAlta: 3,
  montoMinimoDespues: 50_000_000,
  minActividadAntes: 0.5,
};

export interface Cobertura {
  desde: string;
  hasta: string;
  /** Adjudicaciones de cada institución (id_dncp) por mes ("2024-03"), a cualquier proveedor. */
  actividad?: Record<string, Record<string, number>>;
}

/** Adjudicaciones de las instituciones en los meses de `desde` (incluido) a `hasta` (excluido). */
export function actividadEntre(cob: Cobertura, ids: string[], desde: string, hasta: string): number {
  const d = desde.slice(0, 7), h = hasta.slice(0, 7);
  let n = 0;
  for (const id of ids) for (const [mes, c] of Object.entries(cob.actividad?.[id] ?? {})) if (mes >= d && mes < h) n += c;
  return n;
}

/** Suma meses a una fecha ISO (día 1 del mes resultante si cae fuera). */
export function sumarMeses(fecha: string, meses: number): string {
  const [y, m, d] = fecha.slice(0, 10).split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1 + meses, 1));
  const ultimo = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, 0)).getUTCDate();
  return `${t.getUTCFullYear()}-${String(t.getUTCMonth() + 1).padStart(2, "0")}-${String(Math.min(d, ultimo)).padStart(2, "0")}`;
}

const mesesEntreFechas = (a: string, b: string) => {
  const [ya, ma, da] = a.split("-").map(Number), [yb, mb, db] = b.split("-").map(Number);
  return (yb - ya) * 12 + (mb - ma) + (db - da) / 30;
};

export interface CambioD4 {
  documento: string;
  nombre: string | null;
  ruc: string;
  razon_social: string | null;
  empresa_element_id: string;
  vinculo: VinculoD;
  cargo: Omit<CargoD, "observacion">;
  antes: { desde: string; hasta: string; adjudicaciones: number; monto: number };
  despues: { desde: string; hasta: string; adjudicaciones: number; monto: number };
  licitaciones: AdjudicacionD[];
  /** Las adjudicaciones posteriores al cargo: son las que suman en el puntaje. */
  ocids_despues: string[];
}

/** Cambios de patrón de las empresas de una autoridad en su institución. Función pura. */
export function cambiosD4(f: FilaDeclarante, cob: Cobertura, p: ParametrosD4 = PARAMETROS_D4): (CambioD4 & { nivel: Nivel; motivos: string[] })[] {
  const out: (CambioD4 & { nivel: Nivel; motivos: string[] })[] = [];
  const cargos = cargosDe(f).filter((c) => c.pep && c.desde && c.instituciones.length);
  for (const c of cargos) {
    const inicio = c.desde!;
    const antesDesde = sumarMeses(inicio, -p.mesesVentana);
    if (antesDesde < cob.desde) continue;
    let despuesHasta = sumarMeses(inicio, p.mesesVentana);
    if (c.hasta && c.hasta < despuesHasta) despuesHasta = c.hasta;
    if (cob.hasta < despuesHasta) despuesHasta = cob.hasta;
    const mesesDespues = mesesEntreFechas(inicio, despuesHasta);
    if (mesesDespues < p.mesesMinimosDespues) continue;
    if (cob.actividad) {
      const instAntes = actividadEntre(cob, c.instituciones, antesDesde, inicio) / p.mesesVentana;
      const instDespues = actividadEntre(cob, c.instituciones, inicio, sumarMeses(despuesHasta, 1)) / mesesDespues;
      if (instAntes < p.minActividadAntes * instDespues) continue;
    }

    for (const e of f.empresas) {
      const control = e.vinculos.filter((v) => esControl(v.rol_tipo));
      if (!control.length) continue;
      const v = vinculoPrincipal(control);
      const enInst = e.adjudicaciones.filter((a) => c.instituciones.includes(a.id_dncp));
      const antes = enInst.filter((a) => a.fecha >= antesDesde && a.fecha < inicio);
      const despues = enInst.filter((a) => a.fecha >= inicio && a.fecha <= despuesHasta);
      const montoAntes = antes.reduce((s, a) => s + (a.monto ?? 0), 0);
      const montoDespues = despues.reduce((s, a) => s + (a.monto ?? 0), 0);
      if (despues.length < p.minAdjudicacionesDespues || montoDespues < p.montoMinimoDespues) continue;
      const ritmoAntes = montoAntes / p.mesesVentana, ritmoDespues = montoDespues / mesesDespues;
      const nuevo = antes.length === 0;
      if (!nuevo && ritmoDespues < p.factor * ritmoAntes) continue;

      const propio = relacionDe(v) === "propio_control";
      let nivel: Nivel = nuevo ? (propio && despues.length >= p.minAdjudicacionesAlta ? "alta" : "media") : (propio ? "media" : "baja");
      const motivos: string[] = [];
      const nombre = f.nombre ?? f.documento;
      const razon = e.razon_social ?? e.ruc;
      motivos.push(`${nombre} declaró el cargo ${c.cargo} en ${c.institucion} desde ${inicio}${c.hasta ? ` hasta ${c.hasta}` : c.hasta_ilegible ? ` (fecha de fin ilegible: "${c.hasta_ilegible}")` : ""}. En la declaración ${textoVinculo(v)}.`);
      motivos.push(nuevo
        ? `${razon} no ganó en esa institución en los ${p.mesesVentana} meses anteriores y en los ${Math.round(mesesDespues)} meses siguientes ganó ${despues.length} vez/veces por ${fmtGs(montoDespues)}.`
        : `${razon} pasó de ${antes.length} adjudicación(es) por ${fmtGs(montoAntes)} en los ${p.mesesVentana} meses anteriores a ${despues.length} por ${fmtGs(montoDespues)} en los ${Math.round(mesesDespues)} siguientes (${(ritmoDespues / Math.max(ritmoAntes, 1)).toFixed(1)} veces el ritmo mensual).`);
      if (v.seccion !== "titular" && (v.palabras ?? 2) < 2) {
        nivel = bajarNivel(nivel);
        motivos.push(`"${v.nombre_declarado}" tiene una sola palabra distintiva: puede ser otra empresa con un nombre parecido. El nivel baja.`);
      }
      if (v.seccion !== "titular") motivos.push("La empresa se unió por su razón social exacta (el portal oculta los RUC declarados): verificar en la declaración.");
      motivos.push(`Período con datos: ${cob.desde} a ${cob.hasta}. Un cambio así también puede deberse a nuevas necesidades de la institución: comparar con los demás proveedores del rubro.`);
      const { observacion, ...cargo } = c;
      out.push({
        documento: f.documento, nombre: f.nombre, ruc: e.ruc, razon_social: e.razon_social, empresa_element_id: e.elementId,
        vinculo: v, cargo,
        antes: { desde: antesDesde, hasta: inicio, adjudicaciones: antes.length, monto: montoAntes },
        despues: { desde: inicio, hasta: despuesHasta, adjudicaciones: despues.length, monto: montoDespues },
        licitaciones: [...antes, ...despues].sort((a, b) => a.fecha.localeCompare(b.fecha)),
        ocids_despues: despues.map((a) => a.ocid),
        nivel, motivos,
      });
    }
  }
  return out;
}

export function alertasD4(f: FilaDeclarante, cob: Cobertura, p: ParametrosD4 = PARAMETROS_D4): Alerta[] {
  return cambiosD4(f, cob, p).map(({ nivel, motivos, empresa_element_id, ocids_despues, ...c }) => ({
    id: `D4:${c.documento}:${c.ruc}:${c.cargo.instituciones[0]}`,
    detector: "D4",
    titulo: `Cambio de poder: ${c.razon_social ?? c.ruc} en ${c.cargo.institucion}`,
    nivel,
    motivos,
    sujeto: { tipo: "Empresa", clave: c.ruc, elementId: empresa_element_id },
    involucra: [c.ruc],
    licitaciones: ocids_despues,
    evidencia: { ...c, cobertura: cob, licitaciones: c.licitaciones.slice(0, 40) },
    fuentes: f.fuentes,
  }));
}

const QUERY_COBERTURA = `
MATCH (a:Adjudicacion) WHERE a.fecha_adjudicacion IS NOT NULL
  AND a.fecha_adjudicacion.year >= 2000 AND a.fecha_adjudicacion.year <= 2035
WITH percentileDisc(a.fecha_adjudicacion.epochMillis, 0.005) AS d, percentileDisc(a.fecha_adjudicacion.epochMillis, 0.995) AS h
RETURN toString(date(datetime({epochMillis: d}))) AS desde, toString(date(datetime({epochMillis: h}))) AS hasta
`;

const QUERY_ACTIVIDAD = `
MATCH (i:Institucion)-[:CONVOCA]->(:Licitacion)-[:TIENE_ADJUDICACION]->(a:Adjudicacion)
WHERE a.fecha_adjudicacion IS NOT NULL AND NOT coalesce(a.estado, '') IN $canceladas
WITH i.id_dncp AS id, substring(toString(a.fecha_adjudicacion), 0, 7) AS mes, count(*) AS n
RETURN id, collect([mes, n]) AS meses
`;

export const detectorD4: Detector<ParametrosD4> = {
  id: "D4",
  nombre: "Cambio de poder",
  descripcion: "Empresa vinculada a una autoridad que empieza a ganar, o gana mucho más, en su institución después de que asume.",
  parametros: PARAMETROS_D4,
  async ejecutar(session: Session, p: ParametrosD4) {
    const [c] = (await session.run(QUERY_COBERTURA)).records.map((r) => r.toObject() as Cobertura);
    if (!c?.desde) return [];
    const act = await session.run(QUERY_ACTIVIDAD, { canceladas: ADJUDICACION_CANCELADA });
    c.actividad = Object.fromEntries(act.records.map((r) => [String(r.get("id")), Object.fromEntries(r.get("meses") as [string, number][])]));
    const r = await session.run(QUERY_DECLARANTES, { pep: true, canceladas: ADJUDICACION_CANCELADA });
    return r.records.flatMap((x) => alertasD4(x.toObject() as FilaDeclarante, c, p));
  },
};
