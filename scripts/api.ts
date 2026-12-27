/**
 * Levanta la API y el visor: npm run api
 *
 * Por defecto escucha solo en 127.0.0.1:3000 (API_HOST y API_PORT lo cambian).
 * Expone datos del grafo sin autenticación: no abrirla a la red sin poner
 * antes un control de acceso delante.
 */
import { createRequire } from "node:module";
import { closeDriver, getDriver } from "../src/db/driver.js";
import { crearServidor } from "../src/api/servidor.js";

const require = createRequire(import.meta.url);
const host = process.env.API_HOST ?? "127.0.0.1";
const port = Number(process.env.API_PORT ?? 3000);

const driver = getDriver();
await driver.verifyConnectivity();

const servidor = crearServidor({
  driver,
  dirWeb: "web",
  extras: { "/vendor/cytoscape.min.js": require.resolve("cytoscape/dist/cytoscape.min.js") },
});

servidor.listen(port, host, () => console.log(`Visor y API en http://${host}:${port}`));

const cerrar = () => servidor.close(() => closeDriver().then(() => process.exit(0)));
process.on("SIGINT", cerrar);
process.on("SIGTERM", cerrar);
