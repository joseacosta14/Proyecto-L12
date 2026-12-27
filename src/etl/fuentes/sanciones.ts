/**
 * Sanciones a proveedores de la DNCP (inhabilitaciones y amonestaciones).
 *
 * La DNCP las publica en su buscador de proveedores sancionados
 * (contrataciones.gov.py), que no responde desde la máquina de desarrollo y
 * no tiene copia en el OCP Data Registry. Hasta tener acceso directo, la
 * carga lee un CSV exportado a mano. Las columnas se reconocen por nombre
 * (sin importar mayúsculas ni el orden) y el separador puede ser coma o punto
 * y coma:
 *
 *   ruc            RUC con o sin DV ("80012345-6" o "80012345")      obligatoria
 *   tipo           "Inhabilitación", "Amonestación", …                obligatoria
 *   desde          inicio de la sanción (AAAA-MM-DD o DD/MM/AAAA)     obligatoria
 *   hasta          fin (vacío si es por tiempo indeterminado)
 *   resolucion     número de resolución de la DNCP
 *   levantada      fecha en que se revocó o se rehabilitó al proveedor antes del fin
 *   razon_social, motivo, url                                         opcionales
 *
 * Se aceptan también los nombres alternativos de ALIAS.
 *
 * También lee las páginas de la API v3 de la DNCP (`search/suppliers`, filtradas por tipo de
 * sanción), que traen los eventos de cada sanción: ver `sancionesApi`.
 */
import { createHash } from "node:crypto";
import { normalizeRuc } from "../normalize.js";

export type TipoSancion = "inhabilitacion" | "amonestacion" | "otra";

export interface SancionRow {
  id: string;
  ruc: string;
  razon_social: string | null;
  tipo: TipoSancion;
  tipo_original: string;
  desde: string;
  hasta: string | null;
  resolucion: string | null;
  motivo: string | null;
  url: string | null;
  /** Desde este día la sanción ya no rige: se revocó o se rehabilitó al proveedor (p. ej. por medida cautelar). */
  levantada: string | null;
  levantada_motivo: string | null;
}

const ALIAS: Record<keyof Omit<SancionRow, "id" | "tipo_original" | "levantada_motivo">, string[]> = {
  ruc: ["ruc", "ruc_proveedor", "proveedor_ruc", "ruc proveedor"],
  razon_social: ["razon_social", "razon social", "proveedor", "nombre", "razón social"],
  tipo: ["tipo", "tipo_sancion", "tipo sancion", "tipo de sanción", "tipo de sancion", "sancion", "sanción"],
  desde: ["desde", "fecha_desde", "fecha_inicio", "vigencia_desde", "inicio", "fecha inicio", "fecha desde"],
  hasta: ["hasta", "fecha_hasta", "fecha_fin", "vigencia_hasta", "fin", "fecha fin", "fecha hasta"],
  resolucion: ["resolucion", "resolución", "nro_resolucion", "numero_resolucion", "nro. resolución"],
  motivo: ["motivo", "descripcion", "descripción", "causa"],
  url: ["url", "enlace", "link"],
  levantada: ["levantada", "fecha_levantada", "revocada", "fecha_revocacion", "habilitada"],
};

function campo(fila: Record<string, string>, k: keyof typeof ALIAS): string | null {
  for (const a of ALIAS[k]) {
    const v = fila[a];
    if (v !== undefined && v.trim() !== "") return v.trim();
  }
  return null;
}

/** "31/12/2024" o "2024-12-31" (con o sin hora) → "2024-12-31". */
export function fechaSancion(s: string | null): string | null {
  if (!s) return null;
  let m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  if (m) return `${m[3]}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}`;
  return null;
}

export function tipoSancion(s: string): TipoSancion {
  const t = s.normalize("NFD").replace(/[̀-ͯ]/g, "").toUpperCase();
  if (t.includes("INHABILIT")) return "inhabilitacion";
  if (t.includes("AMONEST") || t.includes("APERCIB")) return "amonestacion";
  return "otra";
}

/** Una fila del CSV como sanción, o un texto con el problema. */
export function filaSancion(fila: Record<string, string>): SancionRow | string {
  const rucCrudo = campo(fila, "ruc");
  const tipo = campo(fila, "tipo");
  const desde = fechaSancion(campo(fila, "desde"));
  if (!rucCrudo) return "sin RUC";
  if (!tipo) return "sin tipo";
  if (!desde) return `fecha de inicio inválida (${campo(fila, "desde") ?? "vacía"})`;
  const hastaTxt = campo(fila, "hasta");
  const hasta = fechaSancion(hastaTxt);
  if (hastaTxt && !hasta) return `fecha de fin inválida (${hastaTxt})`;
  const levantadaTxt = campo(fila, "levantada");
  const levantada = fechaSancion(levantadaTxt);
  if (levantadaTxt && !levantada) return `fecha de levantamiento inválida (${levantadaTxt})`;
  const ruc = normalizeRuc(rucCrudo)!;
  const resolucion = campo(fila, "resolucion");
  return {
    id: idSancion(ruc, tipoSancion(tipo), desde, resolucion), ruc, razon_social: campo(fila, "razon_social"),
    tipo: tipoSancion(tipo), tipo_original: tipo, desde, hasta, resolucion, motivo: campo(fila, "motivo"),
    url: campo(fila, "url"), levantada, levantada_motivo: null,
  };
}

const idSancion = (ruc: string, tipo: TipoSancion, desde: string, resolucion: string | null) =>
  createHash("sha1").update([ruc, tipo, desde, resolucion ?? ""].join("|")).digest("hex").slice(0, 16);

/**
 * Eventos de la API que dejan sin efecto una inhabilitación antes de su fin. "Inhabilitación
 * Revocada" a veces es el cierre automático (el día después del fin) y a veces una revocación
 * anticipada; "Habilitación del proveedor" suele ser una suspensión por medida cautelar.
 * "Inhabilitación Modificada" no se cuenta: el período publicado ya es el modificado.
 */
const EVENTO_LEVANTA = /revocad|habilitaci[oó]n del proveedor/i;

/**
 * Sanciones de una página de la API v3 de la DNCP (`{list: [proveedor…]}`, cada proveedor con
 * `details.sanctions[]`). Función pura. Una sanción repetida en varias páginas sale una vez.
 */
export function sancionesApi(pagina: unknown): SancionRow[] {
  const out = new Map<string, SancionRow>();
  const lista = (pagina as { list?: unknown[] })?.list ?? [];
  for (const p of lista as any[]) {
    const ruc = normalizeRuc(p?.identifier?.id ?? "");
    if (!ruc) continue;
    for (const s of p?.details?.sanctions ?? []) {
      const desde = fechaSancion(s?.period?.startDate ?? null);
      if (!desde || !s?.type) continue;
      const tipo = tipoSancion(s.type);
      const levanta = (s.events ?? [])
        .filter((e: any) => EVENTO_LEVANTA.test(e?.title ?? "") && fechaSancion(e?.date ?? null))
        .sort((a: any, b: any) => String(a.date).localeCompare(String(b.date)))[0];
      const fila: SancionRow = {
        id: idSancion(ruc, tipo, desde, null), ruc, razon_social: p.identifier.legalName ?? p.name ?? null,
        tipo, tipo_original: s.type, desde, hasta: fechaSancion(s?.period?.endDate ?? null), resolucion: null,
        motivo: s.description ?? null,
        url: `https://www.contrataciones.gov.py/datos/api/v3/doc/suppliers/${ruc.split("-")[0]}`,
        levantada: levanta ? fechaSancion(levanta.date) : null,
        levantada_motivo: levanta ? [levanta.title, levanta.description].filter(Boolean).join(": ") : null,
      };
      out.set(fila.id, fila);
    }
  }
  return [...out.values()];
}

/** Separador más probable según la cabecera. */
export function separadorCsv(cabecera: string): "," | ";" {
  return (cabecera.match(/;/g)?.length ?? 0) > (cabecera.match(/,/g)?.length ?? 0) ? ";" : ",";
}
