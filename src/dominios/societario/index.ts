/**
 * Dominio societario: rasgos de empresa de fachada o testaferro en proveedores del
 * Estado, con datos públicos reales (docs/SOCIETARIO.md). La unidad es la empresa.
 * Va aparte del dominio AML, que trabaja sobre clientes y movimientos (hoy sintéticos).
 *
 * Los detectores leen las (:Alerta) de la DNCP para el nivel: correr antes `npm run detect`.
 * Pesos provisionales: no hay casos conocidos contra los que calibrar.
 */
import type { Dominio } from "../../core/dominio.js";
import type { PesoDetector } from "../../core/puntaje.js";
import type { Detector } from "../../core/senales.js";
import { evaluar, leerEmpresas, PARAMETROS, type IdSocietario, type ParametrosSocietario } from "./evaluacion.js";

/** Los cuatro miran las mismas empresas, porque el nivel depende de cuántos rasgos coinciden. */
const detector = (id: IdSocietario, nombre: string, descripcion: string): Detector<ParametrosSocietario> => ({
  id, nombre, descripcion, parametros: PARAMETROS,
  ejecutar: async (session, p) => evaluar(await leerEmpresas(session, p), p).filter((s) => s.detector === id),
});

export const PESOS_SOCIETARIO: Record<string, PesoDetector> = {
  S1: { puntos: 20, familia: "T" },
  S2: { puntos: 15, familia: "P", grupo: "perfil" },
  S3: { puntos: 10, familia: "P", grupo: "perfil" },
  S4: { puntos: 12, familia: "R", diluye: true },
};

export const DOMINIO_SOCIETARIO: Dominio = {
  id: "societario",
  nombre: "Empresas de fachada (datos públicos)",
  descripcion: "Proveedores del Estado cuyos dueños, capital, antigüedad o vínculos en el registro de la Abogacía del Tesoro no explican lo que ganan.",
  unidad: { etiqueta: "Empresa", clave: "ruc", nombre: "empresa", plural: "empresas", mostrar: ["razon_social", "ciudad"] },
  involucrado: { etiqueta: "Empresa", clave: "ruc" },
  familias: { T: "Titularidad", P: "Perfil de la empresa", R: "Red de sociedades" },
  detectores: [
    detector("S1", "Posible testaferro", "Socio o beneficiario final estudiante, ama de casa o sin ingresos propios, en una empresa que gana montos grandes."),
    detector("S2", "Capital desproporcionado", "En un año gana muchas veces el capital que declaró."),
    detector("S3", "Empresa recién inscripta", "Gana montos grandes al poco tiempo de inscribirse en los registros públicos."),
    detector("S4", "Red de sociedades", "Varias sociedades con el mismo dueño o el mismo correo, dos o más proveedoras del Estado."),
  ],
  pesos: PESOS_SOCIETARIO,
  esquema: ["CREATE INDEX empresa_riesgo IF NOT EXISTS FOR (e:Empresa) ON (e.riesgo_puntaje)"],
};
