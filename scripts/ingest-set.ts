/**
 * Completa las empresas del grafo con el listado de RUC de la DNIT (ex SET).
 *
 *   npm run ingest:set -- data/raw/set/ruc*.zip
 *
 * Solo toca las empresas que ya están en el grafo: guarda la razón social
 * oficial, el estado del RUC y si el dígito verificador del OCDS coincide.
 * Las que no aparecen en el listado quedan con `en_listado_set = false`.
 * Es idempotente.
 */
import { basename } from "node:path";
import { closeDriver, getDriver } from "../src/db/driver.js";
import { entradasZip, lineasZip } from "../src/etl/fuentes/zip.js";
import { parseLineaSet, partesRuc } from "../src/etl/fuentes/set.js";

async function main() {
  const archivos = process.argv.slice(2).filter((a) => !a.startsWith("--"));
  if (!archivos.length) {
    console.error("Uso: npm run ingest:set -- data/raw/set/ruc0.zip … ruc9.zip");
    process.exit(2);
  }
  const driver = getDriver();
  await driver.verifyConnectivity();
  const fechaCarga = new Date().toISOString();
  try {
    const r = await driver.executeQuery("MATCH (e:Empresa) RETURN e.ruc AS ruc", {}, { routing: "READ" });
    const porNumero = new Map<string, string[]>();
    for (const rec of r.records) {
      const ruc = rec.get("ruc") as string;
      const p = partesRuc(ruc);
      if (!p) continue;
      porNumero.set(p.numero, [...(porNumero.get(p.numero) ?? []), ruc]);
    }
    console.log(`${porNumero.size} empresas del grafo con RUC numérico.`);

    const filas: Record<string, unknown>[] = [];
    let leidas = 0;
    const fechas = new Set<string>();
    for (const archivo of archivos) {
      const fecha = (await entradasZip(archivo))[0]?.fecha;
      if (fecha) fechas.add(fecha);
      const fuente = `DNIT (ex SET) · Listado de RUC · ${basename(archivo)} (${fecha ?? "sin fecha"})`;
      for await (const linea of lineasZip(archivo, "utf8")) {
        leidas++;
        const c = parseLineaSet(linea);
        if (!c) continue;
        for (const ruc of porNumero.get(c.numero) ?? []) {
          filas.push({
            ruc, razon_social_set: c.razon_social, estado_set: c.estado, dv_set: c.dv,
            dv_coincide: partesRuc(ruc)!.dv === c.dv, fuente,
          });
        }
      }
      process.stdout.write(`\r${leidas} líneas leídas · ${filas.length} empresas encontradas   `);
    }
    console.log();

    await driver.executeQuery(
      `MATCH (e:Empresa) WHERE e.ruc =~ '[0-9]+-[0-9]'
       SET e.en_listado_set = false`,
    );
    for (let i = 0; i < filas.length; i += 2000) {
      await driver.executeQuery(
        `UNWIND $filas AS f
         MATCH (e:Empresa {ruc: f.ruc})
         SET e.en_listado_set = true, e.razon_social_set = f.razon_social_set, e.estado_set = f.estado_set,
             e.dv_set = f.dv_set, e.dv_coincide_set = f.dv_coincide, e.fuente_set = f.fuente,
             e.fecha_carga_set = datetime($fecha)`,
        { filas: filas.slice(i, i + 2000), fecha: fechaCarga },
      );
    }
    const res = await driver.executeQuery(
      `MATCH (e:Empresa) WHERE e.en_listado_set IS NOT NULL
       RETURN e.en_listado_set AS en, e.estado_set AS estado, e.dv_coincide_set AS dv, count(*) AS n ORDER BY n DESC`,
      {}, { routing: "READ" },
    );
    console.log(`Listado del ${[...fechas].join(", ")}. Resultado:`);
    for (const x of res.records) console.log(`  en listado ${x.get("en")} · ${x.get("estado") ?? "-"} · DV coincide ${x.get("dv") ?? "-"}: ${x.get("n")}`);
  } finally {
    await closeDriver();
  }
}

main().catch((err) => { console.error("\nError:", err); process.exit(1); });
