/** Conteo de nodos y relaciones por tipo: npm run stats */
import { closeDriver, getDriver } from "../src/db/driver.js";

async function main() {
  const session = getDriver().session();
  try {
    const nodos = await session.run(
      "CALL db.labels() YIELD label CALL (label) { MATCH (n) WHERE label IN labels(n) RETURN count(n) AS n } RETURN label, n ORDER BY label",
    );
    const rels = await session.run(
      "CALL db.relationshipTypes() YIELD relationshipType AS t CALL (t) { MATCH ()-[r]->() WHERE type(r) = t RETURN count(r) AS n } RETURN t, n ORDER BY t",
    );
    const out: Record<string, number> = {};
    for (const r of nodos.records) out[`(:${r.get("label")})`] = r.get("n");
    for (const r of rels.records) out[`[:${r.get("t")}]`] = r.get("n");
    const ancho = Math.max(...Object.keys(out).map((k) => k.length));
    for (const [k, v] of Object.entries(out)) console.log(`${k.padEnd(ancho)}  ${String(v).padStart(9)}`);
  } finally {
    await session.close();
    await closeDriver();
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
