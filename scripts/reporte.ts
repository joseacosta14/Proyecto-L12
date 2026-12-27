/**
 * Reporte de riesgo en Markdown de una o varias licitaciones.
 *
 *   npm run reporte -- ocds-03ad3f-388443-1 [otro-ocid…]
 *   npm run reporte -- --top 20        las 20 de mayor puntaje
 *   npm run reporte -- … --con-cedulas  sin ocultar las cédulas (solo para uso interno)
 *
 * Deja un archivo por licitación en data/reportes/ (no se sube al repositorio).
 */
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { closeDriver, getDriver } from "../src/db/driver.js";
import { archivoReporte, ranking, reporteLicitacion, reporteMarkdown } from "../src/riesgo/reporte.js";

async function main() {
  const i = process.argv.indexOf("--top");
  const top = i > -1 ? Number(process.argv[i + 1]) : 0;
  let ocids = process.argv.slice(2).filter((a, k, all) => !a.startsWith("--") && all[k - 1] !== "--top");
  if (!ocids.length && !top) {
    console.error("Uso: npm run reporte -- <ocid> [<ocid>…]  o  npm run reporte -- --top 20");
    process.exit(2);
  }
  const driver = getDriver();
  try {
    await driver.verifyConnectivity();
    if (top) ocids = [...ocids, ...(await ranking(driver, { limite: top, desde: 0 })).licitaciones.map((l) => l.ocid)];
    await mkdir("data/reportes", { recursive: true });
    for (const ocid of ocids) {
      const r = await reporteLicitacion(driver, ocid);
      if (!r) { console.warn(`No existe la licitación ${ocid}.`); continue; }
      const archivo = join("data/reportes", archivoReporte(ocid));
      await writeFile(archivo, reporteMarkdown(r, { conCedulas: process.argv.includes("--con-cedulas") }));
      console.log(`${String(r.puntaje).padStart(5)}  ${archivo}`);
    }
  } finally {
    await closeDriver();
  }
}

main().catch((e) => { console.error("Error al generar el reporte:", e); process.exit(1); });
