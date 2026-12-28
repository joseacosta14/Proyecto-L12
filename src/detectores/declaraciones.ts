/**
 * Lógica común de D2 (PEP vinculado), D4 (cambio de poder) y D5 (declaración
 * de intereses): las tres parten de las declaraciones juradas de intereses de la
 * Contraloría (DJCI) cargadas con `npm run ingest:djci`.
 *
 * Una persona declara cargos públicos (con fechas) y vínculos con empresas:
 * propios (socio, director, empleado…) o de familiares. Las empresas se unieron
 * por razón social, porque el portal oculta los RUC; una persona que además es
 * proveedor persona física se une por cédula (vínculo "titular"). Los socios,
 * directivos y beneficiarios finales de la Abogacía del Tesoro también se unen
 * por cédula (vínculo "abogacia"): agregan empresas que la persona no declaró y
 * confirman las que se unieron por nombre.
 *
 * Para cada empresa vinculada se buscan sus adjudicaciones y se clasifican:
 * - comite: la persona declaró integrar el comité de evaluación o administrar el
 *   contrato de una licitación en la que la empresa ofertó.
 * - misma_en_funciones: la empresa ganó en una institución donde la persona
 *   declaró un cargo, dentro de las fechas del cargo.
 * - misma_fuera: en esa institución, pero fuera de las fechas (hasta
 *   `mesesCercania` meses) o con el cargo sin fechas.
 * - otra_en_funciones: en otra institución, mientras la persona tenía un cargo.
 */
import type { CargoDeclarado, RolTipo } from "../etl/fuentes/contraloria.js";
import { esControl } from "../etl/fuentes/contraloria.js";
import { mesesEntre } from "./d1-funcionario-proveedor.js";
import type { Alerta, Nivel } from "./tipos.js";
import { PESO_NIVEL, nivelPorLicitacion } from "./tipos.js";
import { bajarNivel, fmtGs } from "./umbrales.js";

export interface CargoD extends CargoDeclarado { instituciones: string[]; declaracion: string }

export interface VinculoD {
  seccion: string; // A..E de la DJCI, "titular" (RUC = cédula) o "abogacia" (Abogacía del Tesoro)
  rol: string | null;
  rol_tipo: RolTipo;
  parentesco: string | null;
  desde: string | null;
  hasta: string | null;
  hasta_ilegible?: string | null;
  nombre_declarado: string | null;
  palabras: number | null;
  declaracion: string | null;
  url: string | null;
}

export interface AdjudicacionD { ocid: string; titulo: string | null; id_dncp: string; institucion: string | null; fecha: string; monto: number | null }

export interface ComiteD {
  ocid: string; titulo: string | null; institucion: string | null; cargo: string; desde: string | null; hasta: string | null;
  declaracion: string; oferto: boolean; gano: boolean; monto: number | null;
}

export interface EmpresaD {
  elementId: string; ruc: string; razon_social: string | null; fuente: string | null;
  vinculos: VinculoD[]; adjudicaciones: AdjudicacionD[]; comites: ComiteD[];
}

export interface DeclaracionD { id: string; url: string | null; motivo: string | null; fecha_presentacion: string | null; cargos_json: string | null }

export interface FilaDeclarante {
  elementId: string; documento: string; nombre: string | null; pep: boolean;
  declaraciones: DeclaracionD[]; empresas: EmpresaD[]; fuentes: string[];
}

export type Caso = "comite" | "misma_en_funciones" | "misma_fuera" | "otra_en_funciones";
export type Relacion = "propio_control" | "familiar_control" | "propio_empleo" | "familiar_empleo";

export const ORDEN_RELACION: Relacion[] = ["propio_control", "familiar_control", "propio_empleo", "familiar_empleo"];

export function relacionDe(v: VinculoD): Relacion {
  return `${v.seccion === "A" ? "familiar" : "propio"}_${esControl(v.rol_tipo) ? "control" : "empleo"}` as Relacion;
}

/** Vínculo unido por cédula, no por nombre. */
export const porCedula = (v: VinculoD) => v.seccion === "titular" || v.seccion === "abogacia";

/** A igual relación: el titular del RUC, después lo declarado (trae fechas y la declaración), después la Abogacía. */
const ORDEN_FUENTE = (v: VinculoD) => (v.seccion === "titular" ? 0 : v.seccion === "abogacia" ? 2 : 1);

/** El vínculo más fuerte de la persona con la empresa (dueño propio antes que empleo de un familiar). */
export function vinculoPrincipal(vs: VinculoD[]): VinculoD {
  return [...vs].sort((a, b) => ORDEN_RELACION.indexOf(relacionDe(a)) - ORDEN_RELACION.indexOf(relacionDe(b)) || ORDEN_FUENTE(a) - ORDEN_FUENTE(b))[0];
}

/** Cargos de todas las declaraciones de la persona, sin repetir. */
export function cargosDe(f: FilaDeclarante): CargoD[] {
  const out = new Map<string, CargoD>();
  for (const d of f.declaraciones) {
    let cs: CargoD[] = [];
    try { cs = JSON.parse(d.cargos_json ?? "[]"); } catch { /* sin cargos */ }
    for (const c of cs) {
      const k = `${c.institucion}|${c.cargo}|${c.desde}`;
      const prev = out.get(k);
      // De la misma posición, la declaración más nueva trae la fecha de fin.
      if (!prev || (!prev.hasta && c.hasta)) out.set(k, { ...c, declaracion: d.id });
    }
  }
  return [...out.values()];
}

const dia = (f: string) => f.slice(0, 10);

/**
 * La fecha cae dentro del período (sin fin = sigue). Sin ninguna fecha, null: no se sabe.
 * Con una fecha de fin cargada pero ilegible, después del inicio tampoco se sabe: null.
 */
export function dentro(fecha: string, desde: string | null, hasta: string | null, hastaIlegible?: string | null): boolean | null {
  if (!desde && !hasta) return null;
  if (desde && dia(fecha) < desde) return false;
  if (!hasta && hastaIlegible) return null;
  return !hasta || dia(fecha) <= hasta;
}

/** Meses entre una fecha y el período (0 si está dentro; null si no se sabe). */
export function distanciaMeses(fecha: string, desde: string | null, hasta: string | null, hastaIlegible?: string | null): number | null {
  if (!desde && !hasta) return null;
  const m = fecha.slice(0, 7);
  if (desde && dia(fecha) < desde) return mesesEntre(m, desde.slice(0, 7));
  if (!hasta && hastaIlegible) return null;
  if (hasta && dia(fecha) > hasta) return mesesEntre(m, hasta.slice(0, 7));
  return 0;
}

/** Cómo se lee el fin de un período: la fecha, "sin fin" o la fecha ilegible tal como se cargó. */
export function textoFin(hasta: string | null, hastaIlegible?: string | null): string {
  return hasta ?? (hastaIlegible ? `fecha de fin ilegible ("${hastaIlegible}")` : "sin fin");
}

export interface CoincidenciaD {
  caso: Caso;
  nivel: Nivel;
  ruc: string;
  razon_social: string | null;
  relacion: Relacion;
  rol: string | null;
  parentesco: string | null;
  ocid: string;
  titulo: string | null;
  institucion: string | null;
  fecha: string | null;
  monto: number | null;
  cargo: string | null;
  cargo_desde: string | null;
  cargo_hasta: string | null;
  cargo_hasta_ilegible?: string | null;
  distancia_meses: number | null;
  /** La adjudicación cae fuera de las fechas declaradas del vínculo con la empresa. */
  vinculo_fuera_de_fecha: boolean;
  gano?: boolean;
}

export interface ReglasDeclaraciones {
  detector: "D2" | "D5";
  niveles: Record<Caso, Partial<Record<Relacion, Nivel>>>;
  /** Cargos que cuentan para "otra institución en funciones": todos (D5) o solo los de PEP (D2). */
  soloCargosPep: boolean;
  /** El vínculo "titular" (proveedor persona física) solo cuenta en comités (D5: lo demás es D1). */
  titularSoloComite: boolean;
  mesesCercania: number;
}

const subir = (n: Nivel): Nivel => (n === "baja" ? "media" : "alta");

/** Clasifica las adjudicaciones de cada empresa vinculada. Función pura. */
export function coincidenciasDeclarante(f: FilaDeclarante, r: ReglasDeclaraciones): CoincidenciaD[] {
  const cargos = cargosDe(f);
  const enFunciones = cargos.filter((c) => !r.soloCargosPep || c.pep);
  const out: CoincidenciaD[] = [];
  for (const e of f.empresas) {
    const vinculos = e.vinculos.filter((v) => !(r.titularSoloComite && v.seccion === "titular"));
    const comitesTitular = r.titularSoloComite && e.vinculos.some((v) => v.seccion === "titular");
    if (!vinculos.length && !comitesTitular) continue;
    const v = vinculoPrincipal(vinculos.length ? vinculos : e.vinculos);
    const relacion = relacionDe(v);
    // Un nombre con una sola palabra distintiva ("LUMINOTECNIA") puede ser otra empresa,
    // salvo que la cédula confirme el vínculo.
    const nombreDebil = !e.vinculos.some(porCedula) && (v.palabras ?? 2) < 2;
    const base = { ruc: e.ruc, razon_social: e.razon_social, relacion, rol: v.rol, parentesco: v.parentesco };
    const ajustar = (n: Nivel | undefined, fecha: string | null) => {
      if (!n) return null;
      const fuera = !!fecha && dentro(fecha, v.desde, v.hasta, v.hasta_ilegible) === false;
      let nivel = n;
      if (nombreDebil) nivel = bajarNivel(nivel);
      if (fuera) nivel = bajarNivel(nivel);
      return { nivel, fuera };
    };

    const enComite = new Set<string>();
    for (const c of e.comites) {
      const vc = comitesTitular && !vinculos.length ? e.vinculos.find((x) => x.seccion === "titular")! : v;
      const n = ajustar(r.niveles.comite[relacionDe(vc)], null);
      if (!n) continue;
      enComite.add(c.ocid);
      out.push({
        ...base, relacion: relacionDe(vc), rol: vc.rol, parentesco: vc.parentesco, caso: "comite", nivel: n.nivel,
        ocid: c.ocid, titulo: c.titulo, institucion: c.institucion, fecha: null, monto: c.gano ? c.monto : null,
        cargo: c.cargo, cargo_desde: c.desde, cargo_hasta: c.hasta, distancia_meses: null, vinculo_fuera_de_fecha: false, gano: c.gano,
      });
    }
    if (!vinculos.length) continue;

    for (const a of e.adjudicaciones) {
      if (enComite.has(a.ocid)) continue;
      const propios = cargos.filter((c) => c.instituciones.includes(a.id_dncp));
      let caso: Caso | null = null;
      let cargo: CargoD | null = null;
      let dist: number | null = null;
      const vigente = propios.find((c) => dentro(a.fecha, c.desde, c.hasta, c.hasta_ilegible) === true);
      if (vigente) { caso = "misma_en_funciones"; cargo = vigente; dist = 0; }
      else if (propios.length) {
        const ds = propios.map((c) => ({ c, d: distanciaMeses(a.fecha, c.desde, c.hasta, c.hasta_ilegible) }));
        const cerca = ds.filter((x) => x.d === null || x.d <= r.mesesCercania).sort((x, y) => (x.d ?? 99) - (y.d ?? 99))[0];
        if (cerca) { caso = "misma_fuera"; cargo = cerca.c; dist = cerca.d; }
      }
      if (!caso) {
        const otro = enFunciones.find((c) => !c.instituciones.includes(a.id_dncp) && dentro(a.fecha, c.desde, c.hasta, c.hasta_ilegible) === true);
        if (otro) { caso = "otra_en_funciones"; cargo = otro; dist = 0; }
      }
      if (!caso || !cargo) continue;
      let nivelBase = r.niveles[caso][relacion];
      // Si el cargo en esa institución es de contrataciones (comité, UOC, administrador de contratos), pesa más.
      if (nivelBase && caso === "misma_en_funciones" && cargo.contrataciones) nivelBase = subir(nivelBase);
      const n = ajustar(nivelBase, a.fecha);
      if (!n) continue;
      out.push({
        ...base, caso, nivel: n.nivel, ocid: a.ocid, titulo: a.titulo, institucion: a.institucion, fecha: a.fecha, monto: a.monto,
        cargo: `${cargo.cargo} · ${cargo.institucion}`, cargo_desde: cargo.desde, cargo_hasta: cargo.hasta, cargo_hasta_ilegible: cargo.hasta_ilegible ?? null,
        distancia_meses: dist, vinculo_fuera_de_fecha: n.fuera,
      });
    }
  }
  const orden: Caso[] = ["comite", "misma_en_funciones", "misma_fuera", "otra_en_funciones"];
  return out.sort((a, b) => PESO_NIVEL[b.nivel] - PESO_NIVEL[a.nivel] || orden.indexOf(a.caso) - orden.indexOf(b.caso) || (b.monto ?? 0) - (a.monto ?? 0));
}

const ROL_TEXTO: Record<Relacion, string> = {
  propio_control: "dueño, socio o directivo", familiar_control: "un familiar es dueño, socio o directivo",
  propio_empleo: "trabaja o presta servicios", familiar_empleo: "un familiar trabaja ahí",
};

/** `declaroOtro`: en un vínculo de la Abogacía, si la persona declaró a la Contraloría algún vínculo con esa empresa. */
export function textoVinculo(v: VinculoD, declaroOtro = false): string {
  if (v.seccion === "titular") return "es el titular del RUC (persona física, cruce por cédula)";
  if (v.seccion === "abogacia") {
    return `según la Abogacía del Tesoro es ${(v.rol ?? "vinculado").toLowerCase()}${v.desde ? ` desde el ${v.desde}` : ""} (cruce por cédula)` +
      (declaroOtro ? "" : "; no declaró este vínculo a la Contraloría");
  }
  const quien = v.seccion === "A" ? `su ${(v.parentesco ?? "familiar").toLowerCase()} figura` : "figura";
  const periodo = v.desde || v.hasta || v.hasta_ilegible ? ` (${v.desde ?? "?"} a ${textoFin(v.hasta, v.hasta_ilegible)})` : "";
  return `${quien} como ${(v.rol ?? "vinculado").toLowerCase()} de "${v.nombre_declarado}"${periodo} (sección ${v.seccion} de la declaración)`;
}

const TITULO_CASO: Record<Caso, string> = {
  comite: "en el comité de evaluación o la administración del contrato",
  misma_en_funciones: "en la institución donde tiene el cargo, durante el cargo",
  misma_fuera: "en la institución donde tiene el cargo, fuera de las fechas declaradas",
  otra_en_funciones: "en otras instituciones, mientras tiene un cargo público",
};

/** Arma la alerta de un declarante (o null si nada coincide). Función pura. */
export function alertaDeclarante(f: FilaDeclarante, r: ReglasDeclaraciones, titulo: string): Alerta | null {
  const cs = coincidenciasDeclarante(f, r);
  if (!cs.length) return null;
  const nivel = cs[0].nivel;
  const cargos = cargosDe(f);
  const nombre = f.nombre ?? f.documento;
  const motivos: string[] = [];
  if (f.pep) {
    const pep = cargos.filter((c) => c.pep).map((c) => `${c.cargo} en ${c.institucion} (${c.desde ?? "?"} a ${textoFin(c.hasta, c.hasta_ilegible)})`);
    motivos.push(`${nombre} (cédula ${f.documento}) es persona expuesta políticamente por el cargo que declaró: ${[...new Set(pep)].slice(0, 3).join("; ")}.`);
  }

  const porEmpresa = new Map<string, CoincidenciaD[]>();
  for (const c of cs) porEmpresa.set(c.ruc, [...(porEmpresa.get(c.ruc) ?? []), c]);
  for (const [ruc, lista] of [...porEmpresa].slice(0, 5)) {
    const e = f.empresas.find((x) => x.ruc === ruc)!;
    const mismos = e.vinculos.filter((x) => relacionDe(x) === lista[0].relacion);
    const v = vinculoPrincipal(mismos.length ? mismos : e.vinculos);
    const caso = lista[0].caso;
    const delCaso = lista.filter((c) => c.caso === caso);
    const monto = delCaso.reduce((s, c) => s + (c.monto ?? 0), 0);
    const razon = e.razon_social ?? ruc;
    if (caso === "comite") {
      const ganadas = delCaso.filter((c) => c.gano);
      motivos.push(`${nombre} declaró el cargo "${delCaso[0].cargo}" en ${delCaso.length} licitación(es) en la(s) que ofertó ${razon} (${ROL_TEXTO[delCaso[0].relacion]}: ${textoVinculo(v)}): ${delCaso.map((c) => `"${c.titulo ?? c.ocid}"`).slice(0, 3).join(", ")}${ganadas.length ? `. La empresa ganó ${ganadas.length} de ellas por ${fmtGs(monto)}` : ""}.`);
    } else {
      const declarados = e.vinculos.filter((x) => !porCedula(x));
      const tv = textoVinculo(v, declarados.length > 0);
      const vinculoTxt = porCedula(v) ? `${tv[0].toUpperCase()}${tv.slice(1)}.` : `En la declaración ${tv}.`;
      motivos.push(`${razon} ganó ${delCaso.length} adjudicación(es) por ${fmtGs(monto)} ${TITULO_CASO[caso]} (${delCaso[0].cargo}, ${delCaso[0].cargo_desde ?? "?"} a ${textoFin(delCaso[0].cargo_hasta, delCaso[0].cargo_hasta_ilegible)}). ${vinculoTxt}`);
      if (v.seccion === "abogacia" && declarados.length) motivos.push(`En la declaración ${textoVinculo(vinculoPrincipal(declarados))}.`);
      if (delCaso.some((c) => c.vinculo_fuera_de_fecha)) motivos.push(`Alguna adjudicación de ${razon} es de fuera de las fechas declaradas del vínculo con la empresa.`);
      if (caso === "misma_fuera" && delCaso.some((c) => c.distancia_meses === null)) {
        motivos.push(delCaso.some((c) => c.cargo_hasta_ilegible)
          ? "La fecha de fin del cargo no se puede leer en la declaración: no se sabe si lo ocupaba al adjudicarse."
          : "El cargo no tiene fechas en la declaración: no se sabe si lo ocupaba al adjudicarse.");
      }
    }
    const abog = e.vinculos.filter((x) => x.seccion === "abogacia");
    if (v.seccion !== "abogacia" && v.seccion !== "titular" && abog.length) {
      motivos.push(`La Abogacía del Tesoro confirma el vínculo por cédula: ${[...new Set(abog.map((x) => (x.rol ?? "vinculado").toLowerCase()))].join(", ")} de ${razon}.`);
    }
    if (!e.vinculos.some(porCedula) && (v.palabras ?? 2) < 2) motivos.push(`"${v.nombre_declarado}" tiene una sola palabra distintiva: puede ser otra empresa con un nombre parecido. El nivel baja.`);
  }
  if (porEmpresa.size > 5) motivos.push(`Hay ${porEmpresa.size - 5} empresa(s) vinculada(s) más en la evidencia.`);
  if (f.empresas.some((e) => porEmpresa.has(e.ruc) && !e.vinculos.some(porCedula))) {
    motivos.push("Las empresas se unieron por su razón social exacta, porque el portal de la Contraloría oculta los RUC declarados: verificar en la declaración antes de sacar conclusiones.");
  }
  if (cs.some((c) => c.relacion.startsWith("familiar"))) {
    motivos.push("Los vínculos de familiares no traen nombre ni cédula en el portal; solo el parentesco.");
  }

  const empresas = f.empresas.filter((e) => porEmpresa.has(e.ruc));
  return {
    id: `${r.detector}:${f.documento}`,
    detector: r.detector,
    titulo: `${titulo}: ${nombre}`,
    nivel,
    motivos,
    sujeto: { tipo: "Persona", clave: f.documento, elementId: f.elementId },
    involucra: empresas.map((e) => e.ruc),
    licitaciones: cs.map((c) => c.ocid),
    nivel_licitacion: nivelPorLicitacion(cs),
    evidencia: {
      documento: f.documento,
      nombre,
      pep: f.pep,
      declaraciones: f.declaraciones.map(({ cargos_json, ...d }) => d),
      cargos: cargos.map(({ declaracion, observacion, ...c }) => ({ ...c, declaracion })),
      empresas: empresas.map((e) => ({ ruc: e.ruc, razon_social: e.razon_social, vinculos: e.vinculos })),
      coincidencias: cs.slice(0, 40),
      total_coincidencias: cs.length,
    },
    fuentes: [...new Set([...f.fuentes, ...empresas.map((e) => e.fuente).filter((x): x is string => !!x)])],
  };
}

/** Consulta común: declarantes, sus empresas vinculadas, adjudicaciones y comités. */
export const QUERY_DECLARANTES = `
MATCH (p:Persona)-[:PRESENTO]->(dj:DeclaracionJurada {tipo: 'DJCI'})
WITH p, collect(dj) AS djs
WHERE $pep IS NULL OR coalesce(p.pep_djci, false) = $pep
CALL (p, djs) {
  UNWIND djs AS dj
  MATCH (dj)-[v:DECLARA_VINCULO]->(e:Empresa)
  RETURN e, {seccion: v.seccion, rol: v.rol, rol_tipo: v.rol_tipo, parentesco: v.parentesco, desde: v.desde, hasta: v.hasta,
             hasta_ilegible: v.hasta_ilegible, nombre_declarado: v.nombre_declarado, palabras: v.palabras, declaracion: dj.id, url: dj.url} AS v
  UNION
  MATCH (p)-[tt:ES_TITULAR_DE]->(e:Empresa) WHERE tt.rol IS NULL
  RETURN e, {seccion: 'titular', rol: 'titular del RUC', rol_tipo: 'propiedad', parentesco: null, desde: null, hasta: null,
             nombre_declarado: null, palabras: null, declaracion: null, url: null} AS v
  UNION
  MATCH (p)-[tt:ES_TITULAR_DE]->(e:Empresa) WHERE tt.rol IS NOT NULL
  RETURN e, {seccion: 'abogacia',
             rol: CASE tt.rol WHEN 'directivo' THEN coalesce(tt.detalle, 'directivo')
                              WHEN 'socio' THEN 'socio' ELSE 'beneficiario final' END
                  + CASE WHEN tt.porcentaje IS NULL THEN ''
                         WHEN tt.porcentaje = toInteger(tt.porcentaje) THEN ' (' + toString(toInteger(tt.porcentaje)) + ' %)'
                         ELSE ' (' + toString(tt.porcentaje) + ' %)' END,
             // Un directivo sin mando (suplente, vocal, junta de vigilancia…) no controla la empresa.
             rol_tipo: CASE WHEN tt.rol <> 'directivo' THEN 'propiedad'
                            WHEN toLower(coalesce(tt.detalle, '')) =~ '.*(suplente|vigilancia|vocal|secretari|tesorer|miembro).*' THEN 'empleo'
                            ELSE 'direccion' END,
             parentesco: null, desde: toString(tt.desde), hasta: null,
             nombre_declarado: null, palabras: null, declaracion: null, url: null} AS v
}
WITH p, djs, e, collect(DISTINCT v) AS vinculos
CALL (e) {
  MATCH (e)-[r:ADJUDICADA_EN]->(a:Adjudicacion)<-[:TIENE_ADJUDICACION]-(l:Licitacion)<-[:CONVOCA]-(i:Institucion)
  WHERE a.fecha_adjudicacion IS NOT NULL AND NOT coalesce(a.estado, '') IN $canceladas
    AND a.fecha_adjudicacion.year >= 2000 AND a.fecha_adjudicacion.year <= 2035
  WITH l, i, min(a.fecha_adjudicacion) AS fecha, sum(r.monto) AS monto
  RETURN collect({ocid: l.ocid, titulo: l.titulo, id_dncp: i.id_dncp, institucion: i.nombre, fecha: toString(date(fecha)), monto: monto}) AS adjudicaciones
}
CALL (djs, e) {
  UNWIND djs AS dj
  MATCH (dj)-[c:DECLARA_COMITE]->(l:Licitacion)
  OPTIONAL MATCH (i:Institucion)-[:CONVOCA]->(l)
  WITH dj, c, l, i, EXISTS { (e)-[:OFERTO_EN]->(l) } AS oferto,
       COLLECT { MATCH (e)-[r:ADJUDICADA_EN]->(:Adjudicacion)<-[:TIENE_ADJUDICACION]-(l) RETURN coalesce(r.monto, 0) } AS montos
  WHERE oferto OR size(montos) > 0
  RETURN collect({ocid: l.ocid, titulo: l.titulo, institucion: i.nombre, cargo: c.cargo, desde: c.desde, hasta: c.hasta,
                  declaracion: dj.id, oferto: oferto, gano: size(montos) > 0,
                  monto: reduce(s = 0.0, m IN montos | s + m)}) AS comites
}
WITH p, djs, collect({elementId: elementId(e), ruc: e.ruc, razon_social: e.razon_social, fuente: e.fuente,
                      vinculos: vinculos, adjudicaciones: adjudicaciones, comites: comites}) AS empresas
RETURN elementId(p) AS elementId, p.documento AS documento, coalesce(p.nombre_djci, p.nombre_normalizado) AS nombre,
       coalesce(p.pep_djci, false) AS pep, empresas,
       [dj IN djs | {id: dj.id, url: dj.url, motivo: dj.motivo, fecha_presentacion: dj.fecha_presentacion, cargos_json: dj.cargos_json}] AS declaraciones,
       [x IN [p.fuente_djci] WHERE x IS NOT NULL] AS fuentes
`;
