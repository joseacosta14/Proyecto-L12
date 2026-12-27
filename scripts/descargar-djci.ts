/**
 * Descarga las declaraciones juradas de intereses (DJCI, Ley 7089/2023) del
 * portal de la Contraloría: https://portaldjbr.contraloria.gov.py/portaldjbr
 *
 *   npm run descargar:djci [-- --destino data/raw/contraloria/djci --pausa 300]
 *
 * Primero recorre el índice público (50 declaraciones por página) y después
 * baja el JSON de cada declaración a `<destino>/<id>.json`. Es reanudable: las
 * declaraciones ya bajadas no se piden de nuevo, así que se puede cortar y
 * volver a correr. Va de a dos pedidos a la vez con una pausa entre cada uno,
 * para no cargar el servidor (unas 35.000 declaraciones llevan varias horas).
 *
 * Los JSON traen datos personales (fecha de nacimiento, familiares): quedan
 * solo en data/raw/, que no se sube al repositorio, y la carga al grafo toma
 * solo lo necesario para el cruce (ver src/etl/fuentes/contraloria.ts).
 */
import { access, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

const BASE = "https://portaldjbr.contraloria.gov.py/portal-djbr/api/consultas";

function arg(nombre: string, def: string): string {
  const i = process.argv.indexOf(`--${nombre}`);
  return i > -1 ? process.argv[i + 1] : def;
}

const espera = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function pedir(url: string, intentos = 4): Promise<Response> {
  for (let i = 1; ; i++) {
    try {
      const r = await fetch(url, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(60_000) });
      if (r.status < 500 || i >= intentos) return r;
    } catch (e) {
      if (i >= intentos) throw e;
    }
    await espera(5_000 * i);
  }
}

async function existe(f: string): Promise<boolean> {
  try { await access(f); return true; } catch { return false; }
}

async function main() {
  const destino = arg("destino", "data/raw/contraloria/djci");
  const pausa = Number(arg("pausa", "300"));
  await mkdir(destino, { recursive: true });

  // 1. Índice: id, cédula, nombre y período de cada declaración.
  const indice: { idCabecera: number; cedula: string; nombres: string; periodo: string }[] = [];
  for (let inicio = 0, total = Infinity; inicio < total; inicio += 50) {
    const q = new URLSearchParams({ inicio: String(inicio), cantidad: "50", orderBy: "1", orderDir: "asc", filtros: "{}" });
    const r = await pedir(`${BASE}/declaraciones-djci?${q}`);
    if (!r.ok) throw new Error(`Índice: HTTP ${r.status} en inicio=${inicio}`);
    const d = (await r.json()) as { total: number; lista: typeof indice };
    total = d.total;
    indice.push(...d.lista);
    if (inicio % 5000 === 0) console.log(`Índice: ${indice.length} de ${total}`);
    await espera(pausa);
  }
  await writeFile(join(destino, "..", "djci-indice.json"), JSON.stringify(indice));
  const ids = [...new Set(indice.map((x) => x.idCabecera))];
  console.log(`Índice listo: ${ids.length} declaraciones.`);

  // 2. Cada declaración, salvo las ya bajadas.
  const pendientes: number[] = [];
  for (const id of ids) if (!(await existe(join(destino, `${id}.json`)))) pendientes.push(id);
  console.log(`${ids.length - pendientes.length} ya bajadas, ${pendientes.length} por bajar.`);
  let hechas = 0, fallidas = 0;
  const t0 = Date.now();
  async function trabajador() {
    for (let id = pendientes.shift(); id !== undefined; id = pendientes.shift()) {
      try {
        const r = await pedir(`${BASE}/djci-descargarjson/${id}`);
        if (r.ok) await writeFile(join(destino, `${id}.json`), await r.text());
        else { fallidas++; console.warn(`Declaración ${id}: HTTP ${r.status}`); }
      } catch (e) {
        fallidas++; console.warn(`Declaración ${id}: ${(e as Error).message}`);
      }
      if (++hechas % 1000 === 0) {
        const min = (Date.now() - t0) / 60_000;
        console.log(`${hechas} bajadas (${fallidas} fallidas) en ${min.toFixed(0)} min; faltan ${pendientes.length}.`);
      }
      await espera(pausa);
    }
  }
  await Promise.all([trabajador(), trabajador()]);
  console.log(`Listo: ${hechas} pedidas, ${fallidas} fallidas. Volver a correr para reintentar las fallidas.`);
}

main().catch((e) => { console.error("Error:", e); process.exit(1); });
