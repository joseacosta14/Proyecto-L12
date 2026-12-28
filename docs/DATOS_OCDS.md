# Notas sobre los datos OCDS de la DNCP

Fuente: [OCP Data Registry, publicación 63](https://data.open-contracting.org/en/publication/63), copia mensual de la API v3 de la DNCP (`https://contrataciones.gov.py/datos/api/v3/doc/`). Licencia CC BY 4.0: hay que citar la fuente y la fecha de extracción.

- Formato: un *compiled release* OCDS por línea (`.jsonl.gz`), un archivo por año (2011–2026) y uno completo.
- Muestra analizada: `2026.jsonl.gz` (102 MB, 5.382 procesos, extraído el 2026-08-20).
- `contrataciones.gov.py` no responde desde la máquina de desarrollo; por eso se usa esta copia.

## Particularidades que el ETL debe manejar

- **Los montos y los booleanos vienen como texto** (`"amount": "83483325"`, `"hasEnquiries": "False"`). En las enmiendas el monto a veces es numérico. Hay que convertir todo de forma explícita.
- **IDs de parte:** `PY-RUC-80000519-8`. `identifier.id` = `80000519-8` (RUC con dígito verificador). Unas 74 partes no traen esquema (extranjeras o casos raros).
- **Persona física:** cerca del 28 % de los oferentes y proveedores son personas físicas, y su RUC base es su **número de cédula**. Este es el puente para cruzar con las nóminas de la SFP y con el TSJE, por documento y no por nombre.
- **Quién ofertó:** está en `tender.tenderers` (3.957 procesos, coincide con `numberOfTenderers`). `bids.details` solo aparece en 457 procesos y casi siempre sin montos (`value` en apenas 6 ofertas), así que **los montos ofertados por empresa casi nunca están disponibles**.
- **Adjudicaciones por lote:** 28.667 awards en 3.605 procesos. Cada una tiene `suppliers`, `value` y `date`.
- **Contratos:** `implementation` incluye las transacciones (pagos). Hay 3.474 enmiendas, con tipo en `description` (por ejemplo "Ampliación de Monto") y monto en `amendsAmount`. Desde el 2026-12-28, cada adjudicación guarda también la fecha y el monto de cada enmienda y lo pagado del contrato antes de esa fecha (listas `enmiendas_*`, detector B11).
- **Protestas:** 588 procesos con `complaints`, con eventos (escrito, resolución) y fechas.
- **Modalidad:** usar `tender.procurementMethodDetails` (texto en español: "Menor cuantía nacional", "Contratación Directa", "Contratación por Excepción", etc.). Hay variantes con espacios extra o tabulaciones: normalizar.
- **Plazos:** `tenderPeriod.durationInDays` viene calculado pero **no es confiable**: en unas 900 licitaciones públicas dice 1 día cuando entre `datePublished` y `tenderPeriod.endDate` pasaron semanas. El detector B1 calcula el plazo con las fechas.
- **Presupuesto:** `planning.budget.budgetBreakdown[].classifications` trae el código presupuestario completo (nivel, entidad, programa, objeto de gasto) y permite cruzar con Hacienda.

## Cobertura de campos de oferentes y proveedores (12.804 partes)

| Campo | Cobertura | Uso |
|---|---|---|
| `address.streetAddress` | 100 % | `:Direccion` (detector A1) |
| `contactPoint.email` | 100 % | `:Contacto` email |
| `contactPoint.telephone` | 75 % | `:Contacto` teléfono |
| `contactPoint.name` | 96 % | Persona de contacto; en el 20 % de los casos es la misma razón social |
| `details.legalEntityTypeDetail` | 100 % | S.A., S.R.L., Persona Física, Consorcio… |
| `details.categories` | 91 % | Rubros que declara el proveedor (C4 usa los de los ítems que ganó) |

## Limitaciones para el modelo de `:Persona`

- **No hay representantes legales ni socios con cédula** en el OCDS. `contactPoint.name` es solo un nombre, sin documento: sirve como pista, nunca como vínculo confirmado.
- Las personas confirmadas (con documento) salen de: proveedores persona física (RUC = cédula), y en el futuro de la SFP, el TSJE, la Contraloría y el registro de proveedores de la DNCP.
- Los consorcios (356) agrupan empresas: hay que ver si el OCDS informa sus miembros.

## Decisiones del ETL (Fase 2)

- **Clave de adjudicación:** `ocid/award.id`. Los ids de award no son únicos entre procesos (`1230-2024-1` aparece en varios). El id original se guarda en `id_original`.
- **Oferentes fuera de `parties`:** unas 1.660 referencias en `tender.tenderers` y `awards.suppliers` no tienen su parte en el mismo registro. Se crea la empresa con RUC y nombre (`tipo_persona = 'desconocido'`). Sus datos se completan cuando aparece en otro registro, porque la carga usa `coalesce` y nunca pisa un dato bueno con uno vacío.
- **Quién ofertó** = `tender.tenderers` ∪ `bids.details[].tenderers` ∪ adjudicados.
- **Monto en `ADJUDICADA_EN`:** solo cuando la adjudicación tiene un único proveedor. Si son varios, no se conoce el reparto.
- **Agrupaciones:** `tipo_persona = 'consorcio'` incluye consorcios y coaseguros (detectados por nombre, aunque la DNCP los clasifique como S.A.). **Comparten email y dirección con sus miembros de forma legítima**: en la carga de 2026, 51 de los 88 pares de oferentes vinculados en una misma licitación involucran una agrupación. Los detectores deben separarlos.
- **Contactos genéricos:** direcciones vacías o genéricas ("No aplica", "S/D", "Asunción") no crean nodo `:Direccion`. Los teléfonos con dígitos repetidos o de largo imposible se descartan. Los emails de relleno (`a@b.com`, `g@g.com`, `notiene@…`) también: en 2026 vinculaban personas físicas sin relación entre sí.
- **`contactPoint.name`** se guarda como `Empresa.contacto_nombre` (pista), **no** como `:Persona`, porque no tiene documento.
- **Contacto de la convocante** (desde el 2026-12-28): el teléfono y el email de la parte `buyer`/`procuringEntity` (casi siempre la UOC) se guardan como `(:Institucion)-[:USA_CONTACTO {ocids}]->(:Contacto)`, el mismo nodo que usan los proveedores. `ocids` son los registros en que la institución dio ese contacto: sirve para distinguir el contacto propio de uno cargado una sola vez. Lo usa D6; A1 y A5 no lo ven porque buscan otras relaciones.
- **`:Persona`** solo se crea con documento: hoy, los titulares de RUC de persona física (`ES_TITULAR_DE`).

## Decisiones del ETL (Fase 5)

- **Protestantes:** `Licitacion.protestantes` guarda los nombres con rol `claimant` de cada protesta. No tienen documento: sirven para leer, no para cruzar.
- **Mayor ampliación por contrato:** `Licitacion.max_ampliacion_contrato` = mayor (suma de `amendsAmount` / monto del contrato) entre sus contratos. `amendsAmount` es el aumento, no el monto nuevo: 1.777 licitaciones llegan justo al 20 % del contrato.
- **Orden de carga:** los archivos se cargan del año más viejo al más nuevo (2024, 2025, 2026), porque un mismo proceso puede venir en varios y la última carga pisa las propiedades de la licitación.
- **Estados de adjudicación:** `cancelado`, `Cancelado` y `anulado` no cuentan como compra en los detectores B y C.

## Decisiones del ETL (Fase 6)

- **Código PGN de la institución:** `Institucion.codigos_pgn` guarda el `PY-PGN` de cada comprador sin el año (`2026.23.18` → `23.18`). Es una lista porque el mismo comprador puede cambiar de código entre años. Las unidades (`Facultad … / Universidad …`) no lo traen. Lo usa el cruce con la SFP ([FUENTES.md](FUENTES.md)).

## Limitaciones conocidas

- **Ciudad como código:** el 5 % de las empresas trae `locality = "1000"` (código) en lugar del nombre. Como el hash de la dirección incluye la ciudad, la misma dirección con "1000" y con "Asunción" genera dos nodos distintos (falso negativo). Pendiente: tabla de códigos de localidad.
- **38 empresas sin oferta:** aparecen en `parties` con rol `tenderer`/`supplier` pero no en `tender.tenderers` ni en los awards del mismo registro.
- **63 licitaciones sin monto estimado.**

## Carga de 2026 (verificada)

| Elemento | Cantidad |
|---|---|
| Licitaciones | 5.382 |
| Instituciones | 402 |
| Empresas | 3.125 (1.360 jurídicas, 1.156 personas físicas, 336 agrupaciones, 50 extranjeras, 223 sin tipo) |
| Personas (titulares por cédula) | 1.153 |
| Direcciones / Contactos | 2.833 / 4.534 |
| Adjudicaciones | 28.667 |
| Relaciones `OFERTO_EN` | 14.598 |

La carga de 2026 tarda unos 15 s y es idempotente: dos corridas seguidas dan conteos idénticos.

## Carga 2024–2026

`2025.jsonl.gz` (182 MB, 10.876 registros) y `2024.jsonl.gz` (186 MB, 12.470 registros) tardan unos 25 s cada uno. Los tres años juntos suman 28.728 licitaciones, 7.461 empresas, 449 instituciones, 67.886 adjudicaciones y 72.385 relaciones `OFERTO_EN`. Hay más licitaciones que registros porque cada archivo trae procesos actualizados ese año, aunque se publicaran antes.

## Carga 2011–2026 (Fase 12)

Los 16 archivos anuales suman unos 1,6 GB comprimidos y se cargan del más viejo al más nuevo, para que la última versión de cada proceso quede encima. Cada año tarda entre 8 y 52 s (2013 es el más grande: 38.045 registros). Hay que volver a cargar 2024–2026 al final si se agregan años viejos después. Con todo cargado: 246.686 licitaciones, 274.638 adjudicaciones, 23.931 empresas, 470 instituciones y 3.349.589 ítems adjudicados; la base de Neo4j ocupa 4,3 GB. Después hay que recargar la SFP (`--desde-cero`, unos 6 minutos) y la DJCI (unos 4 minutos).

## Decisiones del ETL (Fase 11)

- **Ítems adjudicados:** cada `awards[].items` con código `catalogoNivel5DNCP`, cantidad y precio unitario (`unit.value.amount`) se carga como `(:Adjudicacion)-[:INCLUYE_ITEM {unidad, cantidad, precio_unitario, monto, moneda, n_items}]->(:ItemCatalogo {codigo, descripcion, unspsc, segmento, familia})`. En 2024–2026 hay 1.727.201 ítems en 15.625 códigos; el 99 % tiene código del catálogo y precio, y el 99 % está en guaraníes. Las unidades más comunes son «Unidad» (76 %), «Metros cuadrados» y «Metro lineal».
- **Se suman solo los ítems iguales:** mismo código, unidad, moneda y precio (el mismo ítem en varios lotes o lugares de entrega). Con otro precio quedan aparte: en los servicios y las obras un código abarca tareas muy distintas («mantenimiento de vehículos» va del cambio de aceite a la caja de cambios). Quedan 1.102.012 relaciones.
- **Idempotencia:** cada carga borra los ítems de las adjudicaciones del lote y los vuelve a crear.
- **Segmento:** los dos primeros dígitos del código, que extiende el UNSPSC (`56101502-9996` es UNSPSC `56101502`, sofás). El segmento 57 (inmuebles) es propio de la DNCP.
- **Bases cargadas antes de la Fase 11:** `npm run ingest -- <archivo> --solo items` carga solo los ítems (hace falta que las adjudicaciones ya estén).
