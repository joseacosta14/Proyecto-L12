/**
 * Filas planas que se cargan al grafo. Son independientes de OCDS:
 * cualquier otra fuente (SFP, TSJE, etc.) puede producir las mismas filas.
 */

export interface InstitucionRow {
  id_dncp: string;
  nombre: string | null;
  nivel_entidad: string | null;
  tipo_entidad: string | null;
  ruc: string | null;
  /**
   * Código del Presupuesto General de la Nación, "nivel.entidad" (de PY-PGN "2026.23.18").
   * La SFP usa los mismos números salvo en las municipalidades: ver src/etl/fuentes/entidades.ts.
   * Un código puede pasar de una entidad a otra entre años: el cruce verifica también el nombre.
   */
  codigo_pgn: string | null;
}

export interface EmpresaRow {
  ruc: string;
  razon_social: string | null;
  razon_social_normalizada: string;
  tipo_persona: "fisica" | "juridica" | "consorcio" | "extranjera" | "desconocido";
  tipo_entidad: string | null; // S.A., S.R.L., Persona Física…
  pais: string | null;
  departamento: string | null;
  ciudad: string | null;
  contacto_nombre: string | null; // sin documento: pista, no vínculo confirmado
  escala: string | null;
}

export interface PersonaTitularRow {
  documento: string;
  nombre_normalizado: string;
  ruc: string;
}

export interface DireccionRow {
  hash_direccion: string;
  texto_original: string;
  texto_normalizado: string;
  ciudad: string | null;
  departamento: string | null;
  ruc: string;
}

export interface ContactoRow {
  tipo: "telefono" | "email";
  valor: string;
  ruc: string;
}

/** Teléfono o email de una institución convocante (`contactPoint` de su parte en el OCDS, casi siempre la UOC). */
export interface ContactoInstitucionRow {
  tipo: "telefono" | "email";
  valor: string;
  id_dncp: string;
  /** Registro en el que la institución dio este contacto: para saber si es suyo o lo usó una vez. */
  ocid: string;
}

export interface LicitacionRow {
  ocid: string;
  id_llamado: string | null;
  titulo: string | null;
  estado: string | null;
  monto_estimado: number | null;
  moneda: string | null;
  fecha_publicacion: string | null;
  modalidad: string | null;
  metodo: string | null; // open | limited | direct | selective
  categoria: string | null;
  criterio_adjudicacion: string | null;
  duracion_ofertas_dias: number | null;
  fecha_fin_ofertas: string | null;
  numero_oferentes: number | null;
  n_protestas: number;
  /** Nombres de quienes protestaron (sin documento: solo para leer, no para cruzar). */
  protestantes: string[];
  n_contratos: number;
  monto_contratado: number | null;
  n_enmiendas: number;
  monto_enmiendas: number | null;
  /** Mayor cociente ampliaciones / monto del contrato entre los contratos de la licitación. */
  max_ampliacion_contrato: number | null;
  url: string | null;
  institucion_id: string | null;
}

export interface OfertaRow {
  ocid: string;
  ruc: string;
  monto_ofertado: number | null;
  moneda: string | null;
}

export interface AdjudicacionRow {
  id_adjudicacion: string; // ocid/award.id
  id_original: string;
  ocid: string;
  fecha_adjudicacion: string | null;
  /** Primera firma de un contrato de esta adjudicación (contracts[].dateSigned con su awardID). */
  fecha_firma_contrato: string | null;
  monto_adjudicado: number | null;
  moneda: string | null;
  estado: string | null;
  /** Contratos de esta adjudicación (por awardID), con sus montos y enmiendas sumados. */
  n_contratos: number;
  monto_contratado: number | null;
  monto_enmiendas: number | null;
  moneda_contrato: string | null;
  /**
   * Cada enmienda con monto, en listas paralelas (Neo4j no guarda listas de mapas):
   * fecha (ISO, día), monto, monto y firma ("" si falta) del contrato que enmienda,
   * lo pagado de ese contrato antes de la fecha y los pagos que tiene el contrato
   * en total. Ver `enmiendasDeContratos` (B11).
   */
  enmiendas_fecha: string[];
  enmiendas_monto: number[];
  enmiendas_contrato_monto: number[];
  enmiendas_contrato_firma: string[];
  enmiendas_pagado_antes: number[];
  enmiendas_n_pagos_contrato: number[];
}

export type ContratosAdjudicacion = Pick<AdjudicacionRow, "n_contratos" | "monto_contratado" | "monto_enmiendas" | "moneda_contrato"
  | "enmiendas_fecha" | "enmiendas_monto" | "enmiendas_contrato_monto" | "enmiendas_contrato_firma" | "enmiendas_pagado_antes" | "enmiendas_n_pagos_contrato">;

/** Una adjudicación sin contratos. */
export const SIN_CONTRATOS: ContratosAdjudicacion = {
  n_contratos: 0, monto_contratado: null, monto_enmiendas: null, moneda_contrato: null,
  enmiendas_fecha: [], enmiendas_monto: [], enmiendas_contrato_monto: [], enmiendas_contrato_firma: [], enmiendas_pagado_antes: [], enmiendas_n_pagos_contrato: [],
};

/** Pagos a un cobrador por los contratos de una adjudicación, sin repetidos (ver src/etl/ocds/pagos.ts). */
export interface CobroRow {
  id_adjudicacion: string;
  ruc: string;
  /** Nombre del cobrador en el pago: solo se usa si la empresa no está en el grafo. */
  razon_social: string | null;
  monto_pagado: number;
  /** Cada factura una vez, con su monto (o lo pagado si la factura no trae monto). */
  monto_facturado: number;
  /** Monedas de los pagos: si no coinciden con la del contrato, no se comparan los montos. */
  monedas: string[];
  n_pagos: number;
  n_facturas: number;
  primer_pago: string | null;
  ultimo_pago: string | null;
  /** Multas retenidas en los pagos. */
  multas: number;
  /** Mediana de días entre la factura y el pago. */
  dias_pago_mediana: number | null;
  contratos: string[];
}

export interface AdjudicadoRow {
  id_adjudicacion: string;
  ruc: string;
  monto: number | null;
}

/** Ítems de una adjudicación con el mismo código de catálogo, unidad, moneda y precio unitario, sumados. */
export interface ItemAdjudicadoRow {
  id_adjudicacion: string;
  /** Código del catálogo de la DNCP, nivel 5 ("56101502-9996"). */
  codigo: string;
  descripcion_catalogo: string | null;
  /** Código UNSPSC (8 dígitos) y su descripción, de additionalClassifications. */
  unspsc: string | null;
  unspsc_descripcion: string | null;
  unidad: string | null;
  cantidad: number;
  monto: number;
  precio_unitario: number;
  moneda: string | null;
  /** Cuántos ítems del OCDS se sumaron. */
  n_items: number;
}

export interface GraphBatch {
  instituciones: InstitucionRow[];
  empresas: EmpresaRow[];
  titulares: PersonaTitularRow[];
  direcciones: DireccionRow[];
  contactos: ContactoRow[];
  contactos_institucion: ContactoInstitucionRow[];
  licitaciones: LicitacionRow[];
  ofertas: OfertaRow[];
  adjudicaciones: AdjudicacionRow[];
  adjudicados: AdjudicadoRow[];
  items: ItemAdjudicadoRow[];
  cobros: CobroRow[];
}

export function emptyBatch(): GraphBatch {
  return {
    instituciones: [], empresas: [], titulares: [], direcciones: [], contactos: [], contactos_institucion: [],
    licitaciones: [], ofertas: [], adjudicaciones: [], adjudicados: [], items: [], cobros: [],
  };
}

/** Une varios lotes en uno (concatenación simple; MERGE resuelve los repetidos). */
export function mergeBatches(target: GraphBatch, src: GraphBatch): GraphBatch {
  for (const k of Object.keys(target) as (keyof GraphBatch)[]) {
    (target[k] as unknown[]).push(...(src[k] as unknown[]));
  }
  return target;
}

export function batchSize(b: GraphBatch): number {
  return Object.values(b).reduce((n, arr) => n + arr.length, 0);
}
