# Hoja de ruta: Motor de Grafos para Auditoría de Contrataciones (DNCP)

## Principio rector

El sistema **no declara fraude**. Calcula **señales de riesgo** (red flags) verificables, cada una con la evidencia que la explica, para que un auditor, periodista o fiscal decida qué investigar.

- Cada alerta debe incluir: el patrón detectado, los datos que lo activan, la fuente de cada dato y la fecha de extracción.
- El puntaje de riesgo de una licitación es una **suma explicable** de indicadores, no una caja negra.
- Las coincidencias de nombres de personas (homónimos, apellidos comunes) nunca son evidencia por sí solas: solo cuenta la coincidencia por número de documento o por varias señales a la vez.
- Los datos personales (cédulas, nóminas, declaraciones) se tratan con cuidado: no se publican en bruto y solo se usan para el cruce.

## Fuentes de datos públicas

Estado: ✅ integrada · 🔜 siguiente · ❓ por verificar disponibilidad y formato

| # | Fuente | Qué aporta | Uso principal | Estado |
|---|---|---|---|---|
| 1 | **DNCP – OCDS** (vía OCP Data Registry) | Llamados, ofertas, adjudicaciones con sus ítems (catálogo y precio unitario), contratos, enmiendas, partes | Núcleo del grafo | ✅ 2011–2026 |
| 2 | **DNCP – Proveedores (SIPE)** | Registro de proveedores, posiblemente representantes y socios | `:Persona`-`:Empresa` | ❓ |
| 3 | **DNCP – Sanciones** | Proveedores inhabilitados o amonestados | Adjudicación a sancionados | ⏳ carga desde CSV lista; el sitio de la DNCP no responde ([FUENTES.md](FUENTES.md)) |
| 4 | **DNCP – Protestas y reclamos** | Impugnaciones de llamados | Señal de proceso disputado | ✅ vienen en el OCDS (`complaints`, detector B7) |
| 5 | **SET – Listado de RUC** | RUC, DV, razón social y estado (hoy DNIT; sin fecha de constitución) | Normalizar y verificar empresas | ✅ listado del 2026-12-01 |
| 6 | **SFP – Nómina de funcionarios** | Funcionarios por entidad, mes y cargo (con cédula) | Conflicto de interés (funcionario = proveedor) | ✅ 2024-01 a 2026-11 |
| 7 | **Contraloría – Declaraciones juradas** | Declaraciones de intereses (DJCI): cargos, comités, vínculos con empresas propios y de familiares | Vínculos funcionario-empresa, PEP | ✅ DJCI 2023–2026 ([FUENTES.md](FUENTES.md)); bienes y rentas sin usar |
| 8 | **TSJE – Autoridades electas y candidatos** | Personas expuestas políticamente (PEP) | Influencia política | ❌ el sitio bloquea los accesos automáticos; PEP desde la DJCI |
| 9 | **TSJE – Financiamiento político** | Aportantes a campañas y partidos | Donante que luego gana contratos | ❌ ídem |
| 10 | **Ministerio de Hacienda – Ejecución presupuestaria y pagos** | Obligaciones de pago por RUC y por llamado (2011–2018 en la API), nómina 2013–2025 | Pagado vs adjudicado, D1 histórico | 🔜 API anónima probada ([FUENTES_PY.md](FUENTES_PY.md)) |
| 11 | **Gaceta Oficial / designaciones** | Nombramientos de autoridades | Fechas de poder vs fechas de adjudicación | ❓ |
| 12 | **Abogacía del Tesoro – Beneficiarios finales** | Socios, directivos y beneficiarios finales con cédula y RUC | D1 para sociedades, A1 por personas, D5 por cédula | ✅ Cargados el 2026-12-28 (`ingest:abogacia`): A1, A5, D1 para sociedades y D2/D5 por cédula |

Relevamiento completo de las bases públicas de Paraguay, con su acceso y su aporte al puntaje: [FUENTES_PY.md](FUENTES_PY.md).

El dominio AML (Fase 10) no tiene fuente pública: se carga desde la exportación de un sujeto obligado en el formato de [AML.md](AML.md), o con datos sintéticos.

> Al crear este documento (2026-12) no se pudo conectar con `contrataciones.gov.py` desde la máquina de desarrollo (timeout). Hay que revisar la conectividad antes de la Fase 2.

## Modelo de grafo ampliado (además de claude.md)

- `(:Adjudicacion)-[:INCLUYE_ITEM {unidad, cantidad, precio_unitario, monto}]->(:ItemCatalogo {codigo, segmento})` (ítems adjudicados, Fase 11)
- `(:Contrato)` con `(:Licitacion)-[:GENERA_CONTRATO]->(:Contrato)` y `(:Contrato)-[:TIENE_ENMIENDA]->(:Enmienda {fecha, monto_nuevo})`
- `(:Persona)-[:TRABAJA_EN {meses, desde, hasta, cargos, estados}]->(:EntidadPublica)` (SFP) y `(:Institucion)-[:PERTENECE_A]->(:EntidadPublica)` por código PGN y nombre (ver [FUENTES.md](FUENTES.md))
- `(:Persona)-[:CARGO_ELECTIVO {cargo, partido, periodo}]->(:Organo)` (TSJE)
- `(:Persona|Empresa)-[:APORTO_A {monto, fecha}]->(:Partido|Candidatura)` (TSJE)
- `(:Persona)-[:PRESENTO]->(:DeclaracionJurada)` con `[:DECLARA_VINCULO]->(:Empresa)`, `[:DECLARA_CARGO]->(:Institucion)` y `[:DECLARA_COMITE]->(:Licitacion)` (Contraloría, ver [FUENTES.md](FUENTES.md))
- `(:Empresa)-[:SANCIONADA]->(:Sancion {tipo, desde, hasta, resolucion})` (DNCP)
- `(:Pago)` vinculado a `:Contrato` (Hacienda)
- Cada nodo y cada relación llevan `fuente` y `fecha_extraccion` para trazabilidad.

## Catálogo de detectores (red flags)

### A. Competencia y colusión
| ID | Indicador | Lógica |
|---|---|---|
| A1 | Falsa competencia | Oferentes distintos que comparten `:Direccion`, `:Contacto` o `:Persona` en la misma licitación |
| A2 | Oferente único recurrente | ≥3 licitaciones ganadas en una institución sin competencia |
| A3 | Rotación de ganadores | El mismo grupo de empresas se presenta junto y se turna para ganar |
| A4 | Ofertas de cobertura | Perdedores que siempre ofertan un % fijo sobre el ganador, o nunca ganan |
| A5 | Nodos puente | `:Persona`/`:Contacto` vinculados a >3 empresas (centralidad, GDS) |
| A6 | Comunidades cerradas | Clústeres de empresas detectados con Louvain/WCC (GDS) que compiten solo entre sí |

### B. Proceso y precio
| ID | Indicador | Lógica |
|---|---|---|
| B1 | Plazo de ofertas corto | Período de presentación muy por debajo de la mediana de su modalidad |
| B2 | Abuso de excepciones | Proporción alta de contratación directa o por vía de excepción en una institución |
| B3 | Fraccionamiento | Varios llamados del mismo objeto, institución y período, cada uno justo bajo el umbral de una modalidad |
| B4 | Sobre lo estimado | Monto adjudicado muy por encima del estimado |
| B5 | Enmiendas infladas | Aumentos de monto o plazo después de la adjudicación |
| B6 | Pico de fin de año | Concentración inusual de adjudicaciones en el último trimestre (en Paraguay el pico es octubre–noviembre) |
| B7 | Proceso impugnado | Protestas o reclamos registrados |
| B8 | Sobreprecio por ítem | Precio unitario muy por encima de la mediana del mismo ítem del catálogo en otras instituciones |

### C. Proveedor
| ID | Indicador | Lógica |
|---|---|---|
| C1 | Empresa recién creada | Constituida poco antes de ganar un contrato grande |
| C2 | Concentración | Un proveedor capta una parte desproporcionada del gasto de una institución |
| C3 | Proveedor sancionado | Adjudicado estando inhabilitado |
| C4 | Fuera de rubro | Gana en rubros sin relación con su historial (afinidad entre rubros medida con los datos) |

### D. Influencia política y conflicto de interés
| ID | Indicador | Lógica |
|---|---|---|
| D1 | Funcionario proveedor | El representante o socio de la empresa figura en la nómina de la institución que contrata (cruce por cédula) |
| D2 | PEP vinculado | Empresa vinculada a una autoridad electa o designada |
| D3 | Donante adjudicado | Aportante de campaña cuya empresa gana contratos de autoridades del partido o candidato |
| D4 | Cambio de poder | El patrón de adjudicaciones de un proveedor cambia cuando asume una autoridad vinculada |
| D5 | Declaración jurada | Funcionario que declara participación en una empresa que contrata con el Estado |
| D6 | Contacto de la convocante | Proveedor con el teléfono o el email de la institución en cuyas licitaciones oferta (✅ 2026-12-28) |

### L. Lavado de dinero (dominio AML, Fase 10)
L1 estructuración de efectivo, L2 ciclo de fondos, L3 cuenta de paso, L4 perfil inconsistente, L5 datos compartidos, L6 PEP con fondos de terceros y L7 red cerrada de cuentas. Detalle en [AML.md](AML.md).

### S. Empresas de fachada (dominio societario, datos públicos reales)
S1 posible testaferro, S2 capital desproporcionado, S3 empresa recién inscripta y S4 red de sociedades. Detalle en [SOCIETARIO.md](SOCIETARIO.md).

### Narcolavado (sin detectores)
Con datos públicos no se arma un dominio con puntaje: la Abogacía no tiene a los dueños y no hay comercio exterior ni ganado por titular. `npm run caso:ampliar` arma la ficha de un caso conocido a partir de sus imputados (padrón de RUC, Abogacía, DNCP y MADES). Detalle en [NARCOLAVADO.md](NARCOLAVADO.md).

### Puntaje
`riesgo(licitacion) = Σ peso_i × indicador_i`. Los pesos se calibran contra casos públicos conocidos (sanciones de la DNCP, causas judiciales) y se documenta cada ajuste. Implementado en la Fase 9: [PUNTAJE.md](PUNTAJE.md).

## Fases

| Fase | Contenido | Estado |
|---|---|---|
| 1 | Infraestructura: Neo4j + APOC + GDS, esquema e índices | ✅ |
| 2 | ETL OCDS: parser, normalización, carga idempotente, descarga masiva histórica | ✅ 2011–2026 cargados (Fase 12) |
| 3 | Detectores A1, A2, A5 (los de claude.md) | ✅ ver [DETECTORES.md](DETECTORES.md) |
| 4 | API REST y visor Cytoscape.js | ✅ `npm run api` (ver README) |
| 5 | Detectores B (proceso y precio), C1 y C2 | ✅ ver [DETECTORES.md](DETECTORES.md); el sobreprecio por ítem pasa a la Fase 11 (B8); C3 pasa a la Fase 6 |
| 6 | Fuentes SET, SFP y sanciones; detectores D1 y C3 | ✅ ver [FUENTES.md](FUENTES.md); faltan las sanciones reales (sitio de la DNCP inaccesible) |
| 7 | Fuentes TSJE y Contraloría; detectores D2 a D5 | ✅ Contraloría (DJCI) y detectores D2, D4 y D5, ver [DETECTORES.md](DETECTORES.md); TSJE bloqueado, D3 pendiente |
| 8 | GDS: comunidades, centralidad, rotación (A3, A4, A6) | ✅ A3, A4 y A6 con Louvain sobre co-ofertas, ver [DETECTORES.md](DETECTORES.md); centralidad en la Fase 11 |
| 9 | Puntaje de riesgo explicable, calibración y reportes por licitación | ✅ puntaje, ranking, reporte y herramientas de calibración, ver [PUNTAJE.md](PUNTAJE.md); faltan casos conocidos para calibrar los pesos |
| 10 | Generalización del core para otros dominios (AML) | ✅ núcleo agnóstico en `src/core/` con la DNCP como primer dominio, ver [ARQUITECTURA.md](ARQUITECTURA.md); dominio AML con detectores L1 a L7 probado con datos sintéticos, ver [AML.md](AML.md); visor para AML listo; faltan datos reales |
| 11 | Pendientes de la DNCP: ítems adjudicados, B8, C4, centralidad y ranking por caso | ✅ ítems con precio unitario y catálogo en el grafo; B8 (precio unitario sobre la mediana) y C4 (fuera de rubro); PageRank e intermediación de GDS como evidencia en A5 y A6; ranking agrupado por caso. Ver [DETECTORES.md](DETECTORES.md) y [PUNTAJE.md](PUNTAJE.md) |
| 12 | Histórico OCDS 2011–2026 y B8 por año | ✅ 246.686 licitaciones; B8 compara dentro de una ventana de tres años; relevamiento de fuentes públicas en [FUENTES_PY.md](FUENTES_PY.md); sexta corrida en [DETECTORES.md](DETECTORES.md) |
| 13 | Informe técnico de hallazgos en PDF | ✅ `npm run informe`: número, huella SHA-256 de la evidencia, versión del código, fuentes, explicaciones legítimas y qué verificar ([INFORME.md](INFORME.md)) |
