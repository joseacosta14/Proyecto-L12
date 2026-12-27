/**
 * Carga al grafo las declaraciones juradas de intereses (DJCI) de la Contraloría
 * bajadas con `npm run descargar:djci`.
 *
 *   npm run ingest:djci [-- data/raw/contraloria/djci]
 *
 * Solo entran las declaraciones que cruzan con el grafo: las de personas que ya
 * están (proveedores persona física) y las que declaran un vínculo con una empresa
 * del grafo (por razón social exacta y única, porque el portal oculta los RUC).
 *
 *   (:Persona)-[:PRESENTO]->(:DeclaracionJurada {id, tipo: 'DJCI', motivo, fecha_presentacion, cargos_json, …})
 *   (:DeclaracionJurada)-[:DECLARA_VINCULO {seccion, rol, rol_tipo, parentesco, desde, hasta, nombre_declarado}]->(:Empresa)
 *   (:DeclaracionJurada)-[:DECLARA_CARGO {cargo, desde, hasta, pep, contrataciones}]->(:Institucion)
 *   (:DeclaracionJurada)-[:DECLARA_COMITE {cargo, desde, hasta}]->(:Licitacion)
 *
 * Cada corrida rehace todo lo de la DJCI (borra y vuelve a crear), así que es idempotente.
 * Si se cargan proveedores nuevos (OCDS), hay que volver a correrla.
 */
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { closeDriver, getDriver } from "../src/db/driver.js";
import {
  declaracionDjci, FUENTE_DJCI, IndiceEmpresas, IndiceInstituciones, tipoPep, esCargoContrataciones, urlDjci,
  type CargoDeclarado, type DeclaracionDjci, type EmpresaParaCruce, type InstitucionDncp,
} from "../src/etl/fuentes/contraloria.js";

interface CargoCargado extends CargoDeclarado { instituciones: string[] }

async function main() {
  const dir = process.argv.slice(2).find((a) => !a.startsWith("--")) ?? "data/raw/contraloria/djci";
  const driver = getDriver();
  await driver.verifyConnectivity();
  const t0 = Date.now();
  try {
    const leer = async (q: string) => (await driver.executeQuery(q, {}, { routing: "READ" })).records.map((r) => r.toObject());
    const documentos = new Set((await leer("MATCH (p:Persona) WHERE coalesce(p.origen, '') <> 'DJCI' OR (p)-[:ES_TITULAR_DE]->() RETURN p.documento AS d")).map((x) => String(x.d)));
    // Las empresas de personas físicas tienen como razón social el nombre de la persona: no se cruzan por nombre.
    const empresas = new IndiceEmpresas(await leer(
      `MATCH (e:Empresa) WHERE NOT ()-[:ES_TITULAR_DE]->(e)
       RETURN e.ruc AS ruc, e.razon_social AS razon_social, e.razon_social_set AS razon_social_set`) as unknown as EmpresaParaCruce[]);
    const llamados = new Set((await leer("MATCH (l:Licitacion) WHERE l.id_llamado IS NOT NULL RETURN l.id_llamado AS id")).map((x) => String(x.id)));
    const insts = new IndiceInstituciones(await leer("MATCH (i:Institucion) RETURN i.id_dncp AS id_dncp, i.nombre AS nombre") as unknown as InstitucionDncp[]);

    const archivos = (await readdir(dir)).filter((f) => f.endsWith(".json"));
    console.log(`${archivos.length} declaraciones en ${dir}; ${documentos.size} personas del grafo para cruzar.`);

    const filas: unknown[] = [];
    let leidas = 0, invalidas = 0, vinculosVistos = 0, vinculosUnidos = 0;
    for (const f of archivos) {
      let d: DeclaracionDjci | null = null;
      try { d = declaracionDjci(JSON.parse(await readFile(join(dir, f), "utf8"))); } catch { /* archivo cortado */ }
      if (!d) { invalidas++; continue; }
      leidas++;

      const cargos: CargoCargado[] = d.cargos.map((c) => ({ ...c, instituciones: insts.buscar(c.institucion) }));
      const vinculos = [];
      for (const v of d.vinculos) {
        vinculosVistos++;
        // Las empresas del Estado (PETROPAR) también venden y figuran como empresa en el grafo:
        // si lo declarado es una institución pública, no es un vínculo con una empresa privada.
        const ids = insts.buscar(v.entidad);
        const e = ids.length ? null : empresas.buscar(v.entidad);
        if (e) { vinculos.push({ ...v, ruc: e.ruc, clave: e.clave, palabras: e.palabras }); vinculosUnidos++; continue; }
        // En las secciones B y D mucha gente declara su cargo público: si nombra una institución, cuenta como cargo.
        if (v.seccion !== "B" && v.seccion !== "D") continue;
        if (ids.length) {
          cargos.push({
            seccion: v.seccion, institucion: v.entidad, cargo: v.rol ?? "", desde: v.desde, hasta: v.hasta, hasta_ilegible: v.hasta_ilegible, acto: null, observacion: null,
            pep: tipoPep(v.rol, v.entidad), contrataciones: esCargoContrataciones(v.rol), llamados: [], instituciones: ids,
          });
        }
      }
      // Se guarda si la persona ya está en el grafo, si declara una empresa del grafo o si fue de un comité de una licitación del grafo.
      const enComite = cargos.some((c) => c.llamados.some((id) => llamados.has(id)));
      if (!documentos.has(d.documento) && !vinculos.length && !enComite) continue;

      const pep = cargos.filter((c) => c.pep);
      filas.push({
        id: d.id, id_portal: d.id_portal, documento: d.documento, nombre: d.nombre, motivo: d.motivo,
        fecha_presentacion: d.fecha_presentacion, fecha_corte: d.fecha_corte, url: urlDjci(d.id_portal),
        pep: pep.length > 0,
        cargos_pep: pep.map((c) => `${c.cargo} · ${c.institucion} · ${c.desde ?? "?"} a ${c.hasta ?? (c.hasta_ilegible ? `ilegible (${c.hasta_ilegible})` : "—")}`),
        cargos_json: JSON.stringify(cargos),
        cargos: cargos.filter((c) => c.instituciones.length).map((c) => ({
          id_dncp: c.instituciones[0], cargo: c.cargo, seccion: c.seccion, institucion_declarada: c.institucion,
          desde: c.desde, hasta: c.hasta, hasta_ilegible: c.hasta_ilegible ?? null, pep: c.pep, contrataciones: c.contrataciones,
        })),
        comites: cargos.flatMap((c) => c.llamados.map((id) => ({ id_llamado: id, cargo: c.cargo, desde: c.desde, hasta: c.hasta, institucion_declarada: c.institucion }))),
        vinculos,
      });
    }
    console.log(`${leidas} declaraciones leídas (${invalidas} inválidas); ${vinculosUnidos} de ${vinculosVistos} vínculos privados unidos a una empresa del grafo; ${filas.length} declaraciones para cargar.`);

    const meta = { fuente: FUENTE_DJCI, fecha: new Date().toISOString() };
    await driver.executeQuery("MATCH (dj:DeclaracionJurada {tipo: 'DJCI'}) DETACH DELETE dj");
    await driver.executeQuery("MATCH (p:Persona {origen: 'DJCI'}) WHERE NOT (p)--() DELETE p");
    await driver.executeQuery("MATCH (p:Persona) WHERE p.fuente_djci IS NOT NULL REMOVE p.fuente_djci, p.nombre_djci, p.pep_djci");
    for (let i = 0; i < filas.length; i += 500) {
      await driver.executeQuery(
        `UNWIND $filas AS f
         MERGE (p:Persona {documento: f.documento})
           ON CREATE SET p.nombre_normalizado = f.nombre, p.origen = 'DJCI', p.fuente = $meta.fuente
         SET p.nombre_djci = f.nombre, p.fuente_djci = $meta.fuente, p.pep_djci = coalesce(p.pep_djci, false) OR f.pep
         CREATE (dj:DeclaracionJurada {
           id: f.id, tipo: 'DJCI', id_portal: f.id_portal, motivo: f.motivo, fecha_presentacion: f.fecha_presentacion,
           fecha_corte: f.fecha_corte, url: f.url, pep: f.pep, cargos_pep: f.cargos_pep, cargos_json: f.cargos_json,
           fuente: $meta.fuente, fecha_carga: datetime($meta.fecha)
         })
         CREATE (p)-[:PRESENTO]->(dj)
         WITH dj, f
         CALL (dj, f) {
           UNWIND f.vinculos AS v
           MATCH (e:Empresa {ruc: v.ruc})
           CREATE (dj)-[:DECLARA_VINCULO {seccion: v.seccion, rol: v.rol, rol_tipo: v.rol_tipo, parentesco: v.parentesco,
             desde: v.desde, hasta: v.hasta, hasta_ilegible: v.hasta_ilegible, nombre_declarado: v.entidad, clave: v.clave, palabras: v.palabras, fuente: $meta.fuente}]->(e)
         }
         CALL (dj, f) {
           UNWIND f.cargos AS c
           MATCH (i:Institucion {id_dncp: c.id_dncp})
           CREATE (dj)-[:DECLARA_CARGO {cargo: c.cargo, seccion: c.seccion, institucion_declarada: c.institucion_declarada,
             desde: c.desde, hasta: c.hasta, hasta_ilegible: c.hasta_ilegible, pep: c.pep, contrataciones: c.contrataciones, fuente: $meta.fuente}]->(i)
         }
         CALL (dj, f) {
           UNWIND f.comites AS c
           MATCH (l:Licitacion {id_llamado: c.id_llamado})
           CREATE (dj)-[:DECLARA_COMITE {cargo: c.cargo, desde: c.desde, hasta: c.hasta, institucion_declarada: c.institucion_declarada,
             fuente: $meta.fuente}]->(l)
         }`,
        { filas: filas.slice(i, i + 500), meta },
      );
    }

    const [r] = await leer(`
      MATCH (dj:DeclaracionJurada {tipo: 'DJCI'})
      RETURN count(dj) AS declaraciones,
             count { MATCH (p:Persona)-[:PRESENTO]->(:DeclaracionJurada {tipo: 'DJCI'}) RETURN DISTINCT p } AS personas,
             count { MATCH (p:Persona {pep_djci: true}) RETURN p } AS pep,
             count { MATCH (:DeclaracionJurada)-[v:DECLARA_VINCULO]->() RETURN v } AS vinculos,
             count { MATCH (:DeclaracionJurada)-[c:DECLARA_CARGO]->() RETURN c } AS cargos,
             count { MATCH (:DeclaracionJurada)-[c:DECLARA_COMITE]->() RETURN c } AS comites`);
    console.log(`Listo en ${((Date.now() - t0) / 1000).toFixed(1)} s:`, r);
  } finally {
    await closeDriver();
  }
}

main().catch((e) => { console.error("\nError:", e); process.exit(1); });
