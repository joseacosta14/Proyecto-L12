/**
 * D2 · PEP vinculado.
 *
 * Una persona expuesta políticamente (autoridad electa, ministro, presidente o
 * miembro del directorio de un ente, magistrado…) es proveedora del Estado
 * (cruce por cédula) o declaró a la Contraloría un vínculo, propio o de un
 * familiar, con una empresa que gana contratos públicos.
 *
 * El carácter de PEP sale del cargo que la misma persona declaró en su DJCI
 * (ver `tipoPep` en src/etl/fuentes/contraloria.ts). La lista del TSJE de
 * autoridades electas no está disponible desde la máquina de desarrollo (el
 * sitio bloquea los accesos automáticos), así que quedan fuera los PEP que no
 * presentaron la declaración de intereses.
 *
 * Niveles:
 *
 * | caso                      | propio dueño/directivo | familiar dueño/directivo | propio empleo | familiar empleo |
 * |---------------------------|------|------|-------|------|
 * | comité de esa licitación  | alta | alta | media | media |
 * | misma institución, en el cargo | alta | alta | media | baja |
 * | misma institución, fuera de fechas | media | media | baja | baja |
 * | otra institución, en el cargo de PEP | media | baja | — | — |
 *
 * "Propio dueño" incluye al PEP que es él mismo proveedor persona física. Baja
 * un nivel si la razón social tiene una sola palabra distintiva o si la
 * adjudicación es de fuera de las fechas del vínculo.
 */
import type { Session } from "neo4j-driver";
import { alertaDeclarante, QUERY_DECLARANTES, type FilaDeclarante, type ReglasDeclaraciones } from "./declaraciones.js";
import type { Alerta, Detector } from "./tipos.js";
import { ADJUDICACION_CANCELADA } from "./umbrales.js";

export const REGLAS_D2: ReglasDeclaraciones = {
  detector: "D2",
  niveles: {
    comite: { propio_control: "alta", familiar_control: "alta", propio_empleo: "media", familiar_empleo: "media" },
    misma_en_funciones: { propio_control: "alta", familiar_control: "alta", propio_empleo: "media", familiar_empleo: "baja" },
    misma_fuera: { propio_control: "media", familiar_control: "media", propio_empleo: "baja", familiar_empleo: "baja" },
    otra_en_funciones: { propio_control: "media", familiar_control: "baja" },
  },
  soloCargosPep: true,
  titularSoloComite: false,
  mesesCercania: 12,
};

export const alertaD2 = (f: FilaDeclarante, r: ReglasDeclaraciones = REGLAS_D2): Alerta | null =>
  alertaDeclarante(f, r, "PEP vinculado");

export const detectorD2: Detector<ReglasDeclaraciones> = {
  id: "D2",
  nombre: "PEP vinculado",
  descripcion: "Persona expuesta políticamente (por el cargo que declaró a la Contraloría) que es proveedora o está vinculada a una empresa que gana contratos.",
  parametros: REGLAS_D2,
  async ejecutar(session: Session, p: ReglasDeclaraciones) {
    const r = await session.run(QUERY_DECLARANTES, { pep: true, canceladas: ADJUDICACION_CANCELADA });
    return r.records.map((x) => alertaD2(x.toObject() as FilaDeclarante, p)).filter((a): a is Alerta => a !== null);
  },
};
