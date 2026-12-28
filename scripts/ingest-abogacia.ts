/**
 * Carga socios, directivos y beneficiarios finales de la Abogacía del Tesoro.
 *
 *   npm run ingest:abogacia -- [data/raw/abogacia]
 *
 * Crea (:Persona)-[:ES_TITULAR_DE {rol}]->(:Empresa) solo para las empresas que ya
 * están en el grafo (cruce por RUC sin DV). Un mismo par persona-empresa puede tener
 * hasta tres vínculos, uno por rol. Así A1, A5 y D1 ven a los dueños y directivos
 * de las sociedades, no solo a los titulares de las unipersonales del OCDS.
 * Es idempotente: vuelve a escribir los vínculos de la Abogacía.
 */
import { createReadStream } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { closeDriver, getDriver } from "../src/db/driver.js";
import { filasCsv } from "../src/etl/fuentes/csv.js";
import { partesRuc } from "../src/etl/fuentes/set.js";
import { vinculoAbogacia, type RolAbogacia, type VinculoAbogacia } from "../src/etl/fuentes/abogacia.js";

const ARCHIVOS: [string, RolAbogacia][] = [
  ["socios-full.csv", "socio"],
  ["directivos-full.csv", "directivo"],
  ["beneficiario-final-full.csv", "beneficiario_final"],
];

async function main() {
  const dir = process.argv.slice(2).find((a) => !a.startsWith("--")) ?? "data/raw/abogacia";
  const driver = getDriver();
  await driver.verifyConnectivity();
  const fuente = "Abogacía del Tesoro · Registro de beneficiarios finales (datos.abogacia.gov.py, act. 2025-07-08)";
  try {
    const r = await driver.executeQuery("MATCH (e:Empresa) RETURN e.ruc AS ruc", {}, { routing: "READ" });
    const porNumero = new Map<string, string[]>();
    for (const rec of r.records) {
      const p = partesRuc(rec.get("ruc") as string);
      if (p) porNumero.set(p.numero, [...(porNumero.get(p.numero) ?? []), rec.get("ruc") as string]);
    }

    const filas: (Omit<VinculoAbogacia, "ruc_numero"> & { ruc: string })[] = [];
    for (const [archivo, rol] of ARCHIVOS) {
      let leidas = 0, descartadas = 0, fuera = 0;
      const rl = createInterface({ input: createReadStream(join(dir, archivo), "latin1"), crlfDelay: Infinity });
      for await (const f of filasCsv(rl, ";")) {
        leidas++;
        const v = vinculoAbogacia(f, rol);
        if (!v) { descartadas++; continue; }
        const rucs = porNumero.get(v.ruc_numero);
        if (!rucs) { fuera++; continue; }
        const { ruc_numero, ...resto } = v;
        for (const ruc of rucs) filas.push({ ...resto, ruc });
      }
      console.log(`${archivo}: ${leidas} filas · ${descartadas} descartadas (corridas, sin documento o síndicos) · ${fuera} de empresas fuera del grafo`);
    }
    // Una fila por (persona, empresa, rol): si se repite, queda la de fecha más reciente.
    const unicas = new Map<string, (typeof filas)[number]>();
    for (const f of filas) {
      const k = `${f.documento}|${f.ruc}|${f.rol}`;
      const prev = unicas.get(k);
      if (!prev || (f.desde ?? "") > (prev.desde ?? "")) unicas.set(k, f);
    }
    const lote = [...unicas.values()];
    console.log(`${lote.length} vínculos a cargar.`);

    for (let i = 0; i < lote.length; i += 2000) {
      await driver.executeQuery(
        `UNWIND $filas AS f
         MATCH (e:Empresa {ruc: f.ruc})
         MERGE (p:Persona {documento: f.documento})
         SET p.nombre_normalizado = coalesce(p.nombre_normalizado, f.nombre),
             p.tipo = coalesce(p.tipo, f.tipo),
             p.fuente = coalesce(p.fuente, $fuente), p.fecha_carga = coalesce(p.fecha_carga, datetime())
         MERGE (p)-[t:ES_TITULAR_DE {rol: f.rol}]->(e)
         SET t.detalle = f.detalle, t.porcentaje = f.porcentaje,
             t.desde = CASE WHEN f.desde IS NULL THEN null ELSE date(f.desde) END,
             t.nro_tramite = f.nro_tramite, t.fuente = $fuente`,
        { filas: lote.slice(i, i + 2000), fuente },
      );
    }
    const res = await driver.executeQuery(
      `MATCH (p:Persona)-[t:ES_TITULAR_DE]->(e:Empresa) WHERE t.rol IS NOT NULL
       RETURN t.rol AS rol, count(t) AS vinculos, count(DISTINCT p) AS personas, count(DISTINCT e) AS empresas ORDER BY rol`,
      {}, { routing: "READ" },
    );
    for (const x of res.records) console.log(`  ${x.get("rol")}: ${x.get("vinculos")} vínculos, ${x.get("personas")} personas, ${x.get("empresas")} empresas`);
  } finally {
    await closeDriver();
  }
}

main().catch((err) => { console.error("\nError:", err); process.exit(1); });
