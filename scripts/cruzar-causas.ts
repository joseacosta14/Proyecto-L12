/**
 * Cruza los procesados del observatorio de la Corte con las personas del grafo y arma
 * una lista de validación para revisar a mano. No escribe en el grafo: el cruce es por nombre.
 *   npx tsx scripts/cruzar-causas.ts data/raw/set/ruc*.zip
 * Salida: data/casos/validacion-causas/{cruces.json,cruces.csv} (fuera de git).
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { closeDriver, getDriver } from "../src/db/driver.js";
import { coincidenciaNombre, palabrasNombre, type Causa, type Procesado } from "../src/etl/fuentes/csj.js";
import { parseLineaSet } from "../src/etl/fuentes/set.js";
import { lineasZip } from "../src/etl/fuentes/zip.js";

const zips = process.argv.slice(2);
if (!zips.length) { console.error("Uso: npx tsx scripts/cruzar-causas.ts data/raw/set/ruc*.zip"); process.exit(2); }
const causas = new Map((JSON.parse(await readFile("data/raw/csj/causas.json", "utf8")) as Causa[]).map((c) => [String(c.codigoCaso), c]));
const procesados = JSON.parse(await readFile("data/raw/csj/procesados.json", "utf8")) as Record<string, Procesado[]>;

const driver = getDriver();
const r = await driver.executeQuery(
  `MATCH (p:Persona) WHERE coalesce(p.tipo, 'fisica') <> 'juridica'
   RETURN p.documento AS documento, p.nombre_normalizado AS nombre, EXISTS { (p)-[:TRABAJA_EN]->() } AS funcionario,
     [(p)-[v:ES_TITULAR_DE]->(e:Empresa) | {ruc: e.ruc, empresa: e.razon_social, rol: v.rol}] AS empresas`, {}, { routing: "READ" });
await closeDriver();
const personas = r.records.map((x) => ({ ...(x.toObject() as { documento: string; nombre: string; funcionario: boolean; empresas: { ruc: string; empresa: string; rol: string | null }[] }), palabras: palabrasNombre(x.get("nombre")) }));
const porPalabra = new Map<string, typeof personas>();
for (const p of personas) for (const w of p.palabras) { const l = porPalabra.get(w); if (l) l.push(p); else porPalabra.set(w, [p]); }

const cruces: any[] = [];
const vistos = new Set<string>();
let nombres = 0;
for (const [caso, ps] of Object.entries(procesados)) {
  const unicos = new Map(ps.map((p) => [palabrasNombre(p.nombreCompleto).join(" "), p]));
  for (const [clave, p] of unicos) {
    const pal = clave.split(" ").filter(Boolean);
    if (pal.length < 3) continue;
    nombres++;
    const candidatos = new Set(pal.flatMap((w) => porPalabra.get(w) ?? []));
    for (const q of candidatos) {
      const tipo = coincidenciaNombre(pal, q.palabras);
      if (!tipo || vistos.has(`${caso}|${q.documento}`)) continue;
      vistos.add(`${caso}|${q.documento}`);
      const c = causas.get(caso);
      const estados = ps.filter((x) => palabrasNombre(x.nombreCompleto).join(" ") === clave).map((x) => x.descripcionEstadoProcesal).filter(Boolean);
      cruces.push({ coincidencia: tipo, procesado: p.nombreCompleto, persona: q.nombre, documento: q.documento, funcionario: q.funcionario, empresas: q.empresas,
        expediente: c?.nroExpediente, caratula: c?.caratula, delito: c?.hechoPunible, estado_causa: c?.estadoCasoDespacho, estado_procesal: [...new Set(estados)], inicio: c?.fechaPrimerActo, clave: clave });
    }
  }
}
// Homónimos: a cuántos contribuyentes del país les podría corresponder el nombre del expediente.
// Si el cruce es exacto se cuentan los que se llaman igual; si es incompleto, todos los compatibles.
const homonimos = new Map<string, Set<string>>(cruces.map((c) => [c.clave, new Set()]));
const exactas = new Set(cruces.filter((c) => c.coincidencia === "exacto").map((c) => c.clave));
const claves = [...homonimos.keys()].map((k) => [k, k.split(" ")] as const);
for (const z of zips) for await (const l of lineasZip(z, "utf8")) {
  const s = parseLineaSet(l);
  if (!s || !s.razon_social.includes(",")) continue;
  const w = palabrasNombre(s.razon_social);
  for (const [k, kw] of claves) { const t = coincidenciaNombre(kw, w); if (t === "exacto" || (t && !exactas.has(k))) homonimos.get(k)!.add(s.numero); }
}
for (const c of cruces) {
  const h = homonimos.get(c.clave)!;
  c.contribuyentes_con_ese_nombre = h.size;
  c.firmeza = h.size === 1 && h.has(c.documento) ? (c.coincidencia === "exacto" ? "exacto y único en el padrón" : "incompleto pero único en el padrón") : "con homónimos posibles";
}
const orden = ["exacto y único en el padrón", "incompleto pero único en el padrón", "con homónimos posibles"];
cruces.sort((a, b) => orden.indexOf(a.firmeza) - orden.indexOf(b.firmeza) || b.empresas.length - a.empresas.length);
const DIR = "data/casos/validacion-causas";
await mkdir(DIR, { recursive: true });
await writeFile(`${DIR}/cruces.json`, JSON.stringify(cruces, null, 1));
const q = (v: unknown) => `"${String(v ?? "").replace(/"/g, '""')}"`;
await writeFile(`${DIR}/cruces.csv`, ["firmeza,procesado,persona_grafo,documento,funcionario,empresas,delito,estado_procesal,estado_causa,inicio,expediente,caratula,contribuyentes_con_ese_nombre,confirmado,notas",
  ...cruces.map((c) => [c.firmeza, c.procesado, c.persona, c.documento, c.funcionario ? "sí" : "no", [...new Set(c.empresas.map((e: any) => `${e.empresa} (${e.ruc})`))].join("; "), c.delito, c.estado_procesal.join("; "), c.estado_causa, c.inicio, c.expediente, c.caratula, c.contribuyentes_con_ese_nombre, "", ""].map(q).join(","))].join("\n") + "\n");
console.log(`${nombres} procesados con tres palabras o más; ${cruces.length} cruces con ${new Set(cruces.map((c) => c.documento)).size} personas.`);
for (const f of orden) { const l = cruces.filter((c) => c.firmeza === f); console.log(`  ${f}: ${l.length} cruces, ${new Set(l.map((c) => c.documento)).size} personas, ${new Set(l.filter((c) => c.empresas.length).map((c) => c.documento)).size} con empresas`); }
