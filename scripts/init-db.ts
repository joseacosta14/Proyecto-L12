import { getDriver, closeDriver } from "../src/db/driver.js";
import { CONSTRAINTS, INDEXES } from "../src/db/schema.js";

async function main() {
  const driver = getDriver();
  await driver.verifyConnectivity();
  const session = driver.session();
  try {
    for (const stmt of [...CONSTRAINTS, ...INDEXES]) {
      await session.run(stmt);
      console.log("ok  ", stmt.split(" IF NOT EXISTS")[0]);
    }
    await session.run("CALL db.awaitIndexes(300)");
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
