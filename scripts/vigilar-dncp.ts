/**
 * Vigilancia de la DNCP: avisa si aparecen procesos nuevos o cambios en los que importan a un caso.
 *
 *   npm run vigilar -- [data/casos/vigilancia.json]
 *
 * El archivo de configuración (queda fuera de git, en data/casos/) define:
 *   {
 *     "desde": "2026-11-03",                       // ignora procesos sin movimiento antes de esta fecha
 *     "busquedas": [
 *       { "nombre": "Ofertas de X", "filtro": "tender.tenderers.id=PY-RUC-1234567-8" },
 *       { "nombre": "Llamados de la entidad Y", "filtro": "tender.procuringEntity.name=Y" }
 *     ],
 *     "procesos": [ { "nombre": "Contrato Z", "ocid": "ocds-03ad3f-487906-1" } ]
 *   }
 *
 * `busquedas` usa search/processes de la API v3 (primera página, 50 resultados, los más recientes
 * primero). `procesos` lee el registro completo y compara contratos, enmiendas y adjudicaciones.
 *
 * El estado se guarda junto a la configuración (<nombre>.estado.json) y el informe en
 * <carpeta>/vigilancia/AAAA-MM-DD.md. Si la API falla, no se actualiza el estado: lo que no se
 * pudo leer se vuelve a comparar en la próxima corrida. Código de salida: 0 sin novedades,
 * 1 con novedades, 2 con errores.
 */
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

const BASE = "https://www.contrataciones.gov.py/datos/api/v3/doc";

interface Config {
  desde?: string;
  busquedas?: { nombre: string; filtro: string }[];
  procesos?: { nombre: string; ocid: string }[];
}
interface Estado {
  /** ocid → fecha del último release visto, por búsqueda */
  busquedas: Record<string, Record<string, string>>;
  /** ocid → huella del registro */
  procesos: Record<string, { huella: string; resumen: string }>;
  ultima_corrida?: string;
}

async function getJson(url: string, intentos = 3): Promise<any> {
  let ultimo: unknown;
  for (let i = 0; i < intentos; i++) {
    try {
      const r = await fetch(url, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(60_000) });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return await r.json();
    } catch (e) {
      ultimo = e;
      await new Promise((ok) => setTimeout(ok, 3000 * (i + 1)));
    }
  }
  throw new Error(`${url}: ${(ultimo as Error)?.message ?? ultimo}`);
}

const gs = (n?: number) => (n == null ? "—" : `Gs ${Math.round(n).toLocaleString("es-PY")}`);
const dia = (s?: string) => (s ? s.slice(0, 10) : "—");

function fechaRecord(rec: any): string {
  const fechas = [rec.compiledRelease?.date, ...(rec.releases ?? []).map((r: any) => r.date)].filter(Boolean);
  return fechas.sort().at(-1) ?? "";
}

function lineaProceso(rec: any): string {
  const c = rec.compiledRelease ?? {};
  const t = c.tender ?? {};
  const id = c.planning?.identifier ?? rec.ocid;
  return `**${id}** · ${t.title ?? "(sin título)"} · ${t.procuringEntity?.name ?? c.buyer?.name ?? "?"} · ` +
    `${t.procurementMethodDetails ?? ""} · ${t.statusDetails ?? ""} · último movimiento ${dia(fechaRecord(rec))} · ` +
    `https://www.contrataciones.gov.py/licitaciones/convocatoria/${id}.html`;
}

/** Lo que importa del registro completo: adjudicaciones, contratos (estado, monto, fechas) y enmiendas. */
function resumenProceso(c: any): string {
  const partes: string[] = [];
  partes.push(`estado del llamado: ${c.tender?.statusDetails ?? "?"}`);
  for (const a of c.awards ?? []) {
    const prov = (a.suppliers ?? []).map((s: any) => s.name).join(", ");
    partes.push(`adjudicación ${a.statusDetails ?? a.status} ${dia(a.date)} a ${prov}: ${gs(a.value?.amount)}`);
  }
  for (const k of c.contracts ?? []) {
    const enm = (k.amendments ?? []).map((m: any) => `${dia(m.date)} ${m.description ?? m.rationale ?? ""}`.trim());
    const pagos = (k.implementation?.transactions ?? []).reduce((s: number, t: any) => s + (t.value?.amount ?? 0), 0);
    partes.push(
      `contrato ${k.id}: ${k.statusDetails ?? k.status}, ${gs(k.value?.amount)}, ` +
      `vigencia ${dia(k.period?.startDate)} a ${dia(k.period?.endDate)}` +
      (pagos ? `, pagos publicados ${gs(pagos)}` : "") +
      (enm.length ? `, enmiendas: ${enm.join("; ")}` : "") +
      `, documentos: ${(k.documents ?? []).length}`,
    );
  }
  return partes.join("\n");
}

async function main() {
  const rutaConfig = process.argv[2] ?? "data/casos/vigilancia.json";
  if (!existsSync(rutaConfig)) {
    console.error(`No existe ${rutaConfig}. Ver el formato al inicio de scripts/vigilar-dncp.ts.`);
    process.exit(2);
  }
  const config: Config = JSON.parse(await readFile(rutaConfig, "utf8"));
  const rutaEstado = rutaConfig.replace(/\.json$/, "") + ".estado.json";
  const primera = !existsSync(rutaEstado);
  const estado: Estado = primera
    ? { busquedas: {}, procesos: {} }
    : JSON.parse(await readFile(rutaEstado, "utf8"));
  const desde = config.desde ?? "";

  const novedades: string[] = [];
  const errores: string[] = [];
  const sinCambios: string[] = [];

  for (const b of config.busquedas ?? []) {
    try {
      const d = await getJson(`${BASE}/search/processes?${b.filtro}&items_per_page=50`);
      const vistos = estado.busquedas[b.filtro] ?? {};
      const nuevos: string[] = [];
      const actualizados: string[] = [];
      for (const rec of d.records ?? []) {
        const f = fechaRecord(rec);
        if (f && desde && f.slice(0, 10) < desde) continue;
        if (!(rec.ocid in vistos)) nuevos.push(lineaProceso(rec));
        else if (vistos[rec.ocid] !== f) actualizados.push(lineaProceso(rec));
        vistos[rec.ocid] = f;
      }
      estado.busquedas[b.filtro] = vistos;
      if (nuevos.length || actualizados.length) {
        novedades.push(`### ${b.nombre}\n` +
          nuevos.map((l) => `- NUEVO: ${l}`).join("\n") + (nuevos.length && actualizados.length ? "\n" : "") +
          actualizados.map((l) => `- CON MOVIMIENTO: ${l}`).join("\n"));
      } else sinCambios.push(`${b.nombre} (${d.pagination?.total_items ?? "?"} procesos en total)`);
    } catch (e) {
      errores.push(`${b.nombre}: ${(e as Error).message}`);
    }
  }

  for (const p of config.procesos ?? []) {
    try {
      const d = await getJson(`${BASE}/ocds/record/${encodeURIComponent(p.ocid)}`);
      const c = d.records?.[0]?.compiledRelease ?? d.compiledRelease;
      if (!c) throw new Error("respuesta sin compiledRelease");
      const resumen = resumenProceso(c);
      const huella = createHash("sha256").update(resumen).digest("hex").slice(0, 16);
      const antes = estado.procesos[p.ocid];
      if (!antes || antes.huella !== huella) {
        novedades.push(`### ${p.nombre} (${p.ocid})\n` +
          (antes ? `Antes:\n\`\`\`\n${antes.resumen}\n\`\`\`\nAhora:\n` : "") +
          `\`\`\`\n${resumen}\n\`\`\``);
      } else sinCambios.push(p.nombre);
      estado.procesos[p.ocid] = { huella, resumen };
    } catch (e) {
      errores.push(`${p.nombre}: ${(e as Error).message}`);
    }
  }

  const hoy = new Date().toISOString().slice(0, 10);
  const informe = [
    `# Vigilancia DNCP · ${hoy}`,
    primera ? "\n_Primera corrida: todo lo posterior a la fecha de inicio aparece como nuevo._" : "",
    desde ? `\nDesde: ${desde}. Corrida anterior: ${estado.ultima_corrida ?? "ninguna"}.` : "",
    `\n## Novedades\n\n${novedades.length ? novedades.join("\n\n") : "Ninguna."}`,
    errores.length ? `\n## Errores (se vuelve a intentar en la próxima corrida)\n\n${errores.map((e) => `- ${e}`).join("\n")}` : "",
    sinCambios.length ? `\n## Sin cambios\n\n${sinCambios.map((s) => `- ${s}`).join("\n")}` : "",
  ].join("\n");

  // Las búsquedas o procesos que fallaron no tocan su estado anterior (se reemplazan solo los leídos).
  estado.ultima_corrida = new Date().toISOString();
  await writeFile(rutaEstado, JSON.stringify(estado, null, 2));
  const carpeta = join(dirname(rutaConfig), "vigilancia");
  await mkdir(carpeta, { recursive: true });
  await writeFile(join(carpeta, `${hoy}.md`), informe + "\n");
  console.log(informe);
  process.exit(errores.length ? 2 : novedades.length ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(2);
});
