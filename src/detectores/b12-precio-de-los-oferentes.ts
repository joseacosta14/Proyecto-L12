/**
 * B12 · Precio fijado por los oferentes.
 *
 * La convocante arma el precio referencial con presupuestos que pide a potenciales oferentes
 * (Res. DNCP 1890/2020 y 454/2024): es legal. Pero si los que dieron el precio son después los que
 * compiten, y son la mayoría de los que compiten, el techo de la licitación lo fijaron ellos. Si
 * coordinan, el referencial ya trae el sobreprecio, y la oferta "perdedora" que dio presupuesto le
 * sirve de cobertura a la ganadora. Es más fuerte cuando el mismo par se repite en varios llamados.
 *
 * Salió del grupo Jure: en 6 de los 8 llamados de TSV del Paraguay con Blue Ocean Company que tienen
 * documentos, las dos dieron el precio (o una de ellas y un contrato anterior de TSV) y TSV ganó
 * todos (desde 2020-09, 377664). Y de Iruña: JAB Constructora y AR Construcciones presupuestan y
 * después ofertan en casi todas las obras de la municipalidad.
 *
 * Necesita los documentos de estimación con texto (OCR o capa propia) y `npm run ingest:estimaciones`,
 * que crea (:Empresa)-[:COTIZO_REFERENCIA {via, como, archivos}]->(:Licitacion) para los oferentes
 * del llamado que esos documentos nombran (por RUC, por nombre, o por un contrato anterior que ganaron).
 *
 * Niveles:
 * - media: al menos 2 oferentes (`minFuentes`) y al menos la mitad de los oferentes
 *   (`minProporcion`) aparecen como fuente del precio, pero no más de 5 (`maxFuentes`): más que eso
 *   es una lista de contratistas.
 * - alta: además, un mismo par de esas empresas lo hace en 3 llamados o más (`minRepeticiones`).
 */
import type { Session } from "neo4j-driver";
import type { Alerta, Detector, Nivel } from "./tipos.js";
import { ADJUDICACION_CANCELADA, fmtGs } from "./umbrales.js";
import { nombreEmpresa } from "./b10-referencia-dirigida.js";

export interface ParametrosB12 {
  minFuentes: number;
  /**
   * Con más oferentes citados que esto, el documento es una lista de contratistas o de contratos
   * anteriores (ANDE, 450916: 35 de 41), no unos pocos que fijan el precio.
   */
  maxFuentes: number;
  minProporcion: number;
  minRepeticiones: number;
}

export const PARAMETROS_B12: ParametrosB12 = { minFuentes: 2, maxFuentes: 5, minProporcion: 0.5, minRepeticiones: 3 };

export interface CotizanteB12 {
  ruc: string;
  razon_social: string | null;
  /** "ruc", "nombre" o "contrato". */
  via: string;
  como: string | null;
  gano: boolean;
}

export interface FilaB12 {
  elementId: string;
  ocid: string;
  id_llamado: string | null;
  titulo: string | null;
  fecha_publicacion: string | null;
  monto_estimado: number | null;
  institucion: string | null;
  oferentes: number;
  cotizantes: CotizanteB12[];
  ganadores: { ruc: string; razon_social: string | null; monto: number | null }[];
  archivos: string[];
  fuente: string | null;
}

const QUERY = `
MATCH (e:Empresa)-[:COTIZO_REFERENCIA]->(l:Licitacion)
WHERE (e)-[:OFERTO_EN]->(l)
WITH DISTINCT l
OPTIONAL MATCH (i:Institucion)-[:CONVOCA]->(l)
WITH l, head(collect(i.nombre)) AS institucion
CALL (l) {
  MATCH (e:Empresa)-[c:COTIZO_REFERENCIA]->(l) WHERE (e)-[:OFERTO_EN]->(l)
  RETURN collect({ruc: e.ruc, razon_social: e.razon_social, via: c.via, como: c.como,
    gano: EXISTS { (l)-[:TIENE_ADJUDICACION]->(a:Adjudicacion)<-[:ADJUDICADA_EN]-(e) WHERE NOT coalesce(a.estado, '') IN $canceladas }}) AS cotizantes,
    reduce(s = [], x IN collect(c.archivos) | s + x) AS archivos
}
CALL (l) {
  OPTIONAL MATCH (l)-[:TIENE_ADJUDICACION]->(a:Adjudicacion)<-[r:ADJUDICADA_EN]-(g:Empresa)
  WHERE NOT coalesce(a.estado, '') IN $canceladas
  WITH g, sum(r.monto) AS monto WHERE g IS NOT NULL
  RETURN collect({ruc: g.ruc, razon_social: g.razon_social, monto: monto}) AS ganadores
}
RETURN elementId(l) AS elementId, l.ocid AS ocid, l.id_llamado AS id_llamado, l.titulo AS titulo,
       toString(date(l.fecha_publicacion)) AS fecha_publicacion, l.monto_estimado AS monto_estimado, institucion,
       COUNT { (o:Empresa)-[:OFERTO_EN]->(l) } AS oferentes, cotizantes, ganadores, archivos, l.fuente AS fuente
`;

const clavePar = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);

/** Pares de cotizantes-oferentes de una licitación. */
export function paresDe(f: Pick<FilaB12, "cotizantes">): string[] {
  const rucs = [...new Set(f.cotizantes.map((c) => c.ruc))].sort();
  const out: string[] = [];
  for (let i = 0; i < rucs.length; i++) for (let j = i + 1; j < rucs.length; j++) out.push(clavePar(rucs[i], rucs[j]));
  return out;
}

/** ¿Alcanza la licitación el mínimo de B12? */
export function cumpleB12(f: Pick<FilaB12, "cotizantes" | "oferentes">, p: ParametrosB12 = PARAMETROS_B12): boolean {
  const n = new Set(f.cotizantes.map((c) => c.ruc)).size;
  return n >= p.minFuentes && n <= p.maxFuentes && f.oferentes > 0 && n / f.oferentes >= p.minProporcion;
}

/**
 * Convierte una licitación en una alerta. `repeticiones` da, para cada par, en cuántas licitaciones
 * que cumplen B12 aparece (con sus ocid). Función pura.
 */
export function alertaB12(f: FilaB12, repeticiones: Map<string, string[]>, p: ParametrosB12 = PARAMETROS_B12): Alerta | null {
  if (!cumpleB12(f, p)) return null;
  const cot = f.cotizantes;
  const nombre = (ruc: string) => nombreEmpresa(cot.find((c) => c.ruc === ruc) ?? { ruc, razon_social: null });
  const pares = paresDe(f).map((k) => ({ k, ocids: repeticiones.get(k) ?? [f.ocid] })).sort((a, b) => b.ocids.length - a.ocids.length);
  const top = pares[0];
  const repetido = top && top.ocids.length >= p.minRepeticiones;
  const nivel: Nivel = repetido ? "alta" : "media";

  const via = (c: CotizanteB12) => c.via === "contrato" ? ` (por su contrato ${c.como ?? "anterior"}, citado como antecedente)` : c.via === "ruc" ? " (por su RUC)" : "";
  const motivos = [
    `${cot.length} de los ${f.oferentes} oferentes aparecen como fuente del precio referencial en los documentos de estimación de costos: ` +
      `${cot.map((c) => `${nombreEmpresa(c)}${via(c)}`).join("; ")}. Los que fijaron el precio son los que después compitieron.`,
  ];
  const ganaron = cot.filter((c) => c.gano);
  if (ganaron.length) {
    const perdieron = cot.filter((c) => !c.gano);
    const monto = f.ganadores.filter((g) => ganaron.some((c) => c.ruc === g.ruc)).reduce((x, g) => x + (g.monto ?? 0), 0);
    motivos.push(`Ganó ${ganaron.map((c) => nombreEmpresa(c)).join(" y ")}${monto ? ` (${fmtGs(monto)})` : ""}${perdieron.length ? `; ${perdieron.map((c) => nombreEmpresa(c)).join(" y ")} dio precio y perdió` : ""}.`);
  } else if (f.ganadores.length) {
    motivos.push(`Ganó ${f.ganadores.map((g) => nombreEmpresa(g)).join(" y ")}, que no figura como fuente.`);
  }
  if (repetido) {
    const [a, b] = top.k.split("|");
    motivos.push(`${nombre(a)} y ${nombre(b)} dieron el precio y ofertaron juntas en ${top.ocids.length} llamados: el patrón se repite.`);
  }
  if (cot.some((c) => c.via === "nombre")) motivos.push("Al menos una empresa se reconoció por el nombre en el texto del OCR: confirmarla en el documento.");
  motivos.push("Pedir presupuestos a potenciales oferentes está permitido (Res. DNCP 1890/2020): la señal es que sean casi todos los que compiten. Revisar si el referencial sigue a alguno de esos presupuestos.");

  const { elementId, fuente, cotizantes, ganadores, archivos, ...licitacion } = f;
  return {
    id: `B12:${f.ocid}`,
    detector: "B12",
    titulo: `El precio de ${f.id_llamado ?? f.ocid} lo dieron sus propios oferentes`,
    nivel,
    motivos,
    sujeto: { tipo: "Licitacion", clave: f.ocid, elementId },
    involucra: [...new Set([...cotizantes.map((c) => c.ruc), ...ganadores.map((g) => g.ruc)])].sort(),
    licitaciones: [f.ocid],
    evidencia: {
      licitacion, cotizantes, ganadores,
      archivos: [...new Set(archivos)],
      par_repetido: top ? { rucs: top.k.split("|"), licitaciones: top.ocids } : null,
    },
    fuentes: ["Documentos de estimación de costos del llamado en la DNCP (OCR o texto del PDF)", ...(fuente ? [fuente] : [])],
  };
}

export const detectorB12: Detector<ParametrosB12> = {
  id: "B12",
  nombre: "Precio fijado por los oferentes",
  descripcion: "La mayoría de los oferentes del llamado dieron los presupuestos con que se armó su precio referencial.",
  parametros: PARAMETROS_B12,
  async ejecutar(session: Session, p: ParametrosB12) {
    const r = await session.run(QUERY, { canceladas: ADJUDICACION_CANCELADA });
    const filas = r.records.map((rec) => {
      const f = rec.toObject() as FilaB12;
      return { ...f, oferentes: Number(f.oferentes) };
    });
    const repeticiones = new Map<string, string[]>();
    for (const f of filas) {
      if (!cumpleB12(f, p)) continue;
      for (const k of paresDe(f)) repeticiones.set(k, [...(repeticiones.get(k) ?? []), f.ocid]);
    }
    return filas.flatMap((f) => alertaB12(f, repeticiones, p) ?? []);
  },
};
