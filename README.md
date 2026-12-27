# Motor de Grafos para Auditoría de Contrataciones Públicas (DNCP)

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

## Tests

```bash
npm test
```

## Licencia de los datos

Datos de la DNCP bajo CC BY 4.0. Al publicar resultados hay que citar la fuente (DNCP, vía OCP Data Registry) y la fecha de extracción.
