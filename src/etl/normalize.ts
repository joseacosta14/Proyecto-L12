import { createHash } from "node:crypto";

/** Quita tildes, pasa a minúsculas y colapsa espacios. */
export function normalizeText(s: string | null | undefined): string {
  if (!s) return "";
  return s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

/** Nombre de persona o razón social para comparar: sin tildes, puntuación ni espacios repetidos, en mayúsculas. */
export function normalizeName(s: string | null | undefined): string {
  return normalizeText(s).replace(/[^\p{L}\p{N} ]/gu, " ").replace(/\s+/g, " ").trim().toUpperCase();
}

/**
 * RUC estandarizado: mayúsculas, sin espacios ni puntos, con guion antes del DV.
 * "80.000.519-8" → "80000519-8". Los IDs propios de la DNCP (consorcios) se dejan como vienen: "DNCP-002506".
 */
export function normalizeRuc(s: string | null | undefined): string | null {
  if (!s) return null;
  const v = s.toUpperCase().replace(/\s+/g, "").replace(/\./g, "");
  if (!v) return null;
  const m = v.match(/^0*(\d+)-?(\d)$/);
  if (m && v.includes("-")) return `${m[1]}-${m[2]}`;
  return v;
}

/** Cédula de una persona física a partir de su RUC: el número sin el dígito verificador. */
export function documentoDesdeRuc(ruc: string | null): string | null {
  const m = ruc?.match(/^(\d{5,9})-\d$/);
  return m ? m[1] : null;
}

/**
 * Teléfonos como solo dígitos, en formato nacional (con 0 inicial).
 * Un campo puede traer varios números: "0981 123 456 / 021 555 666".
 * Se descartan valores demasiado cortos o largos para ser un número real.
 */
export function normalizePhones(s: string | null | undefined): string[] {
  if (!s) return [];
  // " / " separa números distintos; "0981/123-456" (sin espacios) es un solo número con prefijo.
  const parts = s.split(/\s+\/\s+|[;,]|\s+y\s+/i);
  const out = new Set<string>();
  for (const p of parts) {
    let d = p.replace(/\D/g, "");
    if (d.startsWith("00595")) d = d.slice(5);
    else if (d.startsWith("595") && d.length >= 11) d = d.slice(3);
    if (d && !d.startsWith("0")) d = "0" + d;
    if (d.length < 7 || d.length > 11) continue;
    if (/^0?(\d)\1+$/.test(d)) continue; // 0000000, 0999999...
    out.add(d);
  }
  return [...out];
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const EMAIL_RELLENO_LOCAL = new Set(["notiene", "no.tiene", "sincorreo", "sin.correo", "noaplica", "ninguno", "sinemail", "correo", "email", "xxx"]);

/**
 * Emails de relleno ("a@b.com", "g@g.com", "notiene@…"): los cargan quienes no tienen
 * correo y no deben vincular empresas entre sí.
 */
export function esEmailDeRelleno(e: string): boolean {
  const [local, dominio = ""] = e.split("@");
  if (local.length <= 1 && dominio.split(".")[0].length <= 1) return true;
  return EMAIL_RELLENO_LOCAL.has(local);
}

/** Emails en minúsculas y validados. Un campo puede traer varios separados por ; , o espacios. */
export function normalizeEmails(s: string | null | undefined): string[] {
  if (!s) return [];
  const out = new Set<string>();
  for (const p of s.toLowerCase().split(/[\s;,/]+/)) {
    const e = p.trim().replace(/^mailto:/, "").replace(/[.]+$/, "");
    if (EMAIL_RE.test(e) && !esEmailDeRelleno(e)) out.add(e);
  }
  return [...out];
}

// Abreviaturas frecuentes en direcciones paraguayas, para que "Avda." y "Avenida" coincidan.
const ABREVIATURAS: [RegExp, string][] = [
  [/\b(avda|avd|av|avenida)\b/g, "avenida"],
  [/\b(tte|teniente)\b/g, "teniente"],
  [/\b(gral|general)\b/g, "general"],
  [/\b(cnel|coronel)\b/g, "coronel"],
  [/\b(mcal|mariscal)\b/g, "mariscal"],
  [/\b(dr|doctor)\b/g, "doctor"],
  [/\b(esq|esquina)\b/g, "esquina"],
  [/\b(c|casi)\b/g, "casi"],
  [/\b(e|entre)\b/g, "entre"],
  [/\b(nro|n|no|numero|num)\b(?= ?\d)/g, ""],
  [/\b(edif|edificio)\b/g, "edificio"],
  [/\b(ofi|of|oficina)\b/g, "oficina"],
  [/\b(dpto|departamento)\b/g, "departamento"],
];

/** Direcciones que no identifican un lugar: no deben vincular empresas entre sí. */
const DIRECCIONES_VACIAS = new Set([
  "", "sin direccion", "s/d", "sd", "no aplica", "no tiene", "ninguna", "n/a", "na", "paraguay",
  "asuncion", "x", "-", "0", "00", "sin dato", "sin datos",
]);

/**
 * Dirección normalizada: minúsculas, sin tildes ni puntuación, abreviaturas expandidas.
 * Devuelve null si la dirección es genérica o demasiado corta para identificar un lugar.
 */
export function normalizeAddress(s: string | null | undefined): string | null {
  let t = normalizeText(s).replace(/°|º/g, " ");
  if (DIRECCIONES_VACIAS.has(t.replace(/[.\s]+$/g, ""))) return null;
  t = t
    .replace(/['’`´]/g, "") // yuasy'y → yuasyy
    .replace(/[^\p{L}\p{N} /]/gu, " ")
    .replace(/\//g, " ")
    .replace(/\s+/g, " ");
  for (const [re, rep] of ABREVIATURAS) t = t.replace(re, rep);
  t = t.replace(/\s+/g, " ").trim();
  if (DIRECCIONES_VACIAS.has(t) || t.replace(/[^a-z]/g, "").length < 6) return null;
  // Sin número y con menos de 3 palabras suele ser solo una ciudad o un barrio ("coronel oviedo", "pettirossi").
  if (!/\d/.test(t) && t.split(" ").length < 3) return null;
  return t;
}

/** Hash estable de una dirección normalizada más su localidad, para el nodo :Direccion. */
export function hashAddress(normalized: string, localidad?: string | null): string {
  return createHash("sha1").update(`${normalized}|${normalizeText(localidad)}`).digest("hex").slice(0, 20);
}

/** Montos: la DNCP los publica como texto ("83483325"); a veces como número. */
export function parseAmount(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  const n = typeof v === "number" ? v : Number(String(v).replace(/,/g, ""));
  return Number.isFinite(n) ? n : null;
}

export function parseBool(v: unknown): boolean | null {
  if (typeof v === "boolean") return v;
  if (v === "True" || v === "true") return true;
  if (v === "False" || v === "false") return false;
  return null;
}

export function parseIntOrNull(v: unknown): number | null {
  const n = parseAmount(v);
  return n === null ? null : Math.trunc(n);
}

/** Fecha ISO válida o null (Neo4j la convierte con datetime()). */
export function parseDate(v: unknown): string | null {
  if (typeof v !== "string" || !v) return null;
  return Number.isNaN(Date.parse(v)) ? null : v;
}

/** Modalidad sin tabulaciones, prefijos ("Especiales\t…") ni espacios extra. */
export function normalizeModalidad(s: string | null | undefined): string | null {
  if (!s) return null;
  const last = s.split("\t").pop()!.replace(/\s+/g, " ").trim();
  return last ? last.charAt(0).toUpperCase() + last.slice(1).toLowerCase() : null;
}
