/**
 * Informe técnico de señales de riesgo en PDF, para adjuntar a una denuncia.
 *
 *   npm run informe -- ocds-03ad3f-388443-1 [otro-ocid…]
 *   npm run informe -- --top 5           las 5 de mayor puntaje (una por caso)
 *   npm run informe -- … --con-cedulas   sin ocultar las cédulas (solo uso interno)
 *   npm run informe -- … --sin-pdf       solo HTML y evidencia
 *
 * Por licitación deja en data/informes/<número>/: informe.pdf, informe.html,
 * evidencia.json (lo que respalda cada dato) y manifiesto.json (huellas SHA-256).
 * data/ no se sube al repositorio.
 */
import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { closeDriver, getDriver } from "../src/db/driver.js";
import { evidencia, informeHtml, jsonCanonico, manifiesto } from "../src/riesgo/informe.js";
import { htmlAPdf } from "../src/riesgo/pdf.js";
import { ranking, reporteLicitacion } from "../src/riesgo/reporte.js";

function versionCodigo(): string {
  try {
    const commit = execFileSync("git", ["rev-parse", "--short", "HEAD"], { encoding: "utf8" }).trim();
    const sucio = execFileSync("git", ["status", "--porcelain", "--untracked-files=no", "--", "src", "scripts"], { encoding: "utf8" }).trim();
    return sucio ? `${commit}+cambios` : commit;
  } catch {
    return "desconocida";
  }
}

async function main() {
  const args = process.argv.slice(2);
  const i = args.indexOf("--top");
  const top = i > -1 ? Number(args[i + 1]) : 0;
  let ocids = args.filter((a, k) => !a.startsWith("--") && args[k - 1] !== "--top");
  if (!ocids.length && !top) {
    console.error("Uso: npm run informe -- <ocid> [<ocid>…]  o  npm run informe -- --top 5");
    process.exit(2);
  }
  const opciones = { conCedulas: args.includes("--con-cedulas") };
  const meta = { emitido: new Date().toISOString(), version: versionCodigo() };
  const driver = getDriver();
  try {
    await driver.verifyConnectivity();
    if (top) ocids = [...ocids, ...(await ranking(driver, { limite: top, desde: 0, agrupar: true })).licitaciones.map((l) => l.ocid)];
    for (const ocid of ocids) {
      const r = await reporteLicitacion(driver, ocid);
      if (!r) { console.warn(`No existe la licitación ${ocid}.`); continue; }
      const { html, numero, huella } = informeHtml(r, meta, opciones);
      const dir = join("data/informes", numero);
      await mkdir(dir, { recursive: true });
      const archivos: Record<string, string | Uint8Array> = {
        "informe.html": html,
        "evidencia.json": jsonCanonico(evidencia(r, opciones)),
      };
      if (!args.includes("--sin-pdf")) archivos["informe.pdf"] = await htmlAPdf(html);
      for (const [n, c] of Object.entries(archivos)) await writeFile(join(dir, n), c);
      await writeFile(join(dir, "manifiesto.json"), JSON.stringify(manifiesto(numero, huella, meta, archivos), null, 2));
      console.log(`${String(r.puntaje).padStart(5)}  ${numero}  ${ocid}  → ${dir}/`);
    }
  } finally {
    await closeDriver();
  }
}

main().catch((e) => { console.error("Error al generar el informe:", e); process.exit(1); });
