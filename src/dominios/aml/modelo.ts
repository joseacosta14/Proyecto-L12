/**
 * Dominio AML (prevención de lavado de dinero): modelo del grafo, parámetros
 * comunes y esquema.
 *
 *   (:Cliente {id, tipo, nombre, documento, ruc, actividad, ingreso_mensual, pep, alta})
 *   (:Cuenta {id, banco, tipo, moneda, apertura, externa})
 *   (:Cliente)-[:TITULAR_DE]->(:Cuenta)
 *   (:Cuenta)-[:TRANSFIERE {id, monto, moneda, monto_gs, fecha}]->(:Cuenta)
 *   (:Cliente)-[:DEPOSITA_EFECTIVO {id, monto, moneda, monto_gs, fecha, sucursal}]->(:Cuenta)
 *   (:Cliente)-[:TIENE_CONTACTO]->(:Contacto)       nodos compartidos con la DNCP
 *   (:Cliente)-[:RESIDE_EN]->(:Direccion)           ídem
 *   (:Cliente)-[:ES_EMPRESA]->(:Empresa)            por RUC: el cliente es proveedor (DNCP)
 *   (:Cliente)-[:ES_PERSONA]->(:Persona)            por cédula: funcionario, declarante, PEP (SFP, Contraloría)
 *
 * Los contactos y direcciones son los mismos nodos que usa la DNCP, con otras
 * relaciones (TIENE_CONTACTO, RESIDE_EN): así un cliente que comparte teléfono
 * con un proveedor del Estado queda a un salto, sin que los detectores de la
 * DNCP vean clientes.
 */
export interface ClienteAml {
  id: string;
  tipo: "fisica" | "juridica";
  nombre: string;
  /** Cédula (solo dígitos si es paraguaya). */
  documento: string | null;
  ruc: string | null;
  actividad: string | null;
  /** Ingreso o facturación mensual declarada al abrir la relación (perfil del cliente), en guaraníes. */
  ingreso_mensual: number | null;
  /** Declarado PEP por el sujeto obligado (además de lo que diga la Contraloría). */
  pep: boolean;
  alta: string | null;
  telefonos: string[];
  emails: string[];
  direccion: { hash: string; texto_original: string; texto_normalizado: string; ciudad: string | null } | null;
}

export interface CuentaAml {
  id: string;
  titulares: string[];
  banco: string | null;
  tipo: string | null;
  moneda: string;
  apertura: string | null;
  /** Cuenta de otra entidad: se ve el movimiento, no el titular. */
  externa: boolean;
}

export interface MovimientoAml {
  id: string;
  tipo: "transferencia" | "efectivo";
  /** Cuenta de origen (transferencias). */
  origen: string | null;
  destino: string;
  /** Cliente que deposita (efectivo). */
  depositante: string | null;
  monto: number;
  moneda: string;
  /** Monto en guaraníes con el tipo de cambio de los parámetros. */
  monto_gs: number;
  /** ISO 8601 con hora. */
  fecha: string;
  sucursal: string | null;
}

export interface ParametrosAml {
  /** Umbral de reporte de operaciones en efectivo, en dólares. */
  umbralEfectivoUsd: number;
  /** Guaraníes por unidad de cada moneda. Aproximado: ajustarlo al período de los datos. */
  tipoCambio: Record<string, number>;
}

/**
 * El umbral de USD 10.000 es el de reporte de operaciones en efectivo de la
 * SEPRELAD; hay que confirmarlo contra la resolución vigente para el sujeto
 * obligado. El tipo de cambio es una aproximación para pasar a guaraníes.
 */
export const PARAMETROS_AML: ParametrosAml = { umbralEfectivoUsd: 10_000, tipoCambio: { PYG: 1, USD: 7_300 } };

export const umbralGs = (p: ParametrosAml = PARAMETROS_AML) => p.umbralEfectivoUsd * p.tipoCambio.USD;

/** Monto en guaraníes, o null si la moneda no está en la tabla. */
export function aGs(monto: number, moneda: string, p: ParametrosAml = PARAMETROS_AML): number | null {
  const tc = p.tipoCambio[moneda.toUpperCase()];
  return tc ? Math.round(monto * tc) : null;
}

export const ESQUEMA_AML: string[] = [
  "CREATE CONSTRAINT cliente_id IF NOT EXISTS FOR (c:Cliente) REQUIRE c.id IS UNIQUE",
  "CREATE CONSTRAINT cuenta_id IF NOT EXISTS FOR (c:Cuenta) REQUIRE c.id IS UNIQUE",
  "CREATE INDEX transfiere_id IF NOT EXISTS FOR ()-[r:TRANSFIERE]-() ON (r.id)",
  "CREATE INDEX transfiere_monto IF NOT EXISTS FOR ()-[r:TRANSFIERE]-() ON (r.monto_gs)",
  "CREATE INDEX efectivo_id IF NOT EXISTS FOR ()-[r:DEPOSITA_EFECTIVO]-() ON (r.id)",
  "CREATE INDEX cliente_riesgo IF NOT EXISTS FOR (c:Cliente) ON (c.riesgo_puntaje)",
  "CREATE INDEX cliente_documento IF NOT EXISTS FOR (c:Cliente) ON (c.documento)",
  "CREATE FULLTEXT INDEX busqueda_clientes IF NOT EXISTS FOR (c:Cliente) ON EACH [c.nombre]",
];

export const fmtGs = (n: number | null | undefined) =>
  typeof n === "number" ? `${n.toLocaleString("es-PY", { maximumFractionDigits: 0 })} Gs` : "monto desconocido";

export const pct = (x: number) => `${(x * 100).toLocaleString("es-PY", { maximumFractionDigits: 0 })} %`;

/** Días entre dos fechas ISO (b − a). */
export const dias = (a: string, b: string) => (Date.parse(b) - Date.parse(a)) / 86_400_000;
