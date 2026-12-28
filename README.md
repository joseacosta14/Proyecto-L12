# Motor de Grafos para Auditoría de Contrataciones Públicas (DNCP)

Proyecto-L12: proyecto de tesis para la creación de un sistema de transparencia.

Modela las contrataciones públicas de Paraguay (datos abiertos OCDS de la DNCP) como un grafo en Neo4j para detectar **señales de riesgo** explicables: falsa competencia, oferente único recurrente, rotación de ganadores, ofertas de cobertura, comunidades cerradas, nodos puente, plazos cortos, fraccionamiento, ampliaciones sobre el tope, concentración del gasto, proveedores sancionados, funcionarios que le venden a su propia entidad, personas expuestas políticamente vinculadas a proveedores y conflictos de interés declarados por integrantes de comités de evaluación. El sistema no declara fraude: cada alerta muestra su evidencia y su fuente para que una persona la investigue.

- Especificación: [claude.md](claude.md)
- Hoja de ruta, fuentes y detectores: [docs/ROADMAP.md](docs/ROADMAP.md)
- Notas sobre los datos y decisiones del ETL: [docs/DATOS_OCDS.md](docs/DATOS_OCDS.md)
- Fuentes SET, SFP, sanciones y Contraloría: [docs/FUENTES.md](docs/FUENTES.md)
- Relevamiento de bases públicas de Paraguay (compras y lavado de dinero): [docs/FUENTES_PY.md](docs/FUENTES_PY.md)
- Informe técnico en PDF para adjuntar a una denuncia: [docs/INFORME.md](docs/INFORME.md)
- Núcleo y dominios: [docs/ARQUITECTURA.md](docs/ARQUITECTURA.md) · dominio de prevención de lavado de dinero: [docs/AML.md](docs/AML.md)

## Requisitos

Docker con Compose, y Node.js 20 o superior.

## Puesta en marcha

```bash
cp .env.example .env          # y poner una contraseña propia en NEO4J_PASSWORD
npm install
npm run db:up                 # Neo4j 5 + APOC + GDS en http://localhost:7475 (bolt 7688)
npm run db:init               # constraints e índices de todos los dominios
```

## Cargar datos

Descargar un año del [OCP Data Registry](https://data.open-contracting.org/en/publication/63) (copia mensual de la API de la DNCP):

```bash
mkdir -p data/raw/ocp-63
curl -L -o data/raw/ocp-63/2026.jsonl.gz "https://data.open-contracting.org/en/publication/63/download?name=2026.jsonl.gz"
npm run ingest -- data/raw/ocp-63/2026.jsonl.gz
npm run stats
```

Con varios años, cargarlos del más viejo al más nuevo: un mismo proceso puede venir en varios archivos y la última carga pisa sus datos. La ingesta es idempotente: se puede repetir sin duplicar datos. Opciones: `--limit N` (solo los primeros N registros), `--lote N` (registros por transacción, por defecto 200) y `--solo items` (solo los ítems adjudicados, para una base cargada antes de la Fase 11).

## Cargar las otras fuentes

Se cargan después del OCDS, porque solo completan lo que ya está en el grafo. Dónde bajar cada archivo y qué se guarda: [docs/FUENTES.md](docs/FUENTES.md).

```bash
npm run ingest:set -- data/raw/set/ruc*.zip                     # listado de RUC de la DNIT (ex SET)
npm run ingest:abogacia                                          # socios, directivos y beneficiarios finales (data/raw/abogacia/)
npm run ingest:dictamenes                                        # dictámenes de estimación de costos leídos con OCR (B10)
npm run ingest:sfp -- data/raw/sfp/funcionarios_*.csv.zip       # nómina de la SFP, uno o varios meses (--desde-cero para rehacer el cruce)
npm run ingest:listas                                          # OFAC, BID y Banco Mundial (OpenSanctions)
npm run ingest:sanciones -- data/raw/sanciones/sanciones.csv    # sanciones de la DNCP exportadas a CSV
npm run descargar:djci                                          # declaraciones de intereses de la Contraloría (unas 2 h y media, reanudable)
npm run ingest:djci
```

### OCR de los documentos de la DNCP

Los CCO, actas, informes de evaluación y dictámenes de precios suelen ser escaneos sin texto. Requiere `sudo apt install poppler-utils tesseract-ocr tesseract-ocr-spa`.

```bash
npm run ocr -- data/raw/dncp/iruna    # una carpeta o un PDF; sin argumentos, todo data/raw/dncp
```

Al lado de cada PDF deja `<nombre>.txt` si ya tenía texto, o `<nombre>.ocr.txt` (texto por página) y `<nombre>.ocr.json` (renglones con la posición y la confianza de cada palabra) si era un escaneo. Lleva un manifiesto con el SHA-256 de cada PDF (`data/raw/dncp/ocr-manifiesto.json`) y no repite los que no cambiaron; `--forzar` los rehace. Tarda unos 4 segundos por página.

Después del OCR, `npm run dictamenes -- [carpeta …]` lee las planillas de comparación de precios de los dictámenes de estimación de costos. Valida cada fila con su aritmética (promedio y total), deja `<nombre>.dictamen.json` y resume en `data/reportes/dictamenes.csv` en qué parte de las filas el precio referencial es exactamente el de una de las fuentes, y de qué presupuesto de la carpeta sale esa columna, con los RUC que cita. `npm run ingest:dictamenes` los lleva al grafo (el número de llamado sale de la carpeta, `x_461292`) para el detector B10. Para bajar los dictámenes de otros llamados, `npx tsx scripts/descargar-antecedentes.ts --buscar data/raw/ocp-63/2025.jsonl.gz > lista.csv` lista los "Antecedentes de la Estimación de Costos" del OCDS en bloque, y `npx tsx scripts/descargar-antecedentes.ts <lista.csv>` (con una columna `carpeta` que termina en `x_<llamado>`) los baja de a uno y los descomprime.

Si se cargan nuevos años del OCDS, hay que volver a correr `ingest:sfp` e `ingest:djci`: los proveedores nuevos se cruzan con la nómina y se recalcula qué institución corresponde a qué entidad.

## Detectar señales de riesgo

```bash
npm run detect                    # todos los detectores
npm run detect -- --solo B3,D1    # solo algunos (A1 a A6, B1 a B10, C1 a C4, D1, D2, D4, D5, D6)
npm run detect -- --sin-guardar   # sin escribir (:Alerta) en el grafo
```

Cada corrida deja un reporte JSON en `data/alertas/` y reemplaza los nodos `(:Alerta)` del detector, vinculados con `[:SENALA]` al nodo sobre el que recaen y con `[:INVOLUCRA]` a las empresas de la evidencia. Cada alerta trae su nivel (alta, media, baja), los motivos de ese nivel en texto y los datos que la activan. Detalle de cada detector: [docs/DETECTORES.md](docs/DETECTORES.md).

Cada alerta se vincula además con `[:AFECTA]` a todas las licitaciones a las que se refiere, y al terminar `detect` recalcula el **puntaje de riesgo** de cada licitación: una suma explicable de las señales que la afectan, con un peso por detector y por nivel. Método, pesos y calibración: [docs/PUNTAJE.md](docs/PUNTAJE.md).

```bash
npm run riesgo                    # recalcula el puntaje sin correr los detectores y muestra las primeras
npm run calibrar                  # solapamiento entre detectores, sensibilidad y casos conocidos
npm run reporte -- <ocid>         # reporte en Markdown de una licitación en data/reportes/
npm run reporte -- --top 20       # las 20 de mayor puntaje
npm run informe -- <ocid>         # informe técnico en PDF para adjuntar a una denuncia (docs/INFORME.md)
npm run informe -- --top 5        # las 5 de mayor puntaje, una por caso
```

Los reportes ocultan las cédulas de las personas (`--con-cedulas` las deja, solo para uso interno).

## Otros dominios: prevención de lavado de dinero (AML)

El análisis corre sobre un núcleo agnóstico (`src/core/`): la DNCP es un dominio y AML es otro, en la misma base. El dominio AML puntúa clientes de un sujeto obligado con siete detectores (estructuración de efectivo, ciclos de fondos, cuentas de paso, perfil inconsistente, datos compartidos, PEP con fondos de terceros y redes cerradas de cuentas) y se cruza con la DNCP por RUC, cédula, teléfono y dirección. Sin datos públicos, se prueba con datos sintéticos:

```bash
npm run aml:generar                              # CSV sintéticos con tipologías plantadas en data/aml/sintetico/
npm run ingest:aml -- data/aml/sintetico         # o la carpeta de una exportación real (--fuente, --desde-cero)
npm run detect -- --dominio aml                  # L1 a L7 y puntaje por cliente
npm run riesgo -- --dominio aml                  # ranking de clientes
npm run aml:evaluar                              # ¿encuentra las tipologías plantadas?
```

Formato de los CSV, detectores, pesos y resultados: [docs/AML.md](docs/AML.md). Cómo agregar un dominio: [docs/ARQUITECTURA.md](docs/ARQUITECTURA.md).

### Empresas de fachada (datos públicos reales)

El dominio `societario` busca, entre los proveedores del Estado, empresas cuyos dueños, capital, antigüedad o vínculos en el registro de la Abogacía del Tesoro no explican lo que ganan. No ve movimientos de dinero: no permite afirmar que hubo lavado. Ver [docs/SOCIETARIO.md](docs/SOCIETARIO.md).

```bash
npm run ingest:abogacia                          # capital, ocupaciones, fechas, correos y vínculos
npm run detect -- --dominio societario           # S1 a S4 (después de npm run detect)
npm run riesgo -- --dominio societario           # ranking de empresas
```

## Visor y API

```bash
npm run api                       # http://127.0.0.1:3000
```

El visor abre en el **ranking de riesgo**: las licitaciones de mayor puntaje, con filtros por detector, familias de señales y año. Al elegir una muestra de dónde sale cada punto, sus oferentes, el contexto de la institución y las otras señales de los oferentes, y permite descargar el reporte en Markdown. La pestaña **Alertas** lista las alertas con filtros por detector, nivel y texto. Al elegir una alerta dibuja su red (licitaciones, oferentes, ganadores, institución y lo que comparten las empresas) y muestra sus motivos y su evidencia. Un clic en un nodo muestra sus datos y sus alertas; un doble clic agrega sus vecinos al grafo. La búsqueda acepta nombre, RUC u OCID.

El selector **Dominio** de la barra cambia el visor a **AML**: el ranking pasa a ser de clientes (con filtros por detector y familias), las alertas son las L1–L7 y el grafo dibuja clientes, cuentas, transferencias y depósitos en efectivo (resumidos en una arista por par de cuentas, con la cantidad y el monto), los contactos y direcciones compartidos y los vínculos con empresas y personas de la DNCP. El visor recuerda el último dominio; `?dominio=aml` en la URL abre directamente en AML.

La API es de solo lectura (todo lo que no es `GET` responde 405) y devuelve JSON (salvo el reporte en Markdown):

| Ruta | Qué devuelve |
|---|---|
| `GET /api/estadisticas` | Conteos del grafo, período cubierto y alertas por detector y nivel |
| `GET /api/alertas?detector=A1&nivel=alta&q=texto&limite=50&desde=0` | Alertas paginadas; `q` busca en el título o por RUC exacto |
| `GET /api/alertas/:id` | Una alerta con sus motivos, empresas, fuentes y evidencia |
| `GET /api/alertas/:id/subgrafo` | Nodos y aristas para dibujar la alerta |
| `GET /api/nodos/:elementId` | Un nodo con las alertas que recaen sobre él o lo involucran |
| `GET /api/nodos/:elementId/vecindario?limite=60` | Vecinos del nodo y su grado total |
| `GET /api/buscar?q=texto` | Empresas, personas e instituciones por nombre, RUC u OCID |
| `GET /api/riesgo?detector=D1&familias=2&anio=2025&institucion=id&agrupar=1&limite=50&desde=0` | Licitaciones ordenadas por puntaje de riesgo; con `agrupar=1`, una por caso (el mismo par de empresas, la misma persona…), con `n_caso` |
| `GET /api/riesgo/pesos` | Pesos de cada detector, factores de nivel y alcance |
| `GET /api/licitaciones/:ocid/riesgo` | Reporte de una licitación: puntaje, puesto, desglose, oferentes y contexto |
| `GET /api/licitaciones/:ocid/reporte.md` | El mismo reporte en Markdown, con las cédulas ocultas |
| `GET /api/dominios` | Dominios del motor con su unidad, familias, detectores y pesos |
| `GET /api/dominios/:id/riesgo?limite=50&desde=0&detector=L1&familias=2` | Unidades de un dominio (licitaciones, clientes) ordenadas por puntaje |
| `GET /api/dominios/:id/unidades/:clave` | Una unidad con su puntaje, su desglose y su puesto en el ranking |

Las rutas de alertas y estadísticas son de la DNCP; con `?dominio=aml` devuelven las del dominio AML. El subgrafo de una alerta AML y el vecindario de una cuenta resumen los movimientos por par de nodos.

Las adjudicaciones no se dibujan como nodos: la API las resume en una arista `GANO` de la empresa a la licitación, con el monto y la cantidad de lotes.

Escucha solo en `127.0.0.1` (configurable con `API_HOST` y `API_PORT`) y no tiene autenticación: no exponerla a la red sin poner antes un control de acceso delante.

## Tests

```bash
npm test
```

## Licencia de los datos

Datos de la DNCP bajo CC BY 4.0. Al publicar resultados hay que citar la fuente (DNCP, vía OCP Data Registry) y la fecha de extracción, igual que para la DNIT y la SFP. La nómina de la SFP y las declaraciones juradas tienen datos personales: el sistema guarda solo lo necesario para el cruce (sin salarios, domicilios ni nombres de familiares) y las alertas de D1, D2, D4 y D5 no deben publicarse sin verificar cada caso en la fuente. Las declaraciones juradas son de la Contraloría General de la República: se pueden reutilizar citándola, pero la Ley 5189/2014 prohíbe su uso comercial.
