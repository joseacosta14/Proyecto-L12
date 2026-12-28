/* eslint-disable @typescript-eslint/no-explicit-any */
import {
  documentoDesdeRuc, hashAddress, normalizeAddress, normalizeEmails, normalizeModalidad,
  normalizeName, normalizePhones, normalizeRuc, parseAmount, parseDate, parseIntOrNull,
} from "../normalize.js";
import {
  emptyBatch, type EmpresaRow, type GraphBatch, type ItemAdjudicadoRow,
} from "./types.js";
import { cobrosDeContratos, contratosPorAdjudicacion } from "./pagos.js";

/** Un compiled release OCDS de la DNCP. Se tipa de forma laxa: los datos reales varían. */
export type OcdsRelease = Record<string, any>;

const ROLES_PROVEEDOR = new Set(["tenderer", "supplier", "candidate"]);
/** "2026.23.18" → "23.18": el año se descarta porque el código de la entidad no cambia entre años. */
export function codigoPgn(id: string | null | undefined): string | null {
  const m = id?.trim().match(/^\d{4}\.(\d+)\.(\d+)$/);
  return m ? `${Number(m[1])}.${Number(m[2])}` : null;
}

const ROLES_COMPRADOR = new Set(["buyer", "procuringEntity"]);

/**
 * Agrupaciones de empresas que se presentan juntas (consorcios, coaseguros). Comparten
 * contactos con sus miembros de forma legítima: los detectores deben tratarlas aparte.
 */
const AGRUPACION_RE = /^\s*(consorcio|coaseguro|uni[oó]n transitoria|ute)\b/i;

function tipoPersona(p: any): EmpresaRow["tipo_persona"] {
  const t: string = p?.details?.legalEntityTypeDetail ?? "";
  const nombre: string = p?.identifier?.legalName ?? p?.name ?? "";
  if (t.startsWith("Persona F")) return "fisica";
  if (t.startsWith("Consorcio") || AGRUPACION_RE.test(nombre)) return "consorcio";
  if (t.startsWith("Extranjer")) return "extranjera";
  if (t) return "juridica";
  return "desconocido";
}

/** Clave estable de un proveedor: su RUC normalizado o, si no tiene, el id de la parte. */
export function rucDeParte(p: any): string | null {
  return normalizeRuc(p?.identifier?.id) ?? normalizeRuc(String(p?.id ?? "").replace(/^PY-RUC-/, ""));
}

/**
 * Ítems de una adjudicación, sumados cuando coinciden código de catálogo,
 * unidad, moneda y precio unitario (el mismo ítem repetido en varios lotes o
 * lugares de entrega). Ítems con el mismo código y otro precio quedan aparte:
 * en los servicios un código abarca tareas muy distintas.
 * Se descartan los que no tienen código del catálogo de la DNCP, cantidad o
 * precio unitario. Función pura.
 */
export function itemsDeAdjudicacion(idAdj: string, items: any[] | undefined): ItemAdjudicadoRow[] {
  const out = new Map<string, ItemAdjudicadoRow>();
  for (const it of items ?? []) {
    const c = it?.classification;
    const codigo = typeof c?.id === "string" && c.scheme === "catalogoNivel5DNCP" ? c.id.trim() : "";
    const cantidad = parseAmount(it?.quantity);
    const precio = parseAmount(it?.unit?.value?.amount);
    if (!codigo || cantidad === null || cantidad <= 0 || precio === null || precio <= 0) continue;
    const unidad: string | null = it?.unit?.name?.trim() || null;
    const moneda: string | null = it?.unit?.value?.currency ?? null;
    const k = `${codigo}|${unidad}|${moneda}|${precio}`;
    let r = out.get(k);
    if (!r) {
      const u = (it.additionalClassifications ?? []).find((x: any) => x?.scheme === "UNSPSC");
      r = {
        id_adjudicacion: idAdj, codigo, descripcion_catalogo: c.description?.trim() || null,
        unspsc: u?.id ? String(u.id) : null, unspsc_descripcion: u?.description?.trim() || null,
        unidad, cantidad: 0, monto: 0, precio_unitario: 0, moneda, n_items: 0,
      };
      out.set(k, r);
    }
    r.cantidad += cantidad;
    r.monto += cantidad * precio;
    r.precio_unitario = precio;
    r.n_items++;
  }
  return [...out.values()];
}

/** Convierte un compiled release OCDS en filas para el grafo. Función pura, sin acceso a la base. */
export function mapRelease(r: OcdsRelease): GraphBatch {
  const b = emptyBatch();
  const ocid: string | undefined = r.ocid;
  if (!ocid) return b;

  const t = r.tender ?? {};
  const parties: any[] = Array.isArray(r.parties) ? r.parties : [];
  const partyById = new Map<string, any>(parties.map((p) => [p.id, p]));
  const rucPorPartyId = new Map<string, string>();

  // --- Institución convocante ---
  const institucionId: string | null = r.buyer?.id ?? t.procuringEntity?.id ?? null;
  for (const p of parties) {
    if (!(p.roles ?? []).some((x: string) => ROLES_COMPRADOR.has(x))) continue;
    if (b.instituciones.some((i) => i.id_dncp === p.id)) continue;
    const ruc = (p.additionalIdentifiers ?? []).find((a: any) => a.scheme === "PY-RUC")?.id;
    const pgn = (p.additionalIdentifiers ?? []).find((a: any) => a.scheme === "PY-PGN");
    b.instituciones.push({
      id_dncp: p.id,
      nombre: p.name ?? p.identifier?.legalName ?? null,
      nivel_entidad: p.details?.level ?? null,
      tipo_entidad: p.details?.entityType ?? null,
      ruc: normalizeRuc(ruc),
      codigo_pgn: codigoPgn(pgn?.id),
    });
    for (const tel of normalizePhones(p.contactPoint?.telephone)) b.contactos_institucion.push({ tipo: "telefono", valor: tel, id_dncp: p.id, ocid });
    for (const em of normalizeEmails(p.contactPoint?.email)) b.contactos_institucion.push({ tipo: "email", valor: em, id_dncp: p.id, ocid });
  }

  // --- Proveedores (oferentes y adjudicados) ---
  for (const p of parties) {
    if (!(p.roles ?? []).some((x: string) => ROLES_PROVEEDOR.has(x))) continue;
    const ruc = rucDeParte(p);
    if (!ruc) continue;
    rucPorPartyId.set(p.id, ruc);
    const tipo = tipoPersona(p);
    const contactoNombre: string | null = p.contactPoint?.name?.trim() || null;
    b.empresas.push({
      ruc,
      razon_social: p.identifier?.legalName ?? p.name ?? null,
      razon_social_normalizada: normalizeName(p.identifier?.legalName ?? p.name),
      tipo_persona: tipo,
      tipo_entidad: p.details?.legalEntityTypeDetail ?? null,
      pais: p.address?.countryName ?? null,
      departamento: p.address?.region ?? null,
      ciudad: p.address?.locality ?? null,
      contacto_nombre: contactoNombre,
      escala: p.details?.scale ?? null,
    });

    // Persona física: su RUC base es su cédula → vínculo confirmado por documento.
    if (tipo === "fisica") {
      const documento = documentoDesdeRuc(ruc);
      if (documento) {
        b.titulares.push({ documento, ruc, nombre_normalizado: normalizeName(p.identifier?.legalName ?? p.name) });
      }
    }

    const dirNorm = normalizeAddress(p.address?.streetAddress);
    if (dirNorm) {
      b.direcciones.push({
        hash_direccion: hashAddress(dirNorm, p.address?.locality),
        texto_original: p.address.streetAddress.trim(),
        texto_normalizado: dirNorm,
        ciudad: p.address?.locality ?? null,
        departamento: p.address?.region ?? null,
        ruc,
      });
    }
    for (const tel of normalizePhones(p.contactPoint?.telephone)) b.contactos.push({ tipo: "telefono", valor: tel, ruc });
    for (const em of normalizeEmails(p.contactPoint?.email)) b.contactos.push({ tipo: "email", valor: em, ruc });
  }

  /**
   * RUC de una referencia (tender.tenderers, awards.suppliers, bids.tenderers).
   * La DNCP a veces menciona proveedores que no están en `parties` del mismo registro:
   * en ese caso se crea la empresa con los datos mínimos de la referencia (RUC y nombre).
   */
  const rucDe = (ref: any): string | null => {
    const known = rucPorPartyId.get(ref?.id);
    if (known) return known;
    const ruc = rucDeParte(partyById.get(ref?.id) ?? ref);
    if (!ruc) return null;
    rucPorPartyId.set(ref.id, ruc);
    if (!b.empresas.some((e) => e.ruc === ruc)) {
      b.empresas.push({
        ruc,
        razon_social: ref?.name?.trim() || null,
        razon_social_normalizada: normalizeName(ref?.name),
        tipo_persona: "desconocido",
        tipo_entidad: null, pais: null, departamento: null, ciudad: null, contacto_nombre: null, escala: null,
      });
    }
    return ruc;
  };

  // --- Ofertas: quién se presentó (tender.tenderers + bids + adjudicados) ---
  const montosOferta = new Map<string, { monto: number | null; moneda: string | null }>();
  for (const d of r.bids?.details ?? []) {
    for (const tt of d.tenderers ?? []) {
      const ruc = rucDe(tt);
      if (ruc && !montosOferta.has(ruc)) {
        montosOferta.set(ruc, { monto: parseAmount(d.value?.amount), moneda: d.value?.currency ?? null });
      }
    }
  }
  const oferentes = new Set<string>();
  for (const tt of t.tenderers ?? []) { const ruc = rucDe(tt); if (ruc) oferentes.add(ruc); }
  for (const ruc of montosOferta.keys()) oferentes.add(ruc);

  // --- Adjudicaciones ---
  // Firma de contrato más temprana por award.id: la fecha de la adjudicación en el OCDS a veces
  // es posterior a la firma (no es la de la resolución), y la firma la acota.
  const firmaPorAward = new Map<string, string>();
  for (const c of r.contracts ?? []) {
    const f = parseDate(c.dateSigned);
    if (!c.awardID || !f) continue;
    const k = String(c.awardID), prev = firmaPorAward.get(k);
    if (!prev || f < prev) firmaPorAward.set(k, f);
  }
  const contratosAdj = contratosPorAdjudicacion(r.contracts ?? []);
  for (const a of r.awards ?? []) {
    if (!a.id) continue;
    // Los ids de award no son únicos entre procesos ("1230-2024-1" aparece en varios ocid): se prefija con el ocid.
    const idAdj = `${ocid}/${a.id}`;
    b.adjudicaciones.push({
      id_adjudicacion: idAdj,
      id_original: String(a.id),
      ocid,
      fecha_adjudicacion: parseDate(a.date),
      fecha_firma_contrato: firmaPorAward.get(String(a.id)) ?? null,
      monto_adjudicado: parseAmount(a.value?.amount),
      moneda: a.value?.currency ?? null,
      estado: a.statusDetails ?? a.status ?? null,
      ...(contratosAdj.get(String(a.id)) ?? { n_contratos: 0, monto_contratado: null, monto_enmiendas: null, moneda_contrato: null }),
    });
    const suppliers: any[] = a.suppliers ?? [];
    const monto = parseAmount(a.value?.amount);
    for (const s of suppliers) {
      const ruc = rucDe(s);
      if (!ruc) continue;
      oferentes.add(ruc); // quien gana, ofertó
      // En consorcios o adjudicaciones compartidas no se conoce el reparto: monto solo si hay un único proveedor.
      b.adjudicados.push({ id_adjudicacion: idAdj, ruc, monto: suppliers.length === 1 ? monto : null });
    }
    b.items.push(...itemsDeAdjudicacion(idAdj, a.items));
  }

  for (const ruc of oferentes) {
    const m = montosOferta.get(ruc);
    b.ofertas.push({ ocid, ruc, monto_ofertado: m?.monto ?? null, moneda: m?.moneda ?? null });
  }

  // --- Pagos de los contratos, por adjudicación y cobrador ---
  b.cobros.push(...cobrosDeContratos(r.contracts ?? [], (awardId) => `${ocid}/${awardId}`));

  // --- Contratos y enmiendas (agregados en la licitación) ---
  let montoContratado: number | null = null;
  let nContratos = 0, nEnmiendas = 0;
  let montoEnmiendas: number | null = null;
  // Mayor ampliación de un contrato respecto de su propio monto: el total de la licitación
  // puede diluir un contrato muy ampliado entre otros que no lo fueron.
  let maxAmpliacion: number | null = null;
  for (const c of r.contracts ?? []) {
    const v = parseAmount(c.value?.amount);
    if (c.awardID || v !== null) nContratos++;
    if (v !== null) montoContratado = (montoContratado ?? 0) + v;
    let enContrato: number | null = null;
    for (const am of c.amendments ?? []) {
      nEnmiendas++;
      const x = parseAmount(am.amendsAmount?.amount);
      if (x !== null) {
        montoEnmiendas = (montoEnmiendas ?? 0) + x;
        enContrato = (enContrato ?? 0) + x;
      }
    }
    if (enContrato !== null && v) maxAmpliacion = Math.max(maxAmpliacion ?? 0, enContrato / v);
  }

  // Protestas: quién protestó (rol "claimant" de cada protesta).
  const protestantes = new Set<string>();
  for (const c of r.complaints ?? []) {
    for (const i of c.intervenients ?? []) {
      const nombre = typeof i?.name === "string" ? i.name.trim() : "";
      if (nombre && (i.roles ?? []).includes("claimant")) protestantes.add(nombre);
    }
  }

  const url = (t.documents ?? []).find((d: any) => d.documentType === "tenderNotice")?.url ?? null;

  b.licitaciones.push({
    ocid,
    id_llamado: r.planning?.identifier ?? null,
    titulo: t.title ?? null,
    estado: t.statusDetails ?? t.status ?? null,
    monto_estimado: parseAmount(t.value?.amount),
    moneda: t.value?.currency ?? null,
    fecha_publicacion: parseDate(t.datePublished ?? t.tenderPeriod?.startDate),
    modalidad: normalizeModalidad(t.procurementMethodDetails),
    metodo: t.procurementMethod ?? null,
    categoria: t.mainProcurementCategoryDetails ?? t.mainProcurementCategory ?? null,
    criterio_adjudicacion: t.awardCriteriaDetails ?? t.awardCriteria ?? null,
    duracion_ofertas_dias: parseIntOrNull(t.tenderPeriod?.durationInDays),
    fecha_fin_ofertas: parseDate(t.tenderPeriod?.endDate),
    numero_oferentes: parseIntOrNull(t.numberOfTenderers) ?? (oferentes.size || null),
    n_protestas: Array.isArray(r.complaints) ? r.complaints.length : 0,
    protestantes: [...protestantes].sort(),
    n_contratos: nContratos,
    monto_contratado: montoContratado,
    n_enmiendas: nEnmiendas,
    monto_enmiendas: montoEnmiendas,
    max_ampliacion_contrato: maxAmpliacion,
    url,
    institucion_id: institucionId,
  });

  return b;
}
