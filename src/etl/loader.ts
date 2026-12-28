import type { Driver, ManagedTransaction } from "neo4j-driver";
import type { GraphBatch } from "./ocds/types.js";

/**
 * Consultas de carga idempotentes: MERGE por clave única y SET de propiedades.
 * coalesce(nuevo, actual) evita que un registro con datos faltantes borre datos ya cargados.
 * Cada consulta recibe $rows (lista de filas) y $meta ({fuente, fecha_carga}).
 */
const Q: Record<keyof GraphBatch, string> = {
  instituciones: `
    UNWIND $rows AS row
    MERGE (i:Institucion {id_dncp: row.id_dncp})
    SET i.nombre = coalesce(row.nombre, i.nombre),
        i.nivel_entidad = coalesce(row.nivel_entidad, i.nivel_entidad),
        i.tipo_entidad = coalesce(row.tipo_entidad, i.tipo_entidad),
        i.ruc = coalesce(row.ruc, i.ruc),
        i.codigos_pgn = CASE WHEN row.codigo_pgn IS NULL THEN i.codigos_pgn
                             ELSE apoc.coll.toSet(coalesce(i.codigos_pgn, []) + row.codigo_pgn) END,
        i.fuente = $meta.fuente, i.fecha_carga = datetime($meta.fecha_carga)`,

  empresas: `
    UNWIND $rows AS row
    MERGE (e:Empresa {ruc: row.ruc})
    SET e.razon_social = coalesce(row.razon_social, e.razon_social),
        e.razon_social_normalizada = coalesce(row.razon_social_normalizada, e.razon_social_normalizada),
        e.tipo_persona = CASE WHEN row.tipo_persona = 'desconocido' THEN coalesce(e.tipo_persona, row.tipo_persona) ELSE row.tipo_persona END,
        e.tipo_entidad = coalesce(row.tipo_entidad, e.tipo_entidad),
        e.pais = coalesce(row.pais, e.pais),
        e.departamento = coalesce(row.departamento, e.departamento),
        e.ciudad = coalesce(row.ciudad, e.ciudad),
        e.contacto_nombre = coalesce(row.contacto_nombre, e.contacto_nombre),
        e.escala = coalesce(row.escala, e.escala),
        e.fuente = $meta.fuente, e.fecha_carga = datetime($meta.fecha_carga)`,

  titulares: `
    UNWIND $rows AS row
    MATCH (e:Empresa {ruc: row.ruc})
    MERGE (p:Persona {documento: row.documento})
    SET p.nombre_normalizado = coalesce(row.nombre_normalizado, p.nombre_normalizado),
        p.fuente = $meta.fuente, p.fecha_carga = datetime($meta.fecha_carga)
    MERGE (p)-[r:ES_TITULAR_DE]->(e)
    SET r.fuente = $meta.fuente`,

  direcciones: `
    UNWIND $rows AS row
    MATCH (e:Empresa {ruc: row.ruc})
    MERGE (d:Direccion {hash_direccion: row.hash_direccion})
    ON CREATE SET d.texto_original = row.texto_original
    SET d.texto_normalizado = row.texto_normalizado,
        d.ciudad = coalesce(row.ciudad, d.ciudad),
        d.departamento = coalesce(row.departamento, d.departamento),
        d.fuente = $meta.fuente
    MERGE (e)-[r:UBICADA_EN]->(d)
    SET r.fuente = $meta.fuente`,

  contactos: `
    UNWIND $rows AS row
    MATCH (e:Empresa {ruc: row.ruc})
    MERGE (c:Contacto {tipo: row.tipo, valor: row.valor})
    SET c.fuente = $meta.fuente
    MERGE (e)-[r:COMPARTE_CONTACTO]->(c)
    SET r.fuente = $meta.fuente`,

  // Mismo nodo :Contacto que el de los proveedores: así se ve cuando un oferente usa el teléfono o el
  // correo de la convocante. Otra relación (USA_CONTACTO) para que A1 y A5 no cuenten a la institución.
  contactos_institucion: `
    UNWIND $rows AS row
    MATCH (i:Institucion {id_dncp: row.id_dncp})
    MERGE (c:Contacto {tipo: row.tipo, valor: row.valor})
    ON CREATE SET c.fuente = $meta.fuente
    MERGE (i)-[r:USA_CONTACTO]->(c)
    SET r.ocids = apoc.coll.toSet(coalesce(r.ocids, []) + row.ocid), r.fuente = $meta.fuente`,

  licitaciones: `
    UNWIND $rows AS row
    MERGE (l:Licitacion {ocid: row.ocid})
    SET l.id_llamado = row.id_llamado,
        l.titulo = row.titulo,
        l.estado = row.estado,
        l.monto_estimado = row.monto_estimado,
        l.moneda = row.moneda,
        l.fecha_publicacion = CASE WHEN row.fecha_publicacion IS NULL THEN null ELSE datetime(row.fecha_publicacion) END,
        l.modalidad = row.modalidad,
        l.metodo = row.metodo,
        l.categoria = row.categoria,
        l.criterio_adjudicacion = row.criterio_adjudicacion,
        l.duracion_ofertas_dias = row.duracion_ofertas_dias,
        l.fecha_fin_ofertas = CASE WHEN row.fecha_fin_ofertas IS NULL THEN null ELSE datetime(row.fecha_fin_ofertas) END,
        l.numero_oferentes = row.numero_oferentes,
        l.n_protestas = row.n_protestas,
        l.protestantes = row.protestantes,
        l.n_contratos = row.n_contratos,
        l.monto_contratado = row.monto_contratado,
        l.n_enmiendas = row.n_enmiendas,
        l.monto_enmiendas = row.monto_enmiendas,
        l.max_ampliacion_contrato = row.max_ampliacion_contrato,
        l.url = row.url,
        l.fuente = $meta.fuente, l.fecha_carga = datetime($meta.fecha_carga)
    WITH l, row WHERE row.institucion_id IS NOT NULL
    MATCH (i:Institucion {id_dncp: row.institucion_id})
    MERGE (i)-[:CONVOCA]->(l)`,

  ofertas: `
    UNWIND $rows AS row
    MATCH (e:Empresa {ruc: row.ruc})
    MATCH (l:Licitacion {ocid: row.ocid})
    MERGE (e)-[o:OFERTO_EN]->(l)
    SET o.monto_ofertado = coalesce(row.monto_ofertado, o.monto_ofertado),
        o.moneda = coalesce(row.moneda, o.moneda),
        o.fuente = $meta.fuente`,

  adjudicaciones: `
    UNWIND $rows AS row
    MATCH (l:Licitacion {ocid: row.ocid})
    MERGE (a:Adjudicacion {id_adjudicacion: row.id_adjudicacion})
    SET a.id_original = row.id_original,
        a.fecha_adjudicacion = CASE WHEN row.fecha_adjudicacion IS NULL THEN null ELSE datetime(row.fecha_adjudicacion) END,
        a.fecha_firma_contrato = CASE WHEN row.fecha_firma_contrato IS NULL THEN null ELSE datetime(row.fecha_firma_contrato) END,
        a.monto_adjudicado = row.monto_adjudicado,
        a.moneda = row.moneda,
        a.estado = row.estado,
        a.n_contratos = row.n_contratos,
        a.monto_contratado = row.monto_contratado,
        a.monto_enmiendas = row.monto_enmiendas,
        a.moneda_contrato = row.moneda_contrato,
        a.enmiendas_fecha = row.enmiendas_fecha,
        a.enmiendas_monto = row.enmiendas_monto,
        a.enmiendas_contrato_monto = row.enmiendas_contrato_monto,
        a.enmiendas_contrato_firma = row.enmiendas_contrato_firma,
        a.enmiendas_pagado_antes = row.enmiendas_pagado_antes,
        a.enmiendas_n_pagos_contrato = row.enmiendas_n_pagos_contrato,
        a.fuente = $meta.fuente, a.fecha_carga = datetime($meta.fecha_carga)
    MERGE (l)-[:TIENE_ADJUDICACION]->(a)`,

  adjudicados: `
    UNWIND $rows AS row
    MATCH (e:Empresa {ruc: row.ruc})
    MATCH (a:Adjudicacion {id_adjudicacion: row.id_adjudicacion})
    MERGE (e)-[r:ADJUDICADA_EN]->(a)
    SET r.monto = row.monto, r.fuente = $meta.fuente`,

  // Los ítems de cada adjudicación del lote se reemplazan enteros: así la carga es idempotente
  // aunque el OCDS cambie los ítems entre versiones.
  items: `
    CALL {
      UNWIND $rows AS row
      WITH DISTINCT row.id_adjudicacion AS id
      MATCH (:Adjudicacion {id_adjudicacion: id})-[r:INCLUYE_ITEM]->()
      DELETE r
    }
    UNWIND $rows AS row
    MATCH (a:Adjudicacion {id_adjudicacion: row.id_adjudicacion})
    MERGE (c:ItemCatalogo {codigo: row.codigo})
    SET c.descripcion = coalesce(row.descripcion_catalogo, c.descripcion),
        c.unspsc = coalesce(row.unspsc, c.unspsc),
        c.unspsc_descripcion = coalesce(row.unspsc_descripcion, c.unspsc_descripcion),
        c.segmento = left(row.codigo, 2), c.familia = left(row.codigo, 4),
        c.fuente = $meta.fuente
    CREATE (a)-[:INCLUYE_ITEM {unidad: row.unidad, cantidad: row.cantidad, monto: row.monto,
                               precio_unitario: row.precio_unitario, moneda: row.moneda, n_items: row.n_items,
                               fuente: $meta.fuente}]->(c)`,

  // Un cobrador que no está en el grafo (no aparece como oferente ni adjudicado) se crea:
  // cobrar sin haber sido adjudicado es justamente una señal.
  cobros: `
    UNWIND $rows AS row
    MATCH (a:Adjudicacion {id_adjudicacion: row.id_adjudicacion})
    MERGE (e:Empresa {ruc: row.ruc})
    ON CREATE SET e.razon_social = row.razon_social, e.fuente = $meta.fuente, e.fecha_carga = datetime($meta.fecha_carga)
    MERGE (e)-[r:COBRO]->(a)
    SET r.monto = row.monto_pagado, r.monto_facturado = row.monto_facturado, r.monedas = row.monedas, r.n_pagos = row.n_pagos, r.n_facturas = row.n_facturas,
        r.primer_pago = CASE WHEN row.primer_pago IS NULL THEN null ELSE date(row.primer_pago) END,
        r.ultimo_pago = CASE WHEN row.ultimo_pago IS NULL THEN null ELSE date(row.ultimo_pago) END,
        r.multas = row.multas, r.dias_pago_mediana = row.dias_pago_mediana, r.contratos = row.contratos,
        r.fuente = $meta.fuente`,
};

/** Orden de carga: primero los nodos que otros MATCH necesitan encontrar. */
const ORDEN: (keyof GraphBatch)[] = [
  "instituciones", "empresas", "titulares", "direcciones", "contactos", "contactos_institucion",
  "licitaciones", "ofertas", "adjudicaciones", "adjudicados", "items", "cobros",
];

export interface LoadMeta {
  fuente: string;
  fecha_carga: string;
}

/** Elimina filas repetidas dentro del lote (por ejemplo, la misma empresa en varios procesos). */
function dedupe<T>(rows: T[]): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const r of rows) {
    const k = JSON.stringify(r);
    if (!seen.has(k)) { seen.add(k); out.push(r); }
  }
  return out;
}

/** Carga un lote completo en una sola transacción. */
export async function loadBatch(driver: Driver, batch: GraphBatch, meta: LoadMeta): Promise<void> {
  const session = driver.session();
  try {
    await session.executeWrite(async (tx: ManagedTransaction) => {
      for (const k of ORDEN) {
        const rows = dedupe(batch[k] as unknown[]);
        if (rows.length) await tx.run(Q[k], { rows, meta });
      }
    });
  } finally {
    await session.close();
  }
}
