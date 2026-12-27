/**
 * Carga datos AML (clientes, cuentas y movimientos en CSV; formato en
 * src/dominios/aml/ingesta.ts) y los vincula con la DNCP por RUC y cédula.
 *
 *   npm run ingest:aml -- data/aml/sintetico
 *   npm run ingest:aml -- <carpeta> --fuente "Banco X · exportación 2026-06" [--desde-cero]
 *
 * --desde-cero borra antes los clientes y cuentas de esa fuente y las alertas
 * AML. La carga es idempotente.
 */
import { createReadStream } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { closeDriver, getDriver } from "../src/db/driver.js";
import { borrarAml, cargarAml, parsearClientes, parsearCuentas, parsearMovimientos, referenciasRotas } from "../src/dominios/aml/ingesta.js";
import { filasCsv } from "../src/etl/fuentes/csv.js";

const arg = (n: string) => { const i = process.argv.indexOf(`--${n}`); return i > -1 ? process.argv[i + 1] : undefined; };

async function leer(archivo: string): Promise<Record<string, string>[]> {
  const out: Record<string, string>[] = [];
  for await (const f of filasCsv(createInterface({ input: createReadStream(archivo, "utf8"), crlfDelay: Infinity }))) out.push(f);
  return out;
}

async function main() {
  const dir = process.argv.slice(2).find((a, i, all) => !a.startsWith("--") && !all[i - 1]?.startsWith("--"));
  if (!dir) { console.error("Uso: npm run ingest:aml -- <carpeta con clientes.csv, cuentas.csv y movimientos.csv> [--fuente texto] [--desde-cero]"); process.exit(2); }
  const fuente = arg("fuente") ?? (dir.includes("sintetico") ? "AML · datos sintéticos (npm run aml:generar)" : `AML · ${dir}`);

  const clientes = parsearClientes(await leer(join(dir, "clientes.csv")));
  const cuentas = parsearCuentas(await leer(join(dir, "cuentas.csv")));
  const movimientos = parsearMovimientos(await leer(join(dir, "movimientos.csv")));
  const datos = { clientes: clientes.items, cuentas: cuentas.items, movimientos: movimientos.items };
  const errores = [...clientes.errores, ...cuentas.errores, ...movimientos.errores, ...referenciasRotas(datos)];
  if (errores.length) {
    console.error(`${errores.length} problemas en los CSV:\n${errores.slice(0, 20).join("\n")}`);
    process.exit(1);
  }

  const driver = getDriver();
  try {
    await driver.verifyConnectivity();
    if (process.argv.includes("--desde-cero")) await borrarAml(driver, fuente);
    const t0 = Date.now();
    const v = await cargarAml(driver, datos, { fuente, fecha_extraccion: new Date().toISOString().slice(0, 10) });
    console.log(`${datos.clientes.length} clientes, ${datos.cuentas.length} cuentas y ${datos.movimientos.length} movimientos cargados en ${((Date.now() - t0) / 1000).toFixed(1)} s (fuente: ${fuente}).`);
    console.log(`Vínculos con la DNCP: ${v.es_empresa} clientes son empresas del grafo (RUC) y ${v.es_persona} son personas del grafo (cédula).`);
  } finally {
    await closeDriver();
  }
}

main().catch((e) => { console.error("Error al cargar AML:", e); process.exit(1); });
