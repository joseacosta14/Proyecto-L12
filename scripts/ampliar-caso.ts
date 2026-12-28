/**
 * Ficha de un caso conocido a partir de sus semillas (ver docs/NARCOLAVADO.md).
 *
 *   npm run caso:ampliar -- data/casos/pavo-real [--sin-mades]
 *
 * Lee `<carpeta>/semillas.txt` (un nombre, RUC o cédula por línea; `#` para notas) y escribe
 * `<carpeta>/ficha.md` y `<carpeta>/ficha.json`. No escribe en el grafo ni suma puntaje.
 * Las respuestas del MADES se guardan en `<carpeta>/mades/` para no repetir consultas.
 */
import { createReadStream, existsSync } from "node:fs";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { closeDriver, getDriver } from "../src/db/driver.js";
import { coincidenciaNombre, palabrasNombre } from "../src/etl/fuentes/csj.js";
import { capitalAbogacia, documentoAbogacia, fechaAbogacia } from "../src/etl/fuentes/abogacia.js";
import { filasCsv } from "../src/etl/fuentes/csv.js";
import { parsearMades, urlBusquedaMades, type RelatorioMades } from "../src/etl/fuentes/mades.js";
import { nombreSetNormalizado, parseLineaSet } from "../src/etl/fuentes/set.js";
import { lineasZip } from "../src/etl/fuentes/zip.js";
import { normalizeName } from "../src/etl/normalize.js";
import {
  coincideConPadron, esSociedad, identificar, indiceHermanas, leerSemillas, MAX_CORREO_PROPIO, proponenteNombra, TEXTO_CONFIANZA,
  type Contribuyente, type Hermana, type Identificacion, type SociedadRegistro,
} from "../src/casos/ampliar.js";

const args = process.argv.slice(2);
const carpeta = args.find((a) => !a.startsWith("--"));
const conMades = !args.includes("--sin-mades");
if (!carpeta || !existsSync(join(carpeta, "semillas.txt"))) {
  console.error("Uso: npm run caso:ampliar -- <carpeta con semillas.txt> [--sin-mades]");
  process.exit(2);
}
const semillas = leerSemillas(await readFile(join(carpeta, "semillas.txt"), "utf8"));
if (!semillas.length) { console.error("semillas.txt no tiene semillas"); process.exit(2); }

// --- 1. Padrón de RUC: identificar y guardar el estado de las sociedades -----------------------
console.log(`Padrón de RUC (${semillas.length} semillas)…`);
const zips = (await readdir("data/raw/set")).filter((f) => /^ruc\d\.zip$/.test(f)).map((f) => join("data/raw/set", f));
const candidatos = semillas.map(() => [] as Identificacion["candidatos"]);
const clave = semillas.map((s) => s.palabras.slice().sort((a, b) => b.length - a.length)[0] ?? null);
const sociedades = new Map<string, Contribuyente>();
const personasPadron = new Map<string, Contribuyente>();
const docsSemilla = new Set(semillas.map((s) => s.documento).filter((d): d is string => d !== null));
for (const z of zips) {
  for await (const linea of lineasZip(z)) {
    const c = parseLineaSet(linea);
    if (!c) continue;
    const contrib: Contribuyente = { numero: c.numero, dv: c.dv, nombre: c.razon_social, estado: c.estado };
    if (esSociedad(c.numero)) sociedades.set(c.numero, contrib);
    else if (docsSemilla.has(c.numero)) personasPadron.set(c.numero, contrib);
    const norm = normalizeName(c.razon_social);
    let palabras: string[] | undefined;
    semillas.forEach((s, i) => {
      if (!s.documento && clave[i] && !norm.includes(clave[i]!)) return;
      if (s.documento && s.documento !== c.numero) return;
      palabras ??= palabrasNombre(c.razon_social);
      const m = coincideConPadron(s, contrib, palabras);
      if (m) candidatos[i].push({ ...contrib, coincidencia: m });
    });
  }
}
const ids = semillas.map((s, i) => identificar(s, candidatos[i]));
const docs = new Set(ids.map((x) => x.documento).filter((d): d is string => d !== null));

// --- 2. Abogacía: vínculos de las semillas y, un paso más, los otros miembros de sus empresas ---
console.log("Abogacía del Tesoro…");
interface FilaAbog { rol: string; ruc: string; documento: string | null; nombre: string; ocupacion: string; detalle: string; porcentaje: string }
const dirAbog = "data/raw/abogacia";
const filas: FilaAbog[] = [];
for (const [archivo, rol, campo] of [["socios-full.csv", "socio", "denominacion_socio"], ["beneficiario-final-full.csv", "beneficiario final", "nombres_apellidos"], ["directivos-full.csv", "directivo", "nombres_apellidos"]] as const) {
  const rl = createInterface({ input: createReadStream(join(dirAbog, archivo), "latin1"), crlfDelay: Infinity });
  for await (const f of filasCsv(rl, ";")) {
    const ruc = (f.ruc_nro ?? "").trim().replace(/^0+/, "");
    if (!/^\d{5,9}$/.test(ruc)) continue;
    filas.push({ rol, ruc, documento: documentoAbogacia(f.nro_documento ?? ""), nombre: (f[campo] ?? "").replace(/\s+/g, " ").trim().toUpperCase(),
      ocupacion: (f.ocupacion ?? "").trim().toUpperCase(), detalle: (f.cargo ?? f.cadena_control ?? "").trim(),
      porcentaje: (f.porcentaje_capital ?? f.porcent_particip_sustantiva ?? "").trim() });
  }
}
interface Entidad { ruc: string; nombre: string; inscripcion: string | null; capital: number | null; origen: string; conPersonas: boolean }
const entidades = new Map<string, Entidad>();
const registro: SociedadRegistro[] = [];
const conPersonas = new Set(filas.map((f) => f.ruc));
{
  const rl = createInterface({ input: createReadStream(join(dirAbog, "entidad-full.csv"), "latin1"), crlfDelay: Infinity });
  for await (const f of filasCsv(rl, ";")) {
    const ruc = (f.ruc_nro ?? "").trim().replace(/^0+/, "");
    if (!/^\d{5,9}$/.test(ruc)) continue;
    entidades.set(ruc, { ruc, nombre: (f.denominacion ?? "").trim(), inscripcion: fechaAbogacia(f.fecha_inscripcion), capital: capitalAbogacia(f), origen: (f.origen ?? "").trim(), conPersonas: conPersonas.has(ruc) });
    registro.push({ ruc, nombre: (f.denominacion ?? "").trim(), tipo: (f.tipo_entidad ?? "").trim(), correo: (f.correo_empresa ?? "").trim() || null,
      fechaRegistro: fechaAbogacia(f.rpc_fecha) ?? fechaAbogacia(f.pers_jurid_fecha) });
  }
}
const { hermanas, correoCompartido } = indiceHermanas(registro);
const vinculos = (d: string) => filas.filter((f) => f.documento === d);
const miembros = (ruc: string) => filas.filter((f) => f.ruc === ruc);
/** Semillas sin documento: filas de la Abogacía con exactamente el mismo nombre (solo para mostrar). */
const porNombre = (pal: string[]) => (new Set(pal).size >= 3 ? filas.filter((f) => coincidenciaNombre(pal, palabrasNombre(f.nombre)) === "exacto") : []);

// --- 3. DNCP (grafo) -------------------------------------------------------------------------
console.log("Grafo de la DNCP…");
const driver = getDriver();
const rucsEmpresas = new Set<string>(docs);
for (const d of docs) for (const v of vinculos(d)) rucsEmpresas.add(v.ruc);
const q = async (cypher: string, params: Record<string, unknown>) => (await driver.executeQuery(cypher, params, { routing: "READ" })).records.map((r) => r.toObject());
// Contactos del OCDS con el nombre de una semilla (así apareció Koube en Grupo Tapyracuai).
const contactos = await q(`MATCH (e:Empresa) WHERE e.contacto_nombre IS NOT NULL RETURN e.ruc AS ruc, e.razon_social AS nombre, e.contacto_nombre AS contacto`, {});
const contactosDe = (pal: string[]) => contactos.filter((c) => coincidenciaNombre(pal, palabrasNombre(c.contacto as string)) !== null);
const contactosSemilla = new Map<number, typeof contactos>();
ids.forEach((x, i) => {
  if (x.documento && esSociedad(x.documento)) return;
  const nombre = x.semilla.documento ? (personasPadron.get(x.semilla.documento)?.nombre ?? "") : x.semilla.texto;
  const cs = contactosDe(palabrasNombre(nombre));
  contactosSemilla.set(i, cs);
  for (const c of cs) { const n = (c.ruc as string).split("-")[0]; if (/^\d+$/.test(n)) rucsEmpresas.add(n); }
});
// Sociedades hermanas de cada empresa del caso (mismo correo o raíz del nombre): un paso, sin seguir a las hermanas.
const hermanasDe = new Map<string, Hermana[]>();
for (const r of rucsEmpresas) if (esSociedad(r)) hermanasDe.set(r, hermanas(r));
const rucsHermanas = new Set([...hermanasDe.values()].flat().map((h) => h.ruc).filter((r) => !rucsEmpresas.has(r)));
const dncp = await q(
  `UNWIND $docs AS d MATCH (e:Empresa) WHERE e.ruc STARTS WITH d + '-'
   OPTIONAL MATCH (e)-[:OFERTO_EN]->(l:Licitacion)
   WITH d, e, count(DISTINCT l) AS ofertas, min(l.fecha_publicacion) AS desde, max(l.fecha_publicacion) AS hasta,
        collect(DISTINCT [(c)-[:CONVOCA]->(l) | c.nombre][0]) AS convocantes
   OPTIONAL MATCH (e)-[r:ADJUDICADA_EN]->(a:Adjudicacion)
   WITH d, e, ofertas, desde, hasta, convocantes, count(DISTINCT a) AS adjudicaciones, sum(r.monto) AS adjudicado
   RETURN d AS documento, e.ruc AS ruc, e.razon_social AS nombre, e.contacto_nombre AS contacto, ofertas, adjudicaciones, adjudicado,
     toString(desde) AS desde, toString(hasta) AS hasta, convocantes,
     [(a:Alerta)-[:INVOLUCRA]->(e) | a.detector + ' ' + a.nivel] AS alertas,
     [(e)-[:EN_LISTA]->(x) | coalesce(x.nombre, x.id)] AS listas`,
  { docs: [...rucsEmpresas, ...rucsHermanas] });
const personasGrafo = await q(
  `UNWIND $docs AS d MATCH (p:Persona {documento: d})
   RETURN d AS documento,
     [(p)-[:TRABAJA_EN]->(x) | coalesce(x.nombre, x.id)] AS trabaja_en,
     [(p)-[:ES_TITULAR_DE]->(e:Empresa) | e.razon_social + ' (' + e.ruc + ')'] AS titular_de,
     [(p)-[:EN_LISTA]->(x) | coalesce(x.nombre, x.id)] AS listas`,
  { docs: [...docs].filter((d) => !esSociedad(d)) });
await closeDriver();

// --- 4. MADES ------------------------------------------------------------------------------
const FORMA = /\b(S\.?\s?A\.?(\s?E\.?\s?C\.?\s?A\.?)?|S\.?\s?R\.?\s?L\.?|E\.?\s?A\.?\s?S\.?|E\.?\s?I\.?\s?R\.?\s?L\.?|SOCIEDAD AN[OÓ]NIMA|SOCIEDAD DE RESPONSABILIDAD LIMITADA)\s*$/i;
async function buscarMades(nombre: string, sociedad: boolean): Promise<RelatorioMades[]> {
  // Personas: los dos últimos apellidos (el buscador compara texto seguido). Sociedades: el nombre sin la forma.
  const p = normalizeName(nombre).split(" ");
  const termino = sociedad ? normalizeName(nombre.replace(FORMA, "")) : p.slice(-2).join(" ");
  if (termino.length < 5) return [];
  const cache = join(carpeta!, "mades", `${termino.replace(/[^A-Z0-9]+/g, "_")}.json`);
  let filasM: RelatorioMades[];
  if (existsSync(cache)) filasM = JSON.parse(await readFile(cache, "utf8"));
  else {
    filasM = [];
    for (let pag = 1; pag <= 5; pag++) {
      const r = await fetch(urlBusquedaMades("proponente", termino, pag), { headers: { "User-Agent": "Mozilla/5.0 (motor-de-grafos; investigacion)" }, signal: AbortSignal.timeout(60_000) });
      if (!r.ok) throw new Error(`MADES respondió ${r.status} para «${termino}»`);
      const { total, filas: f } = parsearMades(await r.text());
      filasM.push(...f);
      await new Promise((ok) => setTimeout(ok, 1500));
      if (filasM.length >= total || !f.length) break;
    }
    await mkdir(join(carpeta!, "mades"), { recursive: true });
    await writeFile(cache, JSON.stringify(filasM, null, 1));
  }
  return filasM.filter((f) => proponenteNombra(nombre, f.proponente, sociedad));
}

// --- 5. Ficha -------------------------------------------------------------------------------
const gs = (n: unknown) => (typeof n === "number" && n > 0 ? `G. ${Math.round(n / 1e6).toLocaleString("es-PY")} millones` : "—");
const nombreDe = (x: Identificacion) => {
  const c = x.documento ? (x.candidatos.find((k) => k.numero === x.documento) ?? personasPadron.get(x.documento) ?? sociedades.get(x.documento)) : undefined;
  return c ? (esSociedad(c.numero) ? c.nombre : nombreSetNormalizado(c.nombre)) : x.semilla.texto;
};
/** Líneas de la ficha con las hermanas de una sociedad, con su estado en la SET y lo que ganó en la DNCP. */
function lineasHermanas(ruc: string, sangria: string): string[] {
  const hs = hermanasDe.get(ruc) ?? [];
  const n = correoCompartido(ruc);
  const out: string[] = [];
  if (n > MAX_CORREO_PROPIO) out.push(`${sangria}- Su correo lo comparten ${n} sociedades (estudio contable, escribanía o fiduciaria): no se usa para buscar hermanas.`);
  if (!hs.length) return out;
  out.push(`${sangria}- **Sociedades hermanas (Abogacía, sin confirmar):**`);
  for (const h of hs.slice(0, 15)) {
    const r = dncp.find((k) => k.documento === h.ruc);
    const set = sociedades.get(h.ruc)?.estado;
    const compras = r && (r.adjudicaciones as number) > 0 ? `; DNCP: ${r.adjudicaciones} adjudicaciones (${gs(r.adjudicado)})${(r.alertas as string[]).length ? `, alertas ${(r.alertas as string[]).join(", ")}` : ""}` : "";
    out.push(`${sangria}  - ${h.nombre} (${h.ruc}${set ? `, ${set}` : ""}): ${h.razones.join(", ")}${h.fuerte ? "" : " — sin correo en común"}${compras}.`);
  }
  if (hs.length > 15) out.push(`${sangria}  - … y ${hs.length - 15} más.`);
  return out;
}
const ficha: any[] = [];
const md: string[] = [
  `# Ficha del caso: ${carpeta}`, "",
  `Generada el ${new Date().toISOString().slice(0, 10)} con \`npm run caso:ampliar\`. **No es una acusación ni una alerta.** Reúne lo que dicen las fuentes públicas sobre las semillas de \`semillas.txt\`, y un paso más: los otros dueños o directivos de sus empresas y sus sociedades hermanas.`, "",
  "- Un nombre lleva a una cédula solo si es el único contribuyente del padrón que se llama así. Aun así es una **coincidencia sin confirmar**: confirmar con la imputación o el expediente antes de usarla.",
  "- La Abogacía tiene personas cargadas en solo el 31 % de las sociedades: que no aparezcan dueños no prueba nada.",
  "- El MADES y los contactos de la DNCP se cruzan por nombre.",
  `- Sociedades hermanas: mismo correo de inscripción en la Abogacía (si lo usan ${MAX_CORREO_PROPIO} sociedades o menos) o una palabra rara del nombre en común con RUC casi seguido o inscripción cercana (90 días). Muchas familias arman grupos así: es contexto, no señal.`, "",
  "## Resumen", "",
  "| Semilla | Identificación | SET | Abogacía | DNCP | MADES |", "|---|---|---|---|---|---|",
];
const detalle: string[] = [];
for (const [i, x] of ids.entries()) {
  const s = x.semilla;
  const d = x.documento;
  const sociedad = d ? esSociedad(d) : x.candidatos.some((c) => esSociedad(c.numero));
  const padron = d ? (x.candidatos.find((c) => c.numero === d) ?? sociedades.get(d) ?? personasPadron.get(d)) : undefined;
  const vs = d ? (sociedad ? [] : vinculos(d)) : [];
  const ent = d && sociedad ? entidades.get(d) : undefined;
  const empresasPersona = vs.map((v) => ({ ...v, entidad: entidades.get(v.ruc), estado: sociedades.get(v.ruc)?.estado ?? null,
    otros: miembros(v.ruc).filter((m) => m.documento !== d) }));
  const miembrosSociedad = d && sociedad ? miembros(d) : [];
  const nombreBusq = s.documento ? nombreDe(x) : s.texto;
  const dncpPropia = d ? dncp.filter((r) => r.documento === d) : [];
  const dncpEmpresas = dncp.filter((r) => vs.some((v) => v.ruc === r.documento));
  const pg = d ? personasGrafo.find((p) => p.documento === d) : undefined;
  const cont = contactosSemilla.get(i) ?? [];
  const dncpContactos = dncp.filter((r) => cont.some((c) => c.ruc === r.ruc) && !dncpPropia.includes(r) && !dncpEmpresas.includes(r));
  const abNombre = !d && !sociedad ? porNombre(s.palabras) : [];
  let mades: RelatorioMades[] = [];
  if (conMades) {
    try { mades = await buscarMades(nombreBusq, sociedad); } catch (e) { console.warn(`  MADES: ${(e as Error).message}`); }
  }
  ficha.push({ semilla: s, confianza: x.confianza, documento: d, padron, candidatos: x.candidatos.slice(0, 10), abogacia: { entidad: ent, miembros: miembrosSociedad, empresas: empresasPersona, por_nombre: abNombre },
    dncp: { propia: dncpPropia, empresas: dncpEmpresas, persona: pg, contactos: cont, empresas_contacto: dncpContactos },
    hermanas: Object.fromEntries([d, ...vs.map((v) => v.ruc), ...cont.map((c) => (c.ruc as string).split("-")[0])].filter((r): r is string => !!r && hermanasDe.has(r)).map((r) => [r, hermanasDe.get(r)])), mades });

  const nAbog = sociedad ? (ent ? (ent.conPersonas ? `${miembrosSociedad.length} personas` : "solo la ficha") : "no está") : `${vs.length} vínculos${abNombre.length ? ` (+${abNombre.length} por nombre)` : ""}`;
  const nDncp = [...dncpPropia, ...dncpEmpresas, ...dncpContactos].reduce((a, r) => a + (r.adjudicaciones as number), 0);
  md.push(`| ${s.texto} | ${TEXTO_CONFIANZA[x.confianza]} | ${padron?.estado ?? "—"} | ${nAbog} | ${dncpPropia.length + dncpEmpresas.length + cont.length ? `${nDncp} adjudicaciones${cont.length ? `, ${cont.length} contactos` : ""}` : "—"} | ${conMades ? mades.length || "—" : "no consultado"} |`);

  detalle.push(`### ${s.texto}`, "");
  if (s.nota) detalle.push(`Fuente de la semilla: ${s.nota}`, "");
  detalle.push(`- **Identificación:** ${TEXTO_CONFIANZA[x.confianza]}${d ? ` → ${d}${padron ? ` (${padron.nombre}, ${padron.estado})` : ""}` : ""}.`);
  if (x.confianza === "homonimos" || x.confianza === "parcial") detalle.push(`  Candidatos: ${x.candidatos.slice(0, 6).map((c) => `${c.nombre} (${c.numero}, ${c.coincidencia})`).join("; ")}${x.candidatos.length > 6 ? "…" : ""}`);
  if (ent) detalle.push(`- **Abogacía:** ${ent.nombre}, inscripción ${ent.inscripcion ?? "—"}, capital ${gs(ent.capital)}${ent.conPersonas ? "" : ", **sin personas cargadas**"}.`);
  for (const m of miembrosSociedad) detalle.push(`  - ${m.rol}: ${m.nombre}${m.documento ? ` (${m.documento})` : ""}${m.ocupacion ? `, ${m.ocupacion}` : ""}${m.detalle ? `, ${m.detalle}` : ""}${m.porcentaje ? `, ${m.porcentaje} %` : ""}`);
  if (sociedad && d && !ent) detalle.push("- **Abogacía:** no está en el registro.");
  if (sociedad && d) detalle.push(...lineasHermanas(d, ""));
  if (!sociedad) {
    if (empresasPersona.length) detalle.push("- **Abogacía (por cédula):**");
    for (const v of empresasPersona) {
      detalle.push(`  - ${v.rol}${v.detalle ? ` (${v.detalle})` : ""} de **${v.entidad?.nombre ?? v.ruc}** (${v.ruc}${v.estado ? `, ${v.estado}` : ""}), ocupación declarada ${v.ocupacion || "—"}, capital ${gs(v.entidad?.capital)}.`);
      for (const o of v.otros.slice(0, 12)) detalle.push(`    - también ${o.rol}: ${o.nombre}${o.documento ? ` (${o.documento})` : ""}${o.ocupacion ? `, ${o.ocupacion}` : ""}`);
      detalle.push(...lineasHermanas(v.ruc, "  "));
    }
    if (d && !empresasPersona.length) detalle.push("- **Abogacía (por cédula):** sin vínculos.");
    for (const a of abNombre.slice(0, 8)) detalle.push(`- Abogacía, mismo nombre (sin confirmar): ${a.rol} de ${entidades.get(a.ruc)?.nombre ?? a.ruc} (${a.ruc}), documento ${a.documento ?? "—"}.`);
  }
  for (const r of [...dncpPropia, ...dncpEmpresas]) {
    detalle.push(`- **DNCP:** ${r.nombre} (${r.ruc}): ${r.ofertas} ofertas y ${r.adjudicaciones} adjudicaciones (${gs(r.adjudicado)}) de ${String(r.desde ?? "").slice(0, 10) || "—"} a ${String(r.hasta ?? "").slice(0, 10) || "—"}. Contacto: ${r.contacto ?? "—"}.`);
    if ((r.convocantes as string[]).length) detalle.push(`  Convocantes: ${(r.convocantes as string[]).filter(Boolean).slice(0, 8).join("; ")}.`);
    detalle.push(`  Alertas: ${(r.alertas as string[]).join(", ") || "ninguna"}.${(r.listas as string[]).length ? ` Listas: ${(r.listas as string[]).join(", ")}.` : ""}`);
  }
  for (const c of cont) {
    detalle.push(`- **Contacto en la DNCP con el mismo nombre (sin confirmar):** ${c.nombre} (${c.ruc}), contacto «${c.contacto}».`);
    const r = dncpContactos.find((k) => k.ruc === c.ruc);
    if (r) detalle.push(`  ${r.ofertas} ofertas y ${r.adjudicaciones} adjudicaciones (${gs(r.adjudicado)}) de ${String(r.desde ?? "").slice(0, 10) || "—"} a ${String(r.hasta ?? "").slice(0, 10) || "—"}. Convocantes: ${(r.convocantes as string[]).filter(Boolean).slice(0, 6).join("; ") || "—"}. Alertas: ${(r.alertas as string[]).join(", ") || "ninguna"}.`);
    detalle.push(...lineasHermanas((c.ruc as string).split("-")[0], "  "));
  }
  if (pg) {
    if ((pg.trabaja_en as string[]).length) detalle.push(`- **Funcionario público (SFP):** ${(pg.trabaja_en as string[]).join("; ")}.`);
    if ((pg.listas as string[]).length) detalle.push(`- **Listas internacionales:** ${(pg.listas as string[]).join("; ")}.`);
  }
  for (const m of mades) detalle.push(`- **MADES (por nombre):** ${m.proponente} — ${m.proyecto} — ${m.ubicacion}${m.anio ? ` (${m.anio})` : ""}${m.expediente ? ` [expediente](${m.expediente})` : ""}.`);
  detalle.push("");
  process.stdout.write(".");
}
md.push("", "## Detalle", "", ...detalle, "## Fuentes", "",
  "- Padrón de RUC de la DNIT (`data/raw/set/ruc*.zip`).",
  "- Registro de beneficiarios finales de la Abogacía del Tesoro (`data/raw/abogacia/`).",
  "- Grafo de la DNCP (OCDS) cargado en Neo4j, con sus alertas.",
  conMades ? "- MADES, relatorios de impacto ambiental (consulta del día; respuestas en `mades/`)." : "- MADES: no consultado (`--sin-mades`).", "");
await writeFile(join(carpeta, "ficha.md"), md.join("\n"));
await writeFile(join(carpeta, "ficha.json"), JSON.stringify(ficha, null, 1));
const cuenta = (c: string) => ids.filter((x) => x.confianza === c).length;
console.log(`\n${semillas.length} semillas: ${cuenta("documento")} con documento, ${cuenta("nombre_unico")} con nombre único, ${cuenta("homonimos")} con homónimos, ${cuenta("parcial") + cuenta("sin_padron")} sin identificar.`);
console.log(`Escrito ${join(carpeta, "ficha.md")}`);
