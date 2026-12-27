/**
 * Núcleo agnóstico del motor de grafos: señales, detectores, dominios,
 * persistencia de alertas, puntaje explicable y comunidades con GDS. No
 * importa nada de ningún dominio (ver src/dominios/).
 */
export * from "./senales.js";
export * from "./puntaje.js";
export * from "./dominio.js";
export { guardarSenales } from "./persistencia.js";
export { calcularPuntajes, detalleUnidad, type DetalleUnidad, type FiltrosUnidades, guardarPuntajes, leerSenalesPorUnidad, rankingUnidades, resumir, type Resumen, type FilaRankingUnidad } from "./calculo.js";
export { agruparComunidades, comunidadesLouvain, type ProyeccionPares } from "./gds.js";
