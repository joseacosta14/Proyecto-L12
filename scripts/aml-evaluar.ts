/**
 * Mide si el puntaje AML encuentra las tipologías plantadas por el generador.
 *
 *   npm run aml:evaluar                                   (data/aml/sintetico/esperado.json)
 *   npm run aml:evaluar -- data/aml/otra/esperado.json --top 20
 *
 * Correr antes npm run detect -- --dominio aml.
 */
import { readFile } from "node:fs/promises";
import { leerSenalesPorUnidad } from "../src/core/calculo.js";
import { configPuntaje } from "../src/core/dominio.js";
import { puntuarTodas } from "../src/core/puntaje.js";
import { closeDriver, getDriver } from "../src/db/driver.js";
import { evaluarEsperado } from "../src/dominios/aml/evaluacion.js";
import { DOMINIO_AML } from "../src/dominios/aml/index.js";
import type { CasoEsperado } from "../src/dominios/aml/sintetico.js";

const arg = (n: string) => { const i = process.argv.indexOf(`--${n}`); return i > -1 ? process.argv[i + 1] : undefined; };

async function main() {
  const archivo = process.argv.slice(2).find((a, i, all) => !a.startsWith("--") && !all[i - 1]?.startsWith("--")) ?? "data/aml/sintetico/esperado.json";
  const top = Number(arg("top") ?? 20);
  const { casos } = JSON.parse(await readFile(archivo, "utf8")) as { casos: CasoEsperado[] };
  const driver = getDriver();
  try {
    await driver.verifyConnectivity();
    const senales = await leerSenalesPorUnidad(driver, DOMINIO_AML);
    const { records: [r] } = await driver.executeQuery("MATCH (c:Cliente) RETURN count(c) AS n");
    const universo = Number(r.get("n"));
    const ev = evaluarEsperado(casos, puntuarTodas(senales, configPuntaje(DOMINIO_AML)), senales, universo, top);
    console.log(`Universo: ${universo} clientes · ${ev.positivos} plantados`);
    console.log(`AUC (plantados contra el resto): ${ev.auc?.toFixed(3) ?? "—"} · plantados en el top ${top}: ${ev.en_top}/${ev.positivos}\n`);
    for (const c of ev.casos) {
      console.log(`${c.tipologia.padEnd(28)} detectores esperados ${c.esperados.join("+").padEnd(10)} encontrados ${c.encontrados.join("+").padEnd(12) || "—".padEnd(12)} ${c.faltan.length ? `faltan ${c.faltan.join("+")}` : "ok"}`);
      for (const x of c.clientes) console.log(`    ${x.id.padEnd(6)} puesto ${String(x.puesto ?? "—").padStart(4)}  puntaje ${String(x.puntaje).padStart(5)}  ${x.detectores.join("+")}`);
    }
    if (ev.falsos_top.length) console.log(`\nNo plantados en el top ${top}: ${ev.falsos_top.map((x) => `${x.id} (${x.puntaje}, ${x.detectores.join("+")})`).join(", ")}`);
  } finally {
    await closeDriver();
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
