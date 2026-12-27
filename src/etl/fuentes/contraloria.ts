/**
 * Declaraciones juradas de intereses (DJCI, Ley 7089/2023) publicadas por la
 * Contraloría General de la República en https://portaldjbr.contraloria.gov.py.
 *
 * Cada declaración trae, además de los datos del declarante (con su cédula):
 *   A  familiares (cónyuge, padres, hermanos…) y dónde trabajan
 *   B  cargos en personas jurídicas (presidente, director, socio…)
 *   C  cargos públicos, con fechas; incluye a quienes integran comités de evaluación
 *      o administran contratos, y en las observaciones suele venir el ID del llamado
 *   D  contratos de trabajo o de servicios (contratante y cargo)
 *   E  actividades independientes (para quién)
 *   Conductas prohibidas: renuncias, ceses, enajenaciones
 *
 * El portal oculta el RUC de las empresas declaradas ("******"): el cruce con las
 * empresas del grafo se hace por la razón social, solo si es exacta (sin la forma
 * jurídica) y la tiene una sola empresa del grafo. Las cédulas y nombres de los
 * familiares también están ocultos; de ellos solo se guarda el parentesco.
 *
 * Las funciones de este archivo son puras: la carga está en scripts/ingest-djci.ts.
 */
import { normalizeName } from "../normalize.js";
import { mismoNombre, palabrasEntidad } from "./entidades.js";

export const FUENTE_DJCI = "Contraloría · Declaraciones juradas de intereses (portaldjbr.contraloria.gov.py)";

/** PDF oficial de la declaración, para verificar cada caso. */
export const urlDjci = (idPortal: number | string) =>
  `https://portaldjbr.contraloria.gov.py/portal-djbr/api/consultas/djci-descargarpdf/${idPortal}`;

export type Seccion = "A" | "B" | "C" | "D" | "E";
export type RolTipo = "propiedad" | "direccion" | "empleo" | "servicios";
export type TipoPep = "electivo" | "designado";

export interface CargoDeclarado {
  seccion: Seccion;
  institucion: string;
  cargo: string;
  desde: string | null;
  hasta: string | null;
  /** Fecha de fin cargada pero ilegible (p. ej. "9999-09-09"): el período no se sabe, no sigue abierto. */
  hasta_ilegible?: string;
  acto: string | null;
  observacion: string | null;
  pep: TipoPep | null;
  /** Comité de evaluación, administración de contratos, UOC, compras. */
  contrataciones: boolean;
  /** IDs de llamado de la DNCP citados en la observación de un cargo de contrataciones. */
  llamados: string[];
}

export interface VinculoDeclarado {
  seccion: Seccion;
  entidad: string;
  rol: string | null;
  rol_tipo: RolTipo;
  /** Solo en la sección A: el vínculo es de un familiar del declarante. */
  parentesco: string | null;
  desde: string | null;
  hasta: string | null;
  /** Fecha de fin cargada pero ilegible: ver CargoDeclarado. */
  hasta_ilegible?: string;
}

export interface DeclaracionDjci {
  id: string; // "DJCI-<id del portal>"
  id_portal: number;
  documento: string;
  nombre: string;
  motivo: string | null;
  fecha_presentacion: string | null;
  fecha_corte: string | null;
  cargos: CargoDeclarado[];
  vinculos: VinculoDeclarado[];
}

const texto = (v: unknown): string => (typeof v === "string" ? v.replace(/\s+/g, " ").trim() : "");

/**
 * Fecha ISO (AAAA-MM-DD) plausible, o null. Las declaraciones traen años como 0202 o 2202.
 * Un año "00AA" con AA entre 10 y 35 es el siglo omitido al cargar ("0023-08-15" → 2023-08-15).
 */
export function fechaDjci(v: unknown): string | null {
  const m = texto(v).match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return null;
  let anio = Number(m[1]);
  if (anio >= 10 && anio <= 35) anio += 2000;
  return anio >= 1950 && anio <= 2035 ? `${anio}-${m[2]}-${m[3]}` : null;
}

/** "0001-01-01" es el valor por defecto del portal: equivale a no haber cargado la fecha. */
const FECHA_VACIA = /^0001-01-01/;

/** El texto de una fecha cargada que no se puede leer, o undefined si está vacía o se lee bien. */
export function fechaIlegible(v: unknown): string | undefined {
  const t = texto(v);
  if (!t || FECHA_VACIA.test(t) || fechaDjci(t)) return undefined;
  return t.slice(0, 10);
}

/** Fecha de fin: la fecha leída y, si no se pudo leer lo cargado, el texto original. */
function fin(v: unknown): { hasta: string | null; hasta_ilegible?: string } {
  const ilegible = fechaIlegible(v);
  return ilegible ? { hasta: null, hasta_ilegible: ilegible } : { hasta: fechaDjci(v) };
}

/** Valores que la gente pone cuando no tiene nada que declarar, o que no nombran a nadie. */
const VACIOS = new Set([
  "", "0", "00", "NINGUNO", "NINGUNA", "NINGUNOS", "NO", "NO APLICA", "NO POSEE", "NO TIENE", "NO REGISTRA", "NA", "N A", "S D", "SIN DATOS",
  "NO CORRESPONDE", "PROPIO", "PROPIA", "PARTICULAR", "INDEPENDIENTE", "COMERCIANTE", "AMA DE CASA", "JUBILADO", "JUBILADA",
  "ESTUDIANTE", "PROFESIONAL INDEPENDIENTE", "ABOGADO LITIGANTE", "TRABAJADOR INDEPENDIENTE", "AGRICULTOR", "GANADERO",
  "CONSULTORIO PARTICULAR", "CONSULTORIO PROPIO", "NEGOCIO PROPIO", "EMPRESA PROPIA", "VARIOS", "CLIENTES VARIOS", "OTROS",
]);

export function esVacio(s: string | null | undefined): boolean {
  return VACIOS.has(normalizeName(s));
}

// --- Roles ------------------------------------------------------------------------

const PROPIEDAD = /\b(ACCIONISTA|SOCI[OA]S?|PROPIETARI[OA]|DUEN[OA]|TITULAR|FUNDADOR[A]?|CUOTAPARTISTA|PARTICIPACION|INTEGRANTE DE LA SOCIEDAD)\b/;
const DIRECCION = /\b(PRESIDENT[EA]|VICE ?PRESIDENT[EA]|DIRECTOR[A]?|DIRECTORIO|GERENT[EA]|SINDIC[OA]|APODERAD[OA]|REPRESENTANTE|CONSEJER[OA]|TESORER[OA]|ADMINISTRADOR[A]?)\b/;

export function tipoRol(rol: string | null | undefined, seccion: Seccion): RolTipo {
  const r = normalizeName(rol);
  if (PROPIEDAD.test(r)) return "propiedad";
  // "Administrador de contrato" no es un cargo directivo en la empresa.
  if (DIRECCION.test(r) && !/CONTRATO/.test(r)) return "direccion";
  return seccion === "E" ? "servicios" : "empleo";
}

/** El vínculo da control sobre la empresa (dueño, socio o directivo), no solo un empleo. */
export const esControl = (t: RolTipo) => t === "propiedad" || t === "direccion";

// --- Cargos públicos ----------------------------------------------------------------

/** Palabras que hacen que un cargo sea de apoyo, no la autoridad: "asesor del intendente". */
const APOYO = /\b(ASESOR[A]?|ASISTENTE|SECRETARI[OA]|AUXILIAR|JEFE|JEFA|ENCARGAD[OA]|TECNIC[OA]|CHOFER|GABINETE|COORDINADOR[A]?|FUNCIONARI[OA]|ADMINISTRATIV[OA])\b/;

/**
 * Persona expuesta políticamente según el cargo declarado. Es una aproximación
 * conservadora a la lista de la SEPRELAD: autoridades electas, ministros,
 * viceministros, presidentes y miembros de directorios o consejos de entes
 * públicos, magistrados y las máximas autoridades de los órganos de control.
 * No incluye a los directores generales ni a los jefes de área.
 */
export function tipoPep(cargo: string | null | undefined, institucion: string | null | undefined): TipoPep | null {
  const c = normalizeName(cargo);
  const inst = normalizeName(institucion);
  if (!c) return null;
  if (/^(PRESIDENT[EA] DE LA JUNTA (MUNICIPAL|DEPARTAMENTAL)|VICE ?PRESIDENT[EA] DE LA JUNTA)/.test(c)) return "electivo";
  if (APOYO.test(c)) return null;
  if (/^(SENADOR|DIPUTAD|PARLAMENTARI|CONVENCIONAL)/.test(c)) return "electivo";
  if (/^(CONCEJAL|CONSEJAL)/.test(c)) return "electivo";
  if (/^GOBERNADOR/.test(c) && /GOBERNACION|GOBIERNO DEPARTAMENTAL|DEPARTAMENT/.test(inst)) return "electivo";
  if (/^INTENDENTE/.test(c) && /MUNICIPALIDAD|MUNICIPIO/.test(inst)) return "electivo";
  if (/^(PRESIDENT[EA] DE LA REPUBLICA|VICE ?PRESIDENT[EA] DE LA REPUBLICA)/.test(c)) return "electivo";
  if (/^(MINISTR[OA]|VICE ?MINISTR[OA])\b/.test(c)) return "designado";
  if (/^(FISCAL GENERAL|CONTRALOR|SUB ?CONTRALOR|DEFENSOR[A]? DEL PUEBLO|PROCURADOR[A]? GENERAL|MAGISTRAD[OA]|COMANDANTE)/.test(c)) return "designado";
  if (/^SECRETARI[OA] EJECUTIV[OA]/.test(c)) return "designado";
  if (/^(MIEMBRO|INTEGRANTE|DIRECTOR[A]? TITULAR)\b.*\b(CONSEJO|DIRECTORIO)\b/.test(c) && !/COMITE|COMISION/.test(c)) return "designado";
  if (/^PRESIDENT[EA]\b/.test(c) && !/\b(COMITE|COMISION|MESA|ASOCIACION|SINDICATO|CLUB|CONSEJO DE ADMINISTRACION DE LA COOPERATIVA|JUNTA DE SANEAMIENTO)\b/.test(c)) return "designado";
  return null;
}

/** Cargo ligado a una contratación: comité de evaluación, administración de contratos, UOC, compras. */
export function esCargoContrataciones(cargo: string | null | undefined): boolean {
  const c = normalizeName(cargo);
  return /COMITE.*EVALUA|EVALUADOR[A]? DE OFERTAS|COMITE EVALUADOR|ADMINISTRADOR[A]? DE(L)? CONTRATO|\bUOC\b|UNIDAD OPERATIVA DE CONTRATACION|CONTRATACIONES|LICITACION|\bCOMPRAS\b|\bCONTRATOS\b|ADQUISICIONES|SUMINISTRO/.test(c);
}

/** IDs de llamado de la DNCP citados en un texto: "… DE OFERTAS DE … ID 468444", "ID N° 468.444". */
export function llamadosCitados(s: string | null | undefined): string[] {
  const out = new Set<string>();
  const re = /\bID(?:\s*(?:N[°ºO]?\.?|NRO\.?|DE LLAMADO|LLAMADO|:))*\s*(\d{3}\.?\d{3}|\d{5,7})\b/gi;
  for (const m of (s ?? "").matchAll(re)) out.add(m[1].replace(/\./g, ""));
  return [...out];
}

// --- Declaración -------------------------------------------------------------------

type Json = Record<string, unknown>;
const lista = (v: unknown): Json[] => (Array.isArray(v) ? v.filter((x): x is Json => !!x && typeof x === "object") : []);

/**
 * Lo necesario de un JSON del portal. Se descartan fecha de nacimiento, datos de
 * contacto, domicilio, título y los nombres de los familiares.
 */
export function declaracionDjci(d: Json): DeclaracionDjci | null {
  const idPortal = Number(d.id);
  const documento = texto(d.cedula).replace(/[.\s]/g, "").replace(/^0+/, "");
  if (!Number.isFinite(idPortal) || !/^\d{3,9}$/.test(documento)) return null;

  const cargos: CargoDeclarado[] = [];
  for (const c of lista(d.listIncC)) {
    let institucion = texto(c.institucion);
    const cargo = texto(c.cargo);
    const observacion = texto(c.observacion) || null;
    // Los administradores de contratos ponen como "institución" al proveedor y aclaran
    // "EN REPRESENTACION DE PETROPAR": la institución es la de la aclaración.
    const rep = observacion?.match(/EN REPRESENTACI[OÓ]N DE(?:L| LA)?\s+(.+)$/i);
    if (rep && /CONTRATO/i.test(cargo)) institucion = rep[1].trim();
    if (esVacio(institucion) && esVacio(cargo)) continue;
    const contrataciones = esCargoContrataciones(cargo);
    cargos.push({
      seccion: "C", institucion, cargo,
      desde: fechaDjci(c.fechaIni), ...fin(c.fechaFin),
      acto: c.nroActoAdministrativo != null ? String(c.nroActoAdministrativo) : null,
      observacion,
      pep: tipoPep(cargo, institucion),
      contrataciones,
      llamados: contrataciones ? llamadosCitados(`${cargo} ${observacion ?? ""}`) : [],
    });
  }

  const vinculos: VinculoDeclarado[] = [];
  const agregar = (seccion: Seccion, entidad: string, rol: string | null, desde: unknown, hasta: unknown, parentesco: string | null = null) => {
    if (esVacio(entidad)) return;
    vinculos.push({ seccion, entidad, rol: rol || null, rol_tipo: tipoRol(rol, seccion), parentesco, desde: fechaDjci(desde), ...fin(hasta) });
  };
  for (const b of lista(d.listIncB)) agregar("B", texto(b.institucion), texto(b.ocupacionCargo), b.fechaIni, b.fechaFin);
  for (const x of lista(d.listIncD)) agregar("D", texto(x.contratante), texto(x.cargo), x.fechaIni, x.fechaFin);
  for (const e of lista(d.listIncE)) agregar("E", texto(e.perFisicaJuridica), texto(e.actividadEjercida), e.fechaIni, e.fechaFin);
  for (const a of lista(d.listIncA)) {
    const parentesco = texto(a.gradoParentesco) || "FAMILIAR";
    for (const t of lista(a.detIncADetalleList)) {
      if (!/PRIVAD/i.test(texto(t.actividadLaboral))) continue;
      agregar("A", texto(t.entidad), texto(t.ocupacion), null, null, parentesco);
    }
  }

  return {
    id: `DJCI-${idPortal}`,
    id_portal: idPortal,
    documento,
    nombre: normalizeName(`${texto(d.nombres)} ${texto(d.apellidos)}`),
    motivo: texto(d.motivoPresentacion) || null,
    fecha_presentacion: fechaDjci(d.fechaPresentacion),
    fecha_corte: fechaDjci(d.fechaCorte),
    cargos,
    vinculos,
  };
}

// --- Empresas por razón social -----------------------------------------------------

/** Formas jurídicas y agregados que no distinguen una empresa de otra. */
const FORMAS = new Set([
  "SA", "SRL", "SAE", "SAECA", "SACI", "SAIC", "SAICA", "SACIA", "SACIAG", "SAI", "SAC", "EAS", "EIRL", "LTDA", "LIMITADA",
  "CIA", "CIAL", "IND", "COM", "IMP", "EXP", "Y", "E", "C", "I", "S", "A",
]);
const FRASES = [
  "SOCIEDAD ANONIMA EMISORA DE CAPITAL ABIERTO", "EMISORA DE CAPITAL ABIERTO", "SOCIEDAD ANONIMA",
  "SOCIEDAD DE RESPONSABILIDAD LIMITADA", "EMPRESA INDIVIDUAL DE RESPONSABILIDAD LIMITADA",
  "EMPRESA POR ACCIONES SIMPLIFICADAS", "EMPRESA POR ACCION SIMPLIFICADA", "INDUSTRIAL Y COMERCIAL", "COMERCIAL E INDUSTRIAL",
];
/**
 * Palabras que no distinguen a una empresa: una razón social hecha solo de ellas
 * ("GESTION EMPRESARIAL", "SERVICIOS GENERALES") no se cruza.
 */
const NO_DISTINTIVAS = new Set([
  "DE", "DEL", "LA", "LAS", "LOS", "EL", "Y", "E", "EN", "PARA", "PARAGUAY", "PARAGUAYA", "PARAGUAYO", "PY", "NACIONAL", "INTERNACIONAL",
  "GRUPO", "GROUP", "EMPRESA", "EMPRESAS", "EMPRESARIAL", "COMERCIAL", "COMERCIO", "SERVICIOS", "SERVICIO", "GENERALES", "GENERAL",
  "GESTION", "CONSULTORA", "CONSULTORES", "CONSULTORIA", "CONSULTING", "SOLUCIONES", "SOLUTIONS", "INGENIERIA", "CONSTRUCCIONES",
  "CONSTRUCTORA", "INVERSIONES", "SISTEMAS", "TECNOLOGIA", "TECNOLOGIAS", "DISTRIBUIDORA", "IMPORTADORA", "INDUSTRIAL", "INDUSTRIAS",
  "ASOCIADOS", "HERMANOS", "HNOS", "HIJOS", "NEGOCIOS", "PROYECTOS", "DESARROLLO", "TRADING", "MULTISERVICIOS", "CENTRO", "SUR", "NORTE",
]);

/**
 * Clave para comparar razones sociales: "Mare Group S.A." y "MARE GROUP SA" → "MARE GROUP".
 * Las letras sueltas seguidas se unen ("S A C I" → "SACI") y se quitan la forma jurídica final
 * y las frases como "SOCIEDAD ANONIMA".
 */
export function claveEmpresa(nombre: string | null | undefined): string {
  let s = ` ${normalizeName(nombre)} `;
  for (const f of FRASES) s = s.replaceAll(` ${f} `, " ");
  // Letras sueltas seguidas se unen: "S A C I" → "SACI", "E A S" → "EAS".
  const unidas: string[] = [];
  let enLetras = false;
  for (const w of s.trim().split(" ").filter(Boolean)) {
    if (w.length === 1 && enLetras) unidas[unidas.length - 1] += w;
    else unidas.push(w);
    enLetras = w.length === 1;
  }
  while (unidas.length > 1 && FORMAS.has(unidas[unidas.length - 1])) unidas.pop();
  return unidas.join(" ");
}

/** Palabras que distinguen a la empresa ("MARE GROUP" → 1: MARE). */
export function palabrasDistintivas(clave: string): number {
  return clave.split(" ").filter((w) => w.length > 2 && !NO_DISTINTIVAS.has(w) && !/^\d+$/.test(w)).length;
}

/** Claves alternativas de un nombre declarado: el nombre completo y lo que está entre paréntesis. */
export function clavesDeclaradas(nombre: string): string[] {
  const out = new Set<string>();
  const sinParen = nombre.replace(/\([^)]*\)/g, " ");
  out.add(claveEmpresa(sinParen));
  for (const m of nombre.matchAll(/\(([^)]+)\)/g)) out.add(claveEmpresa(m[1]));
  return [...out].filter((k) => k.length >= 4 && palabrasDistintivas(k) >= 1 && !esVacio(k));
}

export interface EmpresaParaCruce { ruc: string; razon_social: string | null; razon_social_set: string | null }

/** Índice de empresas por clave: solo sirven las claves que tiene una sola empresa. */
export class IndiceEmpresas {
  private readonly porClave = new Map<string, Set<string>>();

  constructor(empresas: EmpresaParaCruce[]) {
    for (const e of empresas) {
      for (const n of [e.razon_social, e.razon_social_set]) {
        if (!n) continue;
        const k = claveEmpresa(n.replace(/\([^)]*\)/g, " "));
        if (k.length < 4 || !palabrasDistintivas(k)) continue;
        let s = this.porClave.get(k);
        if (!s) this.porClave.set(k, (s = new Set()));
        s.add(e.ruc);
      }
    }
  }

  /** RUC de la única empresa con esa razón social, y la clave que coincidió. */
  buscar(nombreDeclarado: string): { ruc: string; clave: string; palabras: number } | null {
    for (const k of clavesDeclaradas(nombreDeclarado)) {
      const s = this.porClave.get(k);
      if (s?.size === 1) return { ruc: [...s][0], clave: k, palabras: palabrasDistintivas(k) };
    }
    return null;
  }
}

// --- Instituciones por nombre o sigla ---------------------------------------------

export interface InstitucionDncp { id_dncp: string; nombre: string | null }

/** Tipo de entidad del nombre (la primera palabra que lo dice), para no unir un ministerio con un instituto. */
function tipoEntidad(nombre: string): string | null {
  const m = normalizeName(nombre).match(/\b(MUNICIPALIDAD|MINISTERIO|GOBERNACION|GOBIERNO DEPARTAMENTAL|UNIVERSIDAD|INSTITUTO|DIRECCION|SECRETARIA|BANCO|CAJA|COMISION|CONSEJO|AGENCIA|ADMINISTRACION|SERVICIO|FONDO|HOSPITAL|FACULTAD)\b/);
  if (!m) return null;
  return m[1] === "GOBIERNO DEPARTAMENTAL" ? "GOBERNACION" : m[1];
}

/** "Corte Suprema de Justicia (CSJ)" → "CSJ"; "Contraloría General de la República (C.G.R.)" → "CGR". */
export function siglaDe(nombre: string | null | undefined): string | null {
  const m = (nombre ?? "").replace(/\s*\/.*$/, "").match(/\(([^)]+)\)\s*$/);
  if (!m) return null;
  const s = normalizeName(m[1]).replace(/\s+/g, "");
  return s.length >= 2 && /^[A-Z]+$/.test(s) ? s : null;
}

const madreDe = (nombre: string | null) => {
  const i = nombre?.lastIndexOf(" / ") ?? -1;
  return i > 0 ? nombre!.slice(i + 3).trim() : null;
};
const sinMadre = (nombre: string | null) => (nombre ?? "").replace(/\s*\/.*$/, "");

/**
 * Busca la institución de la DNCP que nombra un cargo declarado. Acepta la sigla
 * ("MUVH", "IPS"), el mismo nombre ("GOBERNACION DE ÑEEMBUCU") o un nombre corto
 * contenido en el oficial y del mismo tipo ("MINISTERIO DE SALUD"), siempre que
 * haya una sola candidata. Devuelve la institución y sus unidades ("… / Corte
 * Suprema de Justicia"), porque un cargo en la Corte es un cargo en sus unidades.
 */
export class IndiceInstituciones {
  private readonly principales: InstitucionDncp[];
  private readonly porSigla = new Map<string, InstitucionDncp[]>();
  private readonly unidades = new Map<string, string[]>();

  constructor(insts: InstitucionDncp[]) {
    this.principales = insts.filter((i) => !madreDe(i.nombre));
    for (const i of this.principales) {
      const s = siglaDe(i.nombre);
      if (s) this.porSigla.set(s, [...(this.porSigla.get(s) ?? []), i]);
    }
    const porNombre = new Map(this.principales.map((i) => [normalizeName(sinMadre(i.nombre).replace(/\([^)]*\)/g, " ")), i.id_dncp]));
    for (const u of insts) {
      const m = madreDe(u.nombre);
      const id = m ? porNombre.get(normalizeName(m.replace(/\([^)]*\)/g, " "))) : undefined;
      if (id) this.unidades.set(id, [...(this.unidades.get(id) ?? []), u.id_dncp]);
    }
  }

  private candidatas(parte: string): InstitucionDncp[] {
    const p = normalizeName(parte);
    if (!p || p.length < 2) return [];
    // Una sigla sola ("MUVH", "IPS", "C.G.R." → "C G R").
    const sigla = p.replace(/\s+/g, "");
    const pareceSigla = !p.includes(" ") || p.split(" ").every((w) => w.length === 1);
    if (pareceSigla && this.porSigla.has(sigla)) return this.porSigla.get(sigla)!;
    const tipo = tipoEntidad(p);
    const mismas = this.principales.filter((i) => mismoNombre(p, sinMadre(i.nombre)) && (!tipo || !tipoEntidad(i.nombre ?? "") || tipoEntidad(i.nombre ?? "") === tipo));
    if (mismas.length) return mismas;
    if (!tipo) return [];
    const pal = palabrasEntidad(p);
    if (!pal.size) return [];
    return this.principales.filter((i) => {
      if (tipoEntidad(i.nombre ?? "") !== tipo) return false;
      const otras = palabrasEntidad(sinMadre(i.nombre));
      for (const w of pal) if (!otras.has(w)) return false;
      return true;
    });
  }

  /** id_dncp de la institución y sus unidades, o [] si no hay una sola candidata. */
  buscar(declarada: string | null | undefined): string[] {
    const d = (declarada ?? "").trim();
    if (esVacio(d)) return [];
    const partes = [d, ...d.split(/\s+[-–]\s+|[()/]/).map((x) => x.trim()).filter((x) => x && x !== d)];
    for (const parte of partes) {
      const c = this.candidatas(parte);
      if (c.length === 1) return [c[0].id_dncp, ...(this.unidades.get(c[0].id_dncp) ?? [])];
      if (c.length > 1) return [];
    }
    return [];
  }
}
