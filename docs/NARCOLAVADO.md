# Narcolavado: ampliar un caso conocido

Código: `src/casos/ampliar.ts`, `src/etl/fuentes/mades.ts` y `scripts/ampliar-caso.ts`. **No es un dominio ni un detector.** No suma puntaje ni escribe en el grafo.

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
| Contratos | Grafo de la DNCP | Por RUC: ofertas, adjudicaciones, convocantes, alertas y listas. Además, por nombre: **empresas cuyo contacto en el OCDS se llama como la semilla** |
| Funcionarios | Grafo (SFP) | Por cédula |
| Proyectos rurales | MADES | Por nombre: el proponente debe contener todas las palabras del nombre |

Las sociedades son RUC desde 80.000.000. Entre 50 y 80 millones hay personas extranjeras.

## Límites

- Todo cruce por nombre es una **coincidencia sin confirmar**, también el «nombre único» del padrón. Antes de usarlo: la cédula en la imputación, el expediente o la escritura.
- Una imputación no es una condena. Los otros miembros de una empresa no tienen que ver con el caso por figurar en ella.
- Los nombres de dos palabras («Alberto Koube») no se identifican: hay demasiados homónimos.

## Resultados (2026-12-28)

| Caso | Semillas | Identificadas por nombre único | Hallazgos |
|---|---|---|---|
| A Ultranza Py | 4 RUC y 13 nombres | 9 | Grupo Tapyracuai: contacto en la DNCP «Alberto Koube Ayala», 7 adjudicaciones. Un acusado aparece como beneficiario final de una empresa de granos (sin confirmar) |
| Pavo Real | 41 nombres | 26 | Una empresa de materiales con contacto en la DNCP a nombre de dos imputados: 9 adjudicaciones de una municipalidad, la mayor parte en 2024 y 2026, **después** de la imputación, y sin alertas. Otra con contacto a nombre de un imputado. Dos imputados con proyectos en el MADES (ganadería y cantera) |

El detalle, con nombres, está en `data/casos/a-ultranza/` y `data/casos/pavo-real/`.
