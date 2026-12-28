# Arquitectura: núcleo y dominios (Fase 10)

El motor tiene un **núcleo** que no sabe nada de contrataciones públicas ni de bancos, y **dominios** que le dicen qué auditar. Los dos dominios actuales conviven en la misma base Neo4j:

| Dominio | Unidad que recibe puntaje | Entidades de las señales | Detectores | Código |
|---|---|---|---|---|
| `dncp` · Contrataciones públicas | `(:Licitacion {ocid})` | `(:Empresa {ruc})` | A1–A6, B1–B7, C1–C3, D1, D2, D4, D5 | `src/detectores`, `src/riesgo`, `src/etl`; definición en `src/dominios/dncp/` |
| `aml` · Prevención de lavado de dinero | `(:Cliente {id})` | `(:Cliente {id})` | L1–L7 | `src/dominios/aml/` ([AML.md](AML.md)) |
| `societario` · Empresas de fachada | `(:Empresa {ruc})` | `(:Empresa {ruc})` | S1–S4 | `src/dominios/societario/` ([SOCIETARIO.md](SOCIETARIO.md)) |

El código de la DNCP quedó donde estaba para no romper la historia ni las importaciones: `src/detectores/tipos.ts`, `src/detectores/persistencia.ts`, `src/riesgo/puntaje.ts` y `src/riesgo/calculo.ts` son ahora capas finas sobre el núcleo. Se verificó que el puntaje de las 8.294 licitaciones con alertas calculado por el núcleo es idéntico, desglose incluido, al de la Fase 9.

## El núcleo (`src/core/`)

| Archivo | Qué hace |
|---|---|
| `senales.ts` | `Senal` (una alerta: detector, nivel, motivos, sujeto, entidades involucradas, evidencia, fuentes, unidades afectadas con su nivel), `Detector`, orden y utilidades de niveles |
| `dominio.ts` | La interfaz `Dominio`, `validarDominios` (ids, pesos sin detector, detectores sin peso, familias, detectores repetidos entre dominios) e `ident` (valida etiquetas antes de interpolarlas en Cypher) |
| `persistencia.ts` | `guardarSenales`: reemplaza las `(:Alerta {dominio, detector})` de un detector, con `[:SENALA]` al sujeto, `[:INVOLUCRA]` a las entidades y `[:AFECTA {nivel}]` a las unidades |
| `puntaje.ts` | Puntaje explicable puro: `Σ puntos × factor(nivel) × alcance`, un aporte por detector, grupos que no se suman, señales de conjunto que se reparten, detectores de contexto. Percentil y AUC |
| `calculo.ts` | Lee las señales de un dominio, puntúa y guarda `riesgo_*` en cada unidad; ranking genérico |
| `gds.ts` | Comunidades con Louvain de GDS sobre un grafo de pares ponderados que define el dominio (lo usan A3/A4/A6 y L7) |

El núcleo no importa nada de `src/dominios`, `src/detectores` ni `src/riesgo`.

## Qué define un dominio

```ts
interface Dominio {
  id: string;                    // se guarda en cada (:Alerta)
  nombre, descripcion: string;
  unidad: { etiqueta, clave, nombre, plural, mostrar };   // lo que se puntúa
  involucrado: { etiqueta, clave };                       // a quién apunta [:INVOLUCRA]
  familias: Record<string, string>;
  detectores: Detector[];
  pesos: Record<string, PesoDetector>;
  factorNivel?, alcancePleno?, textoContexto?;            // por omisión 1 / 0,6 / 0,3 y 5
  esquema: string[];                                      // constraints e índices
  afectadas?(senal): { clave, nivel }[];                  // por omisión `afecta` o el sujeto
}
```

Se registra en `src/dominios/index.ts`, que valida todos los dominios al cargar. A partir de ahí funcionan sin más código:

```bash
npm run db:init                          # esquema de todos los dominios
npm run detect -- --dominio <id>         # corre los detectores, guarda alertas y puntúa
npm run riesgo -- --dominio <id>         # recalcula el puntaje y muestra el ranking
```

y en la API `GET /api/dominios`, `GET /api/dominios/<id>/riesgo` y `?dominio=<id>` en `/api/alertas` y `/api/estadisticas`.

## Agregar un dominio

1. **Modelo y esquema.** Elegir las etiquetas propias y la unidad que se puntúa (la que una persona revisa para decidir: una licitación, un cliente, un expediente). Reusar `:Contacto`, `:Direccion`, `:Empresa` y `:Persona` cuando la entidad es la misma, con relaciones de otro nombre: así los detectores de otros dominios no ven los nodos nuevos, pero el grafo queda conectado (un cliente que comparte teléfono con un proveedor del Estado está a un salto).
2. **Ingesta** idempotente (MERGE por clave), con `fuente` y `fecha_extraccion` en cada nodo y relación.
3. **Detectores** con la misma forma que los de la DNCP: una consulta que trae los datos y una función pura que decide nivel y motivos (es lo que se prueba sin base). Ids que no se repitan con otros dominios: la persistencia reemplaza las alertas por detector.
4. **Pesos** documentados, con grupos para los detectores que miden lo mismo con los mismos datos.
5. Sumarlo a `DOMINIOS` y escribir sus tests y su documento.

## Decisiones

- **Una sola base.** Es la idea del sistema convergente: los dominios se cruzan por RUC, cédula, teléfono y dirección. Cada alerta lleva `dominio`; el visor y las rutas de la DNCP filtran por `dncp`. `npm run db:init` marca como `dncp` las alertas guardadas antes de la Fase 10.
- **Cypher con etiquetas interpoladas.** Neo4j no acepta etiquetas como parámetro. El núcleo las valida con `ident` (solo `[A-Za-z_][A-Za-z0-9_]*`) y `validarDominios` revisa todas al arrancar.
- **Búsquedas de caminos en memoria cuando hace falta podar.** L2 (ciclos) se intentó primero como un camino variable en Cypher; con 13.000 transferencias pasó los dos minutos sin terminar, porque Cypher no poda por la relación entre saltos consecutivos (fecha posterior, monto parecido). Se traen las transferencias grandes y se recorren en TypeScript con poda en cada salto: 0,1 s.
- **Pendiente.** El visor web solo muestra la DNCP; la calibración (`npm run calibrar`) y el reporte por licitación siguen siendo de la DNCP.
