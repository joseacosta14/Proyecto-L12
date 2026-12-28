# Dominio AML: prevención de lavado de dinero (Fase 10)

Código: `src/dominios/aml/`. Es el segundo dominio sobre el núcleo ([ARQUITECTURA.md](ARQUITECTURA.md)): el mismo motor de señales explicables, puntaje y comunidades, aplicado a clientes, cuentas y movimientos de un sujeto obligado (un banco, una casa de cambios, una cooperativa). Igual que en la DNCP, **una señal no es una acusación**: ordena qué clientes revisar primero, y la decisión de un reporte de operación sospechosa la toma el oficial de cumplimiento.

> Para empresas reales con datos públicos (testaferros, capital, sociedades nuevas, redes) está el dominio aparte [SOCIETARIO.md](SOCIETARIO.md).

## Datos

No hay datos públicos de transacciones bancarias en Paraguay. El dominio se probó con **datos sintéticos** (`npm run aml:generar`) y está listo para cargar una exportación real con el mismo formato.

### Formato de carga (`npm run ingest:aml -- <carpeta>`)

| Archivo | Columnas |
|---|---|
| `clientes.csv` | `id, tipo (fisica/juridica), nombre, documento, ruc, actividad, ingreso_mensual, pep, alta, telefono, email, direccion, ciudad` |
| `cuentas.csv` | `id, titular (ids separados por \|; vacío = cuenta de otra entidad), banco, tipo, moneda, apertura` |
| `movimientos.csv` | `id, tipo (transferencia/efectivo), origen, destino, depositante, monto, moneda, fecha, sucursal` |

`ingreso_mensual` es el ingreso o la facturación que el cliente declaró en su perfil (debida diligencia). Los montos se pasan a guaraníes con el tipo de cambio de los parámetros (`monto_gs`). Teléfonos, emails y direcciones se normalizan igual que en la DNCP. La carga es idempotente; `--desde-cero` borra antes los datos y las alertas AML de esa fuente.

### Modelo

```
(:Cliente)-[:TITULAR_DE]->(:Cuenta)
(:Cuenta)-[:TRANSFIERE {id, monto, moneda, monto_gs, fecha}]->(:Cuenta)
(:Cliente)-[:DEPOSITA_EFECTIVO {id, monto, moneda, monto_gs, fecha, sucursal}]->(:Cuenta)
(:Cliente)-[:TIENE_CONTACTO]->(:Contacto)        mismos nodos que la DNCP
(:Cliente)-[:RESIDE_EN]->(:Direccion)            ídem
(:Cliente)-[:ES_EMPRESA]->(:Empresa)             por RUC: es proveedor del Estado (DNCP)
(:Cliente)-[:ES_PERSONA]->(:Persona)             por cédula: funcionario (SFP), declarante o PEP (Contraloría)
```

Los puentes con la DNCP son lo que hace convergente al sistema: L6 usa el carácter de PEP de la declaración jurada y las adjudicaciones de la empresa que paga.

### Datos sintéticos

`npm run aml:generar -- [--semilla 42]` deja en `data/aml/sintetico/` los tres CSV y `esperado.json`. Con la semilla 42: 415 clientes, 515 cuentas y 13.285 movimientos de enero a junio de 2026.

- **Fondo:** 360 personas y 40 empresas con sueldos, pagos a comercios, transferencias entre personas, depósitos de ventas y pagos al exterior. Las direcciones se reparten entre menos hogares que personas, así que hay domicilios compartidos legítimos.
- **Tipologías plantadas:** pitufeo (4 personas depositan bajo el umbral en la cuenta de un tercero), estructuración propia, ciclo de fondos por sociedades de fachada que comparten teléfono y dirección, tres cuentas mula, un perfil inconsistente y una PEP que recibe pagos de una fachada.
- **Todo es ficticio y no se cruza con datos reales:** nombres "PERSONA SINTÉTICA 0123", documentos y RUC con prefijo `SINT-`, teléfonos que empiezan con 0000, emails en `ejemplo.invalid` y direcciones en "Ciudad Sintética".

## Detectores

El umbral de referencia es el de reporte de operaciones en efectivo de la SEPRELAD, USD 10.000 (73.000.000 Gs con el tipo de cambio aproximado de los parámetros). Hay que confirmarlo contra la resolución vigente para cada tipo de sujeto obligado y ajustar el tipo de cambio al período de los datos (`src/dominios/aml/modelo.ts`).

| ID | Señal | Lógica | Niveles |
|---|---|---|---|
| L1 | Estructuración de efectivo | Depósitos en efectivo entre 70 % y 100 % del umbral en la misma cuenta, 3 o más en 7 días, que juntos lo superan | alta: 2 depositantes que no son titulares (pitufeo) o 3 umbrales; media: 4 depósitos; baja: 3. Los depositantes, un nivel menos |
| L2 | Ciclo de fondos | Plata que sale de un cliente, pasa por 1 a 4 cuentas de otros y vuelve a una cuenta suya en 30 días; cada salto posterior al anterior y con 70 % a 105 % de su monto | alta: 2 ciclos, o 3 saltos y 3 umbrales; media: 3 saltos; baja: ida y vuelta (puede ser un préstamo) |
| L3 | Cuenta de paso | Recibe al menos un umbral en 4 entradas o más y reenvía 80 % o más en 2 días (cada salida se empareja con lo que acaba de entrar) | alta: 90 % o más y cuenta nueva o 5 orígenes; media: una de las dos; baja: cuenta antigua de pocos orígenes |
| L4 | Perfil inconsistente | Lo que recibe en un mes de terceros supera varias veces el ingreso declarado y un umbral | alta: 20 veces; media: 10; baja: 5 |
| L5 | Datos compartidos | Teléfono, email o dirección de 3 clientes o más (como A5 en la DNCP) | alta: se transfieren entre sí 3 veces o depositan en la misma cuenta; media: 5 clientes o alguna transferencia; baja: puede ser una familia |
| L6 | PEP con fondos de terceros | PEP (sujeto obligado o Contraloría) que recibe un umbral o más de otros clientes, sin contar los pagos regulares que parecen sueldo | alta: paga un proveedor del Estado (DNCP); media: personas jurídicas, 3 umbrales; baja: el resto |
| L7 | Red cerrada de cuentas | Comunidad de Louvain (3 a 15 cuentas) en el grafo de transferencias que mueve 60 % o más de su plata adentro y 3 umbrales o más | alta: 80 % y titulares con datos compartidos o cuentas nuevas; media: 80 %; baja: 60 % |

## Pesos

Provisionales: con datos sintéticos no hay forma de calibrarlos para datos reales.

| Detector | Puntos | Familia | Grupo | Se reparte |
|---|---|---|---|---|
| L1 Estructuración | 25 | E Efectivo | | |
| L2 Ciclo de fondos | 20 | F Flujos | circuito | |
| L3 Cuenta de paso | 20 | F Flujos | | |
| L6 PEP con fondos de terceros | 20 | P Perfil y personas expuestas | | |
| L7 Red cerrada | 15 | R Red | circuito | sí |
| L4 Perfil inconsistente | 12 | P Perfil y personas expuestas | | |
| L5 Datos compartidos | 8 | R Red | | sí |

L2 y L7 forman el grupo `circuito`: las sociedades de un ciclo suelen ser también la comunidad cerrada. El factor de nivel (1 / 0,6 / 0,3) y el reparto de las señales de conjunto (más de 5 clientes, por √(5/n)) son los del núcleo.

## Primera corrida (datos sintéticos, semilla 42, 2026-12-27)

```bash
npm run aml:generar
npm run ingest:aml -- data/aml/sintetico
npm run detect -- --dominio aml
npm run aml:evaluar
```

| Detector | Alertas | Alta | Media | Baja | Tiempo |
|---|---|---|---|---|---|
| L1 | 2 | 2 | 0 | 0 | 0,1 s |
| L2 | 3 | 1 | 1 | 1 | 0,1 s |
| L3 | 3 | 3 | 0 | 0 | 0,2 s |
| L4 | 10 | 4 | 4 | 2 | 0,1 s |
| L5 | 50 | 3 | 11 | 36 | 0,1 s |
| L6 | 1 | 0 | 1 | 0 | 0,0 s |
| L7 | 1 | 1 | 0 | 0 | 0,5 s |

190 de los 415 clientes tienen puntaje (casi todos por L5 de nivel bajo: domicilios compartidos). Los 15 clientes de las tipologías plantadas quedan en los primeros 15 puestos (AUC 1,0) y cada tipología la encuentran los detectores esperados. Los siguientes puestos son 5 empresas del fondo con ciclos de pagos que el generador armó al azar: falsos positivos verosímiles.

Esto muestra que los detectores encuentran lo que se plantó, **no que funcionen con datos reales**: el generador y los detectores se escribieron juntos, y las tipologías son claras a propósito. Para validar el dominio hacen falta datos reales de un sujeto obligado con casos ya reportados.

## Límites

- Sin datos reales, umbrales y pesos son hipótesis.
- L6 solo llega a nivel alto con un pagador que es proveedor del Estado en el grafo de la DNCP; en los datos sintéticos no hay ninguno (sus RUC son ficticios), así que ese camino se prueba en los tests.
- No se modelan beneficiarios finales ni estructuras societarias: el registro de beneficiarios finales sería la fuente siguiente.
- El visor web muestra este dominio con el selector **Dominio** (o `?dominio=aml`). Los clientes ficticios se reconocen por la fuente «datos sintéticos», que el visor avisa en la barra y en el detalle de cada cliente.
