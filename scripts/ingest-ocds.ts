/**
 * Ingesta de datos OCDS de la DNCP al grafo.
 *
 *   npm run ingest -- data/raw/ocp-63/2026.jsonl.gz [--limit 1000] [--lote 200]
 *   npm run ingest -- data/raw/ocp-63/2026.jsonl.gz --solo items
 *   npm run ingest -- data/raw/ocp-63/2026.jsonl.gz --solo adjudicaciones
 *   npm run ingest -- data/raw/ocp-63/2026.jsonl.gz --solo pagos
 *   npm run ingest -- data/raw/ocp-63/2026.jsonl.gz --solo contactos_institucion
 *
 * `--solo items` carga solo los ítems adjudicados (precio unitario y catálogo),
 * para bases cargadas antes de la Fase 11: las adjudicaciones ya tienen que estar.
 * `--solo adjudicaciones` recarga solo las adjudicaciones (por ejemplo, para agregar la
 * fecha de firma del contrato): las licitaciones ya tienen que estar.
 * `--solo pagos` recarga las adjudicaciones con sus contratos y los pagos (`COBRO`).
 * `--solo contactos_institucion` carga solo el teléfono y el correo de cada convocante (`USA_CONTACTO`):
 * las instituciones ya tienen que estar.
 *
 * Es idempotente: correrlo dos veces sobre el mismo archivo no duplica nada.
 */
import { basename } from "node:path";
import { closeDriver, getDriver } from "../src/db/driver.js";
import { loadBatch } from "../src/etl/loader.js";
import { mapRelease } from "../src/etl/ocds/mapper.js";
import { readReleases } from "../src/etl/ocds/reader.js";
import { batchSize, emptyBatch, mergeBatches } from "../src/etl/ocds/types.js";

function arg(name: string, def?: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 ? process.argv[i + 1] : def;
}

async function main() {
  const file = process.argv.slice(2).find((a, i, all) => !a.startsWith("--") && !all[i - 1]?.startsWith("--"));
  if (!file) {
    console.error("Uso: npm run ingest -- <archivo.jsonl.gz|.json> [--limit N] [--lote N] [--fuente texto] [--solo items|adjudicaciones|pagos|contactos_institucion]");
    process.exit(2);
  }
  const limit = Number(arg("limit", "0"));
  const solo = arg("solo");
  if (solo && !["items", "adjudicaciones", "pagos", "contactos_institucion"].includes(solo)) {
    console.error("--solo admite 'items', 'adjudicaciones', 'pagos' o 'contactos_institucion'");
    process.exit(2);
  }
  const porLote = Number(arg("lote", "200"));
  const meta = {
    fuente: arg("fuente", `DNCP OCDS v3 (OCP Data Registry pub. 63) · ${basename(file)}`)!,
    fecha_carga: new Date().toISOString(),
  };

  const driver = getDriver();
  await driver.verifyConnectivity();

  const t0 = Date.now();
  let registros = 0, lotes = 0, filas = 0;
  let batch = emptyBatch();
  let enLote = 0;

  const flush = async () => {
    if (!enLote) return;
    await loadBatch(driver, batch, meta);
    filas += batchSize(batch);
    lotes++;
    batch = emptyBatch();
    enLote = 0;
    const seg = (Date.now() - t0) / 1000;
    process.stdout.write(`\r${registros} registros · ${lotes} lotes · ${(registros / seg).toFixed(0)} reg/s   `);
  };

  try {
    for await (const release of readReleases(file)) {
      const b = mapRelease(release);
      const parte = solo === "pagos" ? { ...emptyBatch(), adjudicaciones: b.adjudicaciones, cobros: b.cobros }
        : solo ? { ...emptyBatch(), [solo]: b[solo as "items" | "adjudicaciones" | "contactos_institucion"] } : b;
      mergeBatches(batch, parte);
      registros++;
      enLote++;
      if (enLote >= porLote) await flush();
      if (limit && registros >= limit) break;
    }
    await flush();
    console.log(`\nListo: ${registros} registros, ${filas} filas en ${((Date.now() - t0) / 1000).toFixed(1)} s.`);
  } finally {
    await closeDriver();
  }
}

main().catch((err) => {
  console.error("\nError en la ingesta:", err);
  process.exit(1);
});
