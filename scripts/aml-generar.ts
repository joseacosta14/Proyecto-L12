/**
 * Genera datos AML sintéticos (con tipologías plantadas) en CSV.
 *
 *   npm run aml:generar                          → data/aml/sintetico/
 *   npm run aml:generar -- --semilla 7 --salida data/aml/otra
 *
 * Deja clientes.csv, cuentas.csv, movimientos.csv y esperado.json (los casos
 * plantados, para npm run aml:evaluar).
 */
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { aCsv, COLUMNAS, generarSintetico } from "../src/dominios/aml/sintetico.js";

const arg = (n: string) => { const i = process.argv.indexOf(`--${n}`); return i > -1 ? process.argv[i + 1] : undefined; };

async function main() {
  const salida = arg("salida") ?? "data/aml/sintetico";
  const semilla = Number(arg("semilla") ?? 42);
  const s = generarSintetico({ semilla });
  await mkdir(salida, { recursive: true });
  await writeFile(join(salida, "clientes.csv"), aCsv(s.clientes, COLUMNAS.clientes));
  await writeFile(join(salida, "cuentas.csv"), aCsv(s.cuentas, COLUMNAS.cuentas));
  await writeFile(join(salida, "movimientos.csv"), aCsv(s.movimientos, COLUMNAS.movimientos));
  await writeFile(join(salida, "esperado.json"), JSON.stringify({ semilla, casos: s.esperado }, null, 2));
  console.log(`${s.clientes.length} clientes, ${s.cuentas.length} cuentas, ${s.movimientos.length} movimientos y ${s.esperado.length} tipologías plantadas en ${salida}/ (semilla ${semilla}).`);
}

main().catch((e) => { console.error(e); process.exit(1); });
