/**
 * Recalcula el puntaje de riesgo con las alertas que ya están en el grafo
 * (sin correr los detectores) y muestra las primeras unidades.
 *
 *   npm run riesgo
 *   npm run riesgo -- --top 50
 *   npm run riesgo -- --dominio aml
 */
import { calcularPuntajes, rankingUnidades } from "../src/core/calculo.js";
import { closeDriver, getDriver } from "../src/db/driver.js";
import { dominio } from "../src/dominios/index.js";
import { calcularRiesgo } from "../src/riesgo/calculo.js";
import { ranking } from "../src/riesgo/reporte.js";

const arg = (n: string) => { const i = process.argv.indexOf(`--${n}`); return i > -1 ? process.argv[i + 1] : undefined; };

async function main() {
  const top = Number(arg("top") ?? 20);
  const dom = dominio(arg("dominio") ?? "dncp");
  const driver = getDriver();
  try {
    await driver.verifyConnectivity();
    if (dom.id === "dncp") {
      console.log(JSON.stringify(await calcularRiesgo(driver), null, 2));
      const { licitaciones } = await ranking(driver, { limite: top, desde: 0 });
      for (const l of licitaciones) {
        console.log(`${String(l.puntaje).padStart(5)}  ${l.detectores.join("+").padEnd(16)} ${l.ocid}  ${(l.institucion ?? "").slice(0, 40).padEnd(40)}  ${(l.titulo ?? "").slice(0, 70)}`);
      }
      return;
    }
    console.log(JSON.stringify((await calcularPuntajes(driver, dom)).resumen, null, 2));
    const { unidades } = await rankingUnidades(driver, dom, { limite: top });
    for (const u of unidades) {
      const datos = dom.unidad.mostrar.map((k) => u.datos[k] ?? "").join(" · ");
      console.log(`${String(u.puntaje).padStart(5)}  ${u.detectores.join("+").padEnd(16)} ${String(u.clave).padEnd(12)} ${datos.slice(0, 90)}`);
    }
  } finally {
    await closeDriver();
  }
}

main().catch((e) => { console.error("Error al calcular el riesgo:", e); process.exit(1); });
