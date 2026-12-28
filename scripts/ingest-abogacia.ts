/**
 * Carga socios, directivos y beneficiarios finales de la Abogacía del Tesoro.
 *
 *   npm run ingest:abogacia -- [data/raw/abogacia]
 *
 * Crea (:Persona)-[:ES_TITULAR_DE {rol}]->(:Empresa) solo para las empresas que ya
 * están en el grafo (cruce por RUC sin DV). Un mismo par persona-empresa puede tener
 * hasta tres vínculos, uno por rol. Así A1, A5 y D1 ven a los dueños y directivos
 * de las sociedades, no solo a los titulares de las unipersonales del OCDS.
 * También guarda lo que usa el dominio societario (docs/SOCIETARIO.md): la ocupación
 * declarada en cada vínculo; en la empresa, `capital_registro`, `fecha_registro_publico` y
 * `fecha_registro_abogacia`; el correo del registro, como (:Empresa)-[:CORREO_REGISTRO]->(:Contacto);
 * y en personas y correos, `entidades_registro`: en cuántas entidades de TODO el registro aparecen.
 * Es idempotente: vuelve a escribir los datos de la Abogacía.
 */
import { createReadStream } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { closeDriver, getDriver } from "../src/db/driver.js";
import { filasCsv } from "../src/etl/fuentes/csv.js";
import { partesRuc } from "../src/etl/fuentes/set.js";
import { capitalAbogacia, entidadAbogacia, vinculoAbogacia, type RolAbogacia, type VinculoAbogacia } from "../src/etl/fuentes/abogacia.js";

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

    // Sobre todo el registro, no solo las empresas del grafo.
    const capital = new Map<string, number>();
    const sumarCapital = (f: Record<string, string>) => {
      const k = (f.ruc_nro ?? "").trim().replace(/^0+/, ""), c = capitalAbogacia(f);
      if (c !== null && porNumero.has(k)) capital.set(k, Math.max(c, capital.get(k) ?? 0));
    };
    const entidadesDe = new Map<string, Set<string>>(); // persona → entidades de las que es dueña
    const anotar = (m: Map<string, Set<string>>, k: string, v: string) => m.set(k, (m.get(k) ?? new Set()).add(v));

    const filas: (Omit<VinculoAbogacia, "ruc_numero"> & { ruc: string })[] = [];
    for (const [archivo, rol] of ARCHIVOS) {
      let leidas = 0, descartadas = 0, fuera = 0;
      const rl = createInterface({ input: createReadStream(join(dir, archivo), "latin1"), crlfDelay: Infinity });
      for await (const f of filasCsv(rl, ";")) {
        leidas++;
        sumarCapital(f);
        const v = vinculoAbogacia(f, rol);
        if (!v) { descartadas++; continue; }
        if (rol !== "directivo" && v.tipo === "fisica") anotar(entidadesDe, v.documento, v.ruc_numero);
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
             t.nro_tramite = f.nro_tramite, t.ocupacion = f.ocupacion, t.fuente = $fuente,
             p.entidades_registro = f.entidades`,
        { filas: lote.slice(i, i + 2000).map((f) => ({ ...f, entidades: entidadesDe.get(f.documento)?.size ?? 0 })), fuente },
      );
    }

    // Capital, fechas y correo de la entidad.
    const correoDe = new Map<string, Set<string>>();
    const entidades = new Map<string, { registro: string | null; inscripcion: string | null; emails: Set<string> }>();
    const rl = createInterface({ input: createReadStream(join(dir, "entidad-full.csv"), "latin1"), crlfDelay: Infinity });
    for await (const f of filasCsv(rl, ";")) {
      sumarCapital(f);
      const e = entidadAbogacia(f);
      if (!e) continue;
      for (const m of e.emails) anotar(correoDe, m, e.ruc_numero);
      if (!porNumero.has(e.ruc_numero)) continue;
      const x = entidades.get(e.ruc_numero) ?? { registro: null, inscripcion: null, emails: new Set<string>() };
      if (e.fecha_registro_publico && (!x.registro || e.fecha_registro_publico < x.registro)) x.registro = e.fecha_registro_publico;
      if (e.fecha_inscripcion && (!x.inscripcion || e.fecha_inscripcion > x.inscripcion)) x.inscripcion = e.fecha_inscripcion;
      for (const m of e.emails) x.emails.add(m);
      entidades.set(e.ruc_numero, x);
    }
    const datos = [...new Set([...entidades.keys(), ...capital.keys()])].flatMap((k) => (porNumero.get(k) ?? []).map((ruc) => {
      const x = entidades.get(k);
      return {
        ruc, capital: capital.get(k) ?? null, registro: x?.registro ?? null, inscripcion: x?.inscripcion ?? null,
        emails: [...(x?.emails ?? [])].map((valor) => ({ valor, entidades: correoDe.get(valor)!.size })),
      };
    }));
    await driver.executeQuery("MATCH (:Empresa)-[r:CORREO_REGISTRO]->() DELETE r");
    for (let i = 0; i < datos.length; i += 2000) {
      await driver.executeQuery(
        `UNWIND $datos AS d
         MATCH (e:Empresa {ruc: d.ruc})
         SET e.capital_registro = d.capital, e.fecha_registro_publico = date(d.registro), e.fecha_registro_abogacia = date(d.inscripcion)
         WITH e, d UNWIND d.emails AS m
         MERGE (c:Contacto {tipo: 'email', valor: m.valor})
           ON CREATE SET c.fuente = $fuente, c.fecha_carga = datetime()
         SET c.entidades_registro = m.entidades
         MERGE (e)-[r:CORREO_REGISTRO]->(c) SET r.fuente = $fuente`,
        { datos: datos.slice(i, i + 2000), fuente },
      );
    }
    const cuenta = (k: "capital" | "registro" | "inscripcion") => datos.filter((d) => d[k] !== null).length;
    console.log(`Entidades del grafo en el registro: ${datos.length} · con capital ${cuenta("capital")} · con fecha en registros públicos ${cuenta("registro")} · con correo ${datos.filter((d) => d.emails.length).length}`);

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
