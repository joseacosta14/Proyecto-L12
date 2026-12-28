# Detectores de señales de riesgo

Una alerta **no es una acusación**. Indica que un patrón aparece en los datos, con la evidencia que lo activa y los motivos de su nivel, para que una persona decida si vale la pena investigarlo. Toda alerta debe poder explicarse leyendo sus `motivos` y su `evidencia`.

Código: `src/detectores/`. Cada detector tiene una consulta Cypher que extrae los datos y una función pura (`alertaA1`, `alertasB2`, `gruposFraccionamiento`…) que asigna el nivel y escribe los motivos. Las funciones puras son las que se prueban en `test/detectores.test.ts`, `test/detectores-bc.test.ts`, `test/fase6.test.ts`, `test/fase7.test.ts`, `test/fase8.test.ts` y `test/fase11.test.ts`. Cada alerta lista en `licitaciones` todas las licitaciones a las que se refiere (la evidencia puede traer solo una muestra) y, si el nivel cambia entre ellas, `nivel_licitacion`; eso es lo que usa el puntaje ([PUNTAJE.md](PUNTAJE.md)). Los umbrales son parámetros (`PARAMETROS_A1`, etc.) y cualquier cambio debe quedar anotado aquí.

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

**Personas:** del OCDS sale el titular de las unipersonales (RUC = cédula). Desde el 2026-12-28 también cuentan los socios, directivos (sin los síndicos) y beneficiarios finales de las sociedades, de la Abogacía del Tesoro (`npm run ingest:abogacia`). Un socio que es otra sociedad cuenta como persona jurídica. La cobertura es parcial: unas 1.200 empresas del grafo tienen datos, y que una empresa no aparezca no prueba nada. Con eso, A1 pasó de 757 a 1.255 alertas.

**Nombre de contacto:** desde el 2026-12-28 cada empresa del par trae su `contacto_nombre` (`contactPoint.name` del OCDS) en la evidencia. Si las dos dan el mismo nombre, el motivo lo dice como pista. No cuenta cuando ese nombre es la razón social de una de las dos, y **no sube el nivel**: es un nombre sin documento, no un vínculo confirmado.

**Limitaciones:** Dos parientes con el mismo domicilio que ofertan por separado activan la alerta: en ese caso la evidencia lo muestra y la decisión es del analista.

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

## A7 · Oferente único en un llamado grande

**Sujeto:** la licitación. **Agregado el 2026-12-28**, después de la prueba retrospectiva de Metrobús.

**Patrón:** una licitación adjudicada, en una modalidad competitiva, con **un solo oferente** y un monto (el mayor entre el estimado y el adjudicado, en guaraníes) de **100.000 jornales mínimos o más** (`jornalesMedia`), con el jornal del día de la publicación. Son unos 8.000 a 11.000 millones de Gs, según el año. El número de oferentes se cuenta igual que en A2.

A2 necesita que la misma empresa repita el patrón tres veces en la institución, así que no ve un único llamado enorme. Metrobús (291192, MOPC, 2015) fue una licitación internacional de G. 322.629 millones con una sola oferta, la de Mota-Engil.

- Se excluyen toda modalidad "por excepción", la locación de inmuebles, la CVE con difusión previa y los **acuerdos** entre entidades del Estado. En los acuerdos no se espera competencia: Petropar figura comprando caña a Petropar.

| Nivel | Regla |
|---|---|
| alta | 1.000.000 de jornales o más (`jornalesAlta`) |
| media | Entre 100.000 y 1.000.000 |

**Primera corrida (datos 2010–2026):** 807 alertas (65 altas). La mayoría son obras viales y edilicias por consorcios, y medicamentos con patente (adalimumab, nivolumab), donde un solo oferente es normal. **Contra las sancionadas** sale ×0,4, como A2 (×0,6): las sanciones de la DNCP son sobre todo por incumplimiento, no por falta de competencia.

**Límites:** en obras o sistemas muy grandes puede haber pocas empresas capaces en el país. No se sabe cuántas compraron el pliego sin ofertar. Los llamados en dólares no entran.

## A5 · Nodos puente

**Sujeto:** el teléfono, email, dirección o persona. Hay una alerta por nodo.

**Patrón:** el nodo está vinculado a **4 empresas o más** (`minimoEmpresas`, el "> 3" de la especificación).

| Nivel | Regla |
|---|---|
| alta | Al menos dos de esas empresas ofertaron juntas en **2 licitaciones o más** (`minimoCoOfertasAlta`): aparentan competir entre sí |
| media | Ofertaron juntas en una licitación |
| baja | Nunca ofertaron juntas: puede ser un gestor, un contador o una oficina compartida |

La evidencia lista las empresas, cuántas licitaciones ganó cada una y hasta 10 licitaciones en las que coincidieron. Desde la Fase 11 trae también la centralidad de cada empresa en el grafo de co-ofertas (ver más abajo); si alguna está en el 1 % de mayor intermediación, los motivos lo dicen, pero el nivel no cambia.

## Topes de las modalidades (B3, C1)

Los topes se expresan en jornales mínimos (`src/detectores/umbrales.ts`): Contratación directa 2.000, Menor cuantía nacional 5.000 y Concurso de ofertas 10.000. El jornal es el salario mínimo mensual dividido por 26, vigente desde julio de cada año (63.778 Gs desde 2011, 70.156 desde 2014-03, 75.558 desde 2016-12, 78.505 desde 2017-07, 81.252 desde 2018-07, 84.340 desde 2019-07, 88.051 desde 2021-07, 98.089 desde 2022-07, 103.091 desde 2023-07, 107.627 desde 2024-07 y 111.502 desde 2025-07).

Se verificaron contra los datos: el estimado más alto de Contratación directa en 2023–2024 es 206.175.022 Gs, justo bajo el tope de 206.182.000, y solo 34 de 18.279 llamados de estas modalidades superan el tope calculado (casi todos son errores de carga evidentes). Hasta 2021 los jornales se dedujeron igual: los estimados de Contratación directa de cada período se apilan en 2.000 jornales exactos (por ejemplo, 168.680.000 Gs de 2019-07 a 2021-06, sin reajuste en 2020). Antes de esto, B3 y C1 no evaluaban nada anterior a julio de 2021. Hay que revisar la tabla cada julio.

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
- **Mismo objeto, mismo ganador** (desde 2026-12-28): también se unen dos llamados cuyos títulos empiezan por las mismas 3 palabras significativas, en singular (`prefijoObjeto`), si los ganó la misma empresa. Es el caso de una obra partida por lugar: "Reparación y mantenimiento de aulas en la escuela N° 6867 San Wenceslao" y "… en el colegio Blanca Spinzi" tienen Jaccard 0,3–0,45 por los nombres propios. Sale de Capiatá: 7 directas en escuelas de noviembre de 2017, 4 de Edwards Rojas y 3 de López Portillo. Cada serie se une por el objeto con su mismo ganador, y las dos series se unen entre sí por tres títulos casi iguales (Posta Ybycuá, Jaccard ≥ 0,6). Antes B3 veía solo esas 3; ahora las 7, en nivel alto (18,1–18,2 puntos, puesto 167–180 de 2017). La serie de abril de 2017 sigue afuera, porque los títulos empiezan distinto ("refacción y restauración de escuelas / de aulas / esc."). Sin exigir el mismo ganador, B3 pasaba de 710 a 1.396 alertas, con muchas obras repartidas entre contratistas distintos; con él, a **1.012** (220 altas). Lo nuevo es sobre todo empedrado por calle, aulas por escuela y mantenimiento por vehículo.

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

El sobreprecio por ítem (precio unitario contra lo que pagaron otras instituciones) es B8.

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

## B8 · Precio unitario sobre la mediana del ítem

**Sujeto:** la licitación. **Datos:** los ítems adjudicados del OCDS (`awards[].items`), cargados como `(:Adjudicacion)-[:INCLUYE_ITEM {unidad, cantidad, precio_unitario, monto}]->(:ItemCatalogo {codigo})` desde la Fase 11 ([DATOS_OCDS.md](DATOS_OCDS.md)).

**Referencia:** para cada código del catálogo de la DNCP (nivel 5, por ejemplo `42131606-001`), unidad de medida y año, la mediana del precio unitario de las adjudicaciones no canceladas en guaraníes de ese año, el anterior y el siguiente (`ventanaAnios`: 1; el año es el de la adjudicación o, si no tiene fecha, el de la publicación). Desde la Fase 12 la base tiene 2011–2026 y comparar todos los años juntos mezclaría precios de quince años de inflación. Solo se usa si hay **10 adjudicaciones o más de 3 instituciones o más** y si el precio del código es homogéneo: el p75 no pasa de **3 veces el p25** (`dispersionMaxima`). Con 2024–2026, la mediana de esa dispersión es 2,1. El límite deja afuera códigos como «Servidor» (4,8: puede costar 20 millones o 2.000 millones) y mantiene «Oxígeno líquido» (1,4) o «UPS de 2 KVA» (1,3).

**Patrón:** un ítem está caro si su precio supera a la vez **2 veces la mediana** y la valla de atípicos (p75 + 3 × rango intercuartil). Cuenta si su exceso, (precio − mediana) × cantidad, es de 5 millones o más. Se alerta si el exceso de la licitación suma **20 millones o más**.

| Nivel | Regla |
|---|---|
| alta | Exceso de 100 millones o más y algún ítem a 4 veces la mediana o más |
| media | El resto de las que alertan |
| baja | Solo hay ítems a 50 veces la mediana o más: lo más probable es un error de carga (unidad o cantidad). Esos ítems nunca suman al exceso |

**Qué queda afuera:**
- **Los servicios** (segmentos UNSPSC 70 en adelante): un mismo código de servicio abarca tareas muy distintas. «Mantenimiento de vehículos» va del cambio de aceite a la caja de cambios, y en una muestra de 3.000 procesos, el 56 % de los ítems de igual código con precios muy distintos dentro de una misma adjudicación eran de obras (segmento 72).
- **Los inmuebles** (segmento 57) y la «Unidad Medida Global», que no son un precio unitario.

**Límites:** un mismo código puede abarcar calidades, marcas o presentaciones distintas. Dentro de la ventana de tres años los precios se comparan sin ajustar por inflación: con unos pocos puntos al año, la diferencia es chica frente al factor 2 que exige la señal. En los contratos abiertos la cantidad es un máximo, así que el exceso es una cota superior.

B4 y B8 casi no coinciden (7 licitaciones, lift 1,1): B4 compara contra el estimado de la propia licitación y B8 contra lo que pagaron otras instituciones. Por eso suman por separado ([PUNTAJE.md](PUNTAJE.md)).

## B9 · Pagado sobre lo contratado

**Sujeto:** la licitación; involucra al proveedor. **Patrón:** lo que se le pagó a un proveedor en una licitación supera lo que suman sus contratos y enmiendas en ella. Puede ser una ampliación que no se cargó en la DNCP, un pago repetido o un pago sin respaldo contractual. Los pagos salen del propio OCDS (`contracts[].implementation.transactions`, registros de SIAF y SICP), ver [FUENTES.md](FUENTES.md).

Se alerta si lo comparado es al menos 1,2 veces lo contratado y el exceso es de G. 50 millones o más. Lo comparado es la menor de dos cifras: lo pagado y lo facturado (cada factura una vez), porque el monto de un pago no siempre es el de su factura. Si los pagos no están en la moneda del contrato, o el cociente supera 50 (contratos en dólares cargados como guaraníes), no se compara. También alerta, en nivel medio, si cobra una empresa que no fue adjudicada en la licitación.

| Nivel | Regla |
|---|---|
| alta | 2 veces o más lo contratado, y G. 500 millones o más de exceso |
| media | El resto |
| baja | Menos de 1,5 veces y menos de G. 500 millones de exceso |

Si varias empresas de la misma licitación cumplen la regla, queda una sola alerta, la de mayor exceso, y las demás se cuentan en los motivos.

**Por qué por proveedor y no por contrato.** Una adjudicación puede tener varios contratos (plurianuales, renovaciones), y un pago puede cargarse al contrato equivocado del mismo proveedor. En el llamado 190358 del IPS, LIBRA cobró G. 4.803 millones en un contrato de G. 375 millones y menos de lo contratado en otro. Comparado por contrato salían unas 500 alertas; por proveedor, 55.

**Lo que se probó y se descartó:**
- **Contrato abierto.** En los contratos abiertos el OCDS guarda el **monto máximo** (llamado 417213: INDUFAR, G. 48.570 millones, igual que el contrato firmado). Un pago mayor no se explica porque el contrato sea abierto.
- **Llamado 417213 (V Y T FARMA).** Con lo pagado daba 1,42 veces el máximo. Pero las 30 facturas suman G. 10.792 millones, menos que los G. 13.986 millones del máximo: los pagos del SIAF de ese contrato son mayores que sus facturas. Por eso se compara la menor de las dos cifras, y este caso no alerta.

**Límites:** el pago puede estar cargado con el código de contratación de otro llamado del mismo proveedor. PETROPAR compra combustible con precio de fórmula internacional, y el monto del contrato es una estimación (G. 35.460 millones de exceso en la gasolina de Trafigura, 374101). Hay que ver los contratos, adendas y órdenes de pago.

## B12 · Precio fijado por los oferentes

**Sujeto:** la licitación; involucra a los oferentes que dieron precio y al ganador. **Patrón:** la convocante arma el precio referencial con presupuestos de potenciales oferentes (lo permite la Res. DNCP 1890/2020). Si los que dieron el precio son después la mayoría de los que compiten, el techo lo fijaron ellos: si coordinan, el referencial ya trae el sobreprecio y el presupuesto del que pierde sirve de cobertura.

Necesita el texto de los documentos de estimación (OCR o capa propia del PDF) y `npm run ingest:estimaciones`, que crea `(:Empresa)-[:COTIZO_REFERENCIA {via, como, archivos}]->(:Licitacion)`. Un documento es de estimación si su encabezado (2.500 caracteres) habla de precio referencial o de estimación de costos, **o si está en el paquete de antecedentes** (carpeta `ant` o `*antecedente*`, o con el `antecedentes.zip` al lado): ahí también cuentan los presupuestos que no dicen "referencial" y los contratos anteriores, cuyo contratista puso el precio. En los dos casos, el título (700 caracteres) no debe ser el de un informe de evaluación, un acta de apertura o un dictamen de adjudicación. En él se buscan **solo los oferentes del llamado**:
- por el número de RUC (sin el DV, con o sin puntos);
- por el nombre sin la forma jurídica, comparado sin espacios ni signos ("BLUEOCEAN" cruza con Blue Ocean Company S.A.), o sin la cola genérica (COMPANY, DEL PARAGUAY…): las siglas de 3 a 5 letras ("TSV") se buscan como palabra entera;
- los nombres de una sola palabra, solo seguidos de la forma jurídica ("VIGILANCIA S.A."), porque pueden ser palabras comunes;
- por un **contrato anterior** que el documento cita como antecedente ("Contrato anterior ID 406.952"): su ganador, si oferta en este llamado, también puso el precio.

| Nivel | Regla |
|---|---|
| alta | Además, un mismo par de esas empresas lo hace en 3 llamados o más |
| media | 2 o más oferentes, y al menos la mitad de los oferentes, aparecen como fuente del precio. No más de 5: con más, el documento es una lista de contratistas o de contratos anteriores (ANDE, 450916: 35 de 41 oferentes) |

**Primera corrida (2026-12-28):** 1.078 documentos con número de llamado, 396 de estimación en 140 llamados. **40 alertas, 34 altas.** Son dos pares:
- **TSV del Paraguay y Blue Ocean Company** (grupo Jure): 6 alertas altas en Presidencia, Interior y Conatel, de 2020-09 (377664) a 2023-02 (423642). TSV gana todas. En 406952 y 423642 la tercera fuente es un contrato anterior de TSV.
- **JAB Constructora (Adalberto Caballero) y AR Construcciones (Antonio Ruiz)** en Iruña: 28 alertas altas, 2022–2026. Se turnan para ganar (ver A3 y D6).
- 6 medias sueltas: Contraloría 442566 (Renfe y Grupo Sertec), Itapúa Poty 457430, CSJ 463627, MSPBS 402133 (Tapiti y Protec Max) y dos de Iruña con otro socio.

**Con el paquete de antecedentes completo (2026-12-28, prueba de Iruña):** 695 documentos de estimación en 142 llamados; **41 alertas, 34 altas**. Entra la 464109 de Pilar (media), y en la 471750 de Iruña aparece también San Benito (Báez) como fuente.

**El nivel alto mira toda la historia.** Que el par se repita en 3 llamados se cuenta con todos los llamados cargados, también los posteriores. En su momento, las primeras alertas de cada par eran de nivel medio: TSV–Blue Ocean es media desde 2020-09 (377664) y alta desde 2022-05 (406952, la tercera); JAB–AR es media desde 2022-05 (415216) y alta desde 2022-10 (421080).

**Límites:** los nombres salen del OCR y se cruzan por texto: el motivo lo dice cuando es por nombre. Que el documento nombre a la empresa no garantiza que respondió (Conatel pidió a cuatro y respondieron tres). Las empresas que cambiaron de nombre no cruzan por nombre (Paraguay Security figura en el OCDS como DOBRESTEC). Solo cubre los llamados con documentos bajados: hoy, los casos y la muestra de 30 convocantes.

## B11 · Ampliación antes de ejecutar

**Sujeto:** la licitación. **Agregado el 2026-12-28**, después de la prueba retrospectiva del Metrobús.

**Datos:** desde el 2026-12-28, cada `(:Adjudicacion)` guarda sus enmiendas con monto en listas paralelas: `enmiendas_fecha`, `enmiendas_monto`, `enmiendas_contrato_monto`, `enmiendas_contrato_firma`, `enmiendas_pagado_antes` y `enmiendas_n_pagos_contrato` (`src/etl/ocds/pagos.ts`). Lo pagado antes de cada enmienda se calcula sobre las transacciones del mismo contrato, por sistema (SIAF, SICP), y queda el sistema mayor. No se descartan los repetidos, así que es una cota alta: nunca hace parecer menos ejecutado un contrato. Para bases cargadas antes: `npm run ingest -- <año>.jsonl.gz --solo adjudicaciones`, año por año y en orden.

**Patrón:** una enmienda de **20 % o más** del monto de su contrato (`ampliacionMinima`), firmada **6 meses o más** después del contrato (`mesesMinimos`), cuando lo pagado era **menos del 10 %** del contrato (`pagadoMaximo`). La enmienda tiene que ser de **12.000 jornales** o más (`jornalesMinimo`; unos G. 1.000 millones), y el contrato tiene que tener **algún pago antes** de la ampliación: la ejecución empezó y va lenta. Se excluye la locación de inmuebles, donde las renovaciones se cargan como ampliaciones.

- Sin la condición de pago previo salían 24 alertas. 18 eran ampliaciones de exactamente 20 %, con 0 % pagado, casi todas en contratos de medicamentos y servicios del IPS y Salud. Esos contratos pueden no haber empezado, o tener los pagos cargados en otro contrato. También salían dos alquileres (+168 % y +200 %).

| Nivel | Regla |
|---|---|
| alta | Ampliación de 100.000 jornales o más (`jornalesAlta`; unos G. 8.000 millones) |
| media | El resto |

**El caso:** Metrobús (291192, MOPC / Mota-Engil). El contrato del 2016-03-31, de G. 300.417 millones, se amplió en G. 103.484 millones (+34 %) el 2017-12-21. Hasta ese día se había pagado el 6,6 %. En total se pagó el 24,6 %, por unos 800 m de 16,4 km.

**Qué tan raro es** (todo el OCDS 2011–2026, medido antes de implementarlo): de 34.148 ampliaciones con monto, 29.515 tienen pagos registrados. Con un piso de G. 1.000 millones cumplen la regla 26, con G. 10.000 millones solo 3, y el Metrobús es la mayor.

**Primera corrida:** **6 alertas** (2 altas). Metrobús (alta, 27,4 puntos, puesto 37 de 12.033 en 2015). INDEX en IPS (alta, +20 % con 4,9 % pagado, medicamentos 2023). La Policlínica del IPS (2011, +37 % con 7,2 %). Reactivos de Survycon en IPS. Materiales de construcción de la Municipalidad de Asunción. Reparaciones de Almapi en IPS (2012, +29 % con 2,3 %).

**Límites:** los pagos del OCDS no son el avance físico. Un anticipo pagado fuera del SIAF, o pagos cargados con atraso (frecuente en llamados con financiamiento externo), hacen parecer menos ejecutado el contrato. La ampliación puede cubrir obras adicionales necesarias desde el principio.

## B10 · Referencia dirigida

**Sujeto:** la licitación; involucra a las empresas de los presupuestos y al ganador. **Patrón:** en el dictamen de estimación de costos de la UOC, el precio referencial de cada ítem debería ser el promedio de las fuentes (presupuestos y precios adjudicados en otros llamados). Si en casi todas las filas es exactamente el precio de una sola fuente, el "promedio" no promedia nada: la referencia es ese presupuesto. Con tres fuentes, las otras dos quedan a la misma distancia por arriba y por abajo.

Necesita los dictámenes pasados por OCR y cargados: `npm run ocr`, `npm run dictamenes` y `npm run ingest:dictamenes`. La carga crea `(:Licitacion)-[:TIENE_DICTAMEN]->(:DictamenCosto)-[:USA_PRESUPUESTO {columna}]->(:Empresa)`. La empresa de cada columna sale del RUC que cita su presupuesto o, si no trae, de las solicitudes dirigidas a esa fuente (sin el RUC de la convocante). Se cruza por el número sin el dígito verificador, porque el OCR y los documentos lo equivocan (Mario Fleitas figura con 3.938.422-4 y en el OCDS es 3938422-5). Sin RUC, por el nombre, si es igual a la razón social o al nombre de fantasía de una sola empresa, o, el más débil, si cada palabra propia del nombre está en la razón social de una sola empresa ("LEMURIA" por Corporación Lemuria S.A.); el motivo lo dice. Cuando todo viene en un solo PDF, las columnas sin presupuesto propio toman el nombre del encabezado de la planilla ("JEROVIAPY LEMURIA FENAR PROMEDIO DE LOS TRES") y los RUC de las páginas que nombran solo a esa fuente. Una columna de precios adjudicados ("CONTRATO 134/2024 ID 450223") es la empresa que ganó ese llamado (cruce "adjudicado"). Cada columna lleva un tipo: "presupuesto" si se cruzó con un archivo de presupuesto de la carpeta, "adjudicado" si no y el dictamen cita otros procesos. Si una sola columna de adjudicados queda sin nombre ni RUC (en San Joaquín el encabezado da «RATIVO PROME»), toma los ID citados en el documento ("Precios adjudicados (ID 455141, 455765, 466596)") y se cruza con quien ganó cada uno. También sirven los RUC que el dictamen o la solicitud dan junto al nombre ("b) Constructora San Francisco de Francisco Medina con RUC N° 1190525-5"), asignados a la fuente que comparte una palabra propia del nombre: hace falta cuando el presupuesto no trae el RUC de quien lo firma o el OCR lo lee mal. El número de llamado sale de la carpeta (`x_461292`); si la licitación no trae `id_llamado` en el OCDS, se busca por el ocid.

Cuentan las filas con el promedio comprobado por su aritmética y, aparte, las filas en que el "promedio" declarado es exactamente el precio de una fuente sin ser el promedio de ellas (estado `no_promedia`: con 3 fuentes o más, o con el total confirmado; precios de la misma magnitud; no cuenta si el referencial es la suma de las otras columnas, que es un renglón de presupuesto con mano de obra y materiales). Se alerta si el referencial es el precio de una sola fuente en el 60 % o más de esas filas, con al menos 5 filas comprobadas (las que no promedian se suman, pero no alcanzan solas). No se alerta si dos columnas empatan: no hay una sola fuente.

El lector lee también las planillas con unitario y total por fuente (descarta las fuentes en 0, los códigos de ítem antes de los precios y acepta el referencial sin su total, como "promedio") y quita la primera columna cuando es el precio de la convocante, que copia el referencial: igual al referencial en el 90 % de las filas, otra columna también lo es y sin ella el promedio sigue cerrando.

**Fuentes derivadas.** Una columna sale de otra si la diferencia o el cociente entre las dos es el mismo en 8 filas o más con precios distintos (y el 30 % de las comparadas), con algún precio no redondo en la mitad de ellas: presupuestos de empresas que compiten no guardan una proporción fija ítem por ítem.

| Nivel | Regla |
|---|---|
| alta | Además, la empresa de esa fuente ganó otras licitaciones de la misma convocante, ofertó o ganó en el llamado, el ganador cobra el referencial por un factor constante en 3 o más ítems (y el 60 % de los cruzados), alguna fuente sale de otra (fuentes derivadas), u otra de las fuentes ganó el llamado |
| media | El resto |
| — | Un nivel menos con menos de 10 filas comprobadas |

**Factor constante.** Los ítems adjudicados del OCDS se cruzan con las filas del dictamen por la cantidad, solo si hay una sola fila con esa cantidad y el ítem no agrupa varios renglones (`n_items` = 1). Si así no alcanza, porque el OCDS trunca las cantidades (64 por 64,30) y muchas filas las comparten, cada ítem vota por los factores de las filas con la misma parte entera y de las filas cuya cantidad no se leyó, con ±0,002 de tolerancia (el oferente redondea el unitario), y se informa la mediana. Solo agrava un factor de 1 o más: un descuento parejo (× 0,8 en la Policía) es el reajuste proporcional de la subasta a la baja. En la 473346, el precio adjudicado es el referencial × 1,050 en los 5 ítems que cruzan. En la 461292 (× 1,095 en los 32 renglones del CCO) solo cruza uno, porque el OCDS agrupa los renglones por código del catálogo: el factor completo hay que verlo en la oferta.

**Primera corrida (2026-12-28, 11 dictámenes de Nueva Toledo y San Joaquín):** 7 alertas, 6 altas y una media. En las 6 altas la fuente es CSE Ingeniería (Ever Ovelar Aquino), contratista de las dos municipalidades (4 licitaciones ganadas en Nueva Toledo, 2 en San Joaquín). La media es la 476159, con el presupuesto de BEM (Edgar Alberto Samudio León, identificado por el nombre de fantasía), que no es contratista de San Joaquín. No alertan la 468362 (control: es un promedio de verdad), ni la 461286, 468385 y 473715 (el referencial coincide en menos del 60 % de las filas). Las licitaciones con B10 pasan de unos 5 puntos a entre 14,5 y 35,1 (puestos 137 a 4.890 de 67.338).

**Segunda corrida (2026-12-28, muestra de 30 convocantes):** se bajaron los "Antecedentes de la Estimación de Costos" de 87 llamados de obras de 2025–2026 (`scripts/descargar-antecedentes.ts`; lista en `data/raw/dncp/dictamenes/muestra.csv`). Son 20 convocantes con el puntaje más alto y 10 al azar como control, hasta 3 llamados cada una, sin las de los casos ya vistos. Bajaron 86 (2 GB, 345 PDF: 274 escaneos y 71 con texto). El OCR tardó unas 2 horas con 10 hilos.

- **Se lee poco:** solo 17 de los 86 llamados tienen 5 filas comprobadas o más. Muchas convocantes estiman el precio por el total de cada presupuesto y no ítem por ítem, o suben la planilla como imagen de baja calidad o con otro formato. El lector aprendió los PDF con texto y las planillas sin columna de cantidad o con promedios parciales (ANDE), pero hace falta un lector por formato para cubrir más.
- **En 15 de los 17 el referencial promedia de verdad** (de 0 a 6 filas iguales a una fuente): ANDE, la Contraloría, Pirayú, Antequera, la Corte en Cordillera, entre otras.
- **Dos alertas nuevas, las dos de nivel medio** porque el documento es un solo PDF y no se sabe de quién es cada columna:
  - **ANNP, 474763:** en las 26 filas comprobadas las fuentes son el referencial menos X, el referencial y el referencial más X, con cifras redondas (9, 10 y 11 millones; 70.000, 80.000 y 90.000). Es la simetría de Nueva Toledo.
  - **Policía Nacional, 464541 (del grupo de control):** las cuatro cotizaciones difieren en 50 Gs en cada ítem (1.495.000, 1.495.050 y 1.495.100) y el referencial es una de ellas en las 38 filas. Adjudicado a Diego Szklarkiervicz Kaller por Gs 2.720 millones. El lector cuenta 8 columnas porque, con cantidad 1, el unitario y el total coinciden.
- **Dispersión de las fuentes:** cada dictamen guarda la mediana de (fuente más cara − más barata) / referencial. Con menos del 1 % (`maxDispersionIdenticas`), el motivo dice que las fuentes son casi idénticas. Presupuestos de empresas que compiten difieren en decenas por ciento (del 14 al 46 % en las demás alertas de Nueva Toledo y San Joaquín); en la Policía, 0,04 %. En dos de San Joaquín (468360 y 476145) da 0,4 y 0,3 % porque en un tercio de las filas las tres fuentes son iguales.
- **Cruces:** un mismo archivo ya no puede ser el presupuesto de dos columnas, y los cuadros comparativos, planillas y dictámenes no cuentan como presupuesto (en Iruña, 490304, un "Cuadro comparativo de presupuesto" se tomaba como la fuente de las cuatro columnas).
- Con el lector nuevo también entran la 473601 y la 476321 de Nueva Toledo: son 11 alertas en total, 7 altas y 4 medias.

**Revisión de la ANNP y la Policía (2026-12-28):** leídas a mano, las dos alertas medias eran más fuertes de lo que decían, y el lector tenía cuatro fallas.

- **Policía, 464541:** las fuentes son el contrato 134/2024 (ID 450223, dormitorios de Corporación Lemuria en Ypacaraí), el contrato del ID 456151 (Itauguá, en 0 en casi todas las filas), CMGV Import y CR Construcciones. Los precios de Lemuria son los del OCDS de la 450223. En 235 de las 239 filas, CR es Lemuria + 50 Gs y CMGV, Lemuria + 100 Gs; el referencial es CR, y el total de CR (3.549.835.772) es el monto estimado. Los dos presupuestos llevan el título de otra obra ("…dormitorios y sanitarios"). Lemuria ofertó en la 464541. El lector tomaba la planilla de la convocante como fuente 1 (por eso "el referencial es la columna 1" era trivial), y la columna en 0 desarmaba las filas con cantidad distinta de 1: leía 38 filas de 272.
- **ANNP, 474763:** las columnas son JEROVIAPY, LEMURIA (el dictamen la llama "CLEM SA": clemsa.com.py) y FENAR (Nery Passi Rumich). El referencial es Lemuria en 71 de 74 filas. En 26 hay simetría con cifras redondas; en las otras, Jeroviapy es Fenar × 0,875 y Lemuria Fenar × 11/12, al guaraní, y el "promedio" no es el promedio. Ganó Jeroviapy, uno de los tres presupuestos (794.339.911 Gs). El lector descartaba justo esas filas, no leía los nombres del encabezado, y el grafo tenía la licitación "En Evaluación" (se recargó el registro del OCDS).
- **Después de los arreglos:** 12 alertas, 9 altas y 3 medias. La Policía lee 263 filas y sube a alta por las fuentes derivadas; la ANNP sube por Lemuria (5 licitaciones ganadas en la ANNP), las fuentes derivadas y el presupuestista ganador. Entra la 459905 de Yguazú (media): en 20 de 29 filas el referencial es el presupuesto de Trece Representaciones y Servicios, con los otros dos simétricos (583.800, 850.000 y 1.116.200). Dos alertas de prueba se descartaron: un cuadro de ofertas iguales de Minga Guazú (435049, empate de columnas) y una lista de ofertas de la UNA (464475, con números de ítem entre los precios).

**Espejo de un precio adjudicado.** Con tres fuentes, si el referencial es una y las otras dos quedan simétricas en al menos 8 filas (`minFilasEspejo`), una es 2 × el referencial − la otra. Si una de esas dos es un precio adjudicado (un contrato real) y la otra un presupuesto, el presupuesto se calculó con los otros dos: sube a alta. No se repite si el presupuesto ya sale como derivado (Policía).

**Revisión de San Joaquín (476140, 2026-12-28):** la oferta de Alfonso es el referencial × 1,04 en los 37 renglones (comparados en orden con el OCDS), y el total es el referencial × 1,04 + 1 Gs. Según el texto de los presupuestos, el referencial es el de CSE en 33 de 37 filas, y en esas 33 el de MF es 2 × CSE − el precio adjudicado. Los precios adjudicados están en los contratos citados (466596 de Resquín, 455141 de San Joaquín, 455765 de La Pastora: Correa Godoy, Sánchez Vera y Samudio/BEM), varios tomados de otros ítems. B10 cruzaba 16 de 26 ítems porque en 13 filas el OCR no leyó la cantidad, y la tercera columna salía como «RATIVO PROME». Con los arreglos: × 1,04 en 27 de 32 ítems, la columna con sus tres ganadores y el espejo de MF. El espejo aparece en 9 de las 12 alertas. La 476159 sube a alta (espejo, y el adjudicado es el referencial en 40 de 47 ítems). Quedan 12 alertas, 11 altas.

**Revisión de Yguazú (459905, 2026-12-28):** las fuentes son los contratos de Arias Servicio (Mario Rubén Insfrán, Ñacunday, 454679) y de Macro Business (Edgar Daniel Cáceres Báez, Iruña, 407251), cuyos precios están en los contratos escaneados, y los presupuestos de Trece Representaciones (Mirna Mercedes Narvaja Ortiz) y de Constructora San Francisco (Francisco Medina), los dos únicos a los que se pidió. En unas 51 de las 58 filas, el de Medina es 2 × Trece − el precio del contrato, al guaraní, y el "promedio" da el de Trece. Trece tiene precios redondos y Medina no, así que el calculado es el de Medina. Medina fue el único oferente y ganó por 187.368.972 Gs: el referencial × 1,097 ítem por ítem y un 18 % más que su propio presupuesto. B10 la tenía en nivel medio porque no identificaba a los presupuestistas (sus RUC están en el dictamen, no en los presupuestos), no cruzaba el factor (cantidades truncadas) y comprobaba 29 filas. Con los arreglos: 44 filas, alta, con Narvaja como fuente del referencial (contratista de Yguazú), Medina como presupuestista ganador y el factor × 1,097. También cruza el × 1,095 de Nueva Toledo (461292) en 9 de 9 ítems. Se descartó la 456371 de Iruña, que alertaba con 8 filas sin comprobar. Quedan 12 alertas, 10 altas.

**Límites:** solo mira los dictámenes que se bajaron y pasaron por OCR (dos municipalidades completas y una muestra de 86 llamados). Que la referencia sea un presupuesto no prueba que se haya dirigido: la UOC puede haber tomado el más completo. Los presupuestos son públicos en el llamado. Hay que cotejar cada fila con el escaneo, ver quién pidió los presupuestos y las propiedades de los archivos (en Nueva Toledo, los dos presupuestos de cada obra salieron del mismo Word con minutos de diferencia).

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

**Sujeto:** la empresa. **Fuente:** sanciones de la DNCP cargadas con `npm run ingest:sanciones` ([FUENTES.md](FUENTES.md)). Desde el 2026-12-27 se bajan de la API v3 de la DNCP (2.427 sanciones).

**Patrón:** una adjudicación (o una oferta) con fecha dentro del período de una sanción. Una inhabilitación sin fecha de fin está vigente desde su inicio. Una amonestación sin fecha de fin es un apercibimiento puntual y no cubre nada: en la DNCP, 809 de las 810 amonestaciones no tienen fin, y leerlas como vigentes para siempre marcaba cada adjudicación posterior de la empresa.

**Sanciones levantadas:** la API de la DNCP trae los eventos de cada sanción. Desde la primera "Inhabilitación Revocada" o "Habilitación del proveedor" (por ejemplo, una suspensión por medida cautelar), la sanción ya no rige aunque su fin sea posterior. 112 de las sanciones del grafo se levantaron antes de su fin. Sin esto, cuatro de los cinco primeros casos C3 del ranking eran adjudicaciones posteriores a la rehabilitación.

**Fechas de una adjudicación:** la del OCDS (`awards.date`) y la primera firma de contrato (`contracts.dateSigned`). La del OCDS a veces no es la de la resolución: en el IPS 310203 la resolución es del 23/12/2016, el contrato se firmó el 13/02/2017 y el OCDS dice 23/02/2017. Si la fecha del OCDS es posterior a la firma, no se usa. Cuenta si la adjudicación o la firma caen dentro de la inhabilitación: firmar un contrato estando inhabilitada también es la señal.

| Nivel | Regla |
|---|---|
| alta | Adjudicada, o con contrato firmado, mientras estaba inhabilitada |
| media | Ofertó, sin ganar, en una licitación publicada durante una inhabilitación; o la adjudicación o firma es del mismo día en que empezó la inhabilitación (el OCDS casi siempre pone las 12:00 y la sanción se crea a cualquier hora, así que no se sabe qué fue antes) |
| baja | Adjudicada durante una amonestación u otra sanción que no inhabilita (es un antecedente, no un impedimento) |

Ofertar estando amonestada no genera alerta. Una adjudicación durante una inhabilitación puede tener explicación (una medida judicial que suspendió la sanción y que no figure en la API): el motivo pide verificarlo, y confirmar la fecha en la resolución de adjudicación.

## C4 · Fuera de rubro

**Sujeto:** la empresa; afecta a sus licitaciones fuera de rubro, cada una con su nivel. **Datos:** los ítems adjudicados (ver B8). El rubro de un ítem es su segmento UNSPSC: los dos primeros dígitos del código del catálogo de la DNCP (`src/detectores/rubros.ts`).

El OCDS también trae `details.categories` de cada proveedor, pero es lo que el proveedor declara. Los ítems son lo que de verdad ganó.

**Afinidad entre rubros:** no se decide a mano, sale de los datos. La afinidad de un rubro t con un rubro s es la parte de los proveedores que ganaron en s que también ganaron en t, sin contar al proveedor evaluado. Solo se mide si s tiene 20 proveedores o más. Una constructora (72) que vende materiales (30) es común; una farmacéutica (51) que gana una obra vial, no.

**Patrón:** para cada licitación que gana un proveedor:
- tiene un historial: **5 licitaciones o más** ganadas antes, en días anteriores;
- el rubro principal de lo que ganó en ella (al menos el 50 % del monto) es uno en el que **nunca había ganado**;
- la afinidad de ese rubro con todos los rubros de su historial es **menor al 3 %**;
- ganó **50 millones o más** en ese rubro.

| Nivel | Regla |
|---|---|
| alta | 500 millones o más, afinidad menor al 2 % y 10 licitaciones o más de historial |
| media | 100 millones o más |
| baja | El resto |

Los proveedores con 8 rubros o más en su historial son comerciales generales: bajan un nivel. Cada proveedor genera una sola alerta. Los motivos dicen cuánto más ganó después en el rubro nuevo. En el puntaje la señal se reparte, como C1 (8 puntos).

**Límites:** el historial son los procesos cargados (los que tuvieron movimiento desde 2024, algunos adjudicados antes), así que no se ve lo que el proveedor vendió fuera de ellos. Un proveedor que amplía su giro de forma legítima también salta. La clasificación de los servicios en UNSPSC es ruidosa: el transporte de caudales aparece como servicio financiero (84) y no como seguridad (92). Por eso el umbral de afinidad es bajo.

## C5 · Proveedor sin historial que gana por excepción

**Sujeto:** la licitación. **Agregado el 2026-12-28**, después de la prueba retrospectiva de las compras COVID de la DINAC.

**Patrón:** la **primera oferta** de la empresa en todos los datos (desde 2012-01-01, `inicioHistorial`, con al menos un año de datos antes) es una **contratación por excepción** que gana, por **1.000 jornales mínimos o más** (`montoMinimoJornales`; unos 64 a 112 millones de Gs). En la excepción, la institución elige a quién invitar.

El caso que la motiva es el llamado 382262 (DINAC, 2020-04): tapabocas por G. 119,96 millones a Proyectos Global S.A., que era su primera y única oferta. La DNCP inhabilitó a la empresa por 36 meses en 2020-08.

| Nivel | Regla |
|---|---|
| alta | La sociedad se constituyó o se inscribió en el Registro Público (Abogacía) 3 años o menos antes del llamado (`diasRegistroAlta`) |
| media | El resto: sin fecha, o una sociedad antigua que nunca le había vendido al Estado |

Los motivos dicen si fue la única oferente, si el llamado es de emergencia (por el título) y si la empresa volvió a ofertar.

**Variante "nuevo para la institución"** (2026-12-28, después de la prueba retrospectiva de Petropar). La empresa sí tenía ofertas en el Estado, pero **ninguna en esta institución**, y gana una **excepción de emergencia**: el título dice emergencia, COVID, pandemia, contingencia o urgencia. El monto mínimo es el mismo. Siempre queda en nivel **medio**: un proveedor con historial puede ser el que tiene el bien disponible en la emergencia. Los motivos nombran las instituciones donde más ofertaba antes.

- El caso: Petropar, 382100 (2020-03). Solumedic, proveedor de equipos biomédicos de Salud (98 ofertas), IPS (47) y la UNA (34), nunca le había ofertado a Petropar. Le vende por excepción máscaras, bidones, pallets y agua tónica por G. 359,7 millones.
- Suma 63 alertas. Muchas son kits de alimentos de municipios en 2020, obras por "urgencia impostergable" y compras de IPS.

**Primera corrida:** 550 alertas (24 altas), unas 45 por año; 613 con la variante de la institución. **Contra las sancionadas** sale ×0,2.

**Límites:** los proveedores exclusivos y extranjeros legítimos también entran. La fecha de inscripción de la Abogacía puede ser la de una reinscripción. Lo que hizo irregular la compra de Petropar (tapabocas vencidos, precio 1,5 veces el de Salud, agua tónica) no está en el OCDS: la variante solo ve que el proveedor era nuevo para la institución.

Comparte el grupo `nuevo` con C1 en el puntaje.

## D1 · Funcionario proveedor

**Sujeto:** la empresa de una persona física (su RUC es su cédula más el DV), o una sociedad de la que la persona es socia, directiva o beneficiaria final según la Abogacía del Tesoro. En las sociedades hay una alerta por persona (`D1:<ruc>:<cédula>`). **Fuentes:** DNCP (adjudicaciones), SFP (nómina), DNIT (nombre oficial), Abogacía del Tesoro (socios, directivos y beneficiarios). Detalle del cruce en [FUENTES.md](FUENTES.md).

**Patrón:** la persona figura en la nómina de la SFP y recibe adjudicaciones. El cruce es **por cédula**; el nombre solo confirma.

| Nivel | Regla |
|---|---|
| alta | Figuraba en la nómina de la entidad convocante el mes de la adjudicación |
| media | Figuró en la nómina de la convocante a 12 meses o menos de la adjudicación, pero no ese mes (entró después, salió antes, o la SFP no publicó esa nómina) |
| baja | Ese mes figuraba en la nómina de otra entidad pública. Sube a **media** si el cargo en esa entidad es político (`tipoPep`, el mismo criterio que D2: ministro, intendente, concejal, gobernador, legislador, miembro de directorio de un ente…), salvo los consejos de universidades nacionales |

La alerta toma el nivel más alto de sus adjudicaciones y baja **un nivel** si:
- el nombre de la SFP no coincide con el de la DNCP ni con el de la SET (puede ser un error de carga de la cédula), o
- todas sus adjudicaciones de ese nivel son llamados de **consultores individuales**: la licitación es la contratación de la persona, que después cobra como personal contratado, y la nómina y la adjudicación pueden ser el mismo contrato.

En las **sociedades** (desde el 2026-12-28), el nombre se confirma con el de la Abogacía, no con la razón social, y la regla de los consultores individuales no aplica. El nivel baja **un nivel** si:
- el vínculo es débil: directivo sin cargo de mando (suplente, vocal, secretario, tesorero, junta de vigilancia) o socio con menos de 10 % (`minParticipacion`). Un beneficiario final siempre cuenta como fuerte; o
- según la Abogacía, todos sus vínculos empiezan después de la última adjudicación de ese nivel.

La primera corrida dio 17 alertas: 1 alta y 16 bajas. Desde que suben los cargos políticos (2026-12-28), 15 alertas de D1 pasaron de baja a media: 3 son de sociedades (una ministra, un intendente y un concejal) y 12 de personas físicas, casi todas concejales o intendentes. D1 queda en 28 altas, 81 medias y 218 bajas. El cargo sale de la nómina de toda la relación con esa entidad, no del mes exacto: el motivo lo aclara. La mayoría de las bajas son docentes de universidades nacionales cuya empresa vende a otra entidad, pero también aparecen una ministra, un intendente y un concejal. La cobertura depende de la Abogacía (unas 1.200 empresas del grafo) y de la nómina de la SFP (desde 2021-11).

Si la persona figura como contratada y lo adjudicado es una consultoría o asesoría, el nivel no baja, pero el motivo advierte que puede ser el mismo servicio en las dos fuentes, o un doble pago.

**Límites:**
- Las sociedades solo aparecen si cumplieron con el registro de la Abogacía: que una no esté no prueba nada. La Abogacía no dice hasta cuándo duró cada vínculo, así que un directivo que ya dejó el cargo puede seguir figurando.
- Solo entidades con nómina en la SFP y unidas a su institución de la DNCP: quedan fuera las que no informan a la SFP.
- La nómina de cada entidad tiene meses faltantes. La evidencia dice cuándo falta la del mes de la adjudicación.
- La ley de contrataciones prevé inhabilidades para funcionarios de la convocante, pero si un caso concreto está alcanzado depende del cargo y de las fechas: eso lo decide quien investiga.

## D6 · Contacto de la convocante

**Sujeto:** el proveedor en una institución. Hay una alerta por par proveedor–institución.

**Patrón:** el proveedor figura en el OCDS con el mismo teléfono o email que la institución que convoca, casi siempre el de su UOC, y ofertó en sus licitaciones. Puede ser alguien de la institución que arma o gestiona las ofertas, o un proveedor que en los hechos es parte de ella. Salió del caso Iruña: un oferente que competía contra los dos contratistas que se turnaban las obras usaba el teléfono de la UOC. A1 y A5 no lo veían, porque solo comparan empresas entre sí.

**Datos:** el contacto de la convocante sale de su parte en el OCDS (`buyer`/`procuringEntity`) y se guarda como `(:Institucion)-[:USA_CONTACTO {ocids}]->(:Contacto)`. Se carga con `npm run ingest -- <archivo> --solo contactos_institucion` (unos 3 minutos los 16 años). 461 de 470 instituciones tienen algún contacto.

| Nivel | Regla |
|---|---|
| alta | Contacto **específico** y el proveedor ganó al menos una licitación de la institución |
| media | Contacto específico y solo ofertó |
| baja | Contacto genérico: lo usan más de 3 empresas (`maxEmpresas`) |
| baja un nivel | La institución dio ese contacto en menos de 3 registros (`minRegistrosInstitucion`) |

- **Muchas instituciones no lo debilitan.** Si un contacto lo usa un solo proveedor y varias instituciones, ese proveedor figura como contacto de varias convocantes (por ejemplo, un asesor externo de varias UOC). El motivo lo dice.
- **Pocos registros sí.** En Itakyry, el teléfono es del proveedor desde 2019, y la municipalidad lo dio como propio en 1 de sus 630 registros: lo más probable es un error de carga. En Iruña, el número de la UOC figura en 94 de los 370 registros de la municipalidad (2017–2026).
- En cada licitación cuenta el nivel de la alerta si la ganó, y uno menos si solo ofertó.
- No cuentan las agrupaciones (consorcios) ni una empresa con el mismo RUC que la institución.

**Primera corrida (2026-12-28, datos 2011–2026):** 69 alertas (40 altas, 12 medias, 17 bajas) en 293 licitaciones.
- Iruña sale como se esperaba: Wochner, alta, ofertó en 8 licitaciones y ganó 5.
- Casos para revisar: Santa Fe del Paraná (un hotmail que la municipalidad usó en 131 registros de 2010–2022; dos proveedores lo usan y ganan 17 de 18 y 14 de 17); Ever Walberto Florentín, cuyo teléfono y correo figuran en 3 y 4 municipalidades (en Dr. Raúl Peña, en 101 de 173 registros) y que gana en ellas, 10 de 10 en Minga Porá; la Cooperativa San Andrés en Karapai (30 de 30, Gs 3.789 M), que puede ser legítima si es la cooperativa de servicios públicos del pueblo.
- Las 17 bajas son contactos que comparten muchas empresas: el correo de la UOC de ANEAES, con el que se registró a 10 evaluadores extranjeros, y un hotmail del INDERT que usan 7 proveedores.
- Bajan a media por pocos registros: Karajallo en Itakyry (35 de 39 ganadas), Vergara en Caacupé y Mereles en Edelira (los tres, 1 registro de 2024).

**Limitaciones:** el grafo no guarda en qué registros usó el proveedor el contacto, así que la coincidencia puede ser de años distintos (la institución lo usó en 2013–2014 y el proveedor en 2020). De quién es la línea solo lo puede decir la operadora o la institución.

## Grafo de co-ofertas (A3, A4, A6)

Dos empresas quedan unidas si ofertaron juntas en al menos 2 licitaciones, con un peso igual a la cantidad de licitaciones compartidas (`src/detectores/coofertas.ts`). Solo cuentan las licitaciones con 2 a 10 oferentes: en una compra de medicamentos con 80 oferentes, ofertar junto no dice nada. Quedan fuera las agrupaciones y los llamados de consultores individuales, donde varias personas se postulan a cada uno y que se repitan entre ellas es lo esperable.

- **Comunidades:** Louvain de Neo4j GDS sobre ese grafo, proyectado en memoria en cada corrida y borrado al terminar (concurrencia 1, reproducible). Con 2024–2026: unas 2.300 empresas en el grafo de co-ofertas y unas 100 comunidades. Las más grandes son mercados, no grupos: 22 aseguradoras, o decenas de personas que compiten en llamados de docentes o profesionales. Por eso A3 y A6 miran solo grupos de hasta 8 empresas.
- **Mismas empresas con varios identificadores:** las extranjeras no tienen RUC y la DNCP les da varios ("E-00016351", "CMA-SMALL-SYSTEMS-AKTIEBOLAG"), con el nombre escrito distinto. Sin unirlas, una empresa "competía" consigo misma. Se unen los identificadores que no son RUC paraguayo y cuyas tres primeras palabras del nombre coinciden; los RUC paraguayos nunca se unen.
- **Vínculos entre miembros:** el mismo criterio que A1 (teléfono, email o titular que usan hasta 5 empresas, dirección que usan hasta 3).
- **Concentración:** un grupo se concentra en una institución si ella tiene al menos 60 % de sus licitaciones compartidas. Los grupos repartidos en muchas instituciones suelen ser mercados con pocos proveedores en el país (oxígeno medicinal, explosivos, alcohol absoluto).
- **Centralidad (Fase 11):** PageRank ponderado e intermediación (betweenness, sin pesos) de GDS sobre el mismo grafo, con concurrencia 1, y el percentil de cada empresa. Una empresa con mucha intermediación une grupos de oferentes que de otro modo no se cruzan. Es evidencia en A5 y A6, y los motivos la mencionan si la empresa está en el 1 % más alto, pero el nivel no cambia: que un proveedor compita en muchos mercados no es, por sí solo, una señal.

## A3 · Rotación de ganadores

**Sujeto:** la empresa del grupo que más ganó; involucra a todo el grupo. **Patrón:** las mismas empresas se presentan juntas y se turnan para ganar. La rotación se mide en las licitaciones compartidas **con un solo ganador**: en las de varios lotes, que ganen varias es lo normal.

Se alerta si el grupo (2 a 8 empresas) comparte 4 licitaciones de un solo ganador o más, los miembros ganan al menos 80 % de ellas, al menos dos miembros ganan 2 veces o más y ninguno se lleva más del 75 % de las victorias.

| Nivel | Regla |
|---|---|
| alta | Dos miembros comparten un contacto poco común, o 8 licitaciones o más con cerramiento de 85 % o más y el grupo concentrado en una institución |
| media | 6 licitaciones o más, o el grupo concentrado en una institución |
| baja | El resto |

**Núcleos de las comunidades grandes** (desde 2026-12-28). Louvain puede meter a un grupo chico que se turna dentro de una comunidad de cientos de empresas, y A3 descarta los grupos de más de 8. En Minga Guazú, Noreste, Juan Carlos Bernal y La Compañía quedaron en una comunidad de 360 empresas, y A3 no los veía aunque comparten 20 licitaciones de un solo ganador y ganan 19 (7, 6 y 6). Ahora, en cada comunidad de más de 8 empresas, se buscan además núcleos de 2 o 3 empresas:

- **Candidatos:** los pares que comparten 4 licitaciones de un solo ganador o más, y los tríos en que los tres pares cumplen.
- **Regla:** la misma de arriba, y además el núcleo tiene que concentrarse en una institución (60 %) y tener un cerramiento del 60 % o más. Un par suelto necesita 8 licitaciones o más. Sin la comunidad, turnarse puede ser solo un mercado con pocos proveedores grandes.
- **Sin repetir:** los núcleos que alertan y comparten dos empresas se juntan. Se evalúa el grupo unido, de hasta 8 empresas. Si no alerta, quedan los núcleos de más licitaciones que no se pisan.
- La evidencia trae `nucleo_de_comunidad`, el tamaño de la comunidad, y los motivos lo dicen.

En 2011–2026, A3 pasa de 14 a 106 alertas (16 altas y 90 medias). Las 14 de antes siguen iguales. Entre las nuevas están el trío de Minga Guazú (nivel medio, con un cerramiento del 68 %), el grupo de Iruña (Báez, Caballero y Ruiz, el caso de colusión ya validado), varios grupos de Capiatá y de Coronel Oviedo, y el de Trafigura, Castleton y Vitol en Petropar. Casi todas son obras municipales con pocos oferentes. Que una alerta de núcleo sea colusión o un mercado chico no está validado: los umbrales de los núcleos salen de un solo caso.

## A4 · Ofertas de cobertura

**Sujeto:** la empresa que pierde; involucra a la que gana. **Patrón:** una empresa oferta seguido, casi nunca gana, y cuando pierde suele ganar la misma otra empresa (el "beneficiario"). La versión clásica, el perdedor que oferta siempre un porcentaje fijo sobre el ganador, necesita los montos ofertados, que el OCDS casi nunca trae (62 de 72.385 ofertas).

Se alerta si ofertó 6 veces o más (en las licitaciones del grafo de co-ofertas), ganó a lo sumo el 10 %, y el beneficiario ganó al menos 4 de sus licitaciones y al menos la mitad de sus ofertas.

| Nivel | Regla |
|---|---|
| alta | Comparte un contacto poco común con el beneficiario, o nunca ganó y el beneficiario ganó 75 % o más de sus ofertas en 8 ofertas o más |
| media | Nunca ganó, o el beneficiario ganó 60 % o más de sus ofertas |
| baja | El resto |

**Regla por par** (desde 2026-12-28): X ofertó junto a Y 10 veces o más, nunca ganó en ellas, y Y ganó todas. Cubre a la empresa que gana en otros rubros, y por eso no cumple el 10 %, pero que contra una empresa en particular pierde siempre. Un lote que ganan las dos rompe el "nunca". Si el par ya salió por empresa, no se repite. El id es `A4:X>Y`, y la evidencia trae `regla: "par"` y `fecha_umbral`, la fecha de la décima co-oferta (por fecha de adjudicación). Nivel alto si comparten un contacto poco común; si no, medio.

En 2011–2026 la regla encuentra 19 pares: 10 ya salían por empresa y 9 son nuevos (A4 pasó de 130 a 139). Uno es el caso que la motivó, Blue Ocean, que nunca le ganó a TSV del Paraguay (ver la prueba del grupo Jure en [PUNTAJE.md](PUNTAJE.md)). Otro es Combu Bar, que nunca le ganó a Corporación Petrolera (14 veces). Los demás son posibles mercados de dos: personas físicas en obras de una sola municipalidad (Coronel Oviedo, Corpus Christi, Los Cedrales), un proveedor de matafuegos, y Automotive S.A., que gana la mitad de sus 1.415 ofertas y perdió 11 veces contra Ramón Fretes en 2024.

## A6 · Comunidad cerrada

**Sujeto:** la empresa del grupo que más ganó; involucra a todo el grupo. **Patrón:** una comunidad de Louvain de 3 a 8 empresas que ofertaron juntas (al menos dos) en 5 licitaciones o más, donde las ofertas del grupo son al menos 80 % de las de esas licitaciones (cerramiento) y al menos 70 % de las ofertas de los miembros son en ellas (exclusividad: casi no compiten en otro lado).

| Nivel | Regla |
|---|---|
| alta | Dos miembros comparten un contacto poco común, o el grupo se concentra en una institución con 8 licitaciones o más y cerramiento de 90 % o más |
| media | El grupo se concentra en una institución, o cerramiento de 90 % o más |
| baja | El resto: repartido en varias instituciones, puede ser un mercado con pocos proveedores |

**Límites de A3, A4 y A6:** son agrupaciones estadísticas sobre quién oferta con quién, no prueban un acuerdo. Un municipio chico puede tener solo tres contratistas de empedrado; un insumo especializado, solo cinco proveedores en el país. Lo que hay que mirar es si las ofertas perdedoras son serias, si los precios bajan cuando entra alguien de afuera y si los miembros tienen dueños o domicilios en común.

## D2, D4 y D5 · Declaraciones juradas de intereses

Los tres parten de las declaraciones juradas de intereses (DJCI, Ley 7089/2023) de la Contraloría, cargadas con `npm run ingest:djci` ([FUENTES.md](FUENTES.md)). En ellas, cada funcionario declara sus cargos públicos con fechas y sus vínculos con empresas: propios (socio, director, empleado…) o de familiares. Las empresas se unen **por razón social exacta y única**, porque el portal oculta los RUC; una persona que además es proveedor persona física se une por cédula (vínculo "titular"). Desde el 2026-12-28, los socios, directivos y beneficiarios finales de la **Abogacía del Tesoro** también se unen por cédula (vínculo "abogacia"). Así se suman empresas que la persona no declaró y se confirman las que se unieron por nombre. Un directivo sin mando (suplente, vocal, junta de vigilancia) cuenta como empleo, no como control. La lógica común está en `src/detectores/declaraciones.ts`.

**Sujeto:** la persona declarante (D2 y D5) o la empresa (D4). **Fuentes:** Contraloría (DJCI) y DNCP.

Para cada empresa vinculada se clasifican sus adjudicaciones:

| Caso | Qué significa |
|---|---|
| comité | La persona declaró integrar el comité de evaluación o administrar el contrato de una licitación (el ID del llamado viene en la observación del cargo) en la que la empresa ofertó |
| misma institución, en el cargo | La empresa ganó en una institución donde la persona declaró un cargo, dentro de sus fechas |
| misma institución, fuera de fechas | En esa institución, a 12 meses o menos del cargo, o con el cargo sin fechas |
| otra institución, en el cargo | En otra institución, mientras la persona tenía un cargo (en D2, solo el cargo de PEP) |

El vínculo puede ser **propio** o de un **familiar**, y de **control** (dueño, socio, directivo) o de **empleo** (empleado, docente, servicios).

En todos los casos el nivel baja **uno** si la razón social tiene una sola palabra distintiva ("LUMINOTECNIA" puede ser otra empresa), salvo que la cédula confirme el vínculo, o si la adjudicación es de fuera de las fechas declaradas del vínculo. Cuando el cruce es por nombre, los motivos lo advierten y enlazan el PDF oficial de la declaración. Cuando la Abogacía lo confirma, lo dicen. Si la persona no declaró ese vínculo a la Contraloría, también lo dicen. Si declaró otro vínculo con la misma empresa (por ejemplo, el de un familiar, mientras la Abogacía la muestra a ella como directora), aparecen los dos.

Con la Abogacía (primera corrida, 2026-12-28): D2 sigue con 35 alertas, pero 2 suben de baja a media porque la persona figura ella misma como directora o beneficiaria. D5 pasa de 117 a 119 alertas, con 2 sociedades que la persona no había declarado. Solo 29 declarantes tienen un vínculo en la Abogacía: el cruce está limitado por la cobertura de las dos fuentes.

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
- Como un año puede estar cargado a medias, además la propia institución tiene que tener adjudicaciones antes (a cualquier proveedor): si su ritmo mensual en los 12 meses anteriores es menos de la mitad del de después (`minActividadAntes`), faltan datos o es un gasto nuevo, y no se compara.

### Límites de D2, D4 y D5

- Solo están quienes presentaron la DJCI, obligatoria desde 2023. Los PEP que no la presentaron, o que no declararon un vínculo, no aparecen.
- El cruce por razón social pierde a las empresas que la persona declaró con otro nombre (nombre de fantasía, sigla) y puede unir a otra con el mismo nombre. Solo se usan nombres que tiene una sola empresa del grafo y que no son genéricos ("GESTION EMPRESARIAL", "SERVICIOS GENERALES").
- Los familiares no traen nombre ni cédula en el portal: no se puede saber cuál de los hermanos es.
- Las empresas del Estado que también venden (PETROPAR) figuran como empresa en el grafo. Si lo declarado es una institución pública, cuenta como cargo y no como vínculo con una empresa: si no, el propio personal de PETROPAR quedaba "vinculado" a su proveedor.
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

## Cuarta corrida (2026-12-27, Fase 8, datos 2024–2026)

Los tres detectores nuevos corren en unos 9 s en total (la carga de las licitaciones y la proyección de GDS se repiten en cada uno).

| Detector | Alertas | Alta | Media | Baja | Notas |
|---|---|---|---|---|---|
| A3 | 7 | 2 | 5 | 0 | Las dos altas: contratistas de empedrado que se turnan en una sola municipalidad (Iruña: 4 empresas, 15 licitaciones, todas ganadas por el grupo; Gral. Francisco Caballero Álvarez: un par, 12 y 4 victorias) |
| A4 | 27 | 11 | 13 | 3 | Sobre todo personas físicas que pierden siempre contra el mismo contratista en obras municipales |
| A6 | 17 | 4 | 9 | 4 | Altas: Iruña, y tres mercados de pocos proveedores (explosivos del Ministerio de Defensa, alcohol absoluto de PETROPAR, oxígeno medicinal de Salud) |

Ajustes hechos al ver los resultados:
- Las comunidades grandes (aseguradoras, docentes y profesionales que se postulan juntos) daban casi todas las alertas: A3 y A6 quedaron en grupos de hasta 8 empresas y se sacaron los llamados de consultores individuales.
- La rotación se medía con todas las licitaciones; en las de varios lotes todos ganan algo. Ahora solo cuentan las de un único ganador.
- Una misma empresa extranjera con varios identificadores aparecía como su propia "cobertura": ver arriba.
- Contar instituciones dejaba en nivel bajo a grupos que hacen casi todo en un municipio y algo en los vecinos. Ahora se mira la parte de la institución principal.
- Los tres mercados de pocos proveedores en nivel alto son lo esperable según las reglas, pero pueden ser legítimos: los motivos lo aclaran y hay que compararlos con el rubro.

## Quinta corrida (2026-12-27, Fase 11, datos 2024–2026)

Se cargaron los ítems adjudicados: 1.714.280 ítems del OCDS, que quedaron en 1.102.012 relaciones `INCLUYE_ITEM` (se suman los repetidos con el mismo código, unidad y precio) sobre 15.620 códigos del catálogo. La carga solo de ítems (`npm run ingest -- <archivo> --solo items`) tarda unos 70 s para los tres años.

| Detector | Alertas | Alta | Media | Baja | Notas |
|---|---|---|---|---|---|
| B8 | 516 | 172 | 268 | 76 | Las de mayor exceso: ómnibus de una municipalidad a 7 veces la mediana, oxígeno líquido del MSPBS a 3 veces, una prueba de laboratorio (tiempo de trombina) a 9,5 veces por determinación y 787 UPS de 2 KVA del MITIC a 17 veces. En las de laboratorio el precio por determinación suele incluir el equipo en comodato: hay que leer el pliego |
| C4 | 9 | 0 | 6 | 3 | Un proveedor de alimentos que gana un servicio de corte de ramas de la ANDE por 1.704 millones; una distribuidora de equipos médicos que gana certificados ambientales del MOPC |

Ajustes hechos al ver los resultados:
- La primera versión de B8 promediaba los ítems de igual código dentro de una adjudicación y comparaba también los servicios: daba 937 alertas, la mayoría de servicios o códigos genéricos. Ahora solo se suman los ítems de igual precio, se excluyen los servicios y se exige un precio homogéneo (p75 ≤ 3 × p25): quedaron 516.
- El proveedor de un ítem que es un probable error de carga no queda involucrado en la alerta si hay otros ítems que cuentan.
- C4 empezó con un umbral de afinidad del 5 % y daba 11 alertas. Algunas eran saltos razonables, como de seguros a servicios de salud. Con el 3 % quedaron 9.

## Corrida de las declaraciones (2026-12-27, Fase 7)

Se bajaron las 34.624 DJCI del portal de la Contraloría (unas 2 h, sin fallas; 8 archivos inválidos). La carga (`npm run ingest:djci`) tarda unos 3 a 5 min: de 22.730 vínculos con empresas privadas, 1.447 se unieron a una empresa del grafo, y quedaron 1.361 declaraciones de 1.118 personas, 85 de ellas PEP, con 1.109 cargos y 144 participaciones en comités de licitaciones del grafo. La base estaba a medio cargar: 2010–2015 y 2024–2026 completos, 2016–2023 casi vacíos.

| Detector | Alertas | Alta | Media | Baja | Notas |
|---|---|---|---|---|---|
| D2 | 22 | 0 | 8 | 14 | Concejales proveedores (como personas físicas o con su SRL) de otras municipalidades durante el mandato; un viceministro de Salud declarado asesor de un laboratorio que ganó 38 adjudicaciones en el ministerio; un miembro del consejo de Itaipú apoderado de una empresa que ganó en la Presidencia |
| D4 | 0 | 0 | 0 | 0 | De los cargos de PEP con empresas, 60 de 99 empezaron en 2021 o 2023, dentro del hueco de datos, y los de 2026 todavía no tienen 6 meses después: queda para cuando se carguen esos años |
| D5 | 77 | 0 | 6 | 71 | Familiares directivos o empleados de proveedores de la institución donde trabaja el funcionario (Scavone en Salud, Data Systems en el Ministerio Público, Electropar en el MOPC) |

Ajustes hechos al ver los resultados:
- Las declaraciones de quienes integraron un comité se descartaban si la persona no estaba ya en el grafo: no entraba ningún comité. Ahora se guardan si citan una licitación del grafo (144). Ninguno de ellos declara un vínculo con un oferente, así que el caso "comité" sigue sin alertas.
- Las dos alertas altas de D5 eran directivos de PETROPAR "vinculados" a PETROPAR, que figura como proveedor: ver los límites. Sin ellas no quedan altas.
- D4 medía el período con datos como un solo intervalo y no veía el hueco de 2016–2023: ahora exige que la institución tenga actividad antes.
- Los nombres de una sola palabra distintiva ("AUTOMOTOR", "JOBS", "CONDOR SACI") son la mayoría de las bajas: el nivel ya baja por eso y los motivos lo avisan.

## Sexta corrida (2026-12-27, Fase 12, datos 2011–2026)

Se cargó el histórico del OCDS: los 16 archivos anuales del OCP Data Registry, del más viejo al más nuevo (unos 7 minutos en total), y después se recargaron la nómina de la SFP y las declaraciones de la Contraloría. Grafo: 246.686 licitaciones, 274.638 adjudicaciones, 23.931 empresas, 470 instituciones, 405.959 ofertas y 3.349.589 ítems adjudicados sobre 23.857 códigos del catálogo. La base ocupa 4,3 GB. Los 22 detectores corren en 3 min 38 s; el más lento es A2 (61 s).

| Detector | Alertas | Alta | Media | Baja | Con 2024–2026 |
|---|---|---|---|---|---|
| A1 | 757 | 510 | 167 | 80 | 106 |
| A2 | 6.857 | 2.408 | 4.302 | 147 | 825 |
| A3 | 14 | 3 | 11 | 0 | 7 |
| A4 | 130 | 35 | 84 | 11 | 27 |
| A5 | 85 | 24 | 12 | 49 | 6 |
| A6 | 36 | 10 | 26 | 0 | 17 |
| B1 | 42 | 13 | 17 | 12 | 42 |
| B2 | 22 | 4 | 18 | 0 | 6 |
| B3 | 86 | 25 | 61 | 0 | 30 |
| B4 | 4.900 | 1.764 | 1.017 | 2.119 | 343 |
| B5 | 2.241 | 58 | 2.024 | 159 | 451 |
| B6 | 14 | 4 | 10 | 0 | 14 |
| B7 | 9.594 | 593 | 1.008 | 7.993 | 2.848 |
| B8 | 3.411 | 802 | 2.054 | 555 | 516 (427 con la ventana de años) |
| C1 | 22 | 0 | 22 | 0 | 32 |
| C2 | 23 | 3 | 20 | 0 | 55 |
| C3 | 0 | 0 | 0 | 0 | 0 |
| C4 | 68 | 9 | 37 | 22 | 9 |
| D1 | 149 | 13 | 30 | 106 | 142 |
| D2 | 35 | 0 | 12 | 23 | 22 |
| D4 | 0 | 0 | 0 | 0 | 0 |
| D5 | 117 | 0 | 9 | 108 | 77 |

Puntaje: 64.585 licitaciones con alguna señal (mediana 6, p99 22,1, máximo 50).

Qué cambió y por qué:
- **B8 compara dentro de una ventana de tres años** (`ventanaAnios`). Sobre los mismos datos de 2024–2026 pasó de 516 a 427 alertas: ya no se compara un precio de 2026 con la mediana que incluía 2024.
- **B1, B6, C1 y C2 casi no cambian:** comparan contra la mediana de su modalidad o su año, o miran solo adjudicaciones recientes, así que más años no agregan señales por sí solos. C1 y C2 bajan porque la referencia (mediana del gasto, primera adjudicación del proveedor) ahora tiene más historia.
- **D1 casi no cambia (142 → 149):** la nómina de la SFP solo cubre 2024–2026 y D1 exige estar en la nómina a 12 meses o menos de la adjudicación. Para mirar los años anteriores hace falta la nómina de Hacienda 2013–2023 ([FUENTES_PY.md](FUENTES_PY.md)).
- **D4 sigue en 0, ahora por los datos y no por la cobertura.** Con 2010-05 a 2026-05 los cargos de 2021 y 2023 ya tienen sus 12 meses previos. De los 163 cargos PEP con alguna empresa de control, 36 tienen una empresa que ganó en su institución, pero ninguna llega a 2 adjudicaciones durante el cargo. Hay pocas autoridades con empresas declaradas y menos todavía que le vendan a su propia institución.
- **A2, B4, B5 y B7 crecen en proporción a los datos:** son por licitación o por par institución–proveedor, y el histórico multiplica por 8,6 las licitaciones.

## Lectura de los dictámenes de estimación de costos (2026-12-28)

`npm run ocr` y `npm run dictamenes` sobre Nueva Toledo y San Joaquín (12 dictámenes). El lector valida cada fila con su aritmética: el referencial debe ser el promedio de las fuentes (±1 Gs), y la cantidad por el referencial debe dar el total. Admite el total cortado, los números de ítem y de ID intercalados y una sola fuente mal leída que se pueda despejar del promedio. Del 75 al 100 % de las filas quedan comprobadas en 10 de los 12 dictámenes.

| Dictamen | Filas comprobadas | Referencial = precio de una fuente | Esa fuente |
|---|---|---|---|
| 473346 (Nueva Toledo) | 51 de 52 | 49 (96 %) | CSE Ingeniería |
| 461292 (Nueva Toledo) | 29 de 30 | 26 (90 %) | CSE |
| 476159 (San Joaquín) | 26 de 27 | 26 (100 %) | BEM Emprendimientos |
| 476145 (San Joaquín) | 34 de 40 | 33 (97 %) | CSE |
| 468350 (San Joaquín) | 31 de 36 | 28 (90 %) | CSE Ingeniería |
| 468360 (San Joaquín) | 29 de 32 | 25 (86 %) | CSE |
| 476140 (San Joaquín) | 18 de 20 | 14 (78 %) | CSE |
| 461286 (Nueva Toledo) | 6 de 8 | 2 (33 %) | CSE |
| 473715 (Nueva Toledo) | 5 de 5 | 2 (40 %) | CSE |
| 468385 (Nueva Toledo) | 7 de 9 | 0 | — |
| **468362 (San Joaquín)** | 23 de 23 | 1 (4 %) | — (control: es un promedio de verdad) |

Cuando el referencial coincide al guaraní con una fuente, el "promedio" no promedia nada. Con tres fuentes, eso significa que las otras dos quedan a la misma distancia por arriba y por abajo. En la 461292, los precios del presupuesto de MF (con texto propio) son exactamente 2 × CSE − el precio "adjudicado" en cada ítem (24.067, 202.414, 44.313: cifras que no son redondas). Los precios adjudicados existen en los ID citados, pero en otros ítems: los 25.933 de la membrana asfáltica son de cerámica en la 464591 (Yhú), y los 29.900 de varias pinturas son de pintura de balancines y puertas. Es una señal para revisar, no una conclusión: hay que cotejar cada fila con el escaneo.

## Pendiente

- Tabla de códigos de localidad: la ciudad `"1000"` en lugar de "Asunción" separa direcciones iguales (falso negativo en A1 y A5).
- Calibrar los umbrales y los pesos del puntaje contra casos públicos conocidos (sanciones de la DNCP, causas judiciales): la herramienta está lista (`npm run calibrar`, [PUNTAJE.md](PUNTAJE.md)), faltan los casos.
- C3: la API no trae la resolución ni la causa de cada sanción (incumplimiento, falsedad, colusión): sin eso no se puede separar las sanciones que importan para el puntaje ([PUNTAJE.md](PUNTAJE.md)).
- ~~D1 para sociedades~~: hecho el 2026-12-28 con la Abogacía del Tesoro. Solo cubre las sociedades que se registraron allí.
- D1: la relación `TRABAJA_EN` junta los cargos de todos los meses, y el motivo los muestra como si fueran del mes de la adjudicación. En Naranjal, un proveedor figuraba en 2024 como personal de obra y recién desde 2026-11 como concejal, pero la alerta decía "concejal municipal; personal de obra". Hay que guardar el cargo por mes.
- B3: los títulos de obras por tramo difieren en el nombre del lugar ("empedrado tramo CV-10-026 10 de Mayo" y "empedrado tramo CV-10-011 Pacucua": similitud 0,45–0,5) y no se agrupan. Probar, con casos, si conviene comparar solo las palabras del objeto.
- D3: aportes de campaña del TSJE.
- D2: completar la lista de PEP con las autoridades electas del TSJE, para incluir a quienes no presentaron la DJCI.
- A4 con montos ofertados (el "porcentaje fijo sobre el ganador"): necesita una fuente con los montos de las ofertas perdedoras. Desde el 2026-12-28 hay OCR de los CCO e informes (`npm run ocr`, [FUENTES_PY.md](FUENTES_PY.md)); falta el lector de tablas.
- ~~Referencia dirigida~~: hecho el 2026-12-28 como B10, con Nueva Toledo, San Joaquín y una muestra de 30 convocantes. Falta: lectores para los formatos que no se leen (69 de 86 llamados de la muestra); ver si el mismo ganador se repite en varias alertas B10 con el mismo presupuestista (en las 9 de Nueva Toledo y San Joaquín gana William Alfonso); el RUC de CMGV Import y de CR Construcciones (Policía, 464541); buscar fuentes derivadas fuera de B10, aunque el referencial sí promedie; el espejo con más de tres fuentes; la fila de la cámara séptica de la 476140, donde el OCR corre los precios una columna; en Yguazú, 10 adjudicaciones de 2023–2025 quedan entre 1,090 y 1,099 × el estimado (ver qué permite la norma y si es un patrón de otras municipalidades). Hecho el 2026-12-28: unitario y total por fuente, la columna de la convocante, nombres del encabezado, filas que no promedian y fuentes derivadas.
- (Planteo original, a partir de Iruña y Nueva Toledo): el precio de referencia sale de presupuestos de oferentes o de contratistas habituales de la misma convocante, o la oferta ganadora es la referencia o un presupuesto por un factor constante (×1,095 en la 461292). Necesita leer los dictámenes de estimación de costos con OCR y validar cada fila con su aritmética.
- Centralidad: hoy solo es evidencia en A5 y A6. Sin casos conocidos no se sabe si una intermediación alta debería subir el nivel.
- C4: contrastar el rubro de los ítems con las categorías que declara el proveedor (`details.categories`).
- B7 cuenta todas las protestas; en el puntaje pesa poco (4 puntos) y suma junto con las demás señales de la licitación ([PUNTAJE.md](PUNTAJE.md)).
