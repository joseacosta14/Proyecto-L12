# Fuentes además del OCDS (Fases 6 y 7)

Cada fuente entra al grafo por su propio script de carga. Todas son idempotentes, guardan su `fuente` y su fecha de carga, y **solo cruzan con lo que ya está en el grafo**: no se guardan los dos millones de contribuyentes de la SET ni la nómina pública completa.

| Fuente | Script | Qué aporta | Estado |
|---|---|---|---|
| DNIT (ex SET): listado de RUC | `npm run ingest:set` | Razón social oficial, estado del RUC y verificación del DV | ✅ listado del 2026-12-01 |
| Abogacía del Tesoro: socios, directivos y beneficiarios finales | `npm run ingest:abogacia` | Quién es dueño o directivo de cada sociedad, por cédula | ✅ act. 2025-07-08: 7.283 vínculos de ~1.200 empresas del grafo |
| SFP: nómina de funcionarios | `npm run ingest:sfp` | Quién figura en la nómina de qué entidad, qué mes y con qué cargo | ✅ 2021-11 a 2026-11 (2021-11 a 2023-12 cargados el 2026-12-27: D1 pasó de 149 a 310 alertas) |
| DNCP: proveedores sancionados | `npm run ingest:sanciones` | Inhabilitaciones y amonestaciones con sus fechas | ✅ bajadas de la API v3 el 2026-12-27 (2.427 sanciones; 2.265 de 1.398 empresas del grafo) |
| Contraloría: declaraciones juradas de intereses (DJCI) | `npm run descargar:djci` y `npm run ingest:djci` | Cargos públicos con fechas, comités de evaluación, vínculos con empresas propios y de familiares | ✅ 2023 a 2026-12 |
| DNCP: pagos de los contratos (en el OCDS) | `npm run ingest -- <archivo> --solo pagos` | Lo pagado y facturado a cada proveedor por adjudicación, multas y demora del pago | ✅ 2011–2026, cargado el 2026-12-28 |
| TSJE: autoridades electas y financiamiento político | — | PEP electos, aportes de campaña | ❌ el sitio bloquea los accesos automáticos |

## DNIT (ex SET): listado de RUC

- **Origen:** [Listado de RUC con sus equivalencias](https://www.dnit.gov.py/web/portal-institucional/listado-de-ruc-con-sus-equivalencias) (`set.gov.py` redirige a `dnit.gov.py`). Diez zips, `ruc0.zip` a `ruc9.zip` (unos 45 MB en total), que se actualizan cada mes.
- **Formato:** un `.txt` en UTF-8 por zip, una línea por contribuyente: `número|razón social|DV|RUC anterior|estado|`. Las personas físicas vienen como `APELLIDOS, NOMBRES`.
- **Estados vistos:** `ACTIVO`, `SUSPENSION TEMPORAL`, `BLOQUEADO`, `CANCELADO`.
- **No trae** fecha de constitución, de inscripción, actividad, representantes ni socios. Por eso C1 sigue sin nivel alto.
- **En el grafo:** `Empresa.razon_social_set`, `estado_set`, `dv_set`, `dv_coincide_set`, `en_listado_set` (`false` si un RUC numérico no aparece), `fuente_set`.

```bash
# los enlaces cambian con cada actualización: copiarlos de la página
mkdir -p data/raw/set
npm run ingest:set -- data/raw/set/ruc*.zip
```

Resultado con el listado del 2026-12-01 sobre las 6.948 empresas con RUC numérico: 6.946 en el listado (6.222 activas, 456 con suspensión temporal, 173 bloqueadas, 95 canceladas), 2 ausentes y 1 con el DV distinto del de la DNCP. El estado es el **actual**, no el que tenía la empresa cuando ganó: no sirve por sí solo como señal.

## SFP: nómina de funcionarios

- **Origen:** [datos.sfp.gov.py](https://datos.sfp.gov.py/data/funcionarios/download). El listado de archivos está en `https://datos.sfp.gov.py/list/data` y cada mes en `https://datos.sfp.gov.py/data/funcionarios_AAAA_M.csv.zip` (unos 20 MB; 200 MB descomprimido). La página de descarga tiene un captcha, pero los archivos se bajan directo.
- **Certificado:** el servidor no envía el certificado intermedio (GlobalSign RSA OV SSL CA 2018) y `curl` falla. Hay que agregarlo a mano, no desactivar la verificación:

```bash
curl -sS -o gs.crt http://secure.globalsign.com/cacert/gsrsaovsslca2018.crt
openssl x509 -inform der -in gs.crt -out gs.pem
cat /etc/ssl/certs/ca-certificates.crt gs.pem > ca-sfp.pem
mkdir -p data/raw/sfp
curl --cacert ca-sfp.pem -o data/raw/sfp/funcionarios_2026_11.csv.zip https://datos.sfp.gov.py/data/funcionarios_2026_11.csv.zip
npm run ingest:sfp -- data/raw/sfp/funcionarios_*.csv.zip
```

- **Formato:** CSV en **Latin-1**, con comillas (hay nombres con comas). Una fila por funcionario, entidad y concepto de pago (sueldo, viático, horas extra…): una persona tiene varias filas por mes. Columnas usadas: `anho`, `mes`, `nivel`, `entidad`, `oee`, sus descripciones, `documento`, `nombres`, `apellidos`, `estado` (`PERMANENTE`, `CONTRATADO`, `COMISIONADO`), `cargo`.
- **Cargos vacantes:** vienen con documento `VAC2424005` y nombre `VACANTE VACANTE` (unas 12.000 filas por mes). Se descartan: solo se aceptan documentos numéricos.
- **Lo que no se guarda:** salarios, fecha de nacimiento, correo, profesión, discapacidad. De cada persona del grafo solo quedan los meses, cargos y tipos de vínculo con cada entidad.
- **Cobertura irregular:** no todas las entidades informan todos los meses. La nómina de 2026-11 tiene 76 entidades y la de 2024-01, 126 (faltan, por ejemplo, Salud y Obras Públicas en 2026-11). Por eso cada `EntidadPublica` guarda en `meses_sfp` los meses en que la SFP publicó su nómina, y D1 avisa cuando falta la nómina del mes de una adjudicación.
- **En el grafo:**
  - `(:EntidadPublica {codigo, nombre_sfp, nivel, nivel_nombre, meses_sfp})`
  - `(:Persona)-[:TRABAJA_EN {meses, desde, hasta, cargos, estados, oees, nombre_sfp}]->(:EntidadPublica)`, solo para cédulas que ya están en el grafo (hoy, los titulares de RUC de persona física). Los meses se suman a los ya cargados. Un proveedor nuevo se cruza al volver a correr la carga.
  - `(:Institucion)-[:PERTENECE_A {similitud, via}]->(:EntidadPublica)`, ver abajo.
- **Recargar desde cero:** los meses se suman, así que para rehacer el cruce después de un cambio en la carga hay que usar `--desde-cero` (borra los `TRABAJA_EN` y los meses de cada entidad).

### Cruce de instituciones de la DNCP con entidades de la SFP

El OCDS trae en cada comprador el código del Presupuesto General de la Nación (`additionalIdentifiers`, esquema `PY-PGN`, por ejemplo `2026.23.18` = año, nivel, entidad). El ETL lo guarda sin el año en `Institucion.codigos_pgn`. La SFP usa los mismos números, con tres trampas que se vieron en los datos:

1. **Municipalidades:** en la SFP el nivel 30 tiene como *entidad* el departamento y como *OEE* la municipalidad; el OCDS usa `30.<municipalidad>`. La carga usa `30.<oee>`. Unidas por el código de entidad, la Municipalidad de Concepción quedaba en el "Departamento de San Pedro".
2. **Códigos reasignados:** `23.27` fue la ANEAES y después la Comisión Nacional de la Competencia. Las municipalidades creadas en los últimos años del Chaco y Alto Paraguay (`30.227` en adelante) tienen otra numeración en la SFP.
3. **Unidades sin código:** las facultades, comandos o circunscripciones ("Facultad de Ingeniería / Universidad Nacional de Asunción") no tienen PGN propio.

Por eso el código solo no alcanza (`src/etl/fuentes/entidades.ts`):

- **`via: codigo`:** el código coincide **y** los nombres se parecen: al menos la mitad de las palabras distintivas (sin "municipalidad", "ministerio", "nacional", números romanos, etc.) del nombre más corto, o la misma clave fonética para las variantes en guaraní (Yby Yaú / YBYYAU, Avaí / ABAI).
- **`via: madre`:** una unidad sin código hereda el de su institución madre, buscada por el nombre completo después de " / ".
- **`via: nombre`:** si el código no coincide, se une a la única entidad del mismo nivel con exactamente el mismo nombre (así entran las municipalidades del Chaco y el Ministerio de Trabajo, `12.16` en el OCDS y `12.15` en la SFP).

Carga de 2024-01 a 2026-11 (`--desde-cero`): 29,3 millones de filas en unos 6 minutos, 363 entidades, 405 personas del grafo en la nómina (502 vínculos persona-entidad).

La carga lista las descartadas (mismo código y nombre distinto) para revisarlas. Con 2024–2026: 430 de 449 instituciones unidas (88 por su madre, 20 solo por nombre) y 25 descartadas. Las que quedan sin unir son entidades sin nómina publicada en la SFP (TSJE, algunas municipalidades).

## DNCP: proveedores sancionados

La DNCP publica las sanciones en el buscador de proveedores sancionados de `contrataciones.gov.py` y en su API v3. No hay copia en el OCP Data Registry y el OCDS no trae sanciones.

Desde el 2026-12-27 la API v3 responde: `npm run ingest:sanciones -- data/raw/dncp/sanciones/*.json` carga las páginas de `search/suppliers` filtradas por tipo de sanción. Cada sanción trae sus eventos; la primera "Inhabilitación Revocada" o "Habilitación del proveedor" se guarda como `levantada` (con su descripción en `levantada_motivo`). "Inhabilitación Modificada" no se usa: el período publicado ya es el modificado. Recargar desde la API actualiza los mismos nodos que el CSV.

También se puede cargar un CSV con `npm run ingest:sanciones -- archivo.csv`. Las columnas se reconocen por nombre, en cualquier orden y con coma o punto y coma (detalle y nombres alternativos en `src/etl/fuentes/sanciones.ts`):

| Columna | Obligatoria | Ejemplo |
|---|---|---|
| `ruc` | sí | `80012345-6` o `80012345` (sin DV se busca por el número) |
| `tipo` | sí | `Inhabilitación`, `Amonestación` |
| `desde` | sí | `2025-03-01` o `01/03/2025` |
| `hasta` | no | vacío = por tiempo indeterminado |
| `levantada` | no | día en que se revocó o se rehabilitó al proveedor |
| `resolucion`, `razon_social`, `motivo`, `url` | no | |

En el grafo: `(:Empresa)-[:SANCIONADA]->(:Sancion {tipo, tipo_original, desde, hasta, levantada, levantada_motivo, resolucion, motivo, fuente})`. Las filas con fechas inválidas se informan y no se cargan.

**Pendiente:** la API no trae el número de resolución de la sanción (`resolucion` queda vacío): hay que buscarlo en el portal de la DNCP para cada caso.

## Contraloría: declaraciones juradas de intereses (DJCI)

- **Origen:** [Portal de declaraciones juradas](https://portaldjbr.contraloria.gov.py/portaldjbr) de la Contraloría General de la República. El portal es una aplicación web que consulta una API JSON pública (la misma que usa la página): `…/portal-djbr/api/consultas/declaraciones-djci` lista las declaraciones (50 por página, con id, cédula, nombre y período) y `…/djci-descargarjson/<id>` devuelve cada una. `…/djci-descargarpdf/<id>` es el PDF oficial, que es el enlace que muestran las alertas.
- **Qué es:** la declaración jurada de intereses de la Ley 7089/2023 (modificada por la Ley 7236/2024), que presentan los funcionarios al asumir, al actualizar y al dejar el cargo, y también quienes integran comités de evaluación o administran contratos. Hay unas 34.600 (2023 a 2026-12).
- **Descarga:** `npm run descargar:djci` baja el índice y después cada declaración a `data/raw/contraloria/djci/<id>.json`. Va de a dos pedidos con una pausa de 300 ms (unas 2 horas y media para todo) y es reanudable: se puede cortar y volver a correr.
- **Contenido de cada declaración** (secciones de la ley):

| Sección | Qué trae | Uso |
|---|---|---|
| Datos del declarante | Cédula, nombre, motivo, fecha | Cruce por cédula con los proveedores persona física |
| A · Familiares | Parentesco y dónde trabaja cada uno (sector, entidad, ocupación). **Nombre y cédula ocultos** | Vínculos de familiares con empresas privadas |
| B · Cargos en personas jurídicas | Entidad, cargo, fechas | Vínculos propios (presidente, socio…) |
| C · Cargos públicos | Institución, cargo, fechas, acto administrativo, observación | PEP, cargos en la institución que contrata, comités |
| D · Contratos de trabajo o servicios | Contratante, cargo, fechas | Vínculos propios (accionista, empleado…) |
| E · Actividades independientes | Para quién, actividad, fechas | Vínculos propios de servicios |

- **Trampas vistas en los datos:**
  - El portal **oculta los RUC** de las empresas declaradas (`******`). El cruce es por razón social: sin la forma jurídica ("S.R.L.", "SOCIEDAD ANONIMA"…), exacta, que la tenga **una sola** empresa del grafo y que no sea genérica. No se cruzan las empresas de personas físicas (su razón social es un nombre de persona).
  - Los administradores de contratos ponen en "institución" al **proveedor** del contrato que administran y aclaran "EN REPRESENTACION DE PETROPAR". La carga toma la institución de la aclaración; ese proveedor no se toma como vínculo.
  - Los integrantes de comités de evaluación citan el llamado en la observación ("… ID 468444"). La carga lo une a la `:Licitacion` por `id_llamado`.
  - Mucha gente declara su cargo público también en las secciones B o D. Si la entidad nombra una institución y no una empresa, cuenta como cargo.
  - "NINGUNO", "0", "PROPIO", "COMERCIANTE" y parecidos se descartan.
  - La institución declarada es texto libre ("MSPBS", "IPS", "GOBERNACION DE ÑEEMBUCU", "MINISTERIO DE SALUD"). Se une a la institución de la DNCP por sigla, por el mismo nombre o por un nombre corto contenido en el oficial y del mismo tipo (ministerio, municipalidad…), solo si hay una única candidata. Un cargo en la Corte Suprema cuenta para todas sus unidades.
- **Condiciones de uso:** el portal publica la información bajo la licencia del Decreto 4064 (Ley 5282/2014, acceso a la información pública) y recuerda que la Ley 5189/2014 **prohíbe el uso comercial** de los datos publicados. Hay que citar a la Contraloría como fuente.
- **Lo que no se guarda:** fecha de nacimiento, teléfono, correo, domicilio, título, estado civil ni los nombres de los familiares (solo el parentesco). Los JSON completos quedan solo en `data/raw/`, que no se sube al repositorio.
- **Qué entra al grafo:** solo las declaraciones de personas que ya están en el grafo (proveedores persona física) o que declaran un vínculo con una empresa del grafo.
  - `(:Persona {documento, nombre_djci, pep_djci})-[:PRESENTO]->(:DeclaracionJurada {id: "DJCI-<id>", motivo, fecha_presentacion, url, pep, cargos_pep, cargos_json})`
  - `(:DeclaracionJurada)-[:DECLARA_VINCULO {seccion, rol, rol_tipo, parentesco, desde, hasta, nombre_declarado, palabras}]->(:Empresa)`
  - `(:DeclaracionJurada)-[:DECLARA_CARGO {cargo, desde, hasta, pep, contrataciones}]->(:Institucion)`
  - `(:DeclaracionJurada)-[:DECLARA_COMITE {cargo, desde, hasta}]->(:Licitacion)`
  - `cargos_json` guarda todos los cargos (también los de instituciones que no se pudieron unir), con las instituciones de la DNCP de cada uno.
- **Recarga:** cada corrida de `ingest:djci` borra lo de la DJCI y lo vuelve a crear. Si se cargan nuevos años del OCDS, hay que volver a correrla.

```bash
npm run descargar:djci            # unas 2 h y media la primera vez; reanudable
npm run ingest:djci
npm run detect -- --solo D2,D4,D5
```

La Contraloría también publica las declaraciones juradas de **bienes y rentas** (`declaraciones-djb`, 1,87 millones desde los años 90, muchas solo en PDF escaneado). Traen patrimonio, ingresos y la institución del cargo, no vínculos con empresas: no se usan por ahora.

## DNCP: pagos de los contratos

- **Origen:** el mismo OCDS del OCP Data Registry (`data/raw/ocp-63/`), en `contracts[].implementation.transactions`. Cada pago trae cobrador (RUC), pagador, fecha, monto, sistema (`SIAF` del Ministerio de Hacienda o `SICP` de la DNCP), factura con fecha y monto, y retenciones (IVA, renta, multa, retención DNCP, reparo).
- **Cobertura:** 1.782.770 transacciones en 162.539 contratos de 2011 a 2026. La API de Hacienda trae las obligaciones solo hasta 2018: el OCDS cubre también 2019–2026.
- **Carga:** `npm run ingest -- data/raw/ocp-63/AAAA.jsonl.gz --solo pagos`, unos 3 minutos los 16 años. Recarga las adjudicaciones con sus contratos y los pagos, sin tocar lo demás.
- **En el grafo:**
  - `Adjudicacion.n_contratos`, `monto_contratado`, `monto_enmiendas`, `moneda_contrato`: los contratos de la adjudicación, por `awardID`.
  - `(:Empresa)-[:COBRO {monto, monto_facturado, monedas, n_pagos, n_facturas, primer_pago, ultimo_pago, multas, dias_pago_mediana, contratos}]->(:Adjudicacion)`: 162.480 relaciones. Si el cobrador no está en el grafo, se crea con el nombre del pago.
- **Trampas de los datos** (detalle en `src/etl/ocds/pagos.ts`):
  - **El mismo pago en los dos sistemas,** con la factura escrita distinto ("001-002-0008734" y "8734", a veces con errores de tipeo). Cada sistema se suma por separado y queda el que más pagó: se cuenta de menos, nunca de más.
  - **Pagos repetidos** en un mismo sistema, con otro id pero la misma factura, fecha y monto (8.653). Se cuentan una vez.
  - **El pago no es la factura.** Según el año, `value` es el monto de la factura, el monto menos retenciones, o más que la factura (1,87 veces en el llamado 417213). Por eso se guarda también lo facturado.
  - **Moneda.** 167 contratos tienen pagos en otra moneda, y hay contratos en dólares rotulados como guaraníes (cocientes de ~7.500).
- **Qué habilita:** B9 (pagado sobre lo contratado). Las multas (12.258 relaciones con multa retenida) y la demora entre factura y pago quedan cargadas para usarlas después. Las multas pueden servir para calibrar (incumplimientos), y la demora para ver si alguien cobra más rápido que el resto.

## TSJE: autoridades electas y financiamiento político

`tsje.gov.py` responde 403 (firewall de Sucuri) a los accesos automáticos desde la máquina de desarrollo, y los subdominios de datos no responden. No se intentó esquivar el bloqueo. Mientras tanto, D2 toma el carácter de PEP del cargo que cada persona declaró en su DJCI, y D3 (donante adjudicado) queda pendiente. Cuando se tenga acceso (o archivos bajados desde otra red), hay que cargar:

- autoridades electas y sus períodos, para completar la lista de PEP con quienes no presentaron la DJCI;
- aportes a campañas y partidos (rendición de cuentas de la financiación política), para D3.

## DNCP: vigilancia de procesos

`npm run vigilar -- [data/casos/vigilancia.json]` compara la API v3 con la corrida anterior y avisa si hay procesos nuevos o con movimiento. Hay tres tipos de seguimiento:

- `busquedas`: filtros de `search/processes`. Funcionan `tender.tenderers.id=PY-RUC-<ruc>`, `awards.suppliers.id=PY-RUC-<ruc>` y `tender.procuringEntity.name=<texto>`. Se lee la primera página de 50 resultados, que la API ordena del movimiento más reciente al más viejo.
- `procesos`: registros completos por ocid. Se comparan las adjudicaciones, los contratos, las enmiendas y los pagos publicados.
- `casos`: carpetas de casos conocidos con `ficha.json` (`npm run caso:ampliar`). Se vigilan las ofertas y adjudicaciones de los proveedores vinculados al caso. Ver [NARCOLAVADO.md](NARCOLAVADO.md#vigilancia-de-proveedores-vinculados).

La configuración y el estado van en `data/casos/` (fuera de git), y los informes en `data/casos/vigilancia/`. Si la API falla, la corrida no actualiza el estado de lo que no pudo leer. El formato completo está al inicio de `scripts/vigilar-dncp.ts`.
