/**
 * Corre los detectores de señales de riesgo de un dominio sobre el grafo.
 *
 *   npm run detect                      todos los detectores de la DNCP
 *   npm run detect -- --dominio aml     los del dominio AML
 *   npm run detect -- --solo A1,A5      solo algunos
 *   npm run detect -- --sin-guardar     no escribe (:Alerta) en el grafo
 *
 * Deja un reporte JSON en data/alertas/ y, salvo --sin-guardar, reemplaza
 * los nodos (:Alerta) de cada detector que corre y recalcula el puntaje de
 * riesgo de las unidades del dominio (src/core/calculo.ts).
 */
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { calcularPuntajes } from "../src/core/calculo.js";
import { guardarSenales } from "../src/core/persistencia.js";
import { ordenarAlertas, type Senal } from "../src/core/senales.js";
import { closeDriver, getDriver } from "../src/db/driver.js";
import { dominio } from "../src/dominios/index.js";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 ? process.argv[i + 1] : undefined;
}

async function main() {
  const dom = dominio(arg("dominio") ?? "dncp");
  const solo = arg("solo")?.toUpperCase().split(",").map((s) => s.trim());
  const guardar = !process.argv.includes("--sin-guardar");
  const detectores = solo ? dom.detectores.filter((d) => solo.includes(d.id)) : dom.detectores;
  if (!detectores.length) {
    console.error(`Ningún detector de ${dom.id} coincide con ${solo}. Disponibles: ${dom.detectores.map((d) => d.id).join(", ")}`);
    process.exit(2);
  }

  const driver = getDriver();
  await driver.verifyConnectivity();
  const generada = new Date().toISOString();
  const reporte: { dominio: string; generada: string; detectores: unknown[]; alertas: Senal[] } = { dominio: dom.id, generada, detectores: [], alertas: [] };

  try {
    for (const d of detectores) {
      const t0 = Date.now();
      const session = driver.session({ defaultAccessMode: "READ" });
      let alertas: Senal[];
      try {
        alertas = ordenarAlertas(await d.ejecutar(session, d.parametros));
      } finally {
        await session.close();
      }
      if (guardar) await guardarSenales(driver, dom, d.id, alertas, generada);

      const porNivel = { alta: 0, media: 0, baja: 0 };
      for (const a of alertas) porNivel[a.nivel]++;
      console.log(
        `${d.id} ${d.nombre.padEnd(26)} ${String(alertas.length).padStart(5)} alertas ` +
          `(alta ${porNivel.alta}, media ${porNivel.media}, baja ${porNivel.baja}) en ${((Date.now() - t0) / 1000).toFixed(1)} s`,
      );
      reporte.detectores.push({ id: d.id, nombre: d.nombre, descripcion: d.descripcion, parametros: d.parametros, ...porNivel });
      reporte.alertas.push(...alertas);
    }

    await mkdir("data/alertas", { recursive: true });
    const prefijo = dom.id === "dncp" ? "alertas" : `alertas-${dom.id}`;
    const archivo = join("data/alertas", `${prefijo}-${generada.slice(0, 19).replace(/:/g, "-")}.json`);
    await writeFile(archivo, JSON.stringify(reporte, null, 2));
    console.log(`Reporte: ${archivo}${guardar ? " · alertas guardadas en el grafo como (:Alerta)" : ""}`);
    if (guardar) {
      const { resumen: r } = await calcularPuntajes(driver, dom);
      console.log(`Puntaje de riesgo: ${r.con_puntaje} ${dom.unidad.plural} con puntaje (mediana ${r.percentiles.p50}, p99 ${r.percentiles.p99}, máximo ${r.percentiles.p100}).`);
    }
  } finally {
    await closeDriver();
  }
}

main().catch((e) => {
  console.error("Error al detectar:", e);
  process.exit(1);
});
