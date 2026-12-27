/**
 * Recalcula el puntaje de riesgo de las licitaciones con las alertas que ya
 * están en el grafo (sin correr los detectores) y muestra las primeras.
 *
 *   npm run riesgo
 *   npm run riesgo -- --top 50
 */
import { closeDriver, getDriver } from "../src/db/driver.js";
import { calcularRiesgo } from "../src/riesgo/calculo.js";
import { ranking } from "../src/riesgo/reporte.js";

async function main() {
  const i = process.argv.indexOf("--top");
  const top = i > -1 ? Number(process.argv[i + 1]) : 20;
  const driver = getDriver();
  try {
    await driver.verifyConnectivity();
    const r = await calcularRiesgo(driver);
    console.log(JSON.stringify(r, null, 2));
    const { licitaciones } = await ranking(driver, { limite: top, desde: 0 });
    for (const l of licitaciones) {
      console.log(`${String(l.puntaje).padStart(5)}  ${l.detectores.join("+").padEnd(16)} ${l.ocid}  ${(l.institucion ?? "").slice(0, 40).padEnd(40)}  ${(l.titulo ?? "").slice(0, 70)}`);
    }
  } finally {
    await closeDriver();
  }
}

main().catch((e) => { console.error("Error al calcular el riesgo:", e); process.exit(1); });
