import { createReadStream } from "node:fs";
import { readFile } from "node:fs/promises";
import { createInterface } from "node:readline";
import { createGunzip } from "node:zlib";
import type { OcdsRelease } from "./mapper.js";

/**
 * Lee releases OCDS de un archivo local, sin cargarlo entero en memoria cuando es posible.
 * Formatos admitidos:
 *  - .jsonl / .jsonl.gz: un release (o record) por línea (descargas masivas)
 *  - .json: un release package {releases: [...]}, un record package {records: [...]} o una lista
 */
export async function* readReleases(path: string): AsyncGenerator<OcdsRelease> {
  if (/\.jsonl(\.gz)?$/.test(path)) {
    let stream: NodeJS.ReadableStream = createReadStream(path);
    if (path.endsWith(".gz")) stream = stream.pipe(createGunzip());
    const rl = createInterface({ input: stream, crlfDelay: Infinity });
    let n = 0;
    for await (const line of rl) {
      n++;
      if (!line.trim()) continue;
      try {
        yield unwrap(JSON.parse(line));
      } catch (err) {
        console.warn(`línea ${n}: JSON inválido (${(err as Error).message}), se omite`);
      }
    }
    return;
  }
  const data = JSON.parse(await readFile(path, "utf-8"));
  const list: unknown[] = Array.isArray(data) ? data : data.releases ?? data.records ?? [data];
  for (const item of list) yield unwrap(item as OcdsRelease);
}

/** Un record OCDS envuelve el release compilado en `compiledRelease`. */
function unwrap(o: OcdsRelease): OcdsRelease {
  return o?.compiledRelease ?? o;
}
