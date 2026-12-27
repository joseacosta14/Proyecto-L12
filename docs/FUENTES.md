# Fuentes además del OCDS (Fase 6)

Cada fuente entra al grafo por su propio script de carga. Todas son idempotentes, guardan su `fuente` y su fecha de carga, y **solo cruzan con lo que ya está en el grafo**: no se guardan los dos millones de contribuyentes de la SET ni la nómina pública completa.

| Fuente | Script | Qué aporta | Estado |
|---|---|---|---|
| DNIT (ex SET): listado de RUC | `npm run ingest:set` | Razón social oficial, estado del RUC y verificación del DV | ✅ listado del 2026-12-01 |
| SFP: nómina de funcionarios | `npm run ingest:sfp` | Quién figura en la nómina de qué entidad, qué mes y con qué cargo | ✅ 2024-01 a 2026-11 |
| DNCP: proveedores sancionados | `npm run ingest:sanciones` | Inhabilitaciones y amonestaciones con sus fechas | ⏳ el sitio de la DNCP no responde desde la máquina de desarrollo |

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

La DNCP publica las sanciones en el buscador de proveedores sancionados de `contrataciones.gov.py`, que no responde desde la máquina de desarrollo (tampoco la API v3). No hay copia en el OCP Data Registry y el OCDS no trae sanciones. `datos.gov.py` estaba en mantenimiento al buscar una alternativa (2026-12-27).

Mientras tanto, `npm run ingest:sanciones -- archivo.csv` carga un CSV exportado a mano desde otra red. Las columnas se reconocen por nombre, en cualquier orden y con coma o punto y coma (detalle y nombres alternativos en `src/etl/fuentes/sanciones.ts`):

| Columna | Obligatoria | Ejemplo |
|---|---|---|
| `ruc` | sí | `80012345-6` o `80012345` (sin DV se busca por el número) |
| `tipo` | sí | `Inhabilitación`, `Amonestación` |
| `desde` | sí | `2025-03-01` o `01/03/2025` |
| `hasta` | no | vacío = por tiempo indeterminado |
| `resolucion`, `razon_social`, `motivo`, `url` | no | |

En el grafo: `(:Empresa)-[:SANCIONADA]->(:Sancion {tipo, tipo_original, desde, hasta, resolucion, motivo, fuente})`. Las filas con fechas inválidas se informan y no se cargan.

**Pendiente:** el formato real del buscador de la DNCP no se pudo ver. Cuando se tenga acceso, comprobar que sus columnas coinciden con los nombres aceptados (o agregarlos a `ALIAS`) y, si el buscador tiene API, bajar las sanciones directamente.
