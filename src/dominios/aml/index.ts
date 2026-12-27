/**
 * Dominio AML: prevención de lavado de dinero sobre el mismo núcleo que la
 * DNCP. La unidad que recibe puntaje es el cliente (lo que un oficial de
 * cumplimiento revisa para decidir un reporte de operación sospechosa); las
 * señales vinculan clientes con [:INVOLUCRA].
 *
 * Pesos provisionales: los datos son sintéticos y las tipologías plantadas
 * solo sirven para ver que los detectores las encuentran, no para calibrar.
 */
import type { Dominio } from "../../core/dominio.js";
import type { PesoDetector } from "../../core/puntaje.js";
import { detectorL1 } from "./detectores/l1-estructuracion.js";
import { detectorL2 } from "./detectores/l2-ciclo.js";
import { detectorL3 } from "./detectores/l3-cuenta-de-paso.js";
import { detectorL4 } from "./detectores/l4-perfil.js";
import { detectorL5 } from "./detectores/l5-datos-compartidos.js";
import { detectorL6 } from "./detectores/l6-pep.js";
import { detectorL7 } from "./detectores/l7-red-cerrada.js";
import { ESQUEMA_AML } from "./modelo.js";

export const PESOS_AML: Record<string, PesoDetector> = {
  L1: { puntos: 25, familia: "E" },
  L2: { puntos: 20, familia: "F", grupo: "circuito" },
  L3: { puntos: 20, familia: "F" },
  L4: { puntos: 12, familia: "P" },
  L5: { puntos: 8, familia: "R", diluye: true },
  L6: { puntos: 20, familia: "P" },
  L7: { puntos: 15, familia: "R", grupo: "circuito", diluye: true },
};

export const DOMINIO_AML: Dominio = {
  id: "aml",
  nombre: "Prevención de lavado de dinero (AML)",
  descripcion: "Clientes, cuentas, transferencias y depósitos en efectivo de un sujeto obligado, vinculados con la DNCP por RUC, cédula, teléfono y dirección.",
  unidad: { etiqueta: "Cliente", clave: "id", nombre: "cliente", plural: "clientes", mostrar: ["nombre", "tipo", "actividad"] },
  involucrado: { etiqueta: "Cliente", clave: "id" },
  familias: { E: "Efectivo", F: "Flujos de fondos", P: "Perfil y personas expuestas", R: "Red de clientes" },
  detectores: [detectorL1, detectorL2, detectorL3, detectorL4, detectorL5, detectorL6, detectorL7],
  pesos: PESOS_AML,
  esquema: ESQUEMA_AML,
};
