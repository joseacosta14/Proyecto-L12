import { open } from "node:fs/promises";
import { Readable } from "node:stream";
import { createInflateRaw } from "node:zlib";
import { createInterface } from "node:readline";

/**
 * Lector mínimo de .zip para los archivos de la SET y la SFP, que traen un solo
 * texto comprimido con deflate. Lee el directorio central (al final del
 * archivo) para conocer los tamaños, porque las cabeceras locales pueden no
 * traerlos. No soporta zip64, cifrado ni otros métodos de compresión.
 */
export interface EntradaZip {
  nombre: string;
  metodo: number;
  comprimido: number;
  original: number;
  offsetCabecera: number;
  /** Fecha de modificación guardada en el zip (hora local, formato DOS), "AAAA-MM-DD". */
  fecha: string;
}

function fechaDos(d: number): string {
  const anio = 1980 + (d >> 9), mes = (d >> 5) & 0x0f, dia = d & 0x1f;
  return `${anio}-${String(mes).padStart(2, "0")}-${String(dia).padStart(2, "0")}`;
}

export async function entradasZip(archivo: string): Promise<EntradaZip[]> {
  const fh = await open(archivo, "r");
  try {
    const { size } = await fh.stat();
    const cola = Buffer.alloc(Math.min(size, 65_557));
    await fh.read(cola, 0, cola.length, size - cola.length);
    const eocd = cola.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
    if (eocd < 0) throw new Error(`${archivo}: no es un zip (falta el fin del directorio central)`);
    const total = cola.readUInt16LE(eocd + 10);
    const tamDir = cola.readUInt32LE(eocd + 12);
    const offDir = cola.readUInt32LE(eocd + 16);
    if (offDir === 0xffffffff) throw new Error(`${archivo}: zip64 no soportado`);
    const dir = Buffer.alloc(tamDir);
    await fh.read(dir, 0, tamDir, offDir);
    const out: EntradaZip[] = [];
    let p = 0;
    for (let i = 0; i < total; i++) {
      if (dir.readUInt32LE(p) !== 0x02014b50) throw new Error(`${archivo}: directorio central dañado`);
      const largoNombre = dir.readUInt16LE(p + 28);
      const largoExtra = dir.readUInt16LE(p + 30);
      const largoComent = dir.readUInt16LE(p + 32);
      out.push({
        metodo: dir.readUInt16LE(p + 10),
        comprimido: dir.readUInt32LE(p + 20),
        original: dir.readUInt32LE(p + 24),
        offsetCabecera: dir.readUInt32LE(p + 42),
        nombre: dir.toString("utf8", p + 46, p + 46 + largoNombre),
        fecha: fechaDos(dir.readUInt16LE(p + 14)),
      });
      p += 46 + largoNombre + largoExtra + largoComent;
    }
    return out;
  } finally {
    await fh.close();
  }
}

/** Contenido descomprimido de una entrada, como flujo de bytes. */
export async function leerEntrada(archivo: string, e: EntradaZip): Promise<Readable> {
  const fh = await open(archivo, "r");
  const cab = Buffer.alloc(30);
  await fh.read(cab, 0, 30, e.offsetCabecera);
  if (cab.readUInt32LE(0) !== 0x04034b50) { await fh.close(); throw new Error(`${archivo}: cabecera local dañada`); }
  const inicio = e.offsetCabecera + 30 + cab.readUInt16LE(26) + cab.readUInt16LE(28);
  const crudo = fh.createReadStream({ start: inicio, end: inicio + e.comprimido - 1, autoClose: true });
  if (e.metodo === 0) return crudo;
  if (e.metodo === 8) return crudo.pipe(createInflateRaw());
  crudo.destroy();
  throw new Error(`${archivo}: método de compresión ${e.metodo} no soportado`);
}

/**
 * Líneas de texto de la primera entrada del zip (o de todas, en orden).
 * `codificacion` es la del texto: la SFP publica en Latin-1, la SET en UTF-8.
 */
export async function* lineasZip(archivo: string, codificacion: BufferEncoding = "utf8"): AsyncGenerator<string> {
  for (const e of await entradasZip(archivo)) {
    if (e.nombre.endsWith("/")) continue;
    const flujo = await leerEntrada(archivo, e);
    flujo.setEncoding(codificacion);
    const rl = createInterface({ input: flujo, crlfDelay: Infinity });
    for await (const linea of rl) yield linea;
  }
}
