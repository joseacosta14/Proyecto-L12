/**
 * Nómina mensual de funcionarios de la SFP: https://datos.sfp.gov.py/data/funcionarios/download
 * Un zip por mes (`funcionarios_AAAA_M.csv.zip`) con un CSV en Latin-1 y una
 * fila por funcionario, entidad y concepto de pago (salario, horas extra…).
 *
 * Solo se usan las filas de las cédulas que ya están en el grafo (proveedores
 * persona física): el sistema no guarda la nómina completa. De cada fila se
 * toman la entidad, el cargo y el tipo de vínculo; no se guardan salarios,
 * fechas de nacimiento ni correos.
 */
import { normalizeName } from "../normalize.js";

export const NIVEL_MUNICIPAL = 30;

export const FUENTE_SFP = "SFP · Nómina de funcionarios públicos (datos.sfp.gov.py)";

export interface FilaSfp {
  documento: string;
  mes: string; // "AAAA-MM"
  codigo: string; // "nivel.entidad", el mismo que el PGN
  nivel: string;
  nivel_nombre: string;
  entidad_nombre: string;
  oee: string | null;
  cargo: string | null;
  estado: string | null; // PERMANENTE | CONTRATADO | COMISIONADO
  nombre: string;
}

export function filaSfp(r: Record<string, string>): FilaSfp | null {
  // Los cargos vacantes vienen con documento "VAC2424005" y nombre "VACANTE": quitar las letras
  // dejaría una cédula real ("2424005"). Solo se aceptan documentos numéricos (con puntos o espacios).
  const crudo = (r.documento ?? "").trim().replace(/[.\s]/g, "");
  if (!/^\d+$/.test(crudo) || /\bVACANTE\b/i.test(`${r.nombres ?? ""} ${r.apellidos ?? ""}`)) return null;
  const documento = crudo.replace(/^0+/, "");
  const anio = Number(r.anho), mes = Number(r.mes), nivel = Number(r.nivel), entidad = Number(r.entidad), oee = Number(r.oee);
  if (!documento || !anio || !mes || !r.nivel || !r.entidad || !Number.isFinite(nivel) || !Number.isFinite(entidad)) return null;
  // En las municipalidades la SFP pone el departamento como entidad y la municipalidad como OEE;
  // el PGN del OCDS usa 30.<municipalidad>.
  const municipal = nivel === NIVEL_MUNICIPAL && Number.isFinite(oee) && r.oee !== "";
  return {
    documento,
    mes: `${anio}-${String(mes).padStart(2, "0")}`,
    codigo: municipal ? `${nivel}.${oee}` : `${nivel}.${entidad}`,
    nivel: String(nivel),
    nivel_nombre: r.descripcion_nivel?.trim() ?? "",
    entidad_nombre: (municipal ? r.descripcion_oee : r.descripcion_entidad)?.trim() ?? "",
    oee: r.descripcion_oee?.trim() || null,
    cargo: (r.cargo || r.funcion)?.trim() || null,
    estado: r.estado?.trim().toUpperCase() || null,
    nombre: normalizeName(`${r.nombres ?? ""} ${r.apellidos ?? ""}`),
  };
}

/** Lo que se guarda en la relación TRABAJA_EN de una persona con una entidad. */
export interface VinculoSfp {
  documento: string;
  codigo: string;
  meses: string[];
  cargos: string[];
  estados: string[];
  oees: string[];
  nombre_sfp: string;
}

/** Agrupa filas por persona y entidad. Varias filas del mismo mes (conceptos de pago) cuentan una vez. */
export class AcumuladorSfp {
  readonly vinculos = new Map<string, { documento: string; codigo: string; meses: Set<string>; cargos: Set<string>; estados: Set<string>; oees: Set<string>; nombre: string }>();
  /** Entidades de la nómina, con los meses en que la SFP publicó su nómina. */
  readonly entidades = new Map<string, { codigo: string; nivel: string; nivel_nombre: string; nombre: string; meses: Set<string>; ultimo_mes: string }>();

  agregar(f: FilaSfp, documentosBuscados: Set<string>): void {
    let e = this.entidades.get(f.codigo);
    if (!e) {
      e = { codigo: f.codigo, nivel: f.nivel, nivel_nombre: f.nivel_nombre, nombre: f.entidad_nombre, meses: new Set(), ultimo_mes: f.mes };
      this.entidades.set(f.codigo, e);
    }
    e.meses.add(f.mes);
    // El nombre más reciente gana (las entidades cambian de nombre: Educación y Cultura → y Ciencias).
    if (f.mes > e.ultimo_mes) { e.ultimo_mes = f.mes; e.nombre = f.entidad_nombre; }
    if (!documentosBuscados.has(f.documento)) return;
    const k = `${f.documento}|${f.codigo}`;
    let v = this.vinculos.get(k);
    if (!v) {
      v = { documento: f.documento, codigo: f.codigo, meses: new Set(), cargos: new Set(), estados: new Set(), oees: new Set(), nombre: f.nombre };
      this.vinculos.set(k, v);
    }
    v.meses.add(f.mes);
    if (f.cargo) v.cargos.add(f.cargo);
    if (f.estado) v.estados.add(f.estado);
    if (f.oee) v.oees.add(f.oee);
  }

  filas(): VinculoSfp[] {
    return [...this.vinculos.values()].map((v) => ({
      documento: v.documento, codigo: v.codigo,
      meses: [...v.meses].sort(), cargos: [...v.cargos].sort(), estados: [...v.estados].sort(), oees: [...v.oees].sort(),
      nombre_sfp: v.nombre,
    }));
  }
}
