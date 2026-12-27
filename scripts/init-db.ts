/**
 * Crea el esquema de todos los dominios (constraints e índices, idempotentes)
 * y el del núcleo. Las alertas guardadas antes de que existieran los dominios
 * quedan marcadas como de la DNCP.
 */
import { getDriver, closeDriver } from "../src/db/driver.js";
import { DOMINIOS } from "../src/dominios/index.js";

const NUCLEO = ["CREATE INDEX alerta_dominio IF NOT EXISTS FOR (a:Alerta) ON (a.dominio, a.detector)"];

async function main() {
  const driver = getDriver();
  await driver.verifyConnectivity();
  const session = driver.session();
  try {
    for (const [nombre, sentencias] of [["núcleo", NUCLEO], ...DOMINIOS.map((d) => [d.id, d.esquema] as const)] as const) {
      for (const stmt of sentencias) {
        await session.run(stmt);
        console.log(`ok   ${nombre.padEnd(7)} ${stmt.split(" IF NOT EXISTS")[0]}`);
      }
    }
    await session.run("CALL db.awaitIndexes(300)");
    const m = await session.run("MATCH (a:Alerta) WHERE a.dominio IS NULL SET a.dominio = 'dncp' RETURN count(a) AS n");
    const n = Number(m.records[0].get("n"));
    if (n) console.log(`\n${n} alertas anteriores a los dominios marcadas como dncp.`);
    const res = await session.run("SHOW CONSTRAINTS YIELD name RETURN count(*) AS n");
    console.log(`\nEsquema listo: ${res.records[0].get("n")} constraints.`);
  } finally {
    await session.close();
    await closeDriver();
  }
}

main().catch((err) => {
  console.error("Error inicializando la base:", err.message);
  process.exit(1);
});
