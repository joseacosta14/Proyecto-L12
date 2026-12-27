# Motor de Grafos para Auditoría de Contrataciones Públicas (DNCP)

Proyecto-L12: proyecto de tesis para la creación de un sistema de transparencia.

Modela las contrataciones públicas de Paraguay (datos abiertos OCDS de la DNCP) como un grafo en Neo4j para detectar **señales de riesgo** explicables: falsa competencia, oferente único recurrente, nodos puente, plazos cortos, fraccionamiento, ampliaciones sobre el tope, concentración del gasto, y en el futuro conflictos de interés. El sistema no declara fraude: cada alerta muestra su evidencia y su fuente para que una persona la investigue.

- Especificación: [claude.md](claude.md)
- Hoja de ruta, fuentes y detectores: [docs/ROADMAP.md](docs/ROADMAP.md)
- Notas sobre los datos y decisiones del ETL: [docs/DATOS_OCDS.md](docs/DATOS_OCDS.md)

## Requisitos

Docker con Compose, y Node.js 20 o superior.

## Puesta en marcha

```bash
cp .env.example .env          # y poner una contraseña propia en NEO4J_PASSWORD
npm install
npm run db:up                 # Neo4j 5 + APOC + GDS en http://localhost:7475 (bolt 7688)
npm run db:init               # constraints e índices
```

## Cargar datos

Descargar un año del [OCP Data Registry](https://data.open-contracting.org/en/publication/63) (copia mensual de la API de la DNCP):

```bash
mkdir -p data/raw/ocp-63
curl -L -o data/raw/ocp-63/2026.jsonl.gz "https://data.open-contracting.org/en/publication/63/download?name=2026.jsonl.gz"
npm run ingest -- data/raw/ocp-63/2026.jsonl.gz
npm run stats
```

Con varios años, cargarlos del más viejo al más nuevo: un mismo proceso puede venir en varios archivos y la última carga pisa sus datos. La ingesta es idempotente: se puede repetir sin duplicar datos. Opciones: `--limit N` (solo los primeros N registros) y `--lote N` (registros por transacción, por defecto 200).

## Detectar señales de riesgo

```bash
npm run detect                    # todos los detectores
npm run detect -- --solo B3,C2    # solo algunos (A1, A2, A5, B1 a B7, C1, C2)
npm run detect -- --sin-guardar   # sin escribir (:Alerta) en el grafo
```

Cada corrida deja un reporte JSON en `data/alertas/` y reemplaza los nodos `(:Alerta)` del detector, vinculados con `[:SENALA]` al nodo sobre el que recaen y con `[:INVOLUCRA]` a las empresas de la evidencia. Cada alerta trae su nivel (alta, media, baja), los motivos de ese nivel en texto y los datos que la activan. Detalle de cada detector: [docs/DETECTORES.md](docs/DETECTORES.md).

## Visor y API

```bash
npm run api                       # http://127.0.0.1:3000
```

El visor lista las alertas con filtros por detector, nivel y texto. Al elegir una alerta dibuja su red (licitaciones, oferentes, ganadores, institución y lo que comparten las empresas) y muestra sus motivos y su evidencia. Un clic en un nodo muestra sus datos y sus alertas; un doble clic agrega sus vecinos al grafo. La búsqueda acepta nombre, RUC u OCID.

La API es de solo lectura (todo lo que no es `GET` responde 405) y devuelve JSON:

| Ruta | Qué devuelve |
|---|---|
| `GET /api/estadisticas` | Conteos del grafo, período cubierto y alertas por detector y nivel |
| `GET /api/alertas?detector=A1&nivel=alta&q=texto&limite=50&desde=0` | Alertas paginadas; `q` busca en el título o por RUC exacto |
| `GET /api/alertas/:id` | Una alerta con sus motivos, empresas, fuentes y evidencia |
| `GET /api/alertas/:id/subgrafo` | Nodos y aristas para dibujar la alerta |
| `GET /api/nodos/:elementId` | Un nodo con las alertas que recaen sobre él o lo involucran |
| `GET /api/nodos/:elementId/vecindario?limite=60` | Vecinos del nodo y su grado total |
| `GET /api/buscar?q=texto` | Empresas, personas e instituciones por nombre, RUC u OCID |

Las adjudicaciones no se dibujan como nodos: la API las resume en una arista `GANO` de la empresa a la licitación, con el monto y la cantidad de lotes.

Escucha solo en `127.0.0.1` (configurable con `API_HOST` y `API_PORT`) y no tiene autenticación: no exponerla a la red sin poner antes un control de acceso delante.

## Tests

```bash
npm test
```

## Licencia de los datos

Datos de la DNCP bajo CC BY 4.0. Al publicar resultados hay que citar la fuente (DNCP, vía OCP Data Registry) y la fecha de extracción.
