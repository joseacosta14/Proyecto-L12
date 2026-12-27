# Detectores de señales de riesgo

Una alerta **no es una acusación**. Indica que un patrón aparece en los datos, con la evidencia que lo activa y los motivos de su nivel, para que una persona decida si vale la pena investigarlo. Toda alerta debe poder explicarse leyendo sus `motivos` y su `evidencia`.

Código: `src/detectores/`. Cada detector tiene una consulta Cypher que extrae los datos y una función pura (`alertaA1`, `alertaA2`, `alertaA5`) que asigna el nivel y escribe los motivos. Las funciones puras son las que se prueban en `test/detectores.test.ts`. Los umbrales son parámetros (`PARAMETROS_A1`, etc.) y cualquier cambio debe quedar anotado aquí.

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

## Pendiente

- Tabla de códigos de localidad: la ciudad `"1000"` en lugar de "Asunción" separa direcciones iguales (falso negativo en A1 y A5).
- Calibrar los umbrales contra casos públicos conocidos (sanciones de la DNCP, causas judiciales), como prevé la Fase 9.
