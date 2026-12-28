/**
 * A4 · Ofertas de cobertura.
 *
 * Una empresa oferta seguido, casi nunca gana, y cuando pierde suele ganar la
 * misma otra empresa. Es el papel del "acompañante": oferta para que la
 * licitación parezca competida y le gane siempre el mismo.
 *
 * La versión clásica (el perdedor siempre oferta un porcentaje fijo sobre el
 * ganador) necesita los montos ofertados, que el OCDS de la DNCP casi nunca
 * trae (62 de 72.385 ofertas): por eso se usa la frecuencia.
 *
 * Usa las mismas licitaciones que el grafo de co-ofertas (2 a 10 oferentes, sin
 * consultores individuales ni agrupaciones, ver coofertas.ts).
 *
 * Se alerta si la empresa ofertó `minOfertas` veces o más, ganó a lo sumo
 * `maxTasaVictorias` de ellas, y una misma empresa (el "beneficiario") ganó al
 * menos `minVecesBeneficiario` de esas licitaciones y `minParteBeneficiario` de
 * sus ofertas.
 *
 * Niveles:
 * - alta: comparte un teléfono, email, dirección o titular poco común con el
 *   beneficiario, o nunca ganó y el beneficiario ganó 75 % o más de sus ofertas
 *   en 8 ofertas o más.
 * - media: nunca ganó, o el beneficiario ganó 60 % o más de sus ofertas.
 * - baja: el resto.
 *
 * Además se mira cada par por separado: X ofertó junto a Y `minCoOfertasPar`
 * veces o más, nunca ganó en ellas y Y ganó todas. Es el caso de una empresa
 * que gana en otros rubros (y por eso no cumple `maxTasaVictorias`) pero que,
 * frente a una empresa en particular, siempre pierde. Si el par ya salió por
 * empresa, no se repite. Nivel alto si comparten un teléfono, email, dirección
 * o titular poco común; si no, medio.
 */
import type { Session } from "neo4j-driver";
import { cargarCoofertas, ETIQUETA_VINCULO, licitacionEvidencia, PARAMETROS_COOFERTAS, type DatosCoofertas, type LicitacionCo, type ParametrosCoofertas } from "./coofertas.js";
import type { Alerta, Detector, Nivel } from "./tipos.js";
import { pct } from "./umbrales.js";

export interface ParametrosA4 extends ParametrosCoofertas {
  minOfertas: number;
  maxTasaVictorias: number;
  minVecesBeneficiario: number;
  minParteBeneficiario: number;
  /** Co-ofertas del par para la regla por par (X nunca gana, Y gana todas). */
  minCoOfertasPar: number;
}

export const PARAMETROS_A4: ParametrosA4 = {
  ...PARAMETROS_COOFERTAS, minOfertas: 6, maxTasaVictorias: 0.1, minVecesBeneficiario: 4, minParteBeneficiario: 0.5, minCoOfertasPar: 10,
};

/** Alertas de cobertura sobre las licitaciones cargadas. Función pura. */
export function alertasA4(d: DatosCoofertas, p: ParametrosA4 = PARAMETROS_A4): Alerta[] {
  const porEmpresa = new Map<string, typeof d.licitaciones>();
  for (const l of d.licitaciones) for (const r of l.oferentes) porEmpresa.set(r, [...(porEmpresa.get(r) ?? []), l]);
  const nombre = (r: string) => d.empresas.get(r)?.razon_social ?? r;
  const out: Alerta[] = [];

  for (const [x, ls] of porEmpresa) {
    if (ls.length < p.minOfertas) continue;
    const ganadas = ls.filter((l) => l.ganadores.includes(x)).length;
    if (ganadas / ls.length > p.maxTasaVictorias) continue;
    const veces = new Map<string, number>();
    for (const l of ls) if (!l.ganadores.includes(x)) for (const g of l.ganadores) veces.set(g, (veces.get(g) ?? 0) + 1);
    const [b, n] = [...veces].sort((u, v) => v[1] - u[1])[0] ?? [];
    if (!b || n < p.minVecesBeneficiario || n / ls.length < p.minParteBeneficiario) continue;

    const parte = n / ls.length;
    const vinculos = d.vinculos.filter((v) => (v.a === x && v.b === b) || (v.a === b && v.b === x));
    const motivos = [
      `${nombre(x)} ofertó en ${ls.length} licitaciones y ganó ${ganadas}.`,
      `En ${n} de ellas (${pct(parte)}) ganó ${nombre(b)}.`,
    ];
    let nivel: Nivel;
    if (vinculos.length) {
      nivel = "alta";
      motivos.push(`Comparten ${vinculos.map((v) => `${ETIQUETA_VINCULO[v.tipo] ?? v.tipo} (${v.valor})`).join(", ")}.`);
    } else if (ganadas === 0 && parte >= 0.75 && ls.length >= 8) nivel = "alta";
    else if (ganadas === 0 || parte >= 0.6) nivel = "media";
    else nivel = "baja";
    const insts = new Set(ls.filter((l) => l.ganadores.includes(b)).map((l) => l.institucion));
    motivos.push(`Las licitaciones que ganó ${nombre(b)} son de ${insts.size} institución(es).`);
    motivos.push("Perder seguido no es una falta: la señal es perder casi siempre contra la misma empresa. Sin los montos ofertados no se puede ver si la oferta perdedora era de relleno.");

    const e = d.empresas.get(x)!;
    const set = new Set([x, b]);
    out.push({
      id: `A4:${x}`,
      detector: "A4",
      titulo: `Oferta de cobertura: ${nombre(x)} pierde contra ${nombre(b)}`,
      nivel,
      motivos,
      sujeto: { tipo: "Empresa", clave: x, elementId: e.elementId },
      involucra: [x, b],
      licitaciones: ls.filter((l) => l.ganadores.includes(b)).map((l) => l.ocid),
      evidencia: {
        empresa: { ruc: x, razon_social: nombre(x) },
        beneficiario: { ruc: b, razon_social: nombre(b) },
        ofertas: ls.length, ganadas, ganadas_por_beneficiario: n, parte_beneficiario: parte, vinculos,
        otros_ganadores: [...veces].filter(([r]) => r !== b).sort((u, v) => v[1] - u[1]).slice(0, 5)
          .map(([r, v]) => ({ ruc: r, razon_social: nombre(r), veces: v })),
        licitaciones: ls.filter((l) => l.ganadores.includes(b)).slice(-40).map((l) => licitacionEvidencia(l, set)),
      },
      fuentes: [...new Set([e.fuente, d.empresas.get(b)?.fuente].filter((f): f is string => !!f))],
    });
  }
  out.push(...alertasA4Par(d, p, new Set(out.map((a) => `${a.involucra[0]}|${a.involucra[1]}`))));
  return out;
}

/** Regla por par: X ofertó junto a Y muchas veces, nunca ganó, y Y ganó todas. Función pura. */
export function alertasA4Par(d: DatosCoofertas, p: ParametrosA4 = PARAMETROS_A4, yaAlertados = new Set<string>()): Alerta[] {
  const nombre = (r: string) => d.empresas.get(r)?.razon_social ?? r;
  const pares = new Map<string, LicitacionCo[]>();
  for (const l of d.licitaciones) for (const x of l.oferentes) for (const y of l.oferentes) {
    if (x === y) continue;
    const k = `${x}|${y}`;
    const v = pares.get(k);
    if (v) v.push(l); else pares.set(k, [l]);
  }
  const out: Alerta[] = [];
  for (const [k, ls] of pares) {
    if (ls.length < p.minCoOfertasPar || yaAlertados.has(k)) continue;
    const [x, y] = k.split("|");
    if (!ls.every((l) => l.ganadores.includes(y) && !l.ganadores.includes(x))) continue;
    const orden = [...ls].sort((a, b) => (a.fecha ?? "").localeCompare(b.fecha ?? ""));
    const umbral = orden[p.minCoOfertasPar - 1].fecha;
    const todas = d.licitaciones.filter((l) => l.oferentes.includes(x));
    const ganadasTotal = todas.filter((l) => l.ganadores.includes(x)).length;
    const vinculos = d.vinculos.filter((v) => (v.a === x && v.b === y) || (v.a === y && v.b === x));
    const insts = new Set(ls.map((l) => l.institucion ?? "sin institución"));
    const motivos = [
      `${nombre(x)} y ${nombre(y)} ofertaron juntas en ${ls.length} licitaciones (${orden[0].fecha ?? "?"} a ${orden.at(-1)!.fecha ?? "?"}), de ${insts.size} institución(es).`,
      `Ganó ${nombre(y)} en todas, y ${nombre(x)} en ninguna.`,
      `En el resto de sus ofertas ${nombre(x)} sí gana: ${ganadasTotal} de ${todas.length} en total. Frente a ${nombre(y)}, nunca.`,
    ];
    if (vinculos.length) motivos.push(`Comparten ${vinculos.map((v) => `${ETIQUETA_VINCULO[v.tipo] ?? v.tipo} (${v.valor})`).join(", ")}.`);
    motivos.push("Puede ser un mercado de dos, o que la oferta de una no compita con la otra: hay que ver si las ofertas perdedoras eran serias.");
    const e = d.empresas.get(x)!;
    out.push({
      id: `A4:${x}>${y}`,
      detector: "A4",
      titulo: `Oferta de cobertura: ${nombre(x)} nunca le gana a ${nombre(y)}`,
      nivel: vinculos.length ? "alta" : "media",
      motivos,
      sujeto: { tipo: "Empresa", clave: x, elementId: e.elementId },
      involucra: [x, y],
      licitaciones: ls.map((l) => l.ocid),
      evidencia: {
        regla: "par",
        empresa: { ruc: x, razon_social: nombre(x) },
        beneficiario: { ruc: y, razon_social: nombre(y) },
        co_ofertas: ls.length, ofertas: todas.length, ganadas: ganadasTotal, fecha_umbral: umbral, vinculos,
        licitaciones: orden.slice(-40).map((l) => licitacionEvidencia(l, new Set([x, y]))),
      },
      fuentes: [...new Set([e.fuente, d.empresas.get(y)?.fuente].filter((f): f is string => !!f))],
    });
  }
  return out;
}

export const detectorA4: Detector<ParametrosA4> = {
  id: "A4",
  nombre: "Ofertas de cobertura",
  descripcion: "Empresa que oferta seguido, casi nunca gana, y pierde casi siempre contra la misma empresa.",
  parametros: PARAMETROS_A4,
  async ejecutar(session: Session, p: ParametrosA4) {
    return alertasA4(await cargarCoofertas(session, p), p);
  },
};
