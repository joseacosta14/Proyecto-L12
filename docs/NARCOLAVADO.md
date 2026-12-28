# Narcolavado: ampliar un caso conocido

Código: `src/casos/ampliar.ts`, `src/etl/fuentes/mades.ts`, `scripts/ampliar-caso.ts` y, para la vigilancia, `src/casos/vigilancia.ts`. **No es un dominio ni un detector.** No suma puntaje ni escribe en el grafo.

## Por qué no es un dominio con puntaje

Se evaluó un dominio que buscara en todo el país empresas de fachada en rubros sin relación, escribanos o contadores que conectan sociedades, testaferros y cercanía a personas sancionadas. Primero se revisaron las fuentes ([FUENTES_PY.md](FUENTES_PY.md), «Fuentes para narcolavado») y después se probaron tres casos con acusación pública (A Ultranza Py, Pavo Real y Berilo 2.0):

- La **Abogacía** no tiene a los dueños. En los tres casos, ni las empresas ni los imputados aparecen como socios o beneficiarios finales: de 41 imputados de Pavo Real, ninguno. Solo el 31 % de las sociedades del registro tiene alguna persona cargada.
- La **Gaceta Oficial** publica unas 10 constituciones de sociedades por año: no alcanza para encontrar a los escribanos que conectan sociedades.
- No hay **comercio exterior por empresa**, ni registros de **ganado o tierras** por titular, ni **causas de narcotráfico** con cédula.

Con esos datos, un detector nacional no habría señalado ninguno de los tres casos. Lo que sí funcionó fue partir de los nombres de una imputación y seguirlos por el padrón de RUC, la Abogacía, la DNCP y el MADES.

## Uso

```bash
npm run caso:ampliar -- data/casos/<caso> [--sin-mades]
```

`data/casos/<caso>/semillas.txt` tiene una semilla por línea: un nombre, o un RUC o cédula. Lo que sigue a `#` es la fuente de la semilla. Salida: `ficha.md` y `ficha.json` en la misma carpeta, más las respuestas del MADES en `mades/`, para no repetir consultas. `data/casos/` está fuera de git.

## Qué cruza

| Paso | Fuente | Cómo |
|---|---|---|
| Identificar | Padrón de RUC (`data/raw/set/`) | Un nombre lleva a un documento solo si **un único** contribuyente se llama exactamente así (tres palabras o más; el RUC de una persona física es su cédula). Con homónimos o coincidencias parciales no se sigue |
| Empresas | Abogacía | Por cédula: dónde es socio, beneficiario final o directivo (síndicos incluidos), y **un paso más**: los otros miembros de esas empresas. Sin cédula, solo se muestran las filas con el mismo nombre |
| Sociedades hermanas | Abogacía (ficha de inscripción) | Para cada sociedad del caso, las que tienen **el mismo correo de inscripción** o **una palabra rara del nombre** en común (en 10 sociedades o menos). La palabra sola no alcanza: hace falta además un RUC casi seguido (20 o menos de diferencia) o una inscripción en el Registro Público con 90 días o menos de diferencia. Un correo de más de 10 sociedades es de un estudio contable, una escribanía o una fiduciaria y no se usa. Un solo paso: no se buscan las hermanas de las hermanas |
| Contratos | Grafo de la DNCP | Por RUC: ofertas, adjudicaciones, convocantes, alertas y listas. Además, por nombre: **empresas cuyo contacto en el OCDS se llama como la semilla** |
| Funcionarios | Grafo (SFP) | Por cédula |
| Proyectos rurales | MADES | Por nombre: el proponente debe contener todas las palabras del nombre |

Las sociedades son RUC desde 80.000.000. Entre 50 y 80 millones hay personas extranjeras.

## Vigilancia de proveedores vinculados

`npm run vigilar` sigue en la DNCP a los proveedores de una ficha. En `data/casos/vigilancia.json`:

```json
"casos": ["data/casos/pavo-real", { "carpeta": "data/casos/a-ultranza", "desde": "2025-01-01" }]
```

Código: `src/casos/vigilancia.ts`. No busca nada nuevo: toma de `ficha.json` los vínculos que la ficha ya identificó y avisa cuando esos RUC ofertan o ganan (`tender.tenderers.id` y `awards.suppliers.id`). Cada proveedor sale en el informe con su vínculo y su fuerza:

| Fuerza | Qué entra |
|---|---|
| Documento | La semilla dada por RUC o cédula, y las empresas donde figura en la Abogacía por esa cédula |
| Sin confirmar | Lo mismo para una semilla identificada por nombre único en el padrón (la persona física también, porque puede ser proveedora), y las empresas cuyo contacto en el OCDS se llama como una semilla |
| Hermana | Las sociedades hermanas **con el mismo correo** de una empresa de las filas de arriba. Las que solo comparten una palabra del nombre no se vigilan, ni las hermanas de las hermanas |

Las semillas con homónimos o coincidencias parciales no aportan proveedores por cédula. Con las fichas del 2026-12-28: 33 proveedores en Pavo Real (30 sin confirmar, 3 hermanas) y 14 en A Ultranza (4 por documento). Cada proveedor son dos consultas a la API, así que la corrida tarda varios minutos. Una novedad aquí **no es una alerta**: dice que alguien vinculado a un caso volvió a contratar con el Estado, para revisarlo a mano.

## Límites

- Todo cruce por nombre es una **coincidencia sin confirmar**, también el «nombre único» del padrón. Antes de usarlo: la cédula en la imputación, el expediente o la escritura.
- Una imputación no es una condena. Los otros miembros de una empresa no tienen que ver con el caso por figurar en ella.
- Los nombres de dos palabras («Alberto Koube») no se identifican: hay demasiados homónimos.
- Las **sociedades hermanas** usan datos que tienen casi todas las sociedades del registro, también el 69 % sin personas cargadas. Pero muchas familias arman grupos legítimos de la misma forma: en todo el registro hay 223 grupos de dos o más sociedades con el mismo correo y una palabra del nombre en común o RUC casi seguidos, 78 de ellos con cuatro o más, y 16 de esos con alguna proveedora del Estado (medición del 2026-12-28). Es contexto para un caso conocido, no una señal.

## Resultados (2026-12-28)

| Caso | Semillas | Identificadas por nombre único | Hallazgos |
|---|---|---|---|
| A Ultranza Py | 4 RUC y 13 nombres | 9 | Grupo Tapyracuai: contacto en la DNCP «Alberto Koube Ayala», 7 adjudicaciones. Un acusado aparece como beneficiario final de una empresa de granos (sin confirmar) |
| Pavo Real | 41 nombres | 26 | Una empresa de materiales con contacto en la DNCP a nombre de dos imputados: 9 adjudicaciones de una municipalidad, la mayor parte en 2024 y 2026, **después** de la imputación, y sin alertas. Es una de cuatro sociedades hermanas con el mismo correo, inscriptas juntas en 2019 (materiales, logística, inmobiliaria y cantera), más una cerámica con el mismo nombre. Otra con contacto a nombre de un imputado. Dos imputados con proyectos en el MADES (ganadería y cantera) |

El detalle, con nombres, está en `data/casos/a-ultranza/` y `data/casos/pavo-real/`.
