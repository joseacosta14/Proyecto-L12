import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateRawSync } from "node:zlib";
import { camposCsv, filasCsv } from "../src/etl/fuentes/csv.js";
import { claveFonetica, equivalencias, institucionMadre, mismoNombre, similitudEntidad } from "../src/etl/fuentes/entidades.js";
import { fechaSancion, filaSancion, sancionesApi, separadorCsv, tipoSancion } from "../src/etl/fuentes/sanciones.js";
import { dvRuc, nombreSetNormalizado, parseLineaSet, partesRuc } from "../src/etl/fuentes/set.js";
import { AcumuladorSfp, filaSfp } from "../src/etl/fuentes/sfp.js";
import { entradasZip, lineasZip } from "../src/etl/fuentes/zip.js";
import { codigoPgn } from "../src/etl/ocds/mapper.js";
import { alertaC3, coincidenciasC3, type FilaC3 } from "../src/detectores/c3-proveedor-sancionado.js";
import { alertaD1, cargoPolitico, coincidencias, describirRoles, mesesEntre, nombresCoinciden, rolFuerte, type FilaD1 } from "../src/detectores/d1-funcionario-proveedor.js";

// --- Zip y CSV ----------------------------------------------------------------

/** Zip mínimo con una entrada deflate y el tamaño solo en el directorio central, como los de la SFP. */
function zipDe(nombre: string, contenido: Buffer): Buffer {
  const comp = deflateRawSync(contenido);
  const n = Buffer.from(nombre);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(8, 8);
  local.writeUInt16LE(n.length, 26);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(8, 10);
  central.writeUInt16LE(((2026 - 1980) << 9) | (12 << 5) | 1, 14);
  central.writeUInt32LE(comp.length, 20); central.writeUInt32LE(contenido.length, 24);
  central.writeUInt16LE(n.length, 28); central.writeUInt32LE(0, 42);
  const dirOff = 30 + n.length + comp.length;
  const fin = Buffer.alloc(22);
  fin.writeUInt32LE(0x06054b50, 0); fin.writeUInt16LE(1, 8); fin.writeUInt16LE(1, 10);
  fin.writeUInt32LE(46 + n.length, 12); fin.writeUInt32LE(dirOff, 16);
  return Buffer.concat([local, n, comp, central, n, fin]);
}

test("zip: lee el texto de la entrada, su fecha y respeta la codificación", async () => {
  const dir = await mkdtemp(join(tmpdir(), "fase6-"));
  const archivo = join(dir, "f.csv.zip");
  await writeFile(archivo, zipDe("f.csv", Buffer.from("a,b\nNIÑO,2\n", "latin1")));
  const [e] = await entradasZip(archivo);
  assert.equal(e.nombre, "f.csv");
  assert.equal(e.fecha, "2026-12-01");
  const lineas: string[] = [];
  for await (const l of lineasZip(archivo, "latin1")) lineas.push(l);
  assert.deepEqual(lineas, ["a,b", "NIÑO,2"]);
});

test("csv: comillas con comas, comillas dobles y campos de varias líneas", async () => {
  assert.deepEqual(camposCsv('1,"MINISTERIO DEL TRABAJO, EMPLEO",x').campos, ["1", "MINISTERIO DEL TRABAJO, EMPLEO", "x"]);
  assert.deepEqual(camposCsv('"di ""hola""",2').campos, ['di "hola"', "2"]);
  async function* lineas() { yield "﻿RUC;Tipo"; yield '"80000001-1";"Inhabili'; yield 'tación"'; yield ""; }
  const filas = [];
  for await (const f of filasCsv(lineas(), ";")) filas.push(f);
  assert.deepEqual(filas, [{ ruc: "80000001-1", tipo: "Inhabili\ntación" }]);
});

// --- SET ------------------------------------------------------------------------

test("SET: línea del listado y dígito verificador", () => {
  assert.deepEqual(parseLineaSet("1000000|CAÑETE GONZALEZ, JUANA DEL CARMEN|3|CAGJ761720E|ACTIVO|"), {
    numero: "1000000", razon_social: "CAÑETE GONZALEZ, JUANA DEL CARMEN", dv: "3", ruc_anterior: "CAGJ761720E", estado: "ACTIVO",
  });
  assert.equal(parseLineaSet("basura"), null);
  // DV de RUC reales del listado y del OCDS.
  assert.equal(dvRuc("1000000"), 3);
  assert.equal(dvRuc("1000060"), 7);
  assert.equal(dvRuc("80000519"), 8);
  assert.equal(dvRuc("80022912"), 6);
  assert.equal(dvRuc("3811527"), 1);
  assert.equal(nombreSetNormalizado("CAÑETE GONZALEZ, JUANA DEL CARMEN"), "JUANA DEL CARMEN CANETE GONZALEZ");
  assert.deepEqual(partesRuc("80000519-8"), { numero: "80000519", dv: "8" });
  assert.equal(partesRuc("DNCP-002506"), null);
});

// --- PGN y SFP --------------------------------------------------------------------

test("PGN: el año se descarta", () => {
  assert.equal(codigoPgn("2026.23.18"), "23.18");
  assert.equal(codigoPgn("2024.30.07"), "30.7");
  assert.equal(codigoPgn("23.18"), null);
  assert.equal(codigoPgn(undefined), null);
});

const filaNomina = (over: Record<string, string> = {}) => ({
  anho: "2026", mes: "3", nivel: "12", descripcion_nivel: "PODER EJECUTIVO", entidad: "7",
  descripcion_entidad: "MINISTERIO DE EDUCACION Y CULTURA", oee: "1", descripcion_oee: "MEC",
  documento: "01234567", nombres: "JUAN", apellidos: "PÉREZ", estado: "permanente", cargo: "DOCENTE", ...over,
});

test("SFP: en municipalidades la clave es la municipalidad (OEE), no el departamento", () => {
  const f = filaSfp(filaNomina())!;
  assert.equal(f.documento, "1234567");
  assert.equal(f.mes, "2026-03");
  assert.equal(f.codigo, "12.7");
  assert.equal(f.estado, "PERMANENTE");
  const m = filaSfp(filaNomina({ nivel: "30", entidad: "7", descripcion_entidad: "DEPARTAMENTO DE ITAPUA", oee: "101", descripcion_oee: "MUNICIPALIDAD DE CORONEL BOGADO" }))!;
  assert.equal(m.codigo, "30.101");
  assert.equal(m.entidad_nombre, "MUNICIPALIDAD DE CORONEL BOGADO");
  assert.equal(filaSfp(filaNomina({ documento: "" })), null);
  // Cargos vacantes: el documento no es una cédula aunque tenga números.
  assert.equal(filaSfp(filaNomina({ documento: "VAC2424005", nombres: "VACANTE", apellidos: "VACANTE" })), null);
  assert.equal(filaSfp(filaNomina({ documento: "VAC2424005" })), null);
  assert.equal(filaSfp(filaNomina({ documento: "1.234.567" }))!.documento, "1234567");
});

test("SFP: solo se acumulan las cédulas buscadas, un mes cuenta una vez", () => {
  const acc = new AcumuladorSfp();
  const buscadas = new Set(["1234567"]);
  acc.agregar(filaSfp(filaNomina())!, buscadas);
  acc.agregar(filaSfp(filaNomina({ cargo: "DIRECTOR" }))!, buscadas); // otro concepto, mismo mes
  acc.agregar(filaSfp(filaNomina({ mes: "4", descripcion_entidad: "MINISTERIO DE EDUCACION Y CIENCIAS" }))!, buscadas);
  acc.agregar(filaSfp(filaNomina({ documento: "999" }))!, buscadas);
  const [v, ...resto] = acc.filas();
  assert.equal(resto.length, 0);
  assert.deepEqual(v.meses, ["2026-03", "2026-04"]);
  assert.deepEqual(v.cargos, ["DIRECTOR", "DOCENTE"]);
  const e = acc.entidades.get("12.7")!;
  assert.deepEqual([...e.meses].sort(), ["2026-03", "2026-04"]);
  assert.equal(e.nombre, "MINISTERIO DE EDUCACION Y CIENCIAS"); // el nombre del mes más reciente
});

// --- Equivalencias DNCP ↔ SFP --------------------------------------------------------

test("entidades: el nombre confirma el código", () => {
  assert.ok(similitudEntidad("Servicio Nacional de Calidad y Sanidad Vegetal y de Semillas (SENAVE)", "SERVICIO NACIONAL DE CALIDAD VEGETAL Y DE SEMILLA") >= 0.5);
  assert.ok(similitudEntidad("Gobierno Departamental de Concepción (CONCEPCIÓN)", "I DEPARTAMENTO: GOBERNACION DE CONCEPCION") >= 0.5);
  // Dos municipalidades no se parecen por llamarse "municipalidad".
  assert.equal(similitudEntidad("Municipalidad de Lima", "MUNICIPALIDAD DE LORETO"), 0);
  assert.equal(similitudEntidad("Ag. Nac. de Eval. y Acreditación de la Educación Superior (ANEAES)", "COMISION NACIONAL DE LA COMPETENCIA"), 0);
  // Variantes de escritura de nombres en guaraní.
  assert.equal(claveFonetica("Municipalidad de Yby Yaú"), claveFonetica("MUNICIPALIDAD DE YBYYAU"));
  assert.equal(similitudEntidad("Municipalidad de Avaí", "MUNICIPALIDAD DE ABAI"), 1);
  assert.ok(mismoNombre("Municipalidad de Filadelfia", "MUNICIPALIDAD DE FILADELFIA"));
  assert.ok(!mismoNombre("Municipalidad de San Juan", "MUNICIPALIDAD DE SAN JUAN BAUTISTA"));
  assert.equal(institucionMadre("Facultad de Ingenieria / Universidad Nacional de Asunción"), "Universidad Nacional de Asunción");
});

test("entidades: por código, por institución madre y por nombre idéntico", () => {
  const { unidas, descartadas } = equivalencias(
    [
      { id_dncp: "A", nombre: "Universidad Nacional de Asunción (UNA)", codigos_pgn: ["28.1"] },
      { id_dncp: "B", nombre: "Facultad de Ingenieria / Universidad Nacional de Asunción", codigos_pgn: null },
      { id_dncp: "C", nombre: "Municipalidad de Asunción", codigos_pgn: ["30.1"] },
      { id_dncp: "D", nombre: "Municipalidad de Filadelfia", codigos_pgn: ["30.228"] },
      { id_dncp: "E", nombre: "Ag. Nac. de Eval. y Acreditación de la Educación Superior (ANEAES)", codigos_pgn: ["23.27", "23.30"] },
    ],
    [
      { codigo: "28.1", nombre: "UNIVERSIDAD NACIONAL DE ASUNCIÓN" },
      { codigo: "30.228", nombre: "MUNICIPALIDAD DE MARISCAL JOSE FELIX ESTIGARRIBIA" },
      { codigo: "30.230", nombre: "MUNICIPALIDAD DE FILADELFIA" },
      { codigo: "23.27", nombre: "COMISION NACIONAL DE LA COMPETENCIA" },
      { codigo: "23.30", nombre: "AGENCIA NACIONAL DE EVALUACION Y ACREDITACION DE LA EDUCACION SUPERIOR" },
    ],
  );
  const de = (id: string) => unidas.filter((u) => u.id_dncp === id).map((u) => `${u.codigo}:${u.via}`);
  assert.deepEqual(de("A"), ["28.1:codigo"]);
  assert.deepEqual(de("B"), ["28.1:madre"]); // no confunde la madre con la Municipalidad de Asunción
  assert.deepEqual(de("C"), []);
  assert.deepEqual(de("D"), ["30.230:nombre"]);
  assert.deepEqual(de("E"), ["23.30:codigo"]);
  assert.deepEqual(descartadas.map((d) => `${d.id_dncp}:${d.codigo}`).sort(), ["D:30.228", "E:23.27"]);
});

// --- D1 ------------------------------------------------------------------------------

const filaD1 = (over: Partial<FilaD1> = {}): FilaD1 => ({
  elementId: "4:x:1", ruc: "1234567-0", razon_social: "JUAN PEREZ", razon_social_set: "PEREZ, JUAN",
  documento: "1234567", nombre_persona: "JUAN PEREZ",
  vinculos: [{
    codigo: "12.7", entidad: "MINISTERIO DE EDUCACION Y CIENCIAS", meses: ["2026-03", "2026-04"], cargos: ["DOCENTE"],
    estados: ["CONTRATADO"], nombre_sfp: "JUAN PEREZ", meses_entidad: ["2026-03", "2026-04", "2026-05"],
  }],
  adjudicaciones: [{ ocid: "ocds-1", titulo: "Útiles", institucion: "MEC", codigos: ["12.7"], fecha: "2026-04-10T10:00:00-04:00", monto: 50_000_000 }],
  fuentes: ["f"],
  ...over,
});

test("D1: adjudicado por su propia entidad el mes en que figura en la nómina → alta", () => {
  const a = alertaD1(filaD1())!;
  assert.equal(a.nivel, "alta");
  assert.equal(a.id, "D1:1234567-0");
  assert.ok(a.motivos[0].includes("el mismo mes"));
  assert.ok(a.motivos.some((m) => m.includes("contratado") && m.includes("DOCENTE")));
  assert.ok(a.motivos.at(-1)!.includes("la SET"));
  const ev = a.evidencia as { vinculos: { desde: string; hasta: string; meses_entidad?: unknown }[] };
  assert.equal(ev.vinculos[0].desde, "2026-03");
  assert.equal(ev.vinculos[0].meses_entidad, undefined);
});

test("D1: cerca de la nómina → media; aclara si falta la nómina de ese mes", () => {
  const adj = (fecha: string) => [{ ocid: "o", titulo: null, institucion: "MEC", codigos: ["12.7"], fecha, monto: 1 }];
  const a = alertaD1(filaD1({ adjudicaciones: adj("2026-07-01") }))!;
  assert.equal(a.nivel, "media");
  assert.equal(coincidencias(filaD1({ adjudicaciones: adj("2026-07-01") }))[0].distancia_meses, 3);
  assert.ok(a.motivos.some((m) => m.includes("no tiene la nómina")));
  // Lejos de la nómina: no hay alerta.
  assert.equal(alertaD1(filaD1({ adjudicaciones: adj("2027-06-01") })), null);
  assert.equal(mesesEntre("2025-12", "2026-01"), 1);
});

test("D1: funcionario de otra entidad → baja; sin vínculo ese mes → nada", () => {
  const otra = [{ ocid: "o", titulo: null, institucion: "MOPC", codigos: ["12.13"], fecha: "2026-03-15", monto: 9 }];
  assert.equal(alertaD1(filaD1({ adjudicaciones: otra }))!.nivel, "baja");
  assert.equal(alertaD1(filaD1({ adjudicaciones: [{ ...otra[0], fecha: "2025-01-01" }] })), null);
  // Institución sin entidad SFP unida: solo puede ser "otra entidad".
  assert.equal(alertaD1(filaD1({ adjudicaciones: [{ ...otra[0], codigos: [] }] }))!.nivel, "baja");
});

test("D1: si el nombre no coincide con la cédula, baja un nivel y lo dice", () => {
  const v = filaD1().vinculos[0];
  const a = alertaD1(filaD1({ vinculos: [{ ...v, nombre_sfp: "MARIA GOMEZ" }], razon_social_set: null }))!;
  assert.equal(a.nivel, "media");
  assert.ok(a.motivos.at(-1)!.includes("error de carga"));
  assert.ok(nombresCoinciden("JUAN CARLOS PEREZ LOPEZ", "PEREZ LOPEZ, JUAN CARLOS"));
  assert.ok(!nombresCoinciden("JUAN PEREZ", "JUAN GOMEZ"));
});

test("D1: un cargo político en otra entidad sube de baja a media", () => {
  const v = filaD1().vinculos[0];
  const otra = [{ ocid: "o", titulo: null, institucion: "MOPC", codigos: ["12.13"], fecha: "2026-03-15", monto: 9 }];
  const intendente = { ...v, entidad: "MUNICIPALIDAD DE ITACURUBI DEL ROSARIO", codigo: "25.1", cargos: ["INTENDENTE MUNICIPAL"] };
  const a = alertaD1(filaD1({ vinculos: [intendente], adjudicaciones: otra }))!;
  assert.equal(a.nivel, "media");
  assert.ok(a.motivos.some((m) => m.includes("El cargo es político (intendente municipal)")));
  // Un asesor del intendente no es un cargo político.
  const asesor = { ...intendente, cargos: ["ASESOR DEL INTENDENTE"] };
  assert.equal(alertaD1(filaD1({ vinculos: [asesor], adjudicaciones: otra }))!.nivel, "baja");
  // Si el nombre no coincide, igual baja después de subir.
  assert.equal(alertaD1(filaD1({ vinculos: [{ ...intendente, nombre_sfp: "MARIA GOMEZ" }], razon_social_set: null, adjudicaciones: otra }))!.nivel, "baja");
  // Los consejos universitarios no son cargos políticos.
  const consejo = { ...intendente, entidad: "UNIVERSIDAD NACIONAL DE PILAR", cargos: ["MIEMBRO DEL CONSEJO DIRECTIVO"] };
  assert.equal(alertaD1(filaD1({ vinculos: [consejo], adjudicaciones: otra }))!.nivel, "baja");
  assert.ok(cargoPolitico("MIEMBRO DEL CONSEJO DIRECTIVO", "ADMINISTRACION NACIONAL DE ELECTRICIDAD"));
  // En la propia entidad no cambia: ya es alta.
  assert.equal(alertaD1(filaD1({ vinculos: [{ ...v, cargos: ["MINISTRO"] }] }))!.nivel, "alta");
});

test("D1 sociedades: socio de la proveedora en la nómina de la convocante → alta, una alerta por persona", () => {
  const soc = filaD1({
    ruc: "80000001-1", razon_social: "CONSTRUCTORA SA", razon_social_set: "CONSTRUCTORA SA",
    roles: [{ rol: "socio", detalle: null, porcentaje: 40, desde: null }, { rol: "directivo", detalle: "PRESIDENTE", porcentaje: null, desde: "2020-01-01" }],
  });
  const a = alertaD1(soc)!;
  assert.equal(a.nivel, "alta");
  assert.equal(a.id, "D1:80000001-1:1234567");
  assert.match(a.titulo, /Funcionario en una proveedora: JUAN PEREZ \(CONSTRUCTORA SA\)/);
  assert.match(a.motivos[0], /socio \(40 %\), presidente de CONSTRUCTORA SA, figura en la nómina .* adjudicó a la sociedad/);
  assert.match(a.motivos.at(-1)!, /Abogacía del Tesoro y la SFP/);
});

test("D1 sociedades: vínculo débil o posterior a las adjudicaciones baja el nivel", () => {
  const base = { ruc: "80000001-1", razon_social: "CONSTRUCTORA SA" };
  const suplente = alertaD1(filaD1({ ...base, roles: [{ rol: "directivo", detalle: "DIRECTOR SUPLENTE", porcentaje: null, desde: null }] }))!;
  assert.equal(suplente.nivel, "media");
  assert.ok(suplente.motivos.some((m) => m.includes("vínculo con la sociedad es débil")));
  const minoritario = alertaD1(filaD1({ ...base, roles: [{ rol: "socio", detalle: null, porcentaje: 2, desde: null }] }))!;
  assert.equal(minoritario.nivel, "media");
  const tarde = alertaD1(filaD1({ ...base, roles: [{ rol: "beneficiario_final", detalle: null, porcentaje: 50, desde: "2027-01-01" }] }))!;
  assert.equal(tarde.nivel, "media");
  assert.ok(tarde.motivos.some((m) => m.includes("después de las adjudicaciones")));
  assert.ok(rolFuerte({ rol: "directivo", detalle: "Presidente-Representante legal", porcentaje: null, desde: null }));
  assert.equal(describirRoles([{ rol: "beneficiario_final", detalle: "x", porcentaje: 12, desde: null }]), "beneficiario final (12 %)");
});

test("D1 sociedades: el nombre se confirma con la Abogacía, no con la razón social", () => {
  const v = filaD1().vinculos[0];
  const a = alertaD1(filaD1({
    ruc: "80000001-1", razon_social: "JUAN PEREZ SA", razon_social_set: "JUAN PEREZ SA", nombre_persona: "MARIA GOMEZ",
    roles: [{ rol: "socio", detalle: null, porcentaje: 50, desde: null }], vinculos: [v],
  }))!;
  assert.equal(a.nivel, "media", "la razón social parecida no confirma a la persona");
  assert.match(a.motivos.at(-1)!, /en la Abogacía\): puede ser un error de carga/);
});

// --- Sanciones y C3 --------------------------------------------------------------------

test("sanciones: columnas por nombre, fechas y tipos", () => {
  assert.equal(separadorCsv("RUC;Tipo;Desde"), ";");
  assert.equal(fechaSancion("05/03/2025"), "2025-03-05");
  assert.equal(fechaSancion("2025-03-05T00:00:00"), "2025-03-05");
  assert.equal(fechaSancion("marzo"), null);
  assert.equal(tipoSancion("INHABILITACIÓN TEMPORAL"), "inhabilitacion");
  assert.equal(tipoSancion("Amonestación"), "amonestacion");
  const s = filaSancion({ ruc: "80.000.001-1", tipo_sancion: "Inhabilitación", fecha_inicio: "01/02/2025", fecha_fin: "", resolucion: "123/25" });
  assert.ok(typeof s !== "string");
  assert.equal(s.ruc, "80000001-1");
  assert.equal(s.hasta, null);
  assert.equal(s.desde, "2025-02-01");
  assert.equal(filaSancion({ ruc: "1", tipo: "Amonestación", desde: "ayer" }), "fecha de inicio inválida (ayer)");
});

const filaC3 = (over: Partial<FilaC3> = {}): FilaC3 => ({
  elementId: "4:x:2", ruc: "80000001-1", razon_social: "ALFA SA",
  sanciones: [{ tipo: "inhabilitacion", tipo_original: "Inhabilitación", desde: "2025-01-01", hasta: "2025-06-30", resolucion: "1/25", motivo: null, fuente: "DNCP" }],
  hechos: [
    { ocid: "a", titulo: null, institucion: "X", fecha: "2025-03-01T10:00:00-03:00", gano: true, monto: 10 },
    { ocid: "b", titulo: null, institucion: "X", fecha: "2025-08-01T10:00:00-04:00", gano: true, monto: 20 },
  ],
  fuente: "OCDS",
  ...over,
});

test("C3: adjudicación durante una inhabilitación → alta; después, nada", () => {
  const a = alertaC3(filaC3())!;
  assert.equal(a.nivel, "alta");
  assert.equal((a.evidencia as { total_coincidencias: number }).total_coincidencias, 1);
  assert.ok(a.motivos[0].includes("inhabilitada"));
  assert.ok(a.motivos.some((m) => m.includes("hasta el 2025-06-30") && m.includes("1/25")));
  assert.deepEqual(a.fuentes, ["OCDS", "DNCP"]);
});

test("C3: oferta sin ganar durante la inhabilitación → media; amonestación → baja; sin fin → vigente", () => {
  const oferta = [{ ocid: "c", titulo: null, institucion: "X", fecha: "2025-02-01", gano: false, monto: null }];
  assert.equal(alertaC3(filaC3({ hechos: oferta }))!.nivel, "media");
  const amon = filaC3({ sanciones: [{ ...filaC3().sanciones[0], tipo: "amonestacion", tipo_original: "Amonestación" }] });
  assert.equal(alertaC3(amon)!.nivel, "baja");
  assert.equal(alertaC3({ ...amon, hechos: oferta }), null);
  const indefinida = filaC3({ sanciones: [{ ...filaC3().sanciones[0], hasta: null }] });
  assert.equal(coincidenciasC3(indefinida).length, 2);
});

test("C3: una amonestación sin fecha de fin es puntual y no cubre adjudicaciones posteriores", () => {
  const puntual = filaC3({ sanciones: [{ ...filaC3().sanciones[0], tipo: "amonestacion", tipo_original: "Amonestación", hasta: null }] });
  assert.equal(coincidenciasC3(puntual).length, 0);
  assert.equal(alertaC3(puntual), null);
  const otra = filaC3({ sanciones: [{ ...filaC3().sanciones[0], tipo: "otra", tipo_original: "Apercibimiento", hasta: null }] });
  assert.equal(alertaC3(otra), null);
});

test("sanciones de la API: la primera revocación o rehabilitación levanta la sanción", () => {
  const pagina = { list: [{ identifier: { id: "80011068-4", legalName: "LCM SA" }, details: { sanctions: [
    { id: "a", type: "INHABILITACION", description: "3 meses", period: { startDate: "2016-10-18T12:00:00-04:00", endDate: "2017-04-18T12:00:00-04:00" },
      events: [{ title: "Inhabilitación creada", date: "2016-10-18T10:00:00-04:00" }, { title: "Inhabilitación Modificada", date: "2016-10-20T10:00:00-04:00" },
               { title: "Habilitación del proveedor", description: "Medida cautelar A.I. N° 1", date: "2016-12-01T10:00:00-04:00" },
               { title: "Inhabilitación Revocada", date: "2016-11-11T10:00:00-04:00" }] },
    { id: "b", type: "AMONESTACION", period: { startDate: "2020-12-23T00:00:00-04:00" } },
  ] } }] };
  const [inh, amon] = sancionesApi(pagina);
  assert.equal(inh.ruc, "80011068-4");
  assert.equal(inh.tipo, "inhabilitacion");
  assert.equal(inh.desde, "2016-10-18");
  assert.equal(inh.hasta, "2017-04-18");
  assert.equal(inh.levantada, "2016-11-11");
  assert.equal(inh.levantada_motivo, "Inhabilitación Revocada");
  assert.equal(amon.levantada, null);
  assert.equal(sancionesApi({ list: [pagina.list[0], pagina.list[0]] }).length, 2); // repetida en dos páginas
  // Mismo id que la fila del CSV equivalente: recargar desde la API actualiza los mismos nodos.
  const csv = filaSancion({ ruc: "80011068-4", tipo: "INHABILITACION", desde: "2016-10-18", hasta: "2017-04-18" });
  assert.ok(typeof csv !== "string");
  assert.equal(csv.id, inh.id);
});

test("C3: una sanción levantada no cubre lo que pasa desde ese día", () => {
  const lev = filaC3({ sanciones: [{ ...filaC3().sanciones[0], levantada: "2025-03-01", levantada_motivo: "Habilitación del proveedor" }] });
  assert.equal(alertaC3(lev), null); // adjudicada el mismo día en que se la rehabilitó
  const antes = filaC3({ sanciones: [{ ...filaC3().sanciones[0], levantada: "2025-03-02", levantada_motivo: "Habilitación del proveedor" }] });
  const a = alertaC3(antes)!;
  assert.equal(a.nivel, "alta");
  assert.ok(a.motivos.some((m) => m.includes("dejó de regir el 2025-03-02 (Habilitación del proveedor)")));
});

test("C3: la fecha del OCDS posterior a la firma no cuenta; la firma dentro de la inhabilitación sí", () => {
  // Caso IPS 310203: firmado antes de la inhabilitación, "adjudicado" en el OCDS después.
  const lcm = filaC3({ hechos: [{ ocid: "a", titulo: null, institucion: "IPS", fecha: "2025-01-10T12:00:00-04:00", fecha_firma: "2024-12-20T12:00:00-04:00", gano: true, monto: 10 }] });
  assert.equal(alertaC3(lcm), null);
  // Adjudicada antes de la inhabilitación, contrato firmado durante.
  const firma = filaC3({ hechos: [{ ocid: "a", titulo: null, institucion: "X", fecha: "2024-12-20T12:00:00-04:00", fecha_firma: "2025-01-15T12:00:00-04:00", gano: true, monto: 10 }] });
  const [c] = coincidenciasC3(firma);
  assert.equal(c.momento, "firma del contrato");
  assert.equal(c.fecha_sancionada, "2025-01-15T12:00:00-04:00");
  assert.ok(alertaC3(firma)!.motivos[0].includes("firma del contrato"));
});

test("C3: adjudicada el mismo día en que empieza la inhabilitación → media", () => {
  const f = filaC3({ hechos: [{ ocid: "a", titulo: null, institucion: "X", fecha: "2025-01-01T12:00:00-04:00", gano: true, monto: 10 }] });
  const a = alertaC3(f)!;
  assert.equal(a.nivel, "media");
  assert.ok(a.motivos[0].includes("mismo día en que empezó"));
  assert.equal(alertaC3(filaC3())!.nivel, "alta"); // un día dentro sigue siendo alta
});

test("D1: consultores individuales bajan un nivel; asesoría a un contratado lo advierte", () => {
  const v = { ...filaD1().vinculos[0], cargos: ["CONSULTOR ESPECIALISTA"] };
  const adj = (titulo: string) => [{ ...filaD1().adjudicaciones[0], titulo }];
  const a = alertaD1(filaD1({ vinculos: [v], adjudicaciones: adj("LLAMADO MOPC N° 78/2024 - CONTRATACION DIRECTA DE CONSULTORES INDIVIDUALES") }))!;
  assert.equal(a.nivel, "media");
  assert.ok(a.motivos.some((m) => m.includes("mismo contrato")));
  const b = alertaD1(filaD1({ vinculos: [v], adjudicaciones: adj("Servicios de Asesoria Contable, de UOC") }))!;
  assert.equal(b.nivel, "alta");
  assert.ok(b.motivos.some((m) => m.includes("doble pago")));
  assert.ok(!alertaD1(filaD1())!.motivos.some((m) => m.includes("mismo contrato") || m.includes("doble pago")));
});
