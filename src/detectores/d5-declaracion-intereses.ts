/**
 * D5 · Declaración de intereses.
 *
 * Un funcionario declaró ante la Contraloría (DJCI, Ley 7089/2023) un vínculo
 * con una empresa que contrata con el Estado: es dueño, socio, directivo o
 * empleado, o lo es un familiar. La señal más fuerte es la de un integrante del
 * comité de evaluación (o administrador del contrato) de una licitación en la
 * que esa empresa ofertó.
 *
 * Cubre a quienes no son PEP: los PEP van en D2, para que la misma evidencia no
 * cuente dos veces. Los proveedores persona física que son funcionarios de la
 * convocante ya están en D1 (nómina de la SFP); aquí solo entran si integraron
 * el comité de su propia licitación.
 *
 * Niveles (ver declaraciones.ts para los casos):
 *
 * | caso                      | propio dueño/directivo | familiar dueño/directivo | propio empleo | familiar empleo |
 * |---------------------------|------|-------|-------|-------|
 * | comité de esa licitación  | alta | alta  | media | media |
 * | misma institución, en el cargo | alta | media | media | baja |
 * | misma institución, fuera de fechas | media | baja | baja | — |
 * | otra institución, en el cargo | baja | — | — | — |
 *
 * Un cargo de contrataciones (comité, UOC, administrador de contratos) en la
 * institución sube un nivel. Baja un nivel si la razón social tiene una sola
 * palabra distintiva o si la adjudicación es de fuera de las fechas del vínculo.
 */
import type { Session } from "neo4j-driver";
import { alertaDeclarante, QUERY_DECLARANTES, type FilaDeclarante, type ReglasDeclaraciones } from "./declaraciones.js";
import type { Alerta, Detector } from "./tipos.js";
import { ADJUDICACION_CANCELADA } from "./umbrales.js";

export const REGLAS_D5: ReglasDeclaraciones = {
  detector: "D5",
  niveles: {
    comite: { propio_control: "alta", familiar_control: "alta", propio_empleo: "media", familiar_empleo: "media" },
    misma_en_funciones: { propio_control: "alta", familiar_control: "media", propio_empleo: "media", familiar_empleo: "baja" },
    misma_fuera: { propio_control: "media", familiar_control: "baja", propio_empleo: "baja" },
    otra_en_funciones: { propio_control: "baja" },
  },
  soloCargosPep: false,
  titularSoloComite: true,
  mesesCercania: 12,
};

export const alertaD5 = (f: FilaDeclarante, r: ReglasDeclaraciones = REGLAS_D5): Alerta | null =>
  alertaDeclarante(f, r, "Declaración de intereses");

export const detectorD5: Detector<ReglasDeclaraciones> = {
  id: "D5",
  nombre: "Declaración de intereses",
  descripcion: "Funcionario (no PEP) que declaró a la Contraloría un vínculo con una empresa que oferta o gana en su institución o en su comité de evaluación.",
  parametros: REGLAS_D5,
  async ejecutar(session: Session, p: ReglasDeclaraciones) {
    const r = await session.run(QUERY_DECLARANTES, { pep: false, canceladas: ADJUDICACION_CANCELADA });
    return r.records.map((x) => alertaD5(x.toObject() as FilaDeclarante, p)).filter((a): a is Alerta => a !== null);
  },
};
