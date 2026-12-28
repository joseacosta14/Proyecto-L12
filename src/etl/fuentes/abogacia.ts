/**
 * Registro de personas jurídicas y beneficiarios finales de la Abogacía del Tesoro
 * (datos.abogacia.gov.py, Ley 6446/2019). CSV con `;` en Latin-1.
 *
 * Cada fila de socios, directivos o beneficiarios finales se convierte en un vínculo
 * persona → empresa. Las personas físicas se identifican por su cédula (los
 * beneficiarios finales a veces vienen como "RUC", pero el número es la cédula sin DV),
 * así que se cruzan con los titulares del OCDS y con las nóminas de la SFP.
 * Un socio que es otra sociedad (RUC 80…) se guarda como persona jurídica.
 */

export type RolAbogacia = "socio" | "directivo" | "beneficiario_final";

export interface VinculoAbogacia {
  /** RUC de la empresa, sin DV. */
  ruc_numero: string;
  /** Cédula (persona física) o RUC sin DV (persona jurídica). */
  documento: string;
  tipo: "fisica" | "juridica";
  nombre: string;
  rol: RolAbogacia;
  /** Cargo (directivos) o cadena de control (beneficiarios finales). */
  detalle: string | null;
  porcentaje: number | null;
  /** Fecha de asunción o desde la que es beneficiario, en ISO, si se puede leer. */
  desde: string | null;
  nro_tramite: string | null;
}

/** Los RUC de personas jurídicas empiezan en 80.000.000; las cédulas no llegan ahí. */
const MIN_RUC_JURIDICO = 50_000_000;

/** Solo dígitos, sin DV: "4.461.625" → "4461625", "80093900-" → "80093900", "80073594-3" → "80073594". */
export function documentoAbogacia(crudo: string): string | null {
  const sinDv = crudo.trim().replace(/-\d?$/, "");
  const d = sinDv.replace(/[.\s]/g, "");
  if (!/^\d{3,9}$/.test(d)) return null;
  return d.replace(/^0+/, "") || null;
}

/** "24/4/2019", "11-10-2007" o "2019-04-24" → "2019-04-24". */
export function fechaAbogacia(crudo: string | undefined): string | null {
  const t = (crudo ?? "").trim();
  let m = t.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})/);
  if (m) {
    const [, d, mes, a] = m;
    return valida(+a, +mes, +d);
  }
  m = t.match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? valida(+m[1], +m[2], +m[3]) : null;
}

/** Solo fechas que existen ("31/4/2019" no) y de 1900 a 2100. */
function valida(a: number, mes: number, d: number): string | null {
  if (a < 1900 || a > 2100) return null;
  const f = new Date(Date.UTC(a, mes - 1, d));
  if (f.getUTCMonth() !== mes - 1 || f.getUTCDate() !== d) return null;
  return f.toISOString().slice(0, 10);
}

function porcentaje(crudo: string | undefined): number | null {
  const n = Number((crudo ?? "").replace(",", ".").replace("%", "").trim());
  return Number.isFinite(n) && n > 0 && n <= 100 ? n : null;
}

/**
 * Los síndicos controlan las cuentas, no la empresa, y uno mismo suele servir
 * a sociedades sin relación entre sí: no cuentan como vínculo.
 */
export function cargoCuenta(cargo: string): boolean {
  return !/s[ií]ndic/i.test(cargo);
}

/** Convierte una fila de cualquiera de los tres CSV. Devuelve null si está corrida o incompleta. */
export function vinculoAbogacia(f: Record<string, string>, rol: RolAbogacia): VinculoAbogacia | null {
  const ruc = (f.ruc_nro ?? "").trim();
  if (!/^\d{5,9}$/.test(ruc)) return null; // fila corrida por un ';' dentro de un campo
  const documento = documentoAbogacia(f.nro_documento ?? "");
  if (!documento || documento === ruc) return null;
  const nombre = (rol === "socio" ? f.denominacion_socio : f.nombres_apellidos)?.replace(/\s+/g, " ").trim();
  if (!nombre) return null;
  const cargo = (f.cargo ?? "").trim();
  if (rol === "directivo" && !cargoCuenta(cargo)) return null;
  return {
    ruc_numero: ruc.replace(/^0+/, ""),
    documento,
    tipo: Number(documento) >= MIN_RUC_JURIDICO ? "juridica" : "fisica",
    nombre: nombre.toUpperCase(),
    rol,
    detalle: rol === "directivo" ? cargo || null : rol === "beneficiario_final" ? (f.cadena_control ?? "").trim() || null : null,
    porcentaje: porcentaje(rol === "socio" ? f.porcentaje_capital : rol === "beneficiario_final" ? f.porcent_particip_sustantiva : undefined),
    desde: fechaAbogacia(rol === "directivo" ? f.fecha_asuncion : rol === "beneficiario_final" ? f.fecha_constitucion : undefined),
    nro_tramite: (f.nro_tramite ?? "").trim() || null,
  };
}
