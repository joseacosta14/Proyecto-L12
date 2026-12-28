# Bases de datos públicas de Paraguay para compras públicas y lavado de dinero

Relevamiento del 2026-12-27. Para cada fuente se probó el acceso desde la máquina de desarrollo con una consulta automática normal (sin esquivar bloqueos). "Responde" quiere decir que se pudo bajar o consultar ese día. Cómo se cargan las fuentes que ya están integradas: [FUENTES.md](FUENTES.md).

## Para qué sirve cada fuente en el puntaje

El puntaje mejora de tres formas distintas, y cada fuente aporta a una o más de ellas:

1. **Verdad de referencia (calibración).** Casos con una decisión oficial: sanciones, informes de auditoría, imputaciones. Sin ellos no se puede medir cuánto acierta el sistema ni ajustar los pesos ([PUNTAJE.md](PUNTAJE.md)). Es lo que más falta.
2. **Cruces por documento en lugar de por nombre.** Hoy varios vínculos se infieren por razón social (D2, D4, D5). Las fuentes con cédula y RUC convierten coincidencias dudosas en coincidencias exactas y bajan los falsos positivos.
3. **Señales nuevas.** Datos que permiten detectores que hoy no existen: pagos frente a lo adjudicado, socios compartidos, donantes, patrimonio de los funcionarios.

## Resumen

| Prioridad | Fuente | Acceso | Aporta a | Estado |
|---|---|---|---|---|
| 1 | Abogacía del Tesoro: socios, directivos y beneficiarios finales | ✅ CSV abiertos | Cruces por cédula, señales nuevas (A1, D1 para sociedades, D5) | Cargado con `npm run ingest:abogacia` (A1, A5, vínculos de co-ofertas, D1 para sociedades y D2/D5 por cédula) |
| 1 | Ministerio de Hacienda: obligaciones y pagos por RUC y por llamado | ✅ API, usuario anónimo | Señal nueva (pagado frente a adjudicado), historia de D1 | Probado, sin cargar. Los pagos 2011–2026 se cargaron del OCDS de la DNCP (B9, 2026-12-28): Hacienda queda para la nómina 2013–2023 |
| 1 | DNCP: proveedores sancionados | ✅ API v3 sin token (`search/suppliers?details.sanctions.type=…`), desde el 2026-12-27 | Calibración, C3 | Cargadas: 2.427 sanciones de 1.514 proveedores (`data/raw/dncp/sanciones/`) |
| 2 | Hacienda: nómina de funcionarios desde 2013 | ✅ API anónima | D1 antes de 2024 (la SFP cubre 2024–2026) | Probado, sin cargar |
| 2 | Congreso: legisladores actuales e históricos | ✅ datos.congreso.gov.py, también vía OpenSanctions | PEP sin depender del TSJE (D2, D4) | Sin cargar |
| 2 | OpenSanctions: sanciones internacionales, inhabilitados de bancos multilaterales, PEP | ✅ descarga en bloque (uso no comercial) | AML (L6), proveedores inhabilitados por el BID y el Banco Mundial | ✅ OFAC, BID y Banco Mundial cargadas el 2026-12-28 (`npm run ingest:listas`) |
| 2 | Contraloría: declaraciones de bienes y rentas | ✅ misma API que la DJCI | AML: crecimiento patrimonial de funcionarios proveedores o PEP | Sin usar |
| 2 | Contraloría: informes de auditoría | ❓ PDF sueltos, sin catálogo abierto | Calibración | Carga manual de casos |
| 3 | Rindiendo Cuentas (MEF): proyectos de inversión pública por territorio | ✅ CSV abiertos | Contexto de obras (avance financiero frente a físico) | Sin cargar |
| 3 | DNIT: morosos y comercios inhabilitados por sanción tributaria | ❓ listas en el portal; formato por ver | C1, empresas de fachada | Por verificar |
| 3 | Poder Judicial y Ministerio Público: causas | ❓ consulta por expediente; el sitio del Ministerio Público no responde | Calibración | Carga manual de casos |
| — | TSJE: autoridades electas y financiamiento político (ONAFIP) | ❌ 403 del firewall | D3, PEP completo | Ver más abajo |
| — | SEPRELAD: lista de PEP | ❌ no es pública | — | Los sujetos obligados la arman con otras fuentes |

## Fuentes con acceso confirmado

### Abogacía del Tesoro: registro de beneficiarios finales

- **Origen:** [datos.abogacia.gov.py](https://datos.abogacia.gov.py/#/), registro administrativo de personas y estructuras jurídicas y de beneficiarios finales (Ley 6446/2019). Sigue el estándar de [Open Ownership](http://standard.openownership.org/en/0.2.0/). Licencia del Decreto 4064/2015.
- **Archivos** (CSV con `;`, codificación Latin-1, en `https://datos.abogacia.gov.py/assets/docs/`). Última actualización: 2025-07-08.

| Archivo | Filas | Qué trae |
|---|---|---|
| `entidad-full.csv` | 33.786 | Personas jurídicas: RUC (sin DV), denominación, tipo, inscripción, capital, domicilio, correo |
| `socios-full.csv` | 11.993 | Socios con tipo y número de documento, participación y votos |
| `directivos-full.csv` | 26.042 | Directivos con documento, cargo, fecha de asunción y vigencia |
| `beneficiario-final-full.csv` | 21.560 | Beneficiarios finales con documento, nacionalidad, % de participación y cadena de control |

- **Cobertura frente al grafo** (empresas jurídicas con adjudicaciones de 2011 a 2026, cruce por RUC sin DV):
  - inscripción: 3.445 de 6.455 empresas (61 % del monto adjudicado);
  - directivos: 985 empresas (17 % del monto);
  - beneficiarios finales: 943 empresas (18 % del monto);
  - socios: 415 empresas (6 % del monto).
- **Qué habilita:**
  - **D1 para sociedades:** un socio, directivo o beneficiario final que figura en la nómina de la institución que contrata, por cédula. Hecho el 2026-12-28.
  - **A1 por personas:** oferentes de una misma licitación con un socio o beneficiario final en común (hoy A1 solo ve direcciones, contactos y representantes del OCDS).
  - **D5 por cédula:** la DJCI oculta los RUC; si el declarante es socio o directivo de la empresa según la Abogacía, el vínculo deja de depender del nombre. Hecho el 2026-12-28.
  - **AML (L5 y L6):** beneficiarios finales extranjeros, cadenas de control largas, capital integrado muy bajo frente a lo que adjudica (posible empresa de fachada).
- **Límites:** la cobertura es parcial porque muchas sociedades no cumplieron con el registro. Que una empresa no aparezca no prueba nada. Los archivos `full` traen domicilios y documentos de personas: se usan solo para el cruce y no se publican.

### Ministerio de Hacienda: API de datos abiertos

- **Origen:** [API v2](https://datos.hacienda.gov.py/odmh-api-v2/api-docs/) (Swagger en `…/odmh-api-v2/rest/swagger.json`). Sin registro hay un usuario anónimo con un límite de 240 pedidos por minuto (cabeceras `X-Rate-Limit-*`). Con registro (lo hace el usuario en el portal) el límite es mayor. La página de descargas en bloque (`/data`) está detrás de un desafío de Cloudflare: no se usa.
- **Conjuntos útiles:**

| Servicio | Qué trae | Años con datos (prueba del 2026-12-27) |
|---|---|---|
| `pagos/obligacion` | Obligaciones de pago: RUC y razón social del proveedor, monto, factura, **código de contratación de la DNCP** y enlace al OCDS | 2011 a 2018 (704.428 registros); de 2019 en adelante devuelve 0 |
| `pagos/ot`, `pagos/str` | Órdenes y solicitudes de transferencia por RUC | Por verificar |
| `nomina/cabecera`, `nomina/detalle` | Nómina de funcionarios por mes, con cédula y monto devengado | 2013 a 2025 (unos 300.000 por mes) |
| `pgn/*` | Presupuesto por entidad y objeto del gasto | Desde 2011 |
| `ocds/release-package/{id_llamado}` | OCDS por llamado | No devolvió datos en la prueba |

- **Qué habilita:**
  - **Pagado frente a adjudicado (nuevo detector):** pagos a un proveedor en un llamado que superan lo adjudicado más las ampliaciones. También pagos a un RUC sin adjudicación en ese llamado, o pagos muy rápidos o muy concentrados a fin de año.
  - **D1 antes de 2024:** la nómina de Hacienda cubre 2013–2025 y la de la SFP solo 2024–2026. Con el histórico OCDS cargado (Fase 12), D1 puede mirar once años más.
- **Límites:** las obligaciones por API llegan solo hasta 2018. Hay que confirmar si los años siguientes están en la descarga en bloque y pedirlos por la vía formal si no.

### Congreso Nacional

- [datos.congreso.gov.py](https://www.bacn.gov.py/noticias/4396/datos-abiertos-legislativos) (SILpy) responde. OpenSanctions publica una copia estructurada: [py_congreso](https://www.opensanctions.org/datasets/py_congreso/), con 1.176 legisladores actuales e históricos y fuente oficial en el Congreso.
- **Qué habilita:** D2 y D4 con los legisladores que no presentaron la DJCI, sin pasar por el TSJE. Solo cuenta un cruce por cédula; si la fuente no trae cédula, el nombre sirve para orientar la búsqueda, no como evidencia.

### OpenSanctions

- Descarga en bloque gratuita para uso no comercial ([Paraguay en OpenSanctions](https://www.opensanctions.org:443/countries/py/)). Reúne listas de sanciones (ONU, OFAC, UE), inhabilitados del Banco Mundial y del BID, y PEP de fuentes públicas. Para Paraguay, la colección de PEP casi no tiene fuentes paraguayas.
- **Qué habilita:** en AML, cruzar clientes con listas de sanciones (señal fuerte). En compras, proveedores inhabilitados por un banco multilateral que ganan proyectos financiados por ese mismo banco.

### Contraloría: declaraciones juradas de bienes y rentas

- Misma API pública que la DJCI (`declaraciones-djb`), con unos 1,87 millones de declaraciones desde los años 90 ([FUENTES.md](FUENTES.md)). Muchas son PDF escaneados.
- **Qué habilita:** en AML, el crecimiento patrimonial de un funcionario que es proveedor, PEP vinculado o integrante de comité, frente a sus ingresos declarados. Requiere extraer cifras de PDF: es trabajo grande y con errores, así que conviene empezar por las declaraciones en formato de datos.

### Rindiendo Cuentas (Ministerio de Economía y Finanzas)

- [rindiendocuentas.gov.py/DatosAbiertos](https://rindiendocuentas.gov.py/DatosAbiertos): CSV y XLSX con diccionario. Traen proyectos de inversión (código SNIP, entidad ejecutora, costo total, avance financiero), proyectos por territorio, fuentes de financiamiento, presupuesto e indicadores del PGN.
- **Qué habilita:** contexto para obras. Por ejemplo, un proyecto con avance financiero alto y una licitación ampliada varias veces, o la concentración de obras por municipio y proveedor. No trae proveedores ni RUC: se une a la DNCP por entidad y por nombre del proyecto, con cuidado.

### DNCP: documentos escaneados (OCR)

- El 64 % de los PDF bajados de la DNCP (388 de 605 al 2026-12-28) no tiene capa de texto. Ahí están los datos que el OCDS no trae: los precios por ítem de las ofertas perdedoras (CCO, informe de evaluación) y los presupuestos con que la UOC arma el precio de referencia (dictamen de estimación de costos).
- `npm run ocr` (tesseract 5 en español, 300 dpi, `--psm 4`) los pasa a texto. Ver el [README](../README.md).
- **Prueba con la 461292 (Nueva Toledo, 2026-12-28):** de la planilla de comparación de precios del dictamen se leyeron 27 de 32 filas. En 26 de ellas cierra la cuenta (el precio referencial es el promedio de los tres precios y el total es la cantidad por ese precio). Los 27 precios de CSE Ingeniería coinciden con el presupuesto original, que tiene texto. Errores vistos: un precio mal leído (56.000 por 26.100), "ID" leído como "1D", un total cortado ("3.164.00(") y 5 filas partidas en dos renglones. Conclusión: los dígitos se leen bien, pero cada fila hay que validarla con la aritmética del propio documento antes de usarla como evidencia, y siempre cotejar con el escaneo lo que vaya a un expediente.

## Fuentes sin acceso automático

### DNCP: sanciones

`contrataciones.gov.py` no responde desde esta máquina, con ningún método (probablemente se bloquea la red de origen). Cada proveedor sancionado tiene una página con su historial exportable a CSV, y la búsqueda de proveedores también exporta. Opciones:

- bajar el listado desde un navegador en otra red y cargarlo con `npm run ingest:sanciones`;
- pedir el listado completo por la [vía de acceso a la información pública](https://informacionpublica.paraguay.gov.py/) (Ley 5282/2014), que sí responde.

Es la fuente más importante para calibrar: cada sanción es un caso con decisión oficial.

### TSJE: autoridades electas y financiamiento político

- `tsje.gov.py` y `onafip.tsje.gov.py` (el Observatorio Nacional de Financiamiento Político) responden **403**: un firewall (Sucuri) rechaza los accesos automáticos. El firewall es una protección del sitio, y pasarlo con trucos sería esquivar una medida de seguridad, aunque los datos sean públicos. **No se intentó.** Además, el TSJE limita la apertura de algunos datos de financiamiento ([TEDIC](https://www.tedic.org/wp-content/uploads/2024/04/PolicyBrief.pdf)).
- **Qué hay en ONAFIP** (revisado el 2026-12-27 desde el navegador de la app):
  - **Rendiciones de cuentas** de candidatos y organizaciones políticas (internas y municipales 2021, internas 2022, generales 2023, complementarias, CDE 2025, municipales 2026), con ingresos y aportes. Se consultan con un buscador por elección, partido, candidatura, cédula o nombre, y **cada búsqueda pide un captcha**: no hay descarga en bloque.
  - **Declaraciones juradas** de financiamiento de precandidatos y candidatos, con el mismo tipo de buscador.
  - **Informes estadísticos y de cumplimiento** en PDF: dicen quién presentó su rendición, no quién aportó.
  - **Subsidio electoral y aporte estatal** en PDF: el dinero público que reciben los partidos.
- **Qué traen las rendiciones** (muestra del 2026-12-27: los 75 candidatos a senador de la ANR en 2023, con el captcha marcado por una persona):
  - El *reporte general de fondos y gastos* trae solo totales por concepto, incluidas las donaciones. **No identifica a los aportantes.**
  - El *reporte de egresos detallados* lista cada gasto de campaña con fecha, comprobante, nombre, **cédula o RUC del proveedor** e importe. La muestra dio 618 gastos de 266 proveedores. 77 de esos proveedores están en el grafo y 60 tienen adjudicaciones del Estado (32 desde julio de 2023). Casi todos son proveedores genéricos: combustible, medios, hoteles, imprentas, PETROPAR.
  - **Uso posible:** un proveedor de la campaña de un intendente o gobernador electo que después gana en esa municipalidad o gobernación. Para senadores y diputados la señal es débil, porque no controlan las compras de una institución. Conviene empezar por las municipales de 2021, buscando por intendencia.
  - El RUC viene escrito a mano y con formatos variados ("80040939--6", "R.U.C 80016096-7", sin DV): hay que normalizarlo antes del cruce.
- **Vías legítimas:**
  1. Búsquedas dirigidas: una persona marca el captcha y busca a los candidatos de interés (por ejemplo, los PEP de D2 que fueron candidatos), y el sistema lee el resultado.
  2. Una persona entra a [ONAFIP](https://www.ip.gov.py/ip/2022/09/15/tsje-presenta-sitio-con-declaraciones-de-financiamiento-politico-de-unos-7-000-precandidatos/) con su navegador y exporta lo que el sitio ofrezca.
  3. Un pedido de acceso a la información pública al TSJE por los aportes por candidato y por partido (Ley 4743/2012 modificada por la Ley 6501/2020) y por las autoridades electas, en formato abierto.
  4. Para los PEP, el Congreso (más arriba) y la DJCI cubren buena parte sin el TSJE.

### SEPRELAD

No publica una lista de PEP. Los sujetos obligados arman la suya con fuentes como las de este documento. La SEPRELAD recibe reportes de operaciones sospechosas solo de los sujetos obligados.

### Casos judiciales y de auditoría

- La Contraloría publica informes de auditoría en PDF, sin catálogo abierto. Desde la Ley 7389/2024 también tiene las funciones de la ex SENAC.
- El Poder Judicial tiene consulta por expediente. El sitio del Ministerio Público no respondió.
- **Vía:** cargar los casos a mano en `data/calibracion/casos.csv`, con su fuente pública (informe, resolución o imputación). Unos 50 casos bien documentados ya permiten medir la precisión de las alertas altas.

### Causas de corrupción de la Corte y listas internacionales (2026-12-28)

**Causas.** [datos.csj.gov.py](https://datos.csj.gov.py/data/causascorrupcion) publica 925 filas (CC BY 4.0) con carátula, hecho punible, juzgado, estado y procesados, **sin cédula**.

- `npx tsx scripts/descargar-causas.ts` baja la lista y los procesados de las causas de delitos relacionados (581 causas).
- `npx tsx scripts/cruzar-causas.ts data/raw/set/ruc*.zip` los compara por nombre con las personas del grafo y cuenta homónimos en el padrón de RUC. Escribe `data/casos/validacion-causas/` y **no toca el grafo ni el puntaje**.
- Resultado: 22 cruces; 15 con nombre único en el padrón, 11 de ellos dueños de una empresa oferente. Que el nombre sea único en el padrón no prueba identidad: el padrón solo tiene contribuyentes.
- **No valida los detectores.** De esas 11 empresas, 5 tienen alguna alerta DNCP; en empresas con una cantidad parecida de ofertas se esperarían 4,2. La muestra es chica, muchas causas no tienen que ver con contrataciones y solo el 54 % de los oferentes tiene dueño cargado.

**Listas.** `npm run ingest:listas` crea `(:Empresa|Persona)-[:EN_LISTA]->(:ListaInternacional)` solo cuando coinciden el RUC o la cédula y la lista indica Paraguay (sin ese filtro, cuatro documentos extranjeros coincidían con cédulas paraguayas). Lo que coincide solo por nombre va a `data/casos/listas/por-nombre.csv`. No activa C3 ni suma puntaje. Resultado: 1 por RUC y 3 por nombre.

### Fuentes para narcolavado (revisión del 2026-12-28)

Revisión para evaluar un dominio de narcolavado: qué fuente da datos **por empresa o persona**, no solo agregados. Nada de esto se cargó.

| Fuente | Acceso | Qué trae | Sirve para |
|---|---|---|---|
| **Abogacía del Tesoro** (ya en `data/raw/abogacia/`) | ✅ CSV | 33.267 sociedades de todo el país, no solo proveedoras (inscriptas casi todas de 2017 a 2020); **solo 10.310 (31 %) tienen alguna persona cargada**, el resto es solo la ficha de inscripción. Socios (11.992) y beneficiarios finales (21.550), casi todos **con cédula**, más ocupación, domicilio y directivos. 468 síndicos: solo 2 en 5 empresas o más. Sin escribano | Base del dominio: dueños comunes, rubros sin relación (por la denominación) y perfil de los dueños |
| **Gaceta Oficial**, sección Avisos ([gacetaoficial.gov.py](https://www.gacetaoficial.gov.py)) | ✅ buscador (`POST /index/buscarContenidos`, tipo 73589 = Constitución de Sociedad) y PDF con texto (`/index/getDocumento/{id}`) desde 2018 al menos | Extracto de constitución con **escribano**, socios, capital, objeto, domicilio y síndico, **sin cédula**. También cesión de cuotas, aumento de capital y asambleas | Muy poca cobertura: unas 10 constituciones por año (4 en 2026), cuando se constituyen miles. La ley pide el extracto en un diario, no en la Gaceta. No alcanza para medir la centralidad de los escribanos. El `robots.txt` no bloquea `/index/`; bajar despacio |
| **MADES**, relatorios de impacto ambiental ([buscador](https://www.mades.gov.py/areas-tematicas/control-de-los-recursos-naturales/relatorio-impacto-ambiental/)) | ✅ GET con `proponente`, `proyecto`, `ubicacion` y `ano`; 14.598 registros en 730 páginas | Proponente (empresa o persona y su representante legal), proyecto, distrito y vencimiento. «Pista» da 20 y «ganader» 828 | Estancias, pistas y loteos de una empresa o persona. Una pista **con** licencia es casi siempre para fumigar: las clandestinas no piden licencia |
| **DNIT, comercio exterior** | ❌ | El portal de datos abiertos está vacío y no hay datos por importador o exportador; desde 2024 la DNIT dice que lo revisa por el secreto (art. 22). Publica los 500 mayores contribuyentes (PDF) y contribuyentes por departamento | Volumen exportado por empresa: solo por pedido de acceso a la información (ya pendiente) |
| **datos.gov.py** | ❌ en mantenimiento | — | Probar más adelante |
| **SENACSA** | ❌ 403 desde aquí; no se encontró un registro público de establecimientos y dueños | — | Pedido de acceso a la información |
| **INFONA** | ❌ no responde; las resoluciones de planes de uso de la tierra están en FAOLEX, sin lista de titulares | — | Pedido de acceso a la información |
| **OFAC** (ya cargada) | ✅ | 20 entradas con país Paraguay: **1 sola** del programa antinarcóticos (SDNTK); el resto es terrorismo (SDGT) y Magnitsky (GLOMAG) | No alcanza como semillas |
| **Corte, datos abiertos** | ✅ solo causas de corrupción | El portal no publica otras causas. En las 925 cargadas: 58 de lavado, 7 de contrabando y 2 de drogas, sin cédula | La consulta general de causas es por nombre, una a una |
| **Fiscalía y SENAD** | ❌ no responden desde aquí | Comunicados de operativos | Leerlos en el navegador integrado; nombres sin cédula |

**Conclusión.** Ver [NARCOLAVADO.md](NARCOLAVADO.md): no se armó un dominio, sino una herramienta que amplía un caso conocido. Sí hay datos por empresa: la Abogacía, con cédula, y el MADES, por nombre. Los que harían la diferencia no se pueden bajar: exportaciones por empresa, ganado y tierras por titular, y causas de narcotráfico con cédula. Hay pocas semillas confirmables; sirven para validar a mano y no para ampliar la red.

## Orden propuesto

1. **Abogacía del Tesoro:** ✅ ingesta, A1 por socios y beneficiarios finales y D1 para sociedades y D2/D5 por cédula (2026-12-28).
2. **Pagos:** ✅ cargados del OCDS de la DNCP (2011–2026) con el detector B9 (2026-12-28). **Hacienda:** nómina 2013–2023 para D1 histórico.
3. **Calibración:** sanciones de la DNCP (CSV desde otra red o pedido formal) y casos de la Contraloría y judiciales en `casos.csv`. Recién con esto se ajustan los pesos.
4. **PEP sin TSJE:** legisladores del Congreso. Para AML, listas de sanciones de OpenSanctions.
5. **TSJE:** cuando lleguen los datos por una vía legítima, D3 (donante adjudicado).

## Fuentes consultadas

- [Diagnóstico sobre financiamiento político en Paraguay (IDEA)](https://idea.int/sites/default/files/2024-01/diagnostico-sobre-financiamiento-politico-en-paraguay.pdf)
- [OpenSanctions: miembros del Congreso de Paraguay](https://www.opensanctions.org/datasets/py_congreso/)
- [Datos abiertos legislativos (BACN)](https://www.bacn.gov.py/noticias/4396/datos-abiertos-legislativos)
- [Firmas sancionadas facturaron al Estado (Última Hora)](https://www.ultimahora.com/firmas-sancionadas-facturaron-g-70-mil-millones-al-estado-gracias-la-justicia-n1088171)
- [Informe de resultados 2022–2024 de Paraguay en la OGP](https://www.opengovpartnership.org/wp-content/uploads/2026/08/Paraguay_Results-Report_2022-2024_for-public-comment_ES-.pdf)
- [DNIT detecta irregularidades en facturas de 3.000 RUC (Última Hora)](https://www.ultimahora.com/detectan-irregularidades-en-facturas-de-3-000-ruc)
- [DNIT actualizará portal de datos abiertos (ABC Color, 2024)](https://www.abc.com.py/economia/2024/12/20/dnit-actualizara-portal-de-datos-abiertos/)
- [Ley 388/94 de sociedades anónimas: publicación del extracto (Justia)](https://paraguay.justia.com/nacionales/leyes/ley-388-aug-18-1994/gdoc)
