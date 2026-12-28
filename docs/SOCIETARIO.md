# Dominio societario: rasgos de empresa de fachada con datos públicos

Código: `src/dominios/societario/`. Es el tercer dominio sobre el núcleo ([ARQUITECTURA.md](ARQUITECTURA.md)). La unidad es una empresa **real** con adjudicaciones. Va aparte del dominio AML ([AML.md](AML.md)), que trabaja sobre clientes y movimientos bancarios y hoy solo tiene datos sintéticos.

**Qué no puede decir.** Con datos públicos no se ven movimientos de dinero ni su origen: ninguna señal de este dominio permite afirmar que hubo lavado, ni que una persona es testaferro. Dice que lo declarado en el registro no explica lo que la empresa gana, y ordena qué revisar primero.

## Datos

Del registro de la Abogacía del Tesoro (`npm run ingest:abogacia`), además de los vínculos que ya se cargaban:

| Dato | Dónde queda |
|---|---|
| Ocupación declarada | `ES_TITULAR_DE.ocupacion` |
| Mayor capital, suscrito o integrado, de los archivos de entidades, socios y directivos (se ignora si es menor de G. 100.000) | `Empresa.capital_registro` |
| Inscripción más antigua en los registros públicos | `Empresa.fecha_registro_publico` |
| Presentación en el registro | `Empresa.fecha_registro_abogacia` |
| Correo declarado | `(:Empresa)-[:CORREO_REGISTRO]->(:Contacto)` |
| En cuántas entidades de todo el registro aparece una persona (socio o beneficiario final) o un correo | `entidades_registro` |

Cobertura (2026-12-28): 4.263 empresas del grafo en el registro, 3.968 con fecha, 2.537 con correo, 920 con capital y 1.150 con beneficiario final.

- `fecha_registro_publico` **no** se guarda como `fecha_constitucion`, que usa C1: cerca de un tercio de las empresas ya ganaba antes de «su» fecha, así que a veces es la de una modificación de estatutos.
- Los domicilios no se cargan: son datos personales y muchos son de relleno.
- El correo usa una relación propia y no `COMPARTE_CONTACTO`, para no cambiar A1 ni A5.

## Detectores

| ID | Señal | Lógica |
|---|---|---|
| S1 | Posible testaferro | Socio o beneficiario final con 25 % o más (o sin participación informada) que declaró ser estudiante, ama de casa o similar, sin otro dueño importante cuya ocupación explique el negocio. «Empleado» no cuenta |
| S2 | Capital desproporcionado | En un año gana 20 veces o más el capital declarado |
| S3 | Empresa recién inscripta | Primera adjudicación a 365 días o menos de la inscripción (desde 2012). Se descarta si ofertó antes de esa fecha |
| S4 | Red de sociedades | Un dueño en 3 entidades o más del registro, o un correo en 3 a 10, con 2 o más proveedoras del Estado. Un correo con más de 10 es de un contador |

Reglas comunes: G. 1.000 millones adjudicados como mínimo. S1 y S2 solo miran adjudicaciones a 3 años o menos de la presentación en el registro, porque capital y ocupación son de esa época. Se descartan los montos inverosímiles: un billón o más en una licitación, o 10 veces el estimado.

## Nivel: cuántos rasgos independientes coinciden

Clases: **dueño** (S1), **perfil** (S2 o S3), **red** (S4) y **compras** (A1, A4, C3 o D1 de nivel medio o alto, o A2 alto). Una clase es nivel bajo, dos medio y tres alto, con estos límites:

- Sin dueño ni perfil, el nivel es bajo: un grupo económico que le vende al Estado es normal.
- A2 sola no alcanza para el nivel alto: es muy común en empresas grandes.
- Con S4, A1 no cuenta: suele ser el mismo dueño o correo visto dos veces.

Los niveles leen las alertas de la DNCP: correr antes `npm run detect`.

## Pesos

Provisionales, sin calibrar: S1 20, S2 15, S3 10 (S2 y S3 no se suman entre sí) y S4 12 (se reparte).

## Primera corrida (2026-12-28)

```bash
npm run ingest:abogacia
npm run detect -- --dominio societario
npm run riesgo -- --dominio societario
```

| Detector | Alertas | Alta | Media | Baja |
|---|---|---|---|---|
| S1 | 0 | 0 | 0 | 0 |
| S2 | 43 | 0 | 23 | 20 |
| S3 | 33 | 0 | 11 | 22 |
| S4 | 150 | 0 | 13 | 137 |

300 empresas con puntaje, máximo 16,2. El puntaje y las alertas de la DNCP no cambiaron.

**Reglas ajustadas al revisar los casos a mano.** Se cambiaron mirando los resultados, así que esta corrida no las valida:

- S1 daba 5 alertas, y en las 5 otro dueño con participación importante tenía una ocupación acorde (ingeniero, economista, comerciante): empresas familiares. Se descartan, porque la alerta nombraría a una persona sin motivo.
- S4 con A2 daba nivel medio a grupos económicos comunes.
- SOME S.A.C.I.A. encabezaba S2 por «Adquisición de agua mineral» a G. 2,66 billones (383440): error de carga.

- S2 sumaba un convenio marco entero en el año de su primera orden de compra: AMACOR daba 26 veces su capital, y por año no pasa de 8. Ahora cada adjudicación cuenta en su año (46 → 43 alertas).

**Revisión de las 8 S2 con respaldo de la DNCP distinto de A2 (2026-12-28).** Una era el error de AMACOR. En las otras 7 el capital bajo se confirma, pero por sí solo explica poco: lo que pide seguimiento son los vínculos entre oferentes (AO POTI, Macron e Indutex) y las derrotas repetidas contra Noreste en Minga Guazú, no el capital. A1 no une a AO POTI con Indutex, porque solo coinciden en el nombre de contacto del OCDS.

## Límites

- El registro es casi todo de 2017 a 2020. Lo posterior casi no se ve.
- El capital puede estar desactualizado, y un capital bajo es legal. En rubros de mucho volumen y poco margen, 20 veces es fácil de alcanzar.
- Muchas sociedades no están en el registro: que una empresa no aparezca no prueba nada.
- No hay casos conocidos para calibrar. Antes de usar una alerta: escritura de constitución, balance, capacidad de cumplir y quién firma y cobra.
