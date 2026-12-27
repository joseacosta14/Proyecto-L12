/**
 * HTML → PDF con Chrome o Chromium sin interfaz (`--print-to-pdf`). No agrega
 * dependencias: usa el navegador indicado en CHROME_PATH, uno del sistema o el
 * que instaló Playwright en ~/.cache/ms-playwright.
 */
import { execFile } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";

const ejecutar = promisify(execFile);

export function buscarNavegador(): string | null {
  if (process.env.CHROME_PATH && existsSync(process.env.CHROME_PATH)) return process.env.CHROME_PATH;
  const sistema = ["/usr/bin/chromium", "/usr/bin/chromium-browser", "/usr/bin/google-chrome", "/usr/bin/google-chrome-stable",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"];
  for (const p of sistema) if (existsSync(p)) return p;
  const pw = join(homedir(), ".cache", "ms-playwright");
  if (existsSync(pw)) {
    for (const d of readdirSync(pw).filter((x) => /^chromium/.test(x)).sort().reverse()) {
      for (const bin of ["chrome-headless-shell-linux64/chrome-headless-shell", "chrome-linux64/chrome", "chrome-linux/chrome"]) {
        const p = join(pw, d, bin);
        if (existsSync(p)) return p;
      }
    }
  }
  return null;
}

export async function htmlAPdf(html: string): Promise<Buffer> {
  const navegador = buscarNavegador();
  if (!navegador) throw new Error("No encontré Chrome ni Chromium: instalalo o indicá su ruta en CHROME_PATH.");
  const dir = await mkdtemp(join(tmpdir(), "informe-"));
  try {
    const entrada = join(dir, "informe.html");
    const salida = join(dir, "informe.pdf");
    await writeFile(entrada, html);
    await ejecutar(navegador, [
      "--headless", "--no-sandbox", "--disable-gpu", "--no-pdf-header-footer", "--disable-extensions",
      `--user-data-dir=${join(dir, "perfil")}`, `--print-to-pdf=${salida}`, pathToFileURL(entrada).href,
    ], { timeout: 120_000 });
    return await readFile(salida);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
