# Puntaje de riesgo por licitación (Fase 9)

Código: `src/riesgo/`. El puntaje ordena qué licitaciones revisar primero. **No es una probabilidad de fraude ni una acusación**: es una suma de señales, cada una con su evidencia, y el reporte de cada licitación muestra de dónde sale cada punto.

## Cálculo

```
riesgo(licitación) = Σ  puntos(detector) × factor(nivel) × alcance(señal)
```

- **Qué alertas cuentan.** Cada alerta se vincula con `(:Alerta)-[:AFECTA {nivel}]->(:Licitacion)` a todas las licitaciones a las que se refiere: la licitación misma (A1, B1, B4, B5, B7, B8), las que ganó sin competencia (A2), las del grupo (A3, A6, B3), las que ganó el beneficiario (A4), las de los primeros meses del proveedor (C1), las que ganó fuera de su rubro (C4), las del proveedor en la institución (C2), las que coinciden con la sanción, la nómina o la declaración (C3, D1, D2, D5) y las posteriores al cargo (D4).
- **Factor del nivel:** alta 1, media 0,6, baja 0,3. En D1, C3, D2 y D5 el nivel puede cambiar entre licitaciones de una misma alerta (por ejemplo, D1 es alta si la persona estaba en la nómina de esa entidad ese mes y baja si era funcionaria de otra): cuenta el de cada licitación, nunca más que el de la alerta.
- **Un aporte por detector.** Si varias alertas del mismo detector afectan a una licitación (dos funcionarios en D1), suma la de mayor aporte; las otras quedan en el desglose como "ya contada".
- **Grupos.** Los detectores que miden lo mismo con los mismos datos suman una sola vez, el de mayor aporte:
  - `coofertas`: A3, A4 y A6 (los tres salen del grafo de co-ofertas; A3 y A6 coinciden en 89 % de sus licitaciones).
  - `dominio`: A2, C2 y A7 (un proveedor que domina una institución, o un llamado sin competencia; A2 y C2 coinciden en 47 %).
  - `nuevo`: C1 y C5 (un proveedor sin historial con el Estado).
  - `declaraciones`: D2, D4 y D5 (la misma declaración jurada).
- **Alcance.** Las señales sobre un conjunto (A2, A3, A4, A6, C1, C2, C4) se reparten: hasta 5 licitaciones cuentan enteras y, más allá, por √(5 / n). Una empresa que gana 20 licitaciones sin competencia aporta la mitad a cada una. D1, C3 y las declaraciones no se reparten: cada adjudicación a un funcionario o a un sancionado es una señal propia.
- **Contexto.** A5 (contacto compartido por muchas empresas), B2 (abuso de excepciones) y B6 (pico de fin de año) describen a una institución o a un contacto, no a licitaciones: no suman. El reporte los muestra como contexto.

El puntaje se calcula al final de `npm run detect` (o con `npm run riesgo`) y queda en cada licitación: `riesgo_puntaje`, `riesgo_familias`, `riesgo_detectores`, `riesgo_desglose` (JSON con cada alerta y su cuenta) y `riesgo_calculado`.

## Pesos

| Detector | Puntos | Grupo | Se reparte | Por qué |
|---|---|---|---|---|
| C3 Proveedor sancionado | 30 | | | Un registro oficial: adjudicar a un inhabilitado está prohibido |
| A1 Falsa competencia | 25 | | | Competidores que comparten contacto, dirección o persona en la misma licitación |
| D1 Funcionario proveedor | 25 | | | Cruce por cédula con la nómina de la entidad que contrata |
| D5 Declaración de intereses | 25 | declaraciones | | Vínculo declarado por el propio funcionario, a veces en el comité |
| D2 PEP vinculado | 20 | declaraciones | | Igual que D5 para personas expuestas políticamente; sin comité, la señal es más indirecta |
| A3 Rotación de ganadores | 20 | coofertas | sí | Patrón de reparto en un grupo cerrado |
| A4 Ofertas de cobertura | 15 | coofertas | sí | |
| B3 Fraccionamiento | 15 | | | Llamados partidos justo bajo el tope de una modalidad |
| D4 Cambio de poder | 15 | declaraciones | | Temporal: puede haber explicaciones de demanda |
| A6 Comunidad cerrada | 12 | coofertas | sí | Puede ser un mercado de pocos proveedores |
| B8 Precio unitario sobre la mediana | 15 | | | Compara contra lo que pagaron otras instituciones por el mismo código, solo en bienes de precio homogéneo. Suma aparte de B4: coinciden en 7 licitaciones (Fase 11) |
| B4 Sobre lo estimado | 12 | | | Muchas son estimados mal cargados |
| B9 Pagado sobre lo contratado | 12 | | | Provisional (2026-12-28), igual que B4: no hay casos para calibrar. Puede ser una ampliación sin cargar o un pago imputado a otro llamado |
| B10 Referencia dirigida | 15 | | | Provisional (2026-12-28): sale de un solo caso (Nueva Toledo y San Joaquín). Pesa como B8: es una señal de precio, más directa que B4 porque mira cada ítem del dictamen |
| D6 Contacto de la convocante | 20 | | sí | Provisional (2026-12-28): sale de un solo caso (Iruña). Vínculo directo entre proveedor y convocante, como A1 entre competidores; pesa menos que A1 porque puede ser un error de carga |
| B11 Ampliación antes de ejecutar | 15 | | | Provisional (2026-12-28): sale de un solo caso (Metrobús). Pesa como B8 y B10: es muy rara (6 alertas en 15 años) y mira el contrato mismo |
| B12 Precio fijado por los oferentes | 10 | | | Provisional (2026-12-28): sale del grupo Jure y de Iruña. Pesa menos que B10: pedir presupuestos a potenciales oferentes es legal, y en rubros chicos los que cotizan son los que compiten |
| A2 Oferente único recurrente | 10 | dominio | sí | En municipios chicos, a menudo no hay más oferentes |
| C1 Proveedor nuevo | 10 | nuevo | sí | Sin fecha de constitución no hay nivel alto |
| A7 Oferente único en llamado grande | 10 | dominio | | Provisional (2026-12-28): sale de un solo caso (Metrobús). Pesa como A2; un llamado muy grande sin competencia puede ser un mercado de pocas empresas capaces |
| C5 Excepción a proveedor sin historial | 10 | nuevo | | Provisional (2026-12-28): sale de un solo caso (DINAC, tapabocas 2020). Pesa como C1 |
| C4 Fuera de rubro | 8 | | sí | Rubro sin relación con su historial; puede ser una ampliación legítima del giro (Fase 11) |
| B1 Plazo corto | 8 | | | |
| B5 Ampliaciones | 8 | | | |
| C2 Concentración del gasto | 6 | dominio | sí | |
| B7 Proceso impugnado | 4 | | | Protestar es un derecho y es frecuente: 2.848 alertas, la mayoría con una sola protesta |
| A5, B2, B6 | 0 | | | Contexto |

Los pesos son una **primera propuesta razonada**, no están calibrados contra casos. Las señales que salen de un cruce por documento o de un registro oficial (C3, D1, D5) y la evidencia directa de vínculo entre competidores (A1) pesan más que los patrones estadísticos de proceso y precio (B), que tienen más explicaciones legítimas. Cualquier cambio de pesos tiene que quedar anotado en este archivo, con la corrida de `npm run calibrar` que lo justifica.

## Calibración

```bash
npm run calibrar                    # coherencia interna y casos conocidos
npm run calibrar -- --top 200       # tamaño del ranking alto
npm run calibrar -- --sin B7        # evalúa los casos sin algún detector
```

Revisa:

1. **Solapamiento** entre detectores: pares que salen juntos en las mismas licitaciones más de lo esperable (lift) y cuánto de uno está contenido en el otro. Un solapamiento alto entre dos detectores que miden lo mismo es doble conteo: así se formaron los grupos.
2. **Dominancia:** qué parte de los puntos de las primeras licitaciones aporta cada detector.
3. **Repetición:** si un mismo caso (un par de empresas en A1, una persona en D1) ocupa muchos puestos del ranking alto.
4. **Sensibilidad:** cuántas de las primeras siguen arriba si se saca un detector.
5. **Casos conocidos** (la calibración de verdad): dónde quedan en el ranking. Mide el percentil mediano de los positivos, qué parte cae en el 1 %, 5 % y 10 % más alto, y el AUC (la probabilidad de que un positivo tenga más puntaje que un negativo; sin negativos se compara contra el resto, que no está revisado, y es una cota inferior).
6. **Sanciones de la DNCP**: las licitaciones que ganó la empresa en los 3 años antes de la sanción, evaluadas sin C3 (que usa las mismas sanciones), contra el resto y contra las demás adjudicadas, en total y por tipo de sanción, con la razón de tasas de cada detector.

Cada corrida deja su resultado en `data/calibracion/corridas/` (no se sube al repositorio).

### Casos conocidos

`data/calibracion/casos.csv`, con una fila por caso:

```csv
tipo,clave,etiqueta,fuente,nota
licitacion,ocds-03ad3f-XXXXXX-1,positivo,"Causa penal N° …, Juzgado …",sobreprecio confirmado
licitacion,123456,negativo,"Auditoría CGR 2024, sin observaciones",
empresa,80000000-1,positivo,"Resolución DNCP N° …",cuentan las licitaciones que ganó
```

- `tipo`: `licitacion` (la clave es el ocid o el ID de llamado) o `empresa` (el RUC; cuentan todas las licitaciones que ganó).
- `etiqueta`: `positivo` si una fuente pública confirmó una irregularidad; `negativo` si se revisó y no se encontró.
- `fuente`: obligatoria. Sin una fuente pública verificable (sentencia, imputación, resolución de la DNCP, informe de la Contraloría) no es un caso conocido. Una nota de prensa sola no alcanza para etiquetar un positivo.

El archivo está vacío: no se cargaron casos todavía.

### Primera corrida (2026-12-27, datos 2024–2026)

28.728 licitaciones; 8.294 con alguna alerta que suma. Mediana 6 puntos, percentil 90 de 9,1, percentil 99 de 25, máximo 37. 7.853 tienen señales de una sola familia, 433 de dos y 8 de tres.

- **Solapamiento:** A3 y A6 (89 %, lift 101) ya estaban en el mismo grupo. A2 y C2 (47 %, lift 3,6) se agruparon en esta corrida. A1 y B7 coinciden en 38 % (lift 3,8): las licitaciones grandes de medicamentos tienen muchos oferentes, por eso más pares vinculados y más protestas; no se agruparon porque miden cosas distintas.
- **Dominancia:** A1 aporta 67 % de los puntos de las 100 primeras y D1, 22 %. Sin A1, 73 de las 100 primeras salen del ranking alto; sin D1, 28.
- **Repetición:** un solo par de empresas vinculadas (A1) ocupa 17 de las 100 primeras; otro, 12; otro, 8. El ranking muestra el mismo caso varias veces: al revisar, conviene agrupar por par.
- **Arriba del ranking:** licitaciones grandes de medicamentos del IPS y del MSPBS y de la ANDE con un par de oferentes vinculados, a veces adjudicadas sobre lo estimado y protestadas; y obras y asesorías municipales ganadas por funcionarios de la misma municipalidad (Naranjal, Nueva Toledo), a menudo sin competencia.
- D4 y D5 dieron 0 alertas en esta corrida: la descarga de la DJCI estaba a medias (16.000 de 34.600 declaraciones) y la carga solo tenía 8. Hay que volver a correr `ingest:djci` y `detect -- --solo D2,D4,D5` cuando termine.

Lo que queda abierto, que solo los casos pueden decidir: si A1 debe pesar 25 o menos, y si el peso de una señal repetida debe bajar cuando el mismo par aparece en muchas licitaciones.

### Corrida de la Fase 11 (2026-12-27)

Entraron B8 (15 puntos) y C4 (8 puntos). 8.627 licitaciones tienen puntaje (antes 8.294); el máximo pasó de 37 a 40. B8 suma en 512 licitaciones y aporta el 3,3 % de los puntos de las 100 primeras; C4, el 0,2 %. A1 sigue aportando el 66 %.

B8 sale junto a B7 en 126 licitaciones (lift 2,5): las compras grandes de insumos médicos tienen muchos ítems, más protestas y más ítems caros. Con B4 coincide solo en 7 (lift 1,1): miden cosas distintas, por eso no se agruparon.

**Ranking agrupado por caso.** Cada licitación guarda `riesgo_caso`, el caso de la señal que más suma (el mismo par de empresas en A1, la misma persona en D1…). `GET /api/riesgo?agrupar=1` y la casilla «Una por caso» del visor (marcada por omisión) muestran solo la licitación de mayor puntaje de cada caso, con cuántas más lo comparten. Entre las 100 primeras había 34 casos distintos; agrupado, son 100, y en total hay 3.967 casos. Los pesos no cambian: la agrupación es para revisar, no para puntuar. Si un caso repetido debe pesar menos sigue siendo una pregunta para la calibración.

### Contra las sanciones de la DNCP (2026-12-27, datos 2011–2026)

Primera corrida con las 2.265 sanciones cargadas. Positivos: las 31.551 licitaciones que ganaron empresas sancionadas en los 3 años antes de la sanción, puntuadas sin C3. Desde esta corrida `calibrar` también las compara contra un control más justo: las 129.992 demás licitaciones con adjudicación fechada (las que no se adjudicaron no pueden tener un ganador sancionado).

| Grupo | Licitaciones | AUC contra el resto | AUC contra las adjudicadas |
|---|---|---|---|
| Todas | 31.551 | 0,535 | 0,455 |
| Inhabilitación | 18.120 | | 0,443 |
| Amonestación | 18.995 | | 0,460 |

**El puntaje no anticipa las sanciones.** Tampoco tenía por qué: casi todas las sanciones de la DNCP son por incumplimiento del contrato o por documentos falsos, no por colusión ni conflicto de interés, que es lo que buscan la mayoría de los detectores. Solo 3 de 2.265 motivos mencionan un acuerdo o concertación, y la mayoría de los motivos repiten la pena ("inhabilitación por tres meses"), no la causa. Una sanción es una etiqueta débil para este puntaje.

Lo que sí dicen, detector por detector (cuántas veces más sale en las sancionadas que en las demás adjudicadas):

- **B8 ×2,7, B7 ×1,9, A1 ×1,5.** Las empresas que después son sancionadas ganan más ítems caros, en licitaciones más protestadas y con más pares de oferentes vinculados. Se mantiene dentro de cada rubro y de cada tramo de monto: en bienes médicos, B8 sale en 10,4 % contra 3,4 %, B7 en 18,6 % contra 10,4 % y A1 en 2,2 % contra 0,2 %; en las de 1.000 millones o más, A1 sale en 2,3 % contra 0,5 %.
- **A2 ×0,6** (la señal más frecuente: 30 % de las adjudicadas). Las sancionadas ganan menos sin competencia, también dentro de cada rubro y tramo de monto. Por eso el AUC contra las adjudicadas baja de 0,5. No es una razón para bajar A2: una licitación con un solo oferente no se relaciona con que el proveedor cumpla el contrato; quizás se sanciona más cuando hay competidores que reclaman.
- **A3, A6, D1, C1 ×0,1**: casi no aparecen entre las sancionadas.
- Los positivos se agrupan por empresa (1.398 empresas): una empresa grande con muchas adjudicaciones pesa más que una chica.

**Los pesos no cambian.** La sanción no mide lo que mide el puntaje y la diferencia en B8 y B7 puede deberse a algo que no se controló (el tamaño de la empresa). Si se quisiera un puntaje de "riesgo de incumplimiento", B8 y B7 serían candidatos a pesar más en él, pero eso es otra pregunta. Para calibrar este puntaje siguen haciendo falta casos de colusión o conflicto de interés con fuente pública en `data/calibracion/casos.csv`, y la causa de cada sanción (el inciso de la ley que aplica la resolución), que la API no trae.

### Prueba retrospectiva: IMEDIC y Eurotec (2026-12-28)

Un caso real, para ver si el puntaje habría avisado antes que los organismos de control. Es la compra COVID 382317 del MSPBS: por excepción, publicada el 2020-04-06, G. 85.220 millones, y ganan las dos únicas oferentes. Después vinieron la rescisión y la denuncia penal (2020-05-25), el sumario de la CONACOM (2020-06-11) y la inhabilitación de la DNCP por 28 meses (2020-09-23). La CONACOM las absolvió de colusión en 2021, porque ofertaron ítems distintos: el caso confirma la sanción, no la colusión.

- **Solo con el OCDS:** 1,2 puntos (B7). En el OCDS de 2020 no comparten contacto ni dirección: el sistema no habría avisado.
- **Con la Abogacía** (`ingest:abogacia`): comparten tres socios o beneficiarios personas físicas y tres sociedades socias. A1 alta, 26,2 puntos: puesto 29 de 7.490 adjudicadas de 2020, y el caso 25 de 2.313. A1 alerta en las 45 licitaciones en que ofertaron juntas, la primera en febrero de 2015.
- **Límite:** no se sabe cuándo se publicó cada registro de la Abogacía (Ley 6446/2019). Para 2020 es creíble (los directivos figuran desde abril de 2019); para 2015, solo si los socios ya estaban a la vista en otro registro.

Los pesos no cambian: es un solo caso.

### Prueba retrospectiva: grupo Jure, seguridad (2026-12-28)

Segundo caso. En 2024-03 la DNCP denunció una posible colusión en 14 licitaciones de seguridad (G. 50.467 millones) de TSV del Paraguay, Paraguay Security (DOBRESTEC en el OCDS), Alarmas y Monitoreo y Blue Ocean. En 2024-04 inhabilitó a Paraguay Security por 6 meses, pero por incumplimiento y mala fe, no por colusión. No se conoce resolución de la CONACOM.

- **Hoy:** 1,2 puntos (B7) o sin puntaje. El sistema no habría avisado, ni siquiera con la Abogacía: solo Paraguay Security tiene personas cargadas.
- **A4 no salta, aunque el patrón está:** TSV ganó las 10 licitaciones en que ofertó con Blue Ocean, y Blue Ocean no ganó ninguna. A4 evalúa a la empresa en todas sus ofertas, y Blue Ocean gana el 34 % en otro rubro.
- **Regla por par** (X ofertó N veces o más junto a Y, nunca ganó, Y ganó todas): con N = 10 salen 19 pares en 2011–2026, y Blue Ocean → TSV es uno.
- **Implementada en A4 el mismo día** (ver DETECTORES.md): 9 alertas nuevas, nivel medio. La de Blue Ocean → TSV sale el 2023-05-04, la fecha de adjudicación de la décima co-oferta: unos 10 meses antes de la denuncia. Sus 10 licitaciones pasan de 1,2 a entre 6,4 y 7,6 puntos, del puesto 2.300–2.900 al 779–1.475 de su año (9 % a 16 % superior). Entran en el radar, pero no arriba: es una sola alerta media repartida en 10 licitaciones. El par Paraguay Security–Alarmas y Monitoreo sigue sin alerta, porque Alarmas le ganó una vez.

Los pesos no cambian. Detalle en `data/casos/grupo-jure/prueba-retrospectiva.md`.

### D6, contacto de la convocante (2026-12-28)

Entra D6 con 20 puntos, provisional y repartido (`diluye`): sale de un solo caso, Iruña. Afecta 293 licitaciones; la mediana de su puntaje es 12 y el máximo 45. Solo una de las 100 primeras tiene D6: no cambia el ranking alto. Las licitaciones de Wochner en Iruña pasan de 0 a entre 9,5 y 15,8 puntos.

### B10, referencia dirigida (2026-12-28)

Entra B10 con 15 puntos, provisional y sin repartir (cada alerta es una sola licitación). Con los 11 dictámenes cargados hay 7 alertas: las licitaciones pasan de unos 5 puntos (solo A2) a 20,5 (B10 + A2) y a 35,1 con D1 (461292 y 473346, puesto 137 de 67.338). El control, la 468362, sigue en 5,5.

### A7 y C5, prueba retrospectiva de casos emblemáticos (2026-12-28)

Entran A7 (oferente único en llamado grande) y C5 (excepción a proveedor sin historial), con 10 puntos cada uno, provisionales y sin repartir. La prueba de los casos emblemáticos mostró que Metrobús y las compras COVID de la DINAC no alertaban.

| Caso | Antes | Después |
|---|---|---|
| Metrobús, 291192 (2015) | 2,4 (B5), puesto ~3.670 de 12.033 | 12,4 (A7 + B5), puesto 385 |
| DINAC / Proyectos Global, 382262 (2020) | 1,2 (B7), puesto 2.718 de 9.117 | 11,2 (C5 + B7), puesto 285 |
| Petropar / Solumedic, 382100 (2020) | 1,2 | 7,2 (C5 media + B7), puesto 977, con la variante "nuevo para la institución en emergencia" |

Contra las sancionadas, A7 sale ×0,4 y C5 ×0,2. El AUC general no cambia (0,54). Se probó también tratar en B8 la "Unidad Medida Global" con cantidad > 1 como "Unidad". Daba +9 y −18 alertas de calidad dudosa, como un dron "global" de G. 817 millones, y no alcanzaba a la DINAC, porque el código de los tapabocas mezcla cajas y unidades (p75/p25 de 15). Se descartó.

### B11, ampliación antes de ejecutar (2026-12-28)

Entra B11 con 15 puntos, provisional y sin repartir. Hay 6 alertas. El Metrobús (291192) pasa de 12,4 a **27,4 puntos** (B11 + A7 + B5): queda en el puesto **37 de 12.033** en 2015 y en el 450 del total. Antes estaba en el 385.

### B12, precio fijado por los oferentes (2026-12-28)

Entra B12 con 10 puntos, provisional y sin repartir. Hay 41 alertas, 34 altas (40 en la primera corrida; la 41 sale al leer el paquete de antecedentes completo). Los llamados de TSV con Blue Ocean pasan de 6,4–7,6 puntos (solo A4) a **16,4–17,6** (B12 + A4): puestos 146 a 233 entre las licitaciones con puntaje de su año (unas 3.300–3.700). La señal sale en **2020-09** (377664), dos años y medio antes que la regla por par de A4. Las de Iruña quedan entre 10 y 26,8 puntos.

## Reporte por licitación

```bash
npm run reporte -- ocds-03ad3f-388443-1
npm run reporte -- --top 20
```

El reporte (en `data/reportes/`, también en el visor y en `GET /api/licitaciones/:ocid/reporte.md`) trae: los datos de la licitación y su fuente; el puntaje, el puesto y las familias de señales; la tabla de cada alerta con su cuenta y si suma; los motivos y las fuentes de cada señal; los oferentes; el contexto de la institución (B2, B6); las otras señales de los oferentes, y qué verificar en los documentos según cada detector. Empieza con un aviso de que son señales y no acusaciones.

Las cédulas que aparecen en los motivos se ocultan ("cédula ****833"); `--con-cedulas` las deja, solo para uso interno. El RUC de los proveedores es público en la DNCP y queda. Aun así, el reporte nombra personas: no publicarlo sin haber verificado el caso.
