/**
 * Calibración del puntaje de riesgo.
 *
 *   npm run calibrar
 *   npm run calibrar -- --top 200            tamaño del ranking alto (por defecto 100)
 *   npm run calibrar -- --sin C3,B7          evalúa los casos sin esos detectores
 *   npm run calibrar -- --casos otro.csv     otro archivo de casos
 *
 * Revisa la coherencia interna (detectores que se solapan, cuáles dominan el
 * ranking, cuánto depende el ranking de cada uno) y, si hay casos conocidos en
 * data/calibracion/casos.csv o sanciones de la DNCP cargadas, dónde quedan en
 * el ranking. Deja el resultado en data/calibracion/corridas/.
 */
import { createReadStream, existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { createInterface } from "node:readline";
import { join } from "node:path";
import { closeDriver, getDriver } from "../src/db/driver.js";
import { filasCsv } from "../src/etl/fuentes/csv.js";
import { leerAlertasPorLicitacion } from "../src/riesgo/calculo.js";
import {
  auc, coocurrencia, dominancia, evaluarCasos, ordenarRanking, parsearCasos, repeticion, sensibilidad, tasaPorDetector, type EvaluacionCasos,
} from "../src/riesgo/calibracion.js";
import { PESOS, pesosSin, puntuarTodas } from "../src/riesgo/puntaje.js";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 ? process.argv[i + 1] : undefined;
}

const pct = (x: number | null) => (x === null ? "—" : `${(x * 100).toFixed(1)} %`);

function mostrarEvaluacion(titulo: string, e: EvaluacionCasos) {
  console.log(`\n${titulo}: ${e.positivos} positivos, ${e.negativos} negativos (universo ${e.universo} licitaciones)`);
  console.log(`  sin puntaje: ${e.positivos_sin_puntaje} · percentil mediano: ${pct(e.percentil_mediano_positivos)} · ` +
    `recall top 1/5/10 %: ${Object.values(e.recall).map(pct).join(" / ")} · AUC contra ${e.auc_contra}: ${e.auc?.toFixed(3) ?? "—"}`);
  for (const d of e.detalle.slice(0, 15)) {
    console.log(`  ${d.etiqueta.padEnd(9)} ${String(d.puntaje).padStart(5)}  ${pct(d.percentil).padStart(8)}  ${d.detectores.join("+").padEnd(14)} ${d.ocid}  ${d.fuente.slice(0, 50)}`);
  }
}

async function main() {
  const top = Number(arg("top") ?? 100);
  const sin = arg("sin")?.toUpperCase().split(",").map((s) => s.trim()).filter(Boolean) ?? [];
  const archivoCasos = arg("casos") ?? "data/calibracion/casos.csv";
  const driver = getDriver();
  const salida: Record<string, unknown> = { generada: new Date().toISOString(), top, sin, pesos: PESOS };

  try {
    await driver.verifyConnectivity();
    const porLicitacion = await leerAlertasPorLicitacion(driver);
    const s = driver.session({ defaultAccessMode: "READ" });
    let universo: string[];
    try {
      universo = (await s.run("MATCH (l:Licitacion) RETURN l.ocid AS ocid")).records.map((r) => r.get("ocid") as string);
    } finally {
      await s.close();
    }
    const puntajes = puntuarTodas(porLicitacion);
    const ranking = ordenarRanking(puntajes);
    console.log(`${universo.length} licitaciones; ${puntajes.size} con alertas; ${ranking.length} con puntaje.`);

    const co = coocurrencia(porLicitacion, universo.length);
    console.log("\nDetectores que salen juntos (solapamiento = ambas / el menor; lift > 1 = más de lo esperable):");
    for (const p of co.slice(0, 12)) {
      console.log(`  ${p.a}+${p.b}`.padEnd(10) + ` ${String(p.ambas).padStart(5)} juntas · solapamiento ${pct(p.solapamiento).padStart(7)} · lift ${p.lift.toFixed(1)}`);
    }

    const dom = dominancia(puntajes, top);
    console.log(`\nQué aporta los puntos de las ${top} primeras:`);
    for (const d of dom) console.log(`  ${d.detector}  ${pct(d.parte).padStart(7)} de los puntos, en ${d.licitaciones} licitaciones`);

    const rep = repeticion(puntajes, top);
    console.log(`\nAlertas que más se repiten en las ${top} primeras (el mismo caso en varias licitaciones):`);
    for (const r of rep.slice(0, 6)) console.log(`  ${r.caso.padEnd(34)} ${String(r.licitaciones).padStart(4)} licitaciones (${pct(r.parte)})`);

    const sen = sensibilidad(porLicitacion, top);
    console.log(`\nSi se saca un detector, cuántas de las ${top} primeras siguen arriba:`);
    for (const x of sen.filter((x) => x.salen > 0)) console.log(`  sin ${x.detector}: ${pct(x.se_mantiene)} (salen ${x.salen})`);

    Object.assign(salida, { universo: universo.length, con_puntaje: ranking.length, coocurrencia: co, dominancia: dom, repeticion: rep, sensibilidad: sen });

    // Casos conocidos del archivo
    const pesos = sin.length ? pesosSin(sin) : PESOS;
    const puntajesEval = sin.length ? puntuarTodas(porLicitacion, pesos) : puntajes;
    if (existsSync(archivoCasos)) {
      const filas: Record<string, string>[] = [];
      for await (const f of filasCsv(createInterface({ input: createReadStream(archivoCasos), crlfDelay: Infinity }))) filas.push(f);
      const { casos, errores } = parsearCasos(filas);
      for (const e of errores) console.warn(`  ${archivoCasos}: ${e}`);
      if (casos.length) {
        const s2 = driver.session({ defaultAccessMode: "READ" });
        let resueltos: { ocid: string; etiqueta: "positivo" | "negativo"; fuente: string }[];
        try {
          const r = await s2.run(`
            UNWIND $casos AS c
            CALL (c) {
              MATCH (l:Licitacion) WHERE c.tipo = 'licitacion' AND (l.ocid = c.clave OR l.id_llamado = c.clave)
              RETURN l
              UNION
              MATCH (:Empresa {ruc: c.clave})-[:ADJUDICADA_EN]->(:Adjudicacion)<-[:TIENE_ADJUDICACION]-(l:Licitacion)
              WHERE c.tipo = 'empresa'
              RETURN l
            }
            RETURN DISTINCT l.ocid AS ocid, c.etiqueta AS etiqueta, c.fuente AS fuente`, { casos });
          resueltos = r.records.map((x) => x.toObject() as (typeof resueltos)[number]);
        } finally {
          await s2.close();
        }
        const ev = evaluarCasos(puntajesEval, universo, resueltos);
        mostrarEvaluacion(`Casos conocidos (${casos.length} en ${archivoCasos}${sin.length ? `, sin ${sin.join(",")}` : ""})`, ev);
        salida.casos = ev;
      } else {
        console.log(`\nNo hay casos conocidos en ${archivoCasos}: sin ellos solo se revisa la coherencia interna. Ver docs/PUNTAJE.md.`);
      }
    }

    // Sanciones de la DNCP como casos: licitaciones que la empresa ganó en los 3 años antes de la sanción.
    // Se evalúa sin C3, que es el detector que usa las mismas sanciones. Además del AUC contra todo el
    // resto, se compara contra un control más justo: las demás licitaciones con adjudicación fechada
    // (las que no se adjudicaron no pueden tener un ganador sancionado).
    const s3 = driver.session({ defaultAccessMode: "READ" });
    let sancionadas: { ocid: string; etiqueta: "positivo"; fuente: string; tipo: string }[];
    let adjudicadas: string[];
    try {
      const r = await s3.run(`
        MATCH (e:Empresa)-[:SANCIONADA]->(s:Sancion)
        MATCH (e)-[:ADJUDICADA_EN]->(a:Adjudicacion)<-[:TIENE_ADJUDICACION]-(l:Licitacion)
        WHERE a.fecha_adjudicacion IS NOT NULL AND date(a.fecha_adjudicacion) <= date(s.desde)
          AND date(a.fecha_adjudicacion) >= date(s.desde) - duration({years: 3})
        RETURN DISTINCT l.ocid AS ocid, 'positivo' AS etiqueta, 'DNCP, sanción ' + coalesce(s.resolucion, s.id) AS fuente, s.tipo AS tipo`);
      sancionadas = r.records.map((x) => x.toObject() as (typeof sancionadas)[number]);
      adjudicadas = (await s3.run(`
        MATCH (l:Licitacion)-[:TIENE_ADJUDICACION]->(a:Adjudicacion) WHERE a.fecha_adjudicacion IS NOT NULL
        RETURN DISTINCT l.ocid AS ocid`)).records.map((x) => x.get("ocid") as string);
    } finally {
      await s3.close();
    }
    if (sancionadas.length) {
      const sinC3 = puntuarTodas(porLicitacion, pesosSin(["C3", ...sin]));
      const ev = evaluarCasos(sinC3, universo, sancionadas);
      mostrarEvaluacion("Empresas sancionadas por la DNCP (licitaciones ganadas en los 3 años previos, sin C3)", ev);

      const pts = (o: string) => sinC3.get(o)?.puntaje ?? 0;
      const grupos: Record<string, string[]> = { todas: [...new Set(sancionadas.map((x) => x.ocid))] };
      for (const t of ["inhabilitacion", "amonestacion"]) grupos[t] = [...new Set(sancionadas.filter((x) => x.tipo === t).map((x) => x.ocid))];
      const todas = new Set(grupos.todas);
      const control = adjudicadas.filter((o) => !todas.has(o));
      const porGrupo: Record<string, unknown> = {};
      console.log(`
  Contra las demás adjudicadas (${control.length} licitaciones), sin C3:`);
      for (const [g, ocids] of Object.entries(grupos)) {
        const a = auc(ocids.map(pts), control.map(pts));
        const tasas = tasaPorDetector(porLicitacion, ocids, control, ["C3", ...sin]);
        porGrupo[g] = { licitaciones: ocids.length, auc: a, tasas };
        console.log(`  ${g.padEnd(15)} ${String(ocids.length).padStart(6)} licitaciones · AUC ${a?.toFixed(3) ?? "—"} · ` +
          tasas.filter((t) => t.en_grupo + t.en_control >= 50 && t.razon !== null)
            .map((t) => `${t.detector} ×${t.razon!.toFixed(1)}`).join(" "));
      }
      console.log("  (×N = el detector sale N veces más seguido que en el control; < 1, menos. Solo detectores con 50 licitaciones o más.)");
      salida.sanciones = { ...ev, control: control.length, por_grupo: porGrupo };
    } else {
      console.log("\nNo hay sanciones de la DNCP cargadas (npm run ingest:sanciones): no se pueden usar como casos.");
    }

    await mkdir("data/calibracion/corridas", { recursive: true });
    const archivo = join("data/calibracion/corridas", `calibracion-${String(salida.generada).slice(0, 19).replace(/:/g, "-")}.json`);
    await writeFile(archivo, JSON.stringify(salida, null, 2));
    console.log(`\nResultado: ${archivo}`);
  } finally {
    await closeDriver();
  }
}

main().catch((e) => { console.error("Error al calibrar:", e); process.exit(1); });
