/**
 * Lo que el núcleo necesita saber de la DNCP para guardar señales y puntuar,
 * sin importar los detectores (así la persistencia no depende de ellos).
 */
import type { Dominio } from "../../core/dominio.js";
import { licitacionesAfectadas, type Alerta } from "../../detectores/tipos.js";

export const DNCP_BASE = {
  id: "dncp",
  nombre: "Contrataciones públicas (DNCP)",
  descripcion: "Llamados, ofertas y adjudicaciones de la DNCP (OCDS), con la SET, la SFP, sanciones y declaraciones juradas de la Contraloría.",
  unidad: { etiqueta: "Licitacion", clave: "ocid", nombre: "licitación", plural: "licitaciones", mostrar: ["titulo", "modalidad", "fecha_publicacion"] },
  involucrado: { etiqueta: "Empresa", clave: "ruc" },
  familias: { A: "Competencia y colusión", B: "Proceso y precio", C: "Proveedor", D: "Influencia política y conflicto de interés" },
  textoContexto: (d: string) => `${d} describe a la institución o a un contacto: es contexto y no suma.`,
  afectadas: (a: Alerta) => licitacionesAfectadas(a).map((x) => ({ clave: x.ocid, nivel: x.nivel })),
} satisfies Omit<Dominio<Alerta>, "detectores" | "pesos" | "esquema">;
