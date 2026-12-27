# Detectores de señales de riesgo

Una alerta **no es una acusación**. Indica que un patrón aparece en los datos, con la evidencia que lo activa y los motivos de su nivel, para que una persona decida si vale la pena investigarlo. Toda alerta debe poder explicarse leyendo sus `motivos` y su `evidencia`.

Código: `src/detectores/`. Cada detector tiene una consulta Cypher que extrae los datos y una función pura (`alertaA1`, `alertasB2`, `gruposFraccionamiento`…) que asigna el nivel y escribe los motivos. Las funciones puras son las que se prueban en `test/detectores.test.ts`, `test/detectores-bc.test.ts`, `test/fase6.test.ts` y `test/fase7.test.ts`. Los umbrales son parámetros (`PARAMETROS_A1`, etc.) y cualquier cambio debe quedar anotado aquí.

## Reglas comunes

- **Agrupaciones fuera:** los consorcios y coaseguros (`tipo_persona = 'consorcio'`) no se cuentan como empresas vinculadas. Comparten contactos con sus miembros de forma legítima.
- **Grado de un elemento compartido:** es la cantidad de empresas (sin contar agrupaciones) que usan ese teléfono, email, dirección o persona en todo el grafo. Si lo usan muchas, es una oficina compartida, un gestor o un dato de relleno, y la coincidencia vale poco.
- **Emails de relleno** (`a@b.com`, `g@g.com`, `notiene@…`) se descartan en el ETL: no crean `:Contacto`.
- **Nivel:** `alta`, `media` o `baja`. No es una probabilidad: resume reglas que están escritas en los motivos.

## A1 · Falsa competencia

**Sujeto:** la licitación. Hay una alerta por licitación.

**Patrón:** dos oferentes distintos de la misma licitación comparten teléfono, email, dirección o titular (`COMPARTE_CONTACTO`, `UBICADA_EN`, `ES_TITULAR_DE`).

| Nivel | Regla |
|---|---|
| alta | Algún par comparte un elemento **específico** y ofertó junto en **3 licitaciones o más** (`minimoCoOfertasAlta`) |
| media | Algún par comparte un elemento específico |
| baja | Solo comparten elementos genéricos |

Un elemento es específico si su grado es ≤ 5 para teléfonos y emails (`maxGradoEspecifico`) o ≤ 3 para direcciones (`maxGradoDireccion`). Las direcciones tienen un umbral más bajo porque en un mismo edificio puede haber muchas empresas.

Que una de las dos haya ganado aparece en los motivos, pero **no sube el nivel**: en casi toda licitación alguien gana. Lo que pesa es que el patrón se repita.

**Limitaciones:** el OCDS no trae representantes ni socios con cédula, así que hoy el vínculo por persona solo existe para personas físicas (RUC = cédula). Dos parientes con el mismo domicilio que ofertan por separado activan la alerta: en ese caso la evidencia lo muestra y la decisión es del analista.

## A2 · Oferente único recurrente

**Sujeto:** la empresa en una institución. Hay una alerta por par empresa-institución.

**Patrón:** la empresa ganó **3 licitaciones o más** (`minimo`) de la misma institución en las que fue la única oferente.

- La cantidad de oferentes es la **mayor** entre la que informa la DNCP (`numero_oferentes`) y la cantidad de `OFERTO_EN` del grafo. Así no se marca como "único" un proceso que sí tuvo competencia.
- Se excluyen las modalidades en las que un solo proveedor es lo esperado: locación de inmuebles, contratación por excepción y CVE con difusión previa. Su uso excesivo es materia del detector B2.

| Nivel | Regla |
|---|---|
| alta | 6 licitaciones o más (el doble del mínimo) |
| media | Entre 3 y 5 |
| baja un nivel | Si el 80 % o más de las licitaciones adjudicadas de la institución (con al menos 10) tuvieron un solo oferente. Entonces el patrón es de la institución y no de la empresa |

La evidencia trae la lista de licitaciones con sus montos, los años, cuántas veces ofertó la empresa en esa institución y la tasa de oferente único de la institución, como punto de comparación.

## A5 · Nodos puente

**Sujeto:** el teléfono, email, dirección o persona. Hay una alerta por nodo.

**Patrón:** el nodo está vinculado a **4 empresas o más** (`minimoEmpresas`, el "> 3" de la especificación).

| Nivel | Regla |
|---|---|
| alta | Al menos dos de esas empresas ofertaron juntas en **2 licitaciones o más** (`minimoCoOfertasAlta`): aparentan competir entre sí |
| media | Ofertaron juntas en una licitación |
| baja | Nunca ofertaron juntas: puede ser un gestor, un contador o una oficina compartida |

La evidencia lista las empresas, cuántas licitaciones ganó cada una y hasta 10 licitaciones en las que coincidieron.

## Topes de las modalidades (B3, C1)

Los topes se expresan en jornales mínimos (`src/detectores/umbrales.ts`): Contratación directa 2.000, Menor cuantía nacional 5.000 y Concurso de ofertas 10.000. El jornal es el salario mínimo mensual dividido por 26, vigente desde julio de cada año (88.051 Gs desde 2021-07, 98.089 desde 2022-07, 103.091 desde 2023-07, 107.627 desde 2024-07 y 111.502 desde 2025-07).

Se verificaron contra los datos: el estimado más alto de Contratación directa en 2023–2024 es 206.175.022 Gs, justo bajo el tope de 206.182.000, y solo 34 de 18.279 llamados de estas modalidades superan el tope calculado (casi todos son errores de carga evidentes). Hay que revisar la tabla cada julio.

## B1 · Plazo de ofertas corto

**Sujeto:** la licitación.

**Patrón:** entre la publicación y el cierre de ofertas pasaron **la mitad o menos** (`fraccionMediana`) de los días que es mediana en su modalidad. Solo licitaciones desde 2024 (`desde`) y modalidades con 30 o más licitaciones. Se excluyen la contratación por excepción y la locación de inmuebles.

El plazo se calcula con las fechas. No se usa `tenderPeriod.durationInDays` de la DNCP: en unas 900 licitaciones públicas dice 1 día cuando entre la publicación y el cierre pasaron semanas. Los plazos de 0 días o negativos (21 casos) son errores de carga y se ignoran.

| Nivel | Regla |
|---|---|
| alta | Un solo oferente, y fue adjudicado |
| media | Uno o dos oferentes |
| baja | 3 oferentes o más (`oferentesCompetencia`): el plazo no impidió competir |

## B2 · Abuso de excepciones

**Sujeto:** la institución.

**Patrón:** la institución contrató por vía de la excepción (`Contratación por excepción`, `Cve con difusión previa`) el **15 % o más** de su monto estimado o de sus licitaciones (`proporcionMedia`), con al menos 3 excepciones, y esa proporción es **3 veces o más** la mediana de las otras instituciones de su mismo nivel (municipalidades, Poder Ejecutivo…). Se usa la mayor de las dos proporciones: se puede abusar con muchas excepciones chicas o con pocas muy grandes.

| Nivel | Regla |
|---|---|
| alta | 40 % o más (`proporcionAlta`) |
| media | Entre 15 % y 40 % |

## B3 · Fraccionamiento

**Sujeto:** la institución. Hay una alerta por grupo de llamados.

**Patrón:** 3 o más llamados adjudicados de una modalidad con tope (Contratación directa, Menor cuantía, Concurso de ofertas), de la misma institución y categoría, con **títulos parecidos** (Jaccard ≥ 0,6 sobre las palabras que describen el objeto, sin números ni palabras como "adquisición" o "lote") y dentro de **60 días** (`ventanaDias`), cuya **suma supera el tope** de la modalidad en la fecha del primer llamado.

- Dos ocid del mismo `id_llamado` (un segundo llamado tras uno desierto) cuentan una vez.
- Un grupo nunca abarca más de 60 días: si los llamados se encadenan por meses, se corta en ventanas.

| Nivel | Regla |
|---|---|
| alta | 3 llamados o más están **justo bajo el tope** (80 % o más de él, `fraccionCercaTope`) |
| media | La suma supera el tope |

Los motivos dicen si todos los llamados los ganó la misma empresa; hoy eso no sube el nivel.

## B4 · Adjudicado sobre lo estimado

**Sujeto:** la licitación.

**Patrón:** la suma de las adjudicaciones no canceladas (en guaraníes) es **20 % o más** mayor que el monto estimado (`cocienteMedia`), con una diferencia de al menos 10 millones.

| Nivel | Regla |
|---|---|
| alta | 50 % o más sobre lo estimado |
| media | Entre 20 % y 50 % |
| baja | 10 veces o más: lo más probable es un error de carga (estimados de 13.200 Gs, unidades cambiadas) |

**Pendiente:** el sobreprecio por ítem (precio unitario contra la mediana del mismo ítem del catálogo `catalogoNivel5DNCP`) necesita cargar los ítems de las adjudicaciones.

## B5 · Ampliaciones sobre el tope

**Sujeto:** la licitación.

**Patrón:** algún contrato se amplió en **más del 20 %** de su propio monto (`max_ampliacion_contrato`, con un margen: 20,5 %). El 20 % es el tope habitual: 1.777 de las 3.870 licitaciones con ampliaciones llegan justo a él.

| Nivel | Regla |
|---|---|
| alta | Más del 50 % |
| media | Entre 20 % y 50 % |
| baja un nivel | Locación de inmuebles (las renovaciones anuales se cargan como ampliaciones) y modalidades con financiamiento del BID o del Banco Mundial o de selección de consultores, que siguen las normas del financiador |

Las ampliaciones de plazo sin monto no se evalúan.

## B6 · Pico de fin de año

**Sujeto:** la institución en un año.

**Patrón:** el **80 % o más** de las licitaciones que la institución adjudicó en el año se adjudicaron entre **octubre y diciembre** (`meses`), con al menos 10 en el año. Cada licitación cuenta en el mes de su primera adjudicación no cancelada.

En Paraguay el apuro es en octubre y noviembre, no en diciembre: en 2024 hubo 1.775 y 1.691 licitaciones adjudicadas esos meses y 135 en diciembre. Todo el Estado se concentra en el último trimestre (mediana por institución: 40 %), por eso el umbral es alto. Solo se evalúan años completos desde 2024: el año en curso queda fuera.

| Nivel | Regla |
|---|---|
| alta | 90 % o más |
| media | Entre 80 % y 90 % |

## B7 · Proceso impugnado

**Sujeto:** la licitación.

**Patrón:** la licitación tiene protestas ante la DNCP. Protestar es un derecho de los oferentes: una protesta sola no indica nada. Pesa cuando **varios oferentes distintos** protestan el mismo proceso.

Los nombres de los protestantes se cargan a mano en cada protesta ("Consorcio Ypoa en formación" aparece escrito de tres formas): dos nombres son el mismo protestante si las palabras de uno están todas en el otro.

| Nivel | Regla |
|---|---|
| alta | 3 protestantes distintos o más |
| media | 2 |
| baja | 1, o sin nombre |

El resultado de cada protesta está en las resoluciones de la DNCP, no en campos del OCDS: el nivel no lo usa.

## C1 · Proveedor nuevo con adjudicaciones grandes

**Sujeto:** la empresa (personas jurídicas y sin tipo; no consorcios, que se forman para cada licitación).

**Patrón:** la empresa no tiene ninguna oferta en los datos hasta al menos 12 meses después del inicio de la cobertura (desde 2025-01-01), y en los **180 días** siguientes a su primera oferta gana **10.000 jornales mínimos o más** (unos 1.076 millones de Gs).

El OCDS no trae la fecha de constitución, y el listado de RUC de la DNIT (ex SET) tampoco (ver [FUENTES.md](FUENTES.md)), así que "nueva" quiere decir "sin ofertas al Estado en los datos". Puede ser una empresa antigua que recién empieza a venderle al Estado. El nivel alto queda para cuando haya una fuente con la fecha de constitución (Registro Público de Comercio o la propia DNIT).

| Nivel | Regla |
|---|---|
| alta | Con `fecha_constitucion` (todavía sin fuente): constituida 365 días o menos antes de su primera adjudicación |
| media | Sin fecha de constitución |
| baja | Con fecha de constitución, y antigua |

## C2 · Concentración del gasto

**Sujeto:** la empresa en una institución.

**Patrón:** la empresa recibió el **40 % o más** del monto adjudicado por la institución (en guaraníes, adjudicaciones no canceladas), con al menos 3 licitaciones ganadas y 10 adjudicadas en la institución. El monto de la empresa solo se conoce en adjudicaciones con un único proveedor, así que la proporción puede quedar por debajo de la real.

| Nivel | Regla |
|---|---|
| alta | 60 % o más |
| media | Entre 40 % y 60 % |

Una institución chica o con una sola obra grande puede concentrar de forma legítima: los motivos muestran cuántas licitaciones y proveedores tuvo.

## C3 · Proveedor sancionado

**Sujeto:** la empresa. **Fuente:** sanciones de la DNCP cargadas con `npm run ingest:sanciones` ([FUENTES.md](FUENTES.md)). Sin sanciones cargadas no produce alertas, y hoy no hay ninguna: el buscador de la DNCP no responde desde la máquina de desarrollo.

**Patrón:** una adjudicación (o una oferta) con fecha dentro del período de una sanción. Una inhabilitación sin fecha de fin está vigente desde su inicio.

| Nivel | Regla |
|---|---|
| alta | Adjudicada mientras estaba inhabilitada |
| media | Ofertó, sin ganar, en una licitación publicada durante una inhabilitación |
| baja | Adjudicada durante una amonestación u otra sanción que no inhabilita (es un antecedente, no un impedimento) |

Ofertar estando amonestada no genera alerta. Una adjudicación durante una inhabilitación puede tener explicación (una medida judicial que suspendió la sanción): el motivo lo pide verificar.

## D1 · Funcionario proveedor

**Sujeto:** la empresa de una persona física (su RUC es su cédula más el DV). **Fuentes:** DNCP (adjudicaciones), SFP (nómina), DNIT (nombre oficial). Detalle del cruce en [FUENTES.md](FUENTES.md).

**Patrón:** la persona figura en la nómina de la SFP y recibe adjudicaciones. El cruce es **por cédula**; el nombre solo confirma.

| Nivel | Regla |
|---|---|
| alta | Figuraba en la nómina de la entidad convocante el mes de la adjudicación |
| media | Figuró en la nómina de la convocante a 12 meses o menos de la adjudicación, pero no ese mes (entró después, salió antes, o la SFP no publicó esa nómina) |
| baja | Ese mes figuraba en la nómina de otra entidad pública |

La alerta toma el nivel más alto de sus adjudicaciones y baja **un nivel** si:
- el nombre de la SFP no coincide con el de la DNCP ni con el de la SET (puede ser un error de carga de la cédula), o
- todas sus adjudicaciones de ese nivel son llamados de **consultores individuales**: la licitación es la contratación de la persona, que después cobra como personal contratado, y la nómina y la adjudicación pueden ser el mismo contrato.

Si la persona figura como contratada y lo adjudicado es una consultoría o asesoría, el nivel no baja, pero el motivo advierte que puede ser el mismo servicio en las dos fuentes, o un doble pago.

**Límites:**
- Solo personas físicas: los socios y representantes de las sociedades no están en los datos abiertos. Un funcionario que contrata a través de una S.A. o una S.R.L. no aparece.
- Solo entidades con nómina en la SFP y unidas a su institución de la DNCP: quedan fuera las que no informan a la SFP.
- La nómina de cada entidad tiene meses faltantes. La evidencia dice cuándo falta la del mes de la adjudicación.
- La ley de contrataciones prevé inhabilidades para funcionarios de la convocante, pero si un caso concreto está alcanzado depende del cargo y de las fechas: eso lo decide quien investiga.

## D2, D4 y D5 · Declaraciones juradas de intereses

Los tres parten de las declaraciones juradas de intereses (DJCI, Ley 7089/2023) de la Contraloría, cargadas con `npm run ingest:djci` ([FUENTES.md](FUENTES.md)). En ellas, cada funcionario declara sus cargos públicos con fechas y sus vínculos con empresas: propios (socio, director, empleado…) o de familiares. Las empresas se unen **por razón social exacta y única**, porque el portal oculta los RUC; una persona que además es proveedor persona física se une por cédula (vínculo "titular"). La lógica común está en `src/detectores/declaraciones.ts`.

**Sujeto:** la persona declarante (D2 y D5) o la empresa (D4). **Fuentes:** Contraloría (DJCI) y DNCP.

Para cada empresa vinculada se clasifican sus adjudicaciones:

| Caso | Qué significa |
|---|---|
| comité | La persona declaró integrar el comité de evaluación o administrar el contrato de una licitación (el ID del llamado viene en la observación del cargo) en la que la empresa ofertó |
| misma institución, en el cargo | La empresa ganó en una institución donde la persona declaró un cargo, dentro de sus fechas |
| misma institución, fuera de fechas | En esa institución, a 12 meses o menos del cargo, o con el cargo sin fechas |
| otra institución, en el cargo | En otra institución, mientras la persona tenía un cargo (en D2, solo el cargo de PEP) |

El vínculo puede ser **propio** o de un **familiar**, y de **control** (dueño, socio, directivo) o de **empleo** (empleado, docente, servicios).

En todos los casos el nivel baja **uno** si la razón social tiene una sola palabra distintiva ("LUMINOTECNIA" puede ser otra empresa) o si la adjudicación es de fuera de las fechas declaradas del vínculo. Los motivos siempre avisan que el cruce es por nombre y enlazan el PDF oficial de la declaración.

### D5 · Declaración de intereses

Funcionarios que **no** son PEP (los PEP van en D2, para que la misma evidencia no cuente dos veces).

| Caso | propio control | familiar control | propio empleo | familiar empleo |
|---|---|---|---|---|
| comité | alta | alta | media | media |
| misma institución, en el cargo | alta | media | media | baja |
| misma institución, fuera de fechas | media | baja | baja | — |
| otra institución, en el cargo | baja | — | — | — |

Un cargo de contrataciones en la institución (comité de evaluación, UOC, administrador de contratos, compras) sube un nivel. Un proveedor persona física que es funcionario solo entra si integró el comité de su propia licitación: lo demás ya lo cubre D1 con la nómina de la SFP.

### D2 · PEP vinculado

Personas expuestas políticamente por el cargo que **ellas mismas** declararon: autoridades electas (senadores, diputados, gobernadores, intendentes, concejales), ministros y viceministros, presidentes y miembros de directorios o consejos de entes públicos, magistrados y máximas autoridades de los órganos de control (`tipoPep` en `src/etl/fuentes/contraloria.ts`). Es una aproximación conservadora a la lista de la SEPRELAD: no incluye a directores generales ni a jefes de área, ni a los asesores o secretarios de una autoridad.

| Caso | propio control | familiar control | propio empleo | familiar empleo |
|---|---|---|---|---|
| comité | alta | alta | media | media |
| misma institución, en el cargo | alta | alta | media | baja |
| misma institución, fuera de fechas | media | media | baja | baja |
| otra institución, en el cargo de PEP | media | baja | — | — |

"Propio control" incluye al PEP que es él mismo proveedor persona física (cruce por cédula).

### D4 · Cambio de poder

Una empresa vinculada a una autoridad (PEP, con un vínculo de control propio o de un familiar) empieza a ganar, o gana mucho más, en la institución de esa autoridad después de que asume. Compara los 12 meses anteriores y los 12 siguientes (o hasta el fin del cargo) a la fecha de inicio declarada.

- Necesita al menos 2 adjudicaciones y 50 millones de Gs después de asumir, y que el ritmo mensual se multiplique por 3 o más (o que antes no ganara nada).
- **alta:** antes no ganaba y después ganó 3 veces o más, con vínculo propio. **media:** antes no ganaba (vínculo de un familiar o menos adjudicaciones), o el ritmo se triplicó con vínculo propio. **baja:** el ritmo se triplicó con vínculo de un familiar.
- Solo se evalúan los cargos cuyos 12 meses anteriores están enteros dentro del período con datos (percentiles 0,5 % y 99,5 % de las fechas de adjudicación). Con el OCDS de 2024 a 2026 quedan fuera las autoridades que asumieron antes de 2025, como las municipales de 2021 y las nacionales de 2023: cargar el histórico 2011–2023 amplía el detector.

### Límites de D2, D4 y D5

- Solo están quienes presentaron la DJCI, obligatoria desde 2023. Los PEP que no la presentaron, o que no declararon un vínculo, no aparecen.
- El cruce por razón social pierde a las empresas que la persona declaró con otro nombre (nombre de fantasía, sigla) y puede unir a otra con el mismo nombre. Solo se usan nombres que tiene una sola empresa del grafo y que no son genéricos ("GESTION EMPRESARIAL", "SERVICIOS GENERALES").
- Los familiares no traen nombre ni cédula en el portal: no se puede saber cuál de los hermanos es.
- Declarar un vínculo es cumplir la ley, no una falta. La señal es que la empresa gane donde la persona tiene poder de decisión. Un integrante del comité vinculado a un oferente debería haberse excusado: eso es lo primero que hay que verificar.

### D3 · Donante adjudicado (pendiente)

Necesita los aportes a campañas del TSJE, que no responde a accesos automáticos desde la máquina de desarrollo ([FUENTES.md](FUENTES.md)).

## Primera corrida (2026-12-26, datos 2024–2026)

Grafo: 28.728 licitaciones, 7.461 empresas, 72.385 ofertas. Los tres detectores corren en menos de 2 s.

| Detector | Alertas | Alta | Media | Baja | Notas |
|---|---|---|---|---|---|
| A1 | 106 | 70 | 34 | 2 | 60 pares distintos de empresas; un mismo par vinculado se repite en muchas licitaciones (uno, en 19) |
| A2 | 825 | 138 | 627 | 60 | 352 son personas físicas y 464 personas jurídicas, sobre todo en municipalidades |
| A5 | 6 | 3 | 0 | 3 | Con 3 años, pocos contactos llegan a 4 empresas sin contar agrupaciones |

Ajustes hechos al ver los resultados:
- **A1:** al principio, ganar la licitación subía el nivel a alta y casi todo salía alto (28 de 30). Ahora solo sube si el par se repite en 3 licitaciones o más.
- **ETL:** se descartan los emails de relleno y las direcciones sin número y de menos de 3 palabras ("coronel oviedo", "santa rita"), que son solo una ciudad o un barrio. En el grafo se borraron 2 contactos y 157 direcciones de este tipo que ya estaban cargadas.

## Segunda corrida (2026-12-27, Fase 5, datos 2024–2026)

Los doce detectores corren en unos 5 s en total.

| Detector | Alertas | Alta | Media | Baja | Notas |
|---|---|---|---|---|---|
| B1 | 42 | 13 | 17 | 12 | Sobre todo contrataciones directas de 2 a 4 días |
| B2 | 6 | 2 | 4 | 0 | INDERT (62 % del monto por excepción) y Ministerio de Defensa (48 %) |
| B3 | 30 | 4 | 26 | 0 | Casi todo obras municipales: empedrados por tramos, bacheos por barrio |
| B4 | 343 | 131 | 141 | 71 | Las bajas son estimados mal cargados |
| B5 | 451 | 20 | 386 | 45 | |
| B6 | 14 | 4 | 10 | 0 | |
| B7 | 2.848 | 282 | 358 | 2.208 | La mayoría, una sola protesta |
| C1 | 32 | 0 | 32 | 0 | Sin fecha de constitución no hay nivel alto |
| C2 | 55 | 13 | 42 | 0 | Casi todo municipios chicos con un proveedor persona física |

Ajustes hechos al ver los resultados:
- **B1:** el plazo se calcula con las fechas porque `durationInDays` no es confiable; se limitó a 2024 en adelante (antes salían llamados de 2010).
- **B2:** con 25 % del monto solo salían 2 instituciones; se bajó a 15 % y se agregó la proporción en cantidad. La institución ya no cuenta en la mediana de sus pares.
- **B3:** los pares encadenaban 12 llamados a lo largo de 7 meses; ahora cada grupo cabe en 60 días.
- **B5:** las consultorías financiadas por el BID o el Banco Mundial bajan un nivel.
- **B6:** se pensó para diciembre, pero en diciembre casi no se adjudica: ahora mide octubre a diciembre.
- **B7:** las variantes del nombre de un mismo protestante contaban como protestantes distintos.

## Tercera corrida (2026-12-27, Fase 6, datos 2024–2026)

Fuentes nuevas: listado de RUC de la DNIT del 2026-12-01 y 35 nóminas mensuales de la SFP (2024-01 a 2026-11, 29,3 millones de filas). Los detectores anteriores dan los mismos números que en la segunda corrida.

| Detector | Alertas | Alta | Media | Baja | Notas |
|---|---|---|---|---|---|
| C3 | 0 | 0 | 0 | 0 | No hay sanciones cargadas (ver [FUENTES.md](FUENTES.md)) |
| D1 | 142 | 13 | 22 | 107 | 405 proveedores persona física figuran en alguna nómina |

Las 13 de nivel alto: asesores de UOC o jurídicos contratados que ganan consultorías de la misma municipalidad o gobernación, un concejal municipal que gana obras de su municipalidad, docentes que le venden a su universidad o instituto (reactivos, catering, una remodelación) un profesor del MEC que ganó una compra de libros del MEC y un funcionario del Ministerio de Economía que ganó un servicio de analistas de sistemas del mismo ministerio. Las de nivel bajo son, sobre todo, docentes del MEC (102 adjudicaciones) y de la UNA (45) que le venden a otras entidades.

Ajustes hechos al ver los resultados:
- **SFP:** los cargos vacantes vienen con documento `VAC2424005` y nombre "VACANTE". Al quitar las letras quedaba una cédula real: 26 alertas, todas con "el nombre no coincide", eran vacantes. Ahora solo se aceptan documentos numéricos y se descartan las vacantes. Con el arreglo, ninguna alerta tiene nombre distinto.
- **D1:** el llamado MOPC 78/2024 de consultores individuales del Banco Mundial adjudicó a cuatro personas que ya cobraban como consultores contratados del MOPC: la adjudicación y la nómina son el mismo contrato. Esos llamados bajan un nivel.
- **Cruce de entidades:** el nivel 30 de la SFP (municipalidades) se cruzaba por departamento; ver [FUENTES.md](FUENTES.md).

## Pendiente

- Tabla de códigos de localidad: la ciudad `"1000"` en lugar de "Asunción" separa direcciones iguales (falso negativo en A1 y A5).
- Calibrar los umbrales contra casos públicos conocidos (sanciones de la DNCP, causas judiciales), como prevé la Fase 9.
- B4 por ítem (precios unitarios).
- C3: cargar las sanciones reales de la DNCP y comprobar su formato ([FUENTES.md](FUENTES.md)).
- D1 para sociedades: necesita socios o representantes con cédula (registro de proveedores de la DNCP o Registro Público de Comercio). La Fase 7 cubre en parte a los funcionarios que declararon su vínculo con una sociedad (D5).
- D3: aportes de campaña del TSJE.
- D2: completar la lista de PEP con las autoridades electas del TSJE, para incluir a quienes no presentaron la DJCI.
- B7 cuenta todas las protestas; varias señales B juntas sobre una misma licitación se combinarán en el puntaje de la Fase 9.
