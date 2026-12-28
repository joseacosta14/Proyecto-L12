/**
 * Esquema del grafo: constraints de unicidad (que también crean índices) e
 * índices de búsqueda. Todas las sentencias son idempotentes (IF NOT EXISTS),
 * así que init-db se puede correr cuantas veces se quiera.
 */
export const CONSTRAINTS: string[] = [
  // Del claude.md
  "CREATE CONSTRAINT empresa_ruc IF NOT EXISTS FOR (e:Empresa) REQUIRE e.ruc IS UNIQUE",
  "CREATE CONSTRAINT licitacion_ocid IF NOT EXISTS FOR (l:Licitacion) REQUIRE l.ocid IS UNIQUE",
  "CREATE CONSTRAINT institucion_id IF NOT EXISTS FOR (i:Institucion) REQUIRE i.id_dncp IS UNIQUE",
  "CREATE CONSTRAINT direccion_hash IF NOT EXISTS FOR (d:Direccion) REQUIRE d.hash_direccion IS UNIQUE",
  // Completan el modelo
  "CREATE CONSTRAINT adjudicacion_id IF NOT EXISTS FOR (a:Adjudicacion) REQUIRE a.id_adjudicacion IS UNIQUE",
  "CREATE CONSTRAINT persona_documento IF NOT EXISTS FOR (p:Persona) REQUIRE p.documento IS UNIQUE",
  "CREATE CONSTRAINT alerta_id IF NOT EXISTS FOR (a:Alerta) REQUIRE a.id IS UNIQUE",
  "CREATE CONSTRAINT entidad_publica_codigo IF NOT EXISTS FOR (e:EntidadPublica) REQUIRE e.codigo IS UNIQUE",
  "CREATE CONSTRAINT sancion_id IF NOT EXISTS FOR (s:Sancion) REQUIRE s.id IS UNIQUE",
  "CREATE CONSTRAINT lista_internacional_id IF NOT EXISTS FOR (x:ListaInternacional) REQUIRE x.id IS UNIQUE",
  "CREATE CONSTRAINT declaracion_id IF NOT EXISTS FOR (d:DeclaracionJurada) REQUIRE d.id IS UNIQUE",
  "CREATE CONSTRAINT item_catalogo_codigo IF NOT EXISTS FOR (c:ItemCatalogo) REQUIRE c.codigo IS UNIQUE",
  "CREATE CONSTRAINT contacto_tipo_valor IF NOT EXISTS FOR (c:Contacto) REQUIRE (c.tipo, c.valor) IS UNIQUE",
  "CREATE CONSTRAINT dictamen_costo_sha256 IF NOT EXISTS FOR (d:DictamenCosto) REQUIRE d.sha256 IS UNIQUE",
];

export const INDEXES: string[] = [
  "CREATE INDEX licitacion_fecha IF NOT EXISTS FOR (l:Licitacion) ON (l.fecha_publicacion)",
  "CREATE INDEX licitacion_estado IF NOT EXISTS FOR (l:Licitacion) ON (l.estado)",
  "CREATE INDEX licitacion_id_llamado IF NOT EXISTS FOR (l:Licitacion) ON (l.id_llamado)",
  "CREATE INDEX adjudicacion_fecha IF NOT EXISTS FOR (a:Adjudicacion) ON (a.fecha_adjudicacion)",
  "CREATE INDEX alerta_detector IF NOT EXISTS FOR (a:Alerta) ON (a.detector, a.nivel)",
  "CREATE INDEX licitacion_riesgo IF NOT EXISTS FOR (l:Licitacion) ON (l.riesgo_puntaje)",
  "CREATE INDEX licitacion_riesgo_caso IF NOT EXISTS FOR (l:Licitacion) ON (l.riesgo_caso)",
  "CREATE INDEX item_catalogo_segmento IF NOT EXISTS FOR (c:ItemCatalogo) ON (c.segmento)",
  "CREATE INDEX persona_nombre IF NOT EXISTS FOR (p:Persona) ON (p.nombre_normalizado)",
  // Búsqueda por texto libre para el visualizador
  "CREATE FULLTEXT INDEX busqueda_nombres IF NOT EXISTS FOR (n:Empresa|Persona|Institucion) ON EACH [n.razon_social, n.nombre_normalizado, n.nombre]",
];
