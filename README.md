# Motor de Grafos para Auditoría de Contrataciones Públicas (DNCP)

Proyecto-L12: proyecto de tesis para la creación de un sistema de transparencia.

Modela las contrataciones públicas de Paraguay (datos abiertos OCDS de la DNCP) como un grafo en Neo4j para detectar **señales de riesgo** explicables: falsa competencia, oferente único recurrente, nodos puente, conflictos de interés. El sistema no declara fraude: cada alerta muestra su evidencia y su fuente para que una persona la investigue.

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

La ingesta es idempotente: se puede repetir sin duplicar datos. Opciones: `--limit N` (solo los primeros N registros) y `--lote N` (registros por transacción, por defecto 200).

## Detectar señales de riesgo

```bash
npm run detect                    # todos los detectores
npm run detect -- --solo A1,A5    # solo algunos
npm run detect -- --sin-guardar   # sin escribir (:Alerta) en el grafo
```

Cada corrida deja un reporte JSON en `data/alertas/` y reemplaza los nodos `(:Alerta)` del detector, vinculados con `[:SENALA]` al nodo sobre el que recaen y con `[:INVOLUCRA]` a las empresas de la evidencia. Cada alerta trae su nivel (alta, media, baja), los motivos de ese nivel en texto y los datos que la activan. Detalle de cada detector: [docs/DETECTORES.md](docs/DETECTORES.md).

## Tests

```bash
npm test
```

## Licencia de los datos

Datos de la DNCP bajo CC BY 4.0. Al publicar resultados hay que citar la fuente (DNCP, vía OCP Data Registry) y la fecha de extracción.
