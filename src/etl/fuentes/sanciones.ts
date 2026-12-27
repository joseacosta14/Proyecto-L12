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
 *   razon_social, motivo, url                                         opcionales
 *
 * Se aceptan también los nombres alternativos de ALIAS.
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
}

const ALIAS: Record<keyof Omit<SancionRow, "id" | "tipo_original">, string[]> = {
  ruc: ["ruc", "ruc_proveedor", "proveedor_ruc", "ruc proveedor"],
  razon_social: ["razon_social", "razon social", "proveedor", "nombre", "razón social"],
  tipo: ["tipo", "tipo_sancion", "tipo sancion", "tipo de sanción", "tipo de sancion", "sancion", "sanción"],
  desde: ["desde", "fecha_desde", "fecha_inicio", "vigencia_desde", "inicio", "fecha inicio", "fecha desde"],
  hasta: ["hasta", "fecha_hasta", "fecha_fin", "vigencia_hasta", "fin", "fecha fin", "fecha hasta"],
  resolucion: ["resolucion", "resolución", "nro_resolucion", "numero_resolucion", "nro. resolución"],
  motivo: ["motivo", "descripcion", "descripción", "causa"],
  url: ["url", "enlace", "link"],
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
  const ruc = normalizeRuc(rucCrudo)!;
  const resolucion = campo(fila, "resolucion");
  const id = createHash("sha1").update([ruc, tipoSancion(tipo), desde, resolucion ?? ""].join("|")).digest("hex").slice(0, 16);
  return {
    id, ruc, razon_social: campo(fila, "razon_social"), tipo: tipoSancion(tipo), tipo_original: tipo,
    desde, hasta, resolucion, motivo: campo(fila, "motivo"), url: campo(fila, "url"),
  };
}

/** Separador más probable según la cabecera. */
export function separadorCsv(cabecera: string): "," | ";" {
  return (cabecera.match(/;/g)?.length ?? 0) > (cabecera.match(/,/g)?.length ?? 0) ? ";" : ",";
}
