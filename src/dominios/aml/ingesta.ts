/**
 * Ingesta del dominio AML desde tres CSV (separados por coma, con encabezado):
 *
 *   clientes.csv     id,tipo,nombre,documento,ruc,actividad,ingreso_mensual,pep,alta,telefono,email,direccion,ciudad
 *   cuentas.csv      id,titular,banco,tipo,moneda,apertura        (titular: ids separados por "|"; vacío = cuenta externa)
 *   movimientos.csv  id,tipo,origen,destino,depositante,monto,moneda,fecha,sucursal
 *                    tipo "transferencia" (origen → destino) o "efectivo" (depositante → destino)
 *
 * Es el formato que produce el generador sintético (sintetico.ts) y el que
 * tendría que exportar un sujeto obligado. La carga es idempotente (MERGE por id).
 */
import type { Driver } from "neo4j-driver";
import { hashAddress, normalizeAddress, normalizeEmails, normalizePhones, normalizeRuc } from "../../etl/normalize.js";
import { aGs, PARAMETROS_AML, type ClienteAml, type CuentaAml, type MovimientoAml, type ParametrosAml } from "./modelo.js";

type Fila = Record<string, string>;
const v = (f: Fila, k: string) => (f[k] ?? "").trim() || null;
const FECHA = /^\d{4}-\d{2}-\d{2}/;

export interface Lectura<T> { items: T[]; errores: string[] }

export function parsearClientes(filas: Fila[]): Lectura<ClienteAml> {
  const items: ClienteAml[] = [], errores: string[] = [];
  filas.forEach((f, i) => {
    const id = v(f, "id"), tipo = v(f, "tipo"), nombre = v(f, "nombre");
    if (!id || !nombre || (tipo !== "fisica" && tipo !== "juridica")) {
      errores.push(`clientes.csv fila ${i + 2}: falta id o nombre, o el tipo no es fisica/juridica`);
      return;
    }
    const doc = v(f, "documento");
    const ingreso = v(f, "ingreso_mensual");
    const dirTxt = v(f, "direccion"), ciudad = v(f, "ciudad");
    const dirNorm = normalizeAddress(dirTxt);
    items.push({
      id, tipo, nombre,
      // Una cédula paraguaya se compara solo por dígitos; otro documento queda tal cual.
      documento: doc && /^[\d.\s-]+$/.test(doc) ? doc.replace(/\D/g, "") : doc,
      ruc: normalizeRuc(v(f, "ruc")) ?? v(f, "ruc"),
      actividad: v(f, "actividad"),
      ingreso_mensual: ingreso && Number.isFinite(Number(ingreso)) ? Number(ingreso) : null,
      pep: /^(1|si|sí|true|s)$/i.test(v(f, "pep") ?? ""),
      alta: v(f, "alta"),
      telefonos: normalizePhones(v(f, "telefono")),
      emails: normalizeEmails(v(f, "email")),
      direccion: dirTxt && dirNorm ? { hash: hashAddress(dirNorm, ciudad), texto_original: dirTxt, texto_normalizado: dirNorm, ciudad } : null,
    });
  });
  return { items, errores };
}

export function parsearCuentas(filas: Fila[]): Lectura<CuentaAml> {
  const items: CuentaAml[] = [], errores: string[] = [];
  filas.forEach((f, i) => {
    const id = v(f, "id");
    if (!id) { errores.push(`cuentas.csv fila ${i + 2}: falta id`); return; }
    const titulares = (v(f, "titular") ?? "").split("|").map((s) => s.trim()).filter(Boolean);
    items.push({ id, titulares, banco: v(f, "banco"), tipo: v(f, "tipo"), moneda: (v(f, "moneda") ?? "PYG").toUpperCase(), apertura: v(f, "apertura"), externa: titulares.length === 0 });
  });
  return { items, errores };
}

export function parsearMovimientos(filas: Fila[], p: ParametrosAml = PARAMETROS_AML): Lectura<MovimientoAml> {
  const items: MovimientoAml[] = [], errores: string[] = [];
  filas.forEach((f, i) => {
    const fila = `movimientos.csv fila ${i + 2}`;
    const id = v(f, "id"), tipo = v(f, "tipo"), destino = v(f, "destino"), fecha = v(f, "fecha");
    const monto = Number(v(f, "monto"));
    const moneda = (v(f, "moneda") ?? "PYG").toUpperCase();
    if (!id || !destino || !fecha || !FECHA.test(fecha) || !(monto > 0)) { errores.push(`${fila}: falta id, destino, fecha o un monto positivo`); return; }
    if (tipo !== "transferencia" && tipo !== "efectivo") { errores.push(`${fila}: tipo ${tipo} (se espera transferencia o efectivo)`); return; }
    const origen = v(f, "origen"), depositante = v(f, "depositante");
    if (tipo === "transferencia" && !origen) { errores.push(`${fila}: transferencia sin origen`); return; }
    if (tipo === "efectivo" && !depositante) { errores.push(`${fila}: depósito en efectivo sin depositante`); return; }
    const gs = aGs(monto, moneda, p);
    if (gs === null) { errores.push(`${fila}: moneda ${moneda} sin tipo de cambio`); return; }
    items.push({ id, tipo, origen, destino, depositante, monto, moneda, monto_gs: gs, fecha: fecha.length === 10 ? `${fecha}T12:00:00` : fecha, sucursal: v(f, "sucursal") });
  });
  return { items, errores };
}

export interface DatosAml { clientes: ClienteAml[]; cuentas: CuentaAml[]; movimientos: MovimientoAml[] }

/** Referencias que no existen (titulares, cuentas, depositantes). Función pura. */
export function referenciasRotas(d: DatosAml): string[] {
  const cl = new Set(d.clientes.map((c) => c.id)), cu = new Set(d.cuentas.map((c) => c.id));
  const out: string[] = [];
  for (const c of d.cuentas) for (const t of c.titulares) if (!cl.has(t)) out.push(`Cuenta ${c.id}: titular ${t} no está en clientes.csv`);
  for (const m of d.movimientos) {
    if (!cu.has(m.destino)) out.push(`Movimiento ${m.id}: cuenta destino ${m.destino} no está en cuentas.csv`);
    if (m.origen && !cu.has(m.origen)) out.push(`Movimiento ${m.id}: cuenta origen ${m.origen} no está en cuentas.csv`);
    if (m.depositante && !cl.has(m.depositante)) out.push(`Movimiento ${m.id}: depositante ${m.depositante} no está en clientes.csv`);
  }
  return out;
}

export interface MetaCarga { fuente: string; fecha_extraccion: string }

/** Borra los datos AML de una fuente (clientes, cuentas, sus movimientos y señales, y los contactos que quedan sueltos). */
export async function borrarAml(driver: Driver, fuente: string): Promise<void> {
  await driver.executeQuery("MATCH (a:Alerta {dominio: 'aml'}) DETACH DELETE a");
  await driver.executeQuery("MATCH (n) WHERE (n:Cliente OR n:Cuenta) AND n.fuente = $fuente CALL (n) { DETACH DELETE n } IN TRANSACTIONS OF 2000 ROWS", { fuente });
  await driver.executeQuery("MATCH (k) WHERE (k:Contacto OR k:Direccion) AND k.fuente = $fuente AND NOT (k)--() DELETE k", { fuente });
}

async function lotes<T>(driver: Driver, q: string, filas: T[], meta: MetaCarga, n = 1000) {
  for (let i = 0; i < filas.length; i += n) await driver.executeQuery(q, { filas: filas.slice(i, i + n), meta });
}

/** Carga los datos en el grafo y los vincula con la DNCP por RUC y por cédula. */
export async function cargarAml(driver: Driver, d: DatosAml, meta: MetaCarga): Promise<{ es_empresa: number; es_persona: number }> {
  await lotes(driver, `
    UNWIND $filas AS f
    MERGE (c:Cliente {id: f.id})
    SET c.tipo = f.tipo, c.nombre = f.nombre, c.documento = f.documento, c.ruc = f.ruc, c.actividad = f.actividad,
        c.ingreso_mensual = f.ingreso_mensual, c.pep = f.pep, c.alta = CASE WHEN f.alta IS NULL THEN null ELSE date(f.alta) END,
        c.fuente = $meta.fuente, c.fecha_extraccion = date($meta.fecha_extraccion)
    WITH c, f
    CALL (c, f) {
      UNWIND [t IN f.telefonos | {tipo: 'telefono', valor: t}] + [e IN f.emails | {tipo: 'email', valor: e}] AS k
      MERGE (x:Contacto {tipo: k.tipo, valor: k.valor}) ON CREATE SET x.fuente = $meta.fuente
      MERGE (c)-[:TIENE_CONTACTO]->(x)
    }
    CALL (c, f) {
      WITH c, f WHERE f.direccion IS NOT NULL
      MERGE (d:Direccion {hash_direccion: f.direccion.hash})
      ON CREATE SET d.texto_original = f.direccion.texto_original, d.texto_normalizado = f.direccion.texto_normalizado,
                    d.ciudad = f.direccion.ciudad, d.fuente = $meta.fuente
      MERGE (c)-[:RESIDE_EN]->(d)
    }`, d.clientes, meta, 500);

  await lotes(driver, `
    UNWIND $filas AS f
    MERGE (x:Cuenta {id: f.id})
    SET x.banco = f.banco, x.tipo = f.tipo, x.moneda = f.moneda, x.externa = f.externa,
        x.apertura = CASE WHEN f.apertura IS NULL THEN null ELSE date(f.apertura) END,
        x.fuente = $meta.fuente, x.fecha_extraccion = date($meta.fecha_extraccion)
    WITH x, f
    UNWIND f.titulares AS t
    MATCH (c:Cliente {id: t})
    MERGE (c)-[:TITULAR_DE]->(x)`, d.cuentas, meta);

  await lotes(driver, `
    UNWIND $filas AS f
    MATCH (o:Cuenta {id: f.origen}), (x:Cuenta {id: f.destino})
    MERGE (o)-[r:TRANSFIERE {id: f.id}]->(x)
    SET r.monto = f.monto, r.moneda = f.moneda, r.monto_gs = f.monto_gs, r.fecha = datetime(f.fecha), r.fuente = $meta.fuente`,
  d.movimientos.filter((m) => m.tipo === "transferencia"), meta);

  await lotes(driver, `
    UNWIND $filas AS f
    MATCH (c:Cliente {id: f.depositante}), (x:Cuenta {id: f.destino})
    MERGE (c)-[r:DEPOSITA_EFECTIVO {id: f.id}]->(x)
    SET r.monto = f.monto, r.moneda = f.moneda, r.monto_gs = f.monto_gs, r.fecha = datetime(f.fecha),
        r.sucursal = f.sucursal, r.fuente = $meta.fuente`,
  d.movimientos.filter((m) => m.tipo === "efectivo"), meta);

  // Puentes con la DNCP: el cliente es una empresa proveedora o una persona del grafo (funcionario, declarante, PEP).
  const { records: [r1] } = await driver.executeQuery(`
    MATCH (c:Cliente {fuente: $fuente}) WHERE c.ruc IS NOT NULL
    MATCH (e:Empresa {ruc: c.ruc})
    MERGE (c)-[:ES_EMPRESA]->(e)
    RETURN count(*) AS n`, { fuente: meta.fuente });
  const { records: [r2] } = await driver.executeQuery(`
    MATCH (c:Cliente {fuente: $fuente, tipo: 'fisica'}) WHERE c.documento =~ '\\\\d{4,9}'
    MATCH (p:Persona {documento: c.documento})
    MERGE (c)-[:ES_PERSONA]->(p)
    RETURN count(*) AS n`, { fuente: meta.fuente });
  return { es_empresa: Number(r1.get("n")), es_persona: Number(r2.get("n")) };
}
