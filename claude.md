# Especificación de Proyecto: Motor de Grafos para Auditoría de Contrataciones Públicas (DNCP)

## 1. Contexto y Objetivo
Construir un **Sistema de Inteligencia Convergente y Gestión de Auditoría para la Fiscalización de Contrataciones Públicas** en Paraguay.
El sistema consume datos abiertos de la **DNCP (Dirección Nacional de Contrataciones Públicas)** en formato estándar **OCDS (JSON)** y los modela en una base de datos de grafos para detectar anomalías, patrones de cartelización, fraccionamiento y conflictos de interés (PEPs) mediante algoritmos de redes.

*Nota de arquitectura:* El core de análisis de grafos debe ser agnóstico y desacoplado de la fuente de datos, ya que a futuro el mismo motor se extenderá a otros dominios (fiscalización de otras instituciones y prevención de lavado de dinero / AML).

## 2. Stack Tecnológico
- **Base de Datos de Grafos:** Neo4j (con plugin APOC / GDS - Graph Data Science).
- **Backend / API & Ingesta:** Node.js (TypeScript) con `neo4j-driver`.
- **Frontend / Visualización:** Web app minimalista usando `cytoscape.js` o `vis-network` para explorar subgrafos interactivos.
- **Entorno:** Docker / `docker-compose.yml` para levantar Neo4j localmente.

## 3. Modelo de Datos (Esquema de Grafo en Neo4j)

### Nodos y Propiedades Clave
- `(:Institucion {id_dncp, nombre, nivel_entidad, ruc})`
- `(:Licitacion {ocid, id_llamado, titulo, estado, monto_estimado, moneda, fecha_publicacion, modalidad})`
- `(:Adjudicacion {id_adjudicacion, fecha_adjudicacion, fecha_firma_contrato, monto_adjudicado, moneda, estado})`
- `(:Empresa {ruc, razon_social, pais, telefono, email, direccion_normalizada, fecha_constitucion})`
- `(:Persona {documento, nombre_normalizado, tipo_relacion})` *(representantes legales, socios, directivos o funcionarios)*
- `(:Direccion {hash_direccion, texto_original, ciudad, departamento})`
- `(:Contacto {valor, tipo})` *(tipo: 'telefono' | 'email')*

### Relaciones (Edges)
- `(:Institucion)-[:CONVOCA]->(:Licitacion)`
- `(:Licitacion)-[:TIENE_ADJUDICACION]->(:Adjudicacion)`
- `(:Empresa)-[:OFERTO_EN {monto_ofertado, moneda}]->(:Licitacion)`
- `(:Empresa)-[:ADJUDICADA_EN {monto}]->(:Adjudicacion)`
- `(:Persona)-[:ES_REPRESENTANTE_DE]->(:Empresa)`
- `(:Empresa)-[:COMPARTE_CONTACTO]->(:Contacto)` *(o vincular directo a nodo `:Contacto`)*
- `(:Empresa)-[:UBICADA_EN]->(:Direccion)`

### Restricciones e Índices (Cypher)
```cypher
CREATE CONSTRAINT empresa_ruc IF NOT EXISTS FOR (e:Empresa) REQUIRE e.ruc IS UNIQUE;
CREATE CONSTRAINT licitacion_ocid IF NOT EXISTS FOR (l:Licitacion) REQUIRE l.ocid IS UNIQUE;
CREATE CONSTRAINT institucion_id IF NOT EXISTS FOR (i:Institucion) REQUIRE i.id_dncp IS UNIQUE;
CREATE CONSTRAINT direccion_hash IF NOT EXISTS FOR (d:Direccion) REQUIRE d.hash_direccion IS UNIQUE;
