# Informe técnico de señales de riesgo (Fase 13)

El informe es el **anexo técnico** que una persona adjunta a su denuncia ante la DNCP, la Contraloría General de la República o el Ministerio Público. **No es una denuncia**: el sistema no puede denunciar ni afirmar que haya delito. Lo que hace es dejar por escrito, de forma verificable, qué señales encontró, con qué datos y de qué fuente, para que el organismo no tenga que reconstruir el análisis.

```bash
npm run informe -- ocds-03ad3f-417213-1     # una licitación
npm run informe -- --top 5                  # las 5 de mayor puntaje, una por caso
npm run informe -- … --con-cedulas          # cédulas completas (solo uso interno o a pedido del organismo)
npm run informe -- … --sin-pdf              # solo HTML y evidencia
```

El PDF se genera con Chrome o Chromium sin interfaz: el del sistema, el de Playwright o el que indique `CHROME_PATH`.

Cada informe queda en `data/informes/<número>/`, que no se sube al repositorio:

| Archivo | Qué es |
|---|---|
| `informe.pdf` | El informe para presentar. |
| `informe.html` | El mismo informe en HTML. |
| `evidencia.json` | Los datos del grafo que respaldan cada afirmación, en JSON canónico (claves ordenadas, sin espacios). |
| `manifiesto.json` | Número, fecha de emisión, versión del código y huella SHA-256 de cada archivo. |

## Qué contiene

1. **Encabezado**: número, licitación, institución, fecha de emisión y fecha del cálculo.
2. **Naturaleza del documento**: son señales de riesgo, no conclusiones; la denuncia la presenta y firma una persona identificada.
3. **Resumen**: cuántas señales suman, el puntaje, el puesto en el ranking y a quién se adjudicó.
4. **Hechos verificables**: los datos del llamado, el enlace al portal de la DNCP y los oferentes con sus montos.
5. **Señales**: por cada una, qué mide el detector, los datos que la activan, cómo suma puntos, las **explicaciones legítimas posibles**, **qué verificar** en los documentos y las fuentes, con el id de la alerta.
6. **Contexto**: otras señales de la institución y de los oferentes que no suman.
7. **Verificación antes de presentar**, **normativa de referencia** (orientativa, a confirmar con asesoría legal) y **método e integridad**.
8. Espacio para el nombre, el documento y la firma de quien lo presenta.

## Número y huella

- La **huella** es la SHA-256 de `evidencia.json`. La evidencia es el reporte de la licitación tal como salió del grafo, sin el puesto en el ranking (que cambia cuando cambian otras licitaciones) y con las cédulas ocultas salvo `--con-cedulas`. Los mismos datos dan siempre la misma huella; si se cambia un solo dato, la huella cambia.
- El **número** es `INF-<fecha de emisión>-<primeros 8 caracteres de la huella>`, por ejemplo `INF-20261227-0988908D`.
- La **versión del código** es el commit con que se emitió; lleva `+cambios` si había cambios sin commit en `src/` o `scripts/`. Para un informe que se va a presentar, emitirlo con el árbol limpio.

Cualquiera puede comprobar que la evidencia no se alteró:

```bash
sha256sum evidencia.json        # debe coincidir con la huella impresa en el informe
```

La huella del PDF está en `manifiesto.json`. Para fijar la fecha ante terceros, se puede registrar la huella en un servicio de sellado de tiempo, o enviarla por correo al organismo junto con la denuncia.

## Cómo usarlo para que el caso avance

- **Verificar primero.** Descargar del portal de la DNCP el pliego, las actas, la resolución de adjudicación y el contrato. Confirmar cada dato y descartar las explicaciones legítimas de cada señal. Si una señal no resiste esa revisión, no se presenta.
- **Presentar por mesa de entrada y pedir el número de expediente.** Con ese número se puede seguir el trámite y pedir información sobre su estado por la Ley N.º 5282/2014.
- **Elegir el organismo según la señal:**
  - Proceso, precio o competencia (familias A y B, C3): **DNCP**, que puede abrir un sumario o una protesta de oficio.
  - Uso de fondos y declaraciones juradas (D1, D2, D4, D5): **Contraloría General de la República**.
  - Indicios de delito: **Ministerio Público**.
  - Movimientos de dinero: **SEPRELAD** recibe reportes de sujetos obligados, no denuncias ciudadanas; para un ciudadano la vía es el Ministerio Público.
- **No publicar datos personales.** Las cédulas salen ocultas. Los nombres de los funcionarios aparecen porque surgen de declaraciones juradas públicas y del cargo que ejercen. El RUC de los proveedores es público.

## Límites

- Los pesos del puntaje son provisionales: no se calibraron contra casos con decisión oficial ([DETECTORES.md](DETECTORES.md)).
- Algunas fuentes no están en el grafo, como las sanciones de la DNCP y los aportes de campaña ([FUENTES_PY.md](FUENTES_PY.md)). Que una señal no aparezca no significa que no exista.
- La normativa citada es orientativa.
