/**
 * D1 · Funcionario proveedor.
 *
 * Un proveedor persona física figura en la nómina de la SFP de la misma
 * entidad que le adjudica. Las inhabilidades de la ley de contrataciones
 * alcanzan a los funcionarios de la convocante, y aunque no haya
 * inhabilidad, es un conflicto de interés que alguien tiene que mirar.
 *
 * El cruce es por cédula: el RUC de una persona física es su cédula más el
 * dígito verificador. El nombre se usa solo para confirmar: si no coincide,
 * puede ser un error de carga y el nivel baja.
 *
 * También cubre sociedades: un socio, directivo o beneficiario final (Abogacía
 * del Tesoro, ES_TITULAR_DE con `rol`) que figura en la nómina de la entidad que
 * adjudica a la sociedad. Hay una alerta por persona y sociedad. El nivel baja
 * uno si el vínculo es débil (directivo sin cargo de mando, socio con menos de
 * `minParticipacion` %) o si la persona asumió después de las adjudicaciones.
 *
 * Niveles, por adjudicación:
 * - alta: figuraba en la nómina de la entidad convocante el mes de la adjudicación.
 * - media: figuró en esa entidad dentro de `mesesCercania` meses de la adjudicación,
 *   pero no ese mes (entró después, salió antes, o la entidad no publicó esa nómina).
 * - baja: ese mes figuraba en la nómina de otra entidad pública. Sube a media si
 *   el cargo en esa entidad es político (ministro, intendente, concejal… según
 *   `tipoPep`): su influencia no se limita a su propia entidad.
 * La alerta toma el nivel más alto de sus adjudicaciones.
 */
import type { Session } from "neo4j-driver";
import { normalizeName } from "../etl/normalize.js";
import { nombreSetNormalizado } from "../etl/fuentes/set.js";
import { tipoPep } from "../etl/fuentes/contraloria.js";
import { nivelPorLicitacion, type Alerta, type Detector, type Nivel } from "./tipos.js";
import { ADJUDICACION_CANCELADA, bajarNivel, fmtGs } from "./umbrales.js";

export interface ParametrosD1 {
  /** Distancia en meses para el nivel medio (antes o después de figurar en la nómina). */
  mesesCercania: number;
  /** Para el nivel bajo (otra entidad), monto mínimo adjudicado en el mes, en guaraníes. */
  montoMinimoOtraEntidad: number;
  /** Participación mínima, en %, para que un socio cuente como vínculo fuerte. */
  minParticipacion: number;
}

export const PARAMETROS_D1: ParametrosD1 = {
  mesesCercania: 12,
  montoMinimoOtraEntidad: 0,
  minParticipacion: 10,
};

/** Vínculo de la persona con una sociedad, según la Abogacía del Tesoro. */
export interface RolD1 {
  rol: "socio" | "directivo" | "beneficiario_final";
  /** Cargo del directivo o cadena de control del beneficiario. */
  detalle: string | null;
  porcentaje: number | null;
  /** Fecha de asunción o desde la que es beneficiario (ISO). */
  desde: string | null;
}

export interface VinculoD1 {
  codigo: string;
  entidad: string | null;
  meses: string[];
  cargos: string[];
  estados: string[];
  nombre_sfp: string | null;
  /** Meses en que la SFP publicó la nómina de esa entidad. */
  meses_entidad: string[];
}

export interface AdjudicacionD1 {
  ocid: string;
  titulo: string | null;
  institucion: string | null;
  /** Entidades de la SFP de la institución convocante (vacío si no se pudo unir). */
  codigos: string[];
  fecha: string;
  monto: number | null;
}

export interface FilaD1 {
  elementId: string;
  ruc: string;
  razon_social: string | null;
  razon_social_set: string | null;
  documento: string;
  nombre_persona: string | null;
  /** Vacío si es el titular del RUC (persona física); si no, sus roles en la sociedad. */
  roles?: RolD1[];
  vinculos: VinculoD1[];
  adjudicaciones: AdjudicacionD1[];
  fuentes: string[];
}

export type TipoCoincidencia = "misma_entidad_en_funciones" | "misma_entidad_cerca" | "otra_entidad_en_funciones";

export interface CoincidenciaD1 extends AdjudicacionD1 {
  tipo: TipoCoincidencia;
  mes: string;
  entidad: string | null;
  cargos: string[];
  estados: string[];
  /** Meses entre la adjudicación y el mes más cercano en la nómina (0 si figuraba ese mes). */
  distancia_meses: number;
  /** La SFP no publicó la nómina de la entidad el mes de la adjudicación. */
  sin_nomina_ese_mes: boolean;
}

const NIVEL_TIPO: Record<TipoCoincidencia, Nivel> = {
  misma_entidad_en_funciones: "alta",
  misma_entidad_cerca: "media",
  otra_entidad_en_funciones: "baja",
};

export function mesesEntre(a: string, b: string): number {
  const [ya, ma] = a.split("-").map(Number), [yb, mb] = b.split("-").map(Number);
  return Math.abs((ya * 12 + ma) - (yb * 12 + mb));
}

/** Clasifica cada adjudicación según el vínculo de la persona con la entidad convocante ese mes. */
export function coincidencias(f: FilaD1, p: ParametrosD1 = PARAMETROS_D1): CoincidenciaD1[] {
  const out: CoincidenciaD1[] = [];
  for (const a of f.adjudicaciones) {
    const mes = a.fecha.slice(0, 7);
    const propios = f.vinculos.filter((v) => a.codigos.includes(v.codigo));
    let mejor: CoincidenciaD1 | null = null;
    for (const v of propios) {
      const dist = Math.min(...v.meses.map((m) => mesesEntre(m, mes)));
      if (dist > p.mesesCercania) continue;
      const c: CoincidenciaD1 = {
        ...a, mes, entidad: v.entidad, cargos: v.cargos, estados: v.estados,
        tipo: dist === 0 ? "misma_entidad_en_funciones" : "misma_entidad_cerca",
        distancia_meses: dist, sin_nomina_ese_mes: !v.meses_entidad.includes(mes),
      };
      if (!mejor || c.distancia_meses < mejor.distancia_meses) mejor = c;
    }
    if (!mejor && (a.monto ?? 0) >= p.montoMinimoOtraEntidad) {
      const otra = f.vinculos.find((v) => !a.codigos.includes(v.codigo) && v.meses.includes(mes));
      if (otra) {
        mejor = {
          ...a, mes, entidad: otra.entidad, cargos: otra.cargos, estados: otra.estados,
          tipo: "otra_entidad_en_funciones", distancia_meses: 0, sin_nomina_ese_mes: false,
        };
      }
    }
    if (mejor) out.push(mejor);
  }
  return out;
}

/** Palabras en común entre dos nombres de persona (sin tildes ni partículas). */
export function nombresCoinciden(a: string | null | undefined, b: string | null | undefined): boolean {
  const particulas = new Set(["DE", "DEL", "LA", "LOS", "Y", "VDA"]);
  const pal = (s: string | null | undefined) => new Set(normalizeName(s).split(" ").filter((w) => w.length > 1 && !particulas.has(w)));
  const x = pal(a), y = pal(b);
  if (!x.size || !y.size) return false;
  let comunes = 0;
  for (const w of x) if (y.has(w)) comunes++;
  return comunes >= Math.min(2, x.size, y.size);
}

/** Llamados para contratar consultores individuales (la licitación es la contratación de la persona). */
export const CONSULTOR_INDIVIDUAL = /consultor(?:es|a|as)?\s+individual|consultor[ií]a\s+individual/i;
/** Servicios que puede prestar una persona contratada: consultoría, asesoría. */
export const SERVICIO_PERSONAL = /consultor|asesor/i;

const periodo = (meses: string[]) => (meses.length ? `${meses[0]} a ${meses[meses.length - 1]}` : "sin meses");

/**
 * Cargo político según `tipoPep` (el mismo criterio que D2). Los consejos de las
 * universidades nacionales no cuentan: los integran docentes y estudiantes.
 */
export function cargoPolitico(cargo: string, entidad: string | null): boolean {
  return !!tipoPep(cargo, entidad) && !/UNIVERSIDAD/i.test(entidad ?? "");
}

const textoPolitico = (cargos: string[]) =>
  `El cargo es político (${cargos.slice(0, 3).join("; ").toLowerCase()}): su influencia no se limita a su entidad, por eso sube a nivel medio. La nómina no dice si tenía el cargo justo ese mes, solo que lo tuvo en esa entidad.`;

/** Cargos de mando: los que deciden por la sociedad. */
export const CARGO_DE_MANDO = /presiden|gerent|represent|apoderad|administrador|director\s+titular|directora\s+titular|^director(a)?$/i;

const ETIQUETA_ROL: Record<RolD1["rol"], string> = { socio: "socio", directivo: "directivo", beneficiario_final: "beneficiario final" };

/** "socio (30 %), presidente": cómo está la persona en la sociedad. */
export function describirRoles(roles: RolD1[]): string {
  return roles.map((r) => {
    if (r.rol === "directivo") return (r.detalle ?? "directivo").toLowerCase();
    return `${ETIQUETA_ROL[r.rol]}${r.porcentaje ? ` (${r.porcentaje} %)` : ""}`;
  }).filter((x, i, all) => all.indexOf(x) === i).join(", ");
}

/** Fuerte: beneficiario final, socio con participación relevante o sin dato, o directivo con cargo de mando. */
export function rolFuerte(r: RolD1, p: ParametrosD1 = PARAMETROS_D1): boolean {
  if (r.rol === "beneficiario_final") return true;
  if (r.rol === "socio") return r.porcentaje === null || r.porcentaje >= p.minParticipacion;
  return CARGO_DE_MANDO.test((r.detalle ?? "").trim());
}

/** Convierte una fila del grafo en una alerta (o null si ninguna adjudicación coincide). Función pura. */
export function alertaD1(f: FilaD1, p: ParametrosD1 = PARAMETROS_D1): Alerta | null {
  const cs = coincidencias(f, p).sort((a, b) => a.fecha.localeCompare(b.fecha));
  if (!cs.length) return null;

  const orden: TipoCoincidencia[] = ["misma_entidad_en_funciones", "misma_entidad_cerca", "otra_entidad_en_funciones"];
  const principal = orden.find((t) => cs.some((c) => c.tipo === t))!;
  let nivel: Nivel = NIVEL_TIPO[principal];
  const deTipo = cs.filter((c) => c.tipo === principal);
  const monto = deTipo.reduce((s, c) => s + (c.monto ?? 0), 0);
  const entidades = [...new Set(deTipo.map((c) => c.entidad ?? "entidad sin nombre"))];
  // Cargos políticos (PEP) en la entidad donde figura, para el caso "otra entidad".
  const cargosPoliticos = principal === "otra_entidad_en_funciones"
    ? [...new Set(deTipo.flatMap((c) => c.cargos.filter((x) => cargoPolitico(x, c.entidad))))]
    : [];
  if (cargosPoliticos.length) nivel = "media";
  const roles = f.roles ?? [];
  const sociedad = roles.length > 0;
  const nombre = sociedad ? (f.nombre_persona ?? `cédula ${f.documento}`) : (f.razon_social ?? f.nombre_persona ?? f.ruc);
  const empresa = f.razon_social ?? f.ruc;

  const motivos: string[] = [];
  if (sociedad) {
    const quien = `${nombre} (cédula ${f.documento}), ${describirRoles(roles)} de ${empresa},`;
    if (principal === "misma_entidad_en_funciones") {
      motivos.push(`${quien} figura en la nómina de la SFP de ${entidades.join(", ")} el mismo mes en que esa entidad adjudicó a la sociedad: ${deTipo.length} adjudicación(es) por ${fmtGs(monto)}.`);
    } else if (principal === "misma_entidad_cerca") {
      const d = Math.min(...deTipo.map((c) => c.distancia_meses));
      motivos.push(`${quien} figuró en la nómina de la SFP de ${entidades.join(", ")} a ${d} mes(es) de una adjudicación de esa entidad a la sociedad: ${deTipo.length} adjudicación(es) por ${fmtGs(monto)}.`);
      if (deTipo.some((c) => c.sin_nomina_ese_mes)) {
        motivos.push("Para algún mes de adjudicación la SFP no tiene la nómina de esa entidad: puede que sí figurara y falte el dato.");
      }
    } else {
      motivos.push(`${quien} figuraba en la nómina de ${entidades.join(", ")} cuando otra entidad adjudicó a la sociedad ${deTipo.length} vez/veces por ${fmtGs(monto)}. No es la convocante, pero conviene revisar el caso.`);
    }
    if (cargosPoliticos.length) motivos.push(textoPolitico(cargosPoliticos));
    if (!roles.some((r) => rolFuerte(r, p))) {
      nivel = bajarNivel(nivel);
      motivos.push("Su vínculo con la sociedad es débil (directivo sin cargo de mando o socio minoritario): baja un nivel.");
    }
    const desdes = roles.map((r) => r.desde).filter((d): d is string => !!d);
    const ultima = deTipo[deTipo.length - 1].fecha.slice(0, 10);
    if (desdes.length === roles.length && desdes.every((d) => d > ultima)) {
      nivel = bajarNivel(nivel);
      motivos.push(`Según la Abogacía, el vínculo empieza el ${desdes.sort()[0]}, después de las adjudicaciones (la última, ${ultima}): puede que no fuera parte de la sociedad entonces.`);
    }
  } else if (principal === "misma_entidad_en_funciones") {
    motivos.push(`${nombre} (cédula ${f.documento}) figura en la nómina de la SFP de ${entidades.join(", ")} el mismo mes en que esa entidad le adjudicó: ${deTipo.length} adjudicación(es) por ${fmtGs(monto)}.`);
  } else if (principal === "misma_entidad_cerca") {
    const d = Math.min(...deTipo.map((c) => c.distancia_meses));
    motivos.push(`${nombre} (cédula ${f.documento}) figuró en la nómina de la SFP de ${entidades.join(", ")} a ${d} mes(es) de una adjudicación de esa entidad: ${deTipo.length} adjudicación(es) por ${fmtGs(monto)}.`);
    if (deTipo.some((c) => c.sin_nomina_ese_mes)) {
      motivos.push("Para algún mes de adjudicación la SFP no tiene la nómina de esa entidad: puede que sí figurara y falte el dato.");
    }
  } else {
    motivos.push(`${nombre} (cédula ${f.documento}) figuraba en la nómina de ${entidades.join(", ")} cuando otra entidad le adjudicó ${deTipo.length} vez/veces por ${fmtGs(monto)}. No es la convocante: un funcionario puede vender a otras entidades, pero conviene revisar el caso.`);
    if (cargosPoliticos.length) motivos.push(textoPolitico(cargosPoliticos));
  }
  const vinc = f.vinculos.filter((v) => deTipo.some((c) => c.entidad === v.entidad));
  for (const v of vinc) {
    motivos.push(`Nómina de ${v.entidad ?? v.codigo}: ${periodo(v.meses)} (${v.meses.length} mes(es)), ${v.estados.join("/").toLowerCase() || "vínculo sin dato"}${v.cargos.length ? `, cargo ${v.cargos.slice(0, 3).join("; ")}` : ""}.`);
  }

  // La licitación puede ser la misma contratación que figura en la nómina: los consultores
  // individuales (por ejemplo, de proyectos con el Banco Mundial) se contratan por la DNCP y
  // cobran como personal contratado.
  const individuales = deTipo.filter((c) => CONSULTOR_INDIVIDUAL.test(c.titulo ?? ""));
  const contratado = vinc.some((v) => v.estados.includes("CONTRATADO"));
  if (sociedad) {
    // Los consultores individuales son personas físicas: no aplica.
  } else if (principal !== "otra_entidad_en_funciones" && individuales.length === deTipo.length) {
    nivel = bajarNivel(nivel);
    motivos.push("Es una contratación de consultores individuales: la adjudicación y la nómina pueden ser el mismo contrato. Revisar si la persona ya trabajaba en la entidad antes del llamado.");
  } else if (principal !== "otra_entidad_en_funciones" && contratado && deTipo.some((c) => SERVICIO_PERSONAL.test(c.titulo ?? ""))) {
    motivos.push("Figura como contratado y lo adjudicado es una consultoría o asesoría: puede ser el mismo servicio registrado en las dos fuentes, o un doble pago por la misma tarea.");
  }

  const nombresSfp = [...new Set(f.vinculos.map((v) => v.nombre_sfp).filter((n): n is string => !!n))];
  // En una sociedad, la razón social de la SET es la de la empresa: no sirve para confirmar a la persona.
  const nombreSet = !sociedad && f.razon_social_set ? nombreSetNormalizado(f.razon_social_set) : null;
  const coincide = nombresSfp.some((n) => nombresCoinciden(n, sociedad ? f.nombre_persona : (f.nombre_persona ?? f.razon_social)) || (nombreSet && nombresCoinciden(n, nombreSet)));
  if (!coincide) {
    nivel = bajarNivel(nivel);
    motivos.push(`La cédula coincide pero el nombre no (${nombresSfp.join(" / ") || "sin nombre en la SFP"} en la SFP, ${f.nombre_persona ?? f.razon_social ?? "sin nombre"} en ${sociedad ? "la Abogacía" : "la DNCP"}): puede ser un error de carga.`);
  } else {
    motivos.push(`El nombre coincide en ${sociedad ? "la Abogacía del Tesoro" : `la DNCP${nombreSet ? ", la SET" : ""}`} y la SFP.`);
  }

  const { elementId, fuentes, vinculos, adjudicaciones, ...resto } = f;
  return {
    id: sociedad ? `D1:${f.ruc}:${f.documento}` : `D1:${f.ruc}`,
    detector: "D1",
    titulo: sociedad ? `Funcionario en una proveedora: ${nombre} (${empresa})` : `Funcionario proveedor: ${nombre}`,
    nivel,
    motivos,
    sujeto: { tipo: "Empresa", clave: f.ruc, elementId },
    involucra: [f.ruc],
    licitaciones: cs.map((c) => c.ocid),
    nivel_licitacion: nivelPorLicitacion(cs.map((c) => ({ ocid: c.ocid, nivel: NIVEL_TIPO[c.tipo] }))),
    evidencia: {
      ...resto,
      vinculos: vinculos.map(({ meses_entidad, ...v }) => ({ ...v, desde: v.meses[0] ?? null, hasta: v.meses[v.meses.length - 1] ?? null })),
      coincidencias: cs.slice(0, 40),
      total_coincidencias: cs.length,
    },
    fuentes,
  };
}

const QUERY = `
MATCH (p:Persona)-[:ES_TITULAR_DE]->(e:Empresa)
WHERE (p)-[:TRABAJA_EN]->(:EntidadPublica)
WITH DISTINCT p, e
// Sin rol: titular del RUC (OCDS). Con rol: socio, directivo o beneficiario final (Abogacía).
WITH p, e, CASE WHEN EXISTS { (p)-[t:ES_TITULAR_DE]->(e) WHERE t.rol IS NULL } THEN []
            ELSE [(p)-[t:ES_TITULAR_DE]->(e) | {rol: t.rol, detalle: t.detalle, porcentaje: t.porcentaje, desde: toString(t.desde)}] END AS roles
CALL (p) {
  MATCH (p)-[t:TRABAJA_EN]->(ep:EntidadPublica)
  RETURN collect({codigo: ep.codigo, entidad: coalesce(ep.nombre_sfp, ep.nombre), meses: t.meses, cargos: t.cargos,
                  estados: t.estados, nombre_sfp: t.nombre_sfp, meses_entidad: coalesce(ep.meses_sfp, [])}) AS vinculos,
         collect(DISTINCT t.fuente) AS fuentes_sfp
}
CALL (e) {
  MATCH (e)-[r:ADJUDICADA_EN]->(a:Adjudicacion)<-[:TIENE_ADJUDICACION]-(l:Licitacion)<-[:CONVOCA]-(i:Institucion)
  WHERE a.fecha_adjudicacion IS NOT NULL AND NOT coalesce(a.estado, '') IN $canceladas
  OPTIONAL MATCH (i)-[:PERTENECE_A]->(epi:EntidadPublica)
  WITH l, i, collect(DISTINCT epi.codigo) AS codigos, min(a.fecha_adjudicacion) AS fecha, sum(r.monto) AS monto
  RETURN collect({ocid: l.ocid, titulo: l.titulo, institucion: i.nombre, codigos: codigos,
                  fecha: toString(fecha), monto: monto}) AS adjudicaciones
}
WITH p, e, roles, vinculos, fuentes_sfp, adjudicaciones WHERE size(adjudicaciones) > 0
RETURN elementId(e) AS elementId, e.ruc AS ruc, e.razon_social AS razon_social, e.razon_social_set AS razon_social_set,
       p.documento AS documento, p.nombre_normalizado AS nombre_persona, roles, vinculos, adjudicaciones,
       [x IN [e.fuente, e.fuente_set] + fuentes_sfp WHERE x IS NOT NULL] AS fuentes
`;

export const detectorD1: Detector<ParametrosD1> = {
  id: "D1",
  nombre: "Funcionario proveedor",
  descripcion: "Proveedor persona física, o socio, directivo o beneficiario final de una sociedad proveedora, que figura en la nómina de la SFP de la entidad que adjudica (cruce por cédula).",
  parametros: PARAMETROS_D1,
  async ejecutar(session: Session, p: ParametrosD1) {
    const r = await session.run(QUERY, { canceladas: ADJUDICACION_CANCELADA });
    return r.records.map((rec) => alertaD1(rec.toObject() as FilaD1, p)).filter((a): a is Alerta => a !== null);
  },
};
