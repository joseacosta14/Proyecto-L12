/**
 * Proveedores vinculados a un caso conocido, para vigilarlos en la DNCP (`npm run vigilar`).
 *
 * Se leen de la ficha que arma `npm run caso:ampliar` (ficha.json): no se busca nada nuevo.
 * Una ficha une a las personas de una imputación con empresas por cédula o por nombre; aquí se
 * toman solo los vínculos que la ficha ya da por identificados, y cada uno lleva cómo se lo
 * encontró, para que el informe diga cuánto vale. No es una alerta ni suma puntaje.
 *
 *  - La semilla misma, si tiene documento (dado en semillas.txt o por nombre único en el padrón):
 *    una persona física también puede ser proveedora.
 *  - Las empresas donde la semilla es socia, beneficiaria final o directiva (Abogacía, por cédula).
 *  - Las empresas cuyo contacto en el OCDS se llama como la semilla (por nombre, sin confirmar).
 *  - Las sociedades hermanas con el mismo correo de inscripción. Las que solo comparten una
 *    palabra del nombre no: son demasiado débiles para vigilarlas.
 */
import { dvRuc } from "../etl/fuentes/set.js";

export type Fuerza = "documento" | "sin_confirmar" | "hermana";

export interface Vinculo {
  /** Cómo llega el proveedor al caso, en una frase. */
  texto: string;
  fuerza: Fuerza;
}

export interface Objetivo {
  caso: string;
  /** RUC sin DV. */
  ruc: string;
  dv: string;
  nombre: string;
  vinculos: Vinculo[];
}

export const TEXTO_FUERZA: Record<Fuerza, string> = {
  documento: "documento dado en las semillas",
  sin_confirmar: "coincidencia sin confirmar",
  hermana: "sociedad hermana (mismo correo): contexto",
};
const ORDEN: Fuerza[] = ["documento", "sin_confirmar", "hermana"];

/** La fuerza de un objetivo es la de su vínculo más firme. */
export const fuerzaObjetivo = (o: Objetivo): Fuerza =>
  ORDEN[Math.min(...o.vinculos.map((v) => ORDEN.indexOf(v.fuerza)))];

/** Filtros de search/processes de la API v3 para un objetivo: ofertas y adjudicaciones. */
export const filtrosObjetivo = (o: Objetivo) => [
  `tender.tenderers.id=PY-RUC-${o.ruc}-${o.dv}`,
  `awards.suppliers.id=PY-RUC-${o.ruc}-${o.dv}`,
];

function partir(ruc: string): { ruc: string; dv: string } | null {
  const m = String(ruc ?? "").trim().match(/^0*(\d{5,9})(?:-(\d))?$/);
  if (!m) return null;
  const dv = m[2] ?? dvRuc(m[1]);
  return dv == null ? null : { ruc: m[1], dv: String(dv) };
}

/** Objetivos de una ficha (el contenido de ficha.json), sin repetir RUC: los vínculos se juntan. */
export function objetivosDeFicha(ficha: any[], caso: string): Objetivo[] {
  const out = new Map<string, Objetivo>();
  const agregar = (rucTexto: string, nombre: string | undefined, v: Vinculo) => {
    const p = partir(rucTexto);
    if (!p) return;
    const o = out.get(p.ruc) ?? { caso, ruc: p.ruc, dv: p.dv, nombre: (nombre ?? "").trim() || p.ruc, vinculos: [] };
    if (!o.vinculos.some((x) => x.texto === v.texto)) o.vinculos.push(v);
    out.set(p.ruc, o);
  };
  for (const x of ficha ?? []) {
    const s = x.semilla ?? {};
    const quien = `«${s.texto}»${s.nota ? ` (${s.nota})` : ""}`;
    const identificada = x.documento && (x.confianza === "documento" || x.confianza === "nombre_unico");
    const fuerzaDoc: Fuerza = x.confianza === "documento" ? "documento" : "sin_confirmar";
    const comoDoc = x.confianza === "documento" ? "" : ", identificada por nombre único en el padrón";
    if (identificada) {
      const nombre = x.dncp?.propia?.[0]?.nombre ?? x.abogacia?.entidad?.nombre ?? s.texto;
      agregar(x.documento, nombre, { texto: `es la semilla ${quien}${comoDoc}`, fuerza: fuerzaDoc });
      for (const e of x.abogacia?.empresas ?? []) {
        agregar(e.ruc, e.entidad?.nombre, {
          texto: `${e.rol}${e.detalle ? ` (${String(e.detalle).toLowerCase()})` : ""}: semilla ${quien}, por cédula en la Abogacía${comoDoc}`,
          fuerza: fuerzaDoc,
        });
      }
    }
    for (const c of x.dncp?.empresas_contacto ?? []) {
      // Un contacto con el nombre de varias semillas es un solo vínculo que las nombra a todas.
      const contacto = `contacto en la DNCP «${String(c.contacto ?? "").trim()}», con el nombre de`;
      const previo = out.get(partir(c.ruc)?.ruc ?? "")?.vinculos.find((v) => v.texto.startsWith(contacto));
      if (previo) previo.texto = previo.texto.replace(/ de la semilla /, " de las semillas ") + ` y ${quien}`;
      else agregar(c.ruc, c.nombre, { texto: `${contacto} la semilla ${quien}`, fuerza: "sin_confirmar" });
    }
  }
  // Hermanas, después: solo de empresas ya vigiladas por otro vínculo, y solo con el mismo correo.
  for (const x of ficha ?? []) {
    for (const [base, hs] of Object.entries<any[]>(x.hermanas ?? {})) {
      const madre = out.get(base);
      if (!madre || madre.vinculos.every((v) => v.fuerza === "hermana")) continue; // un solo paso
      for (const h of hs ?? []) {
        if (!h.fuerte) continue;
        agregar(h.ruc, h.nombre, { texto: `hermana de ${madre.nombre} (${base}): ${(h.razones ?? []).join(", ")}`, fuerza: "hermana" });
      }
    }
  }
  return [...out.values()].sort((a, b) => ORDEN.indexOf(fuerzaObjetivo(a)) - ORDEN.indexOf(fuerzaObjetivo(b)) || Number(a.ruc) - Number(b.ruc));
}
