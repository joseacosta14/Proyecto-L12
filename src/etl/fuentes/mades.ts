/**
 * Relatorios de impacto ambiental del MADES (mades.gov.py): un buscador público con
 * proponente, proyecto, ubicación, año y vencimiento de la declaración (DIA).
 * Se consulta con GET (`proponente`, `proyecto`, `ubicacion`, `ano`); unas 20 filas por página.
 * Trae nombres, no cédulas: lo que se encuentra es una coincidencia de nombre.
 */

export const URL_MADES = "https://www.mades.gov.py/areas-tematicas/control-de-los-recursos-naturales/relatorio-impacto-ambiental/";
export const FUENTE_MADES = "MADES · Relatorios de impacto ambiental (mades.gov.py)";

export interface RelatorioMades {
  proponente: string;
  proyecto: string;
  ubicacion: string;
  anio: string | null;
  vencimiento: string | null;
  expediente: string | null;
}

const ENTIDADES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", mdash: "—", ndash: "–" };
function textoPlano(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, "")
    .replace(/<[^>]+>/g, "\n")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&([a-z]+);/gi, (m, e) => ENTIDADES[e.toLowerCase()] ?? m)
    .replace(/[ \t]+/g, " ")
    .replace(/\n\s*\n+/g, "\n");
}

/** Filas de una página de resultados y cuántas hay en total. */
export function parsearMades(html: string): { total: number; filas: RelatorioMades[] } {
  const t = textoPlano(html);
  const total = Number((t.match(/([\d.]+) registros encontrados/)?.[1] ?? "0").replace(/\./g, ""));
  const expedientes = [...html.matchAll(/href="(https:\/\/www\.mades\.gov\.py\/expediente\/[^"]+)"/g)].map((m) => m[1]);
  const filas: RelatorioMades[] = [];
  // Cada ficha repite «Nro. DIA … Año … Vencimiento» y luego Proponente, Proyecto y Ubicación.
  const re = /Vencimiento:\n\s*(\d{4}-\d{2}-\d{2})?\s*\n?(?:[\s\S]*?)Año:\n\s*(\d{4})?[\s\S]*?Proponente:\n([^\n]*)\nProyecto:\n([^\n]*)\nUbicaci[oó]n:\n([^\n]*)\n/g;
  for (const m of t.matchAll(re)) {
    filas.push({
      proponente: m[3].trim(), proyecto: m[4].trim(), ubicacion: m[5].trim(),
      anio: m[2] ?? null, vencimiento: m[1] ?? null, expediente: null,
    });
  }
  // Un enlace «Ver Expediente» por ficha; si no cuadra, no se asigna ninguno.
  if (expedientes.length === filas.length) filas.forEach((f, i) => { f.expediente = expedientes[i]; });
  return { total, filas };
}

export function urlBusquedaMades(campo: "proponente" | "proyecto" | "ubicacion", valor: string, pagina = 1): string {
  const q = new URLSearchParams({ [campo]: valor });
  if (pagina > 1) q.set("pag", String(pagina));
  return `${URL_MADES}?${q}`;
}
