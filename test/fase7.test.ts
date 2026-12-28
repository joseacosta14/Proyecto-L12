import { test } from "node:test";
import assert from "node:assert/strict";
import {
  claveEmpresa, clavesDeclaradas, declaracionDjci, esCargoContrataciones, fechaDjci, fechaIlegible, IndiceEmpresas, IndiceInstituciones,
  llamadosCitados, palabrasDistintivas, siglaDe, tipoPep, tipoRol,
} from "../src/etl/fuentes/contraloria.js";
import { coincidenciasDeclarante, dentro, distanciaMeses, textoFin, type CargoD, type EmpresaD, type FilaDeclarante, type VinculoD } from "../src/detectores/declaraciones.js";
import { alertaD2, REGLAS_D2 } from "../src/detectores/d2-pep-vinculado.js";
import { alertaD5, REGLAS_D5 } from "../src/detectores/d5-declaracion-intereses.js";
import { cambiosD4, sumarMeses } from "../src/detectores/d4-cambio-de-poder.js";

// --- Parseo de la declaración -----------------------------------------------------

test("DJCI: el año sin siglo se repara y una fecha de fin ilegible no cuenta como abierta", () => {
  assert.equal(fechaDjci("0023-08-15"), "2023-08-15");
  assert.equal(fechaDjci("0035-01-01"), "2035-01-01");
  assert.equal(fechaDjci("0006-08-28"), null); // ¿2006? ambiguo: no se adivina
  assert.equal(fechaIlegible("0001-01-01"), undefined); // valor por defecto del portal = vacío
  assert.equal(fechaIlegible(""), undefined);
  assert.equal(fechaIlegible("0023-08-15"), undefined); // se lee bien
  assert.equal(fechaIlegible("9999-09-09"), "9999-09-09");

  const d = declaracionDjci({
    id: 1, cedula: "1040776", nombres: "V", apellidos: "M",
    listIncC: [
      { institucion: "MINISTERIO DE SALUD PUBLICA", cargo: "VICE MINISTRO", fechaIni: "2021-03-09", fechaFin: "0023-08-15" },
      { institucion: "MINISTERIO DE SALUD PUBLICA", cargo: "ASESOR", fechaIni: "2023-09-18", fechaFin: "9999-09-09" },
      { institucion: "MINISTERIO DE SALUD PUBLICA", cargo: "MEDICO", fechaIni: "2001-04-30", fechaFin: "0001-01-01" },
    ],
  })!;
  assert.equal(d.cargos[0].hasta, "2023-08-15");
  assert.equal(d.cargos[0].hasta_ilegible, undefined);
  assert.equal(d.cargos[1].hasta, null);
  assert.equal(d.cargos[1].hasta_ilegible, "9999-09-09");
  assert.equal(d.cargos[2].hasta, null);
  assert.equal(d.cargos[2].hasta_ilegible, undefined);

  // Con el fin ilegible, después del inicio no se sabe; antes del inicio, sigue estando fuera.
  assert.equal(dentro("2024-01-01", "2023-09-18", null, "9999-09-09"), null);
  assert.equal(dentro("2023-01-01", "2023-09-18", null, "9999-09-09"), false);
  assert.equal(dentro("2024-01-01", "2023-09-18", null), true);
  assert.equal(distanciaMeses("2024-01-01", "2023-09-18", null, "9999-09-09"), null);
  assert.equal(textoFin(null), "sin fin");
  assert.equal(textoFin(null, "9999-09-09"), 'fecha de fin ilegible ("9999-09-09")');
  assert.equal(textoFin("2023-08-15", null), "2023-08-15");
});

test("DJCI: fechas, roles, PEP y cargos de contrataciones", () => {
  assert.equal(fechaDjci("2025-10-14"), "2025-10-14");
  assert.equal(fechaDjci("0202-01-01"), null);
  assert.equal(fechaDjci(null), null);

  assert.equal(tipoRol("SOCIO-GERENTE", "D"), "propiedad");
  assert.equal(tipoRol("ACCIONISTA", "D"), "propiedad");
  assert.equal(tipoRol("VICE PRESIDENTE", "B"), "direccion");
  assert.equal(tipoRol("GERENTE GENERAL", "A"), "direccion");
  assert.equal(tipoRol("ADMINISTRADOR DE CONTRATO", "D"), "empleo");
  assert.equal(tipoRol("DOCENTE", "D"), "empleo");
  assert.equal(tipoRol("ABOGADO", "E"), "servicios");

  assert.equal(tipoPep("CONCEJAL MUNICIPAL", "MUNICIPALIDAD DE HOHENAU"), "electivo");
  assert.equal(tipoPep("CONSEJAL MUNICIPAL", "MUNICIPALIDAD DE CAPITAN BADO"), "electivo");
  assert.equal(tipoPep("PRESIDENTE DE LA JUNTA MUNICIPAL", "MUNICIPALIDAD DE LUQUE"), "electivo");
  assert.equal(tipoPep("INTENDENTE", "MUNICIPALIDAD DE LUQUE"), "electivo");
  assert.equal(tipoPep("INTENDENTE", "HOSPITAL REGIONAL"), null); // "intendente" de un edificio
  assert.equal(tipoPep("SECRETARIO DEL INTENDENTE", "MUNICIPALIDAD DE LUQUE"), null);
  assert.equal(tipoPep("ASESOR DEL SENADOR", "HONORABLE CAMARA DE SENADORES"), null);
  assert.equal(tipoPep("SENADOR NACIONAL", "CONGRESO"), "electivo");
  assert.equal(tipoPep("VICEMINISTRO DE ECONOMIA", "MEF"), "designado");
  assert.equal(tipoPep("MIEMBRO DEL DIRECTORIO", "PETROPAR"), "designado");
  assert.equal(tipoPep("PRESIDENTE", "INDERT"), "designado");
  assert.equal(tipoPep("PRESIDENTE DEL COMITE DE EVALUACION", "PETROPAR"), null);
  assert.equal(tipoPep("DIRECTOR GENERAL", "MOPC"), null);

  assert.ok(esCargoContrataciones("INTEGRANTE DE COMITÉ DE EVALUACIÓN"));
  assert.ok(esCargoContrataciones("MIEMBRO COMITE EVALUADOR"));
  assert.ok(esCargoContrataciones("ADMINISTRADOR DE CONTRATO"));
  assert.ok(esCargoContrataciones("JEFA DE CONTRATOS"));
  assert.ok(!esCargoContrataciones("DIRECTORA GENERAL DEL INSTITUTO NACIONAL DE EVALUACIÓN EDUCATIVA"));

  assert.deepEqual(llamadosCitados('BAJA CONFORME INFORME DEL COMITÉ DE EVALUACIÓN DE OFERTAS DE "ADQUISICIÓN DE ENSERES" ID 468444'), ["468444"]);
  assert.deepEqual(llamadosCitados("ID N° 468.444 y ID: 470001"), ["468444", "470001"]);
  assert.deepEqual(llamadosCitados("RES. 2350"), []);
});

test("DJCI: la declaración guarda lo necesario y corrige la institución de los administradores de contrato", () => {
  const d = declaracionDjci({
    id: 40968, cedula: "3.992.602", nombres: "VICTOR HUGO", apellidos: "GONZALEZ DENIS", fechaNacimiento: "1984-06-19",
    motivoPresentacion: "ACTUALIZACION", fechaPresentacion: "2026-12-24 14:37:50", fechaCorte: "2026-12-24",
    listIncC: [
      { institucion: "CHARPENTIER SRL", cargo: "ADMINISTRADOR DE CONTRATO", fechaIni: "2025-04-14", observacion: "ADMINISTRADOR DEL CONTRATO PR / EJ Nº 202/25 EN REPRESENTACIÓN DE PETROPAR" },
      { institucion: "PETROLEOS PARAGUAYOS - PETROPAR", cargo: "INTEGRANTE DE COMITÉ DE EVALUACIÓN", fechaIni: "2025-10-14", fechaFin: "2025-11-14", nroActoAdministrativo: 882, observacion: "INFORME ... ID 468444" },
      { institucion: "NINGUNO", cargo: "NINGUNO" },
    ],
    listIncB: [{ institucion: "NINGUNO", ocupacionCargo: "NINGUNO" }, { institucion: "MARKET DATA SA", ocupacionCargo: "PRESIDENTE", fechaIni: "2015-06-18" }],
    listIncD: [{ contratante: "LEZA SA", cargo: "ACCIONISTA" }],
    listIncA: [{ nombres: "ALBERTO", gradoParentesco: "CONYUGE", detIncADetalleList: [
      { actividadLaboral: "SECTOR PRIVADO", entidad: "LUMINOTECNIA", ocupacion: "GERENTE GENERAL" },
      { actividadLaboral: "SECTOR PUBLICO", entidad: "IPS", ocupacion: "MEDICO" },
    ] }],
  })!;
  assert.equal(d.id, "DJCI-40968");
  assert.equal(d.documento, "3992602");
  assert.equal(d.nombre, "VICTOR HUGO GONZALEZ DENIS");
  assert.equal(d.fecha_presentacion, "2026-12-24");
  assert.equal(d.cargos.length, 2);
  assert.equal(d.cargos[0].institucion, "PETROPAR");
  assert.deepEqual(d.cargos[0].llamados, []);
  assert.deepEqual(d.cargos[1].llamados, ["468444"]);
  assert.equal(d.cargos[1].acto, "882");
  assert.deepEqual(d.vinculos.map((v) => [v.seccion, v.entidad, v.rol_tipo, v.parentesco]), [
    ["B", "MARKET DATA SA", "direccion", null],
    ["D", "LEZA SA", "propiedad", null],
    ["A", "LUMINOTECNIA", "direccion", "CONYUGE"],
  ]);
  assert.ok(!("fechaNacimiento" in d));
  assert.equal(declaracionDjci({ id: 1, cedula: "******" }), null);
});

// --- Empresas e instituciones ------------------------------------------------------

test("razón social: clave sin forma jurídica y palabras distintivas", () => {
  assert.equal(claveEmpresa("Mare Group S.A."), "MARE GROUP");
  assert.equal(claveEmpresa("DELGADO NEHER SOCIEDAD DE RESPONSABILIDAD LIMITADA"), "DELGADO NEHER");
  assert.equal(claveEmpresa("DELGADO NEHER S.R.L"), "DELGADO NEHER");
  assert.equal(claveEmpresa("SOME S.A.C.I.A"), "SOME");
  assert.equal(claveEmpresa("BLACK COLORS S:R:L"), "BLACK COLORS");
  assert.equal(claveEmpresa("PEREZ Y CIA SA"), "PEREZ");
  assert.equal(claveEmpresa("AJA SHOP EAS"), "AJA SHOP");
  assert.equal(claveEmpresa("DATA SYSTEMS SA EMISORA DE CAPITAL ABIERTO"), "DATA SYSTEMS");
  assert.equal(palabrasDistintivas("MARE GROUP"), 1);
  assert.equal(palabrasDistintivas("DELGADO NEHER"), 2);
  assert.equal(palabrasDistintivas("GESTION EMPRESARIAL"), 0);
  assert.deepEqual(clavesDeclaradas("UNIVERSIDAD AMERICANA (INCADE SA)"), ["UNIVERSIDAD AMERICANA", "INCADE"]);
  assert.deepEqual(clavesDeclaradas("NINGUNO"), []);
  assert.deepEqual(clavesDeclaradas("SERVICIOS GENERALES S.A."), []);
});

test("razón social: solo cruza si la tiene una sola empresa", () => {
  const idx = new IndiceEmpresas([
    { ruc: "80073093-3", razon_social: "DELGADO NEHER SOCIEDAD DE RESPONSABILIDAD LIMITADA", razon_social_set: null },
    { ruc: "80000001-1", razon_social: "Luminotecnia S.A.", razon_social_set: null },
    { ruc: "80000002-2", razon_social: "ALFA SRL", razon_social_set: null },
    { ruc: "80000003-3", razon_social: "Alfa S.A.", razon_social_set: null },
    { ruc: "80000004-4", razon_social: "DYNAMUS MARKETING PROMOCIONAL S.A (DYSA)", razon_social_set: "DYNAMUS MARKETING PROMOCIONAL SOCIEDAD ANONIMA" },
  ]);
  assert.deepEqual(idx.buscar("DELGADO NEHER S.R.L"), { ruc: "80073093-3", clave: "DELGADO NEHER", palabras: 2 });
  assert.equal(idx.buscar("LUMINOTECNIA")?.palabras, 1);
  assert.equal(idx.buscar("ALFA"), null); // dos empresas con la misma clave
  assert.equal(idx.buscar("DYNAMUS MARKETING PROMOCIONAL S.A")?.ruc, "80000004-4");
  assert.equal(idx.buscar("NINGUNO"), null);
});

test("instituciones: por sigla, mismo nombre o nombre corto del mismo tipo", () => {
  const idx = new IndiceInstituciones([
    { id_dncp: "1", nombre: "Ministerio de Urbanismo, Vivienda y Habitat (MUVH)" },
    { id_dncp: "2", nombre: "Petróleos Paraguayos (PETROPAR)" },
    { id_dncp: "3", nombre: "Gobierno Departamental de Ñeembucú (ÑEEMBUCÚ)" },
    { id_dncp: "4", nombre: "Ministerio de Salud Pública y Bienestar Social (MSPBS)" },
    { id_dncp: "5", nombre: "Corte Suprema de Justicia (CSJ)" },
    { id_dncp: "6", nombre: "Circunscripción Judicial del Dpto. Ñeembucu / Corte Suprema de Justicia" },
    { id_dncp: "7", nombre: "Municipalidad de San Antonio" },
    { id_dncp: "8", nombre: "Contraloría General de la República (C.G.R.)" },
    { id_dncp: "9", nombre: "Instituto Nacional de Educación Superior \"Dr. Raul Peña\" (INAES)" },
    { id_dncp: "10", nombre: "Ministerio de Educación y Ciencias (MEC)" },
    { id_dncp: "11", nombre: "Ministerio de Educación Superior" },
  ]);
  assert.equal(siglaDe("Contraloría General de la República (C.G.R.)"), "CGR");
  assert.deepEqual(idx.buscar("MUVH"), ["1"]);
  assert.deepEqual(idx.buscar("PETROLEOS PARAGUAYOS - PETROPAR"), ["2"]);
  assert.deepEqual(idx.buscar("GOBERNACION DE ÑEEMBUCU"), ["3"]);
  assert.deepEqual(idx.buscar("MINISTERIO DE SALUD"), ["4"]);
  assert.deepEqual(idx.buscar("CORTE SUPREMA DE JUSTICIA"), ["5", "6"]);
  assert.deepEqual(idx.buscar("MUNICIPALIDAD DE SAN ANTONIO"), ["7"]);
  assert.deepEqual(idx.buscar("C.G.R."), ["8"]);
  assert.deepEqual(idx.buscar("MINISTERIO DE EDUCACION"), []); // dos ministerios posibles
  assert.deepEqual(idx.buscar("NINGUNO"), []);
  assert.deepEqual(idx.buscar("UNA EMPRESA CUALQUIERA"), []);
});

// --- Detectores D2, D4 y D5 --------------------------------------------------------

function cargo(c: Partial<CargoD>): CargoD {
  return {
    seccion: "C", institucion: "MUNICIPALIDAD DE X", cargo: "AUXILIAR", desde: "2024-01-01", hasta: null, acto: null, observacion: null,
    pep: null, contrataciones: false, llamados: [], instituciones: ["M1"], declaracion: "DJCI-1", ...c,
  };
}
function vinculo(v: Partial<VinculoD>): VinculoD {
  return { seccion: "D", rol: "SOCIO", rol_tipo: "propiedad", parentesco: null, desde: null, hasta: null, nombre_declarado: "ALFA BETA SRL", palabras: 2, declaracion: "DJCI-1", url: null, ...v };
}
function empresa(e: Partial<EmpresaD>): EmpresaD {
  return { elementId: "e1", ruc: "80000001-1", razon_social: "ALFA BETA SRL", fuente: "DNCP", vinculos: [vinculo({})], adjudicaciones: [], comites: [], ...e };
}
function fila(cargos: CargoD[], empresas: EmpresaD[], pep = false): FilaDeclarante {
  return {
    elementId: "p1", documento: "1234567", nombre: "JUAN PEREZ", pep,
    declaraciones: [{ id: "DJCI-1", url: "https://x", motivo: "ACTUALIZACION", fecha_presentacion: "2026-01-01", cargos_json: JSON.stringify(cargos) }],
    empresas, fuentes: ["Contraloría"],
  };
}
const adj = (fecha: string, id_dncp = "M1", monto = 100_000_000, ocid = `o-${fecha}-${id_dncp}`) =>
  ({ ocid, titulo: "Obra", id_dncp, institucion: id_dncp === "M1" ? "Municipalidad de X" : "Otra", fecha, monto });

test("períodos: dentro y distancia en meses", () => {
  assert.equal(dentro("2025-05-01", "2025-01-01", null), true);
  assert.equal(dentro("2024-05-01", "2025-01-01", null), false);
  assert.equal(dentro("2025-05-01", null, null), null);
  assert.equal(distanciaMeses("2024-10-15", "2025-01-01", null), 3);
  assert.equal(distanciaMeses("2025-03-01", "2024-01-01", "2024-12-31"), 3);
});

test("D5: comité, misma institución y otra institución, con sus niveles", () => {
  const f = fila([cargo({ cargo: "TECNICO" })], [empresa({
    adjudicaciones: [adj("2025-03-01"), adj("2023-06-01"), adj("2025-04-01", "M2")],
    comites: [{ ocid: "c1", titulo: "Compra", institucion: "Municipalidad de X", cargo: "COMITE DE EVALUACION", desde: null, hasta: null, declaracion: "DJCI-1", oferto: true, gano: false, monto: null }],
  })]);
  const cs = coincidenciasDeclarante(f, REGLAS_D5);
  assert.deepEqual(cs.map((c) => [c.caso, c.nivel]), [
    ["comite", "alta"], ["misma_en_funciones", "alta"], ["misma_fuera", "media"], ["otra_en_funciones", "baja"],
  ]);
  const a = alertaD5(f)!;
  assert.equal(a.id, "D5:1234567");
  assert.equal(a.nivel, "alta");
  assert.equal(a.sujeto.tipo, "Persona");
  assert.deepEqual(a.involucra, ["80000001-1"]);
  assert.ok(a.motivos.some((m) => m.includes("razón social exacta")));
});

test("D5: el empleo de un familiar solo cuenta en su institución, y el nombre débil o fuera de fecha baja el nivel", () => {
  const familiar = vinculo({ seccion: "A", rol: "CAJERO", rol_tipo: "empleo", parentesco: "HERMANO/A" });
  const f = fila([cargo({})], [empresa({ vinculos: [familiar], adjudicaciones: [adj("2025-03-01"), adj("2025-04-01", "M2")] })]);
  assert.deepEqual(coincidenciasDeclarante(f, REGLAS_D5).map((c) => [c.caso, c.nivel]), [["misma_en_funciones", "baja"]]);

  const debil = fila([cargo({})], [empresa({ vinculos: [vinculo({ palabras: 1 })], adjudicaciones: [adj("2025-03-01")] })]);
  assert.equal(coincidenciasDeclarante(debil, REGLAS_D5)[0].nivel, "media");

  const fuera = fila([cargo({})], [empresa({ vinculos: [vinculo({ desde: "2020-01-01", hasta: "2022-12-31" })], adjudicaciones: [adj("2025-03-01")] })]);
  const c = coincidenciasDeclarante(fuera, REGLAS_D5)[0];
  assert.equal(c.nivel, "media");
  assert.equal(c.vinculo_fuera_de_fecha, true);
});

test("D5: un cargo de contrataciones en la institución sube el nivel", () => {
  const f = fila([cargo({ cargo: "ADMINISTRADOR DE CONTRATO", contrataciones: true })],
    [empresa({ vinculos: [vinculo({ rol: "DOCENTE", rol_tipo: "empleo" })], adjudicaciones: [adj("2025-03-01")] })]);
  assert.equal(coincidenciasDeclarante(f, REGLAS_D5)[0].nivel, "alta");
});

test("D5: el proveedor persona física solo cuenta en su comité (lo demás es D1)", () => {
  const titular = vinculo({ seccion: "titular", rol: "titular del RUC", nombre_declarado: null, palabras: null });
  const comite = { ocid: "c1", titulo: "Compra", institucion: "X", cargo: "COMITE", desde: null, hasta: null, declaracion: "DJCI-1", oferto: true, gano: true, monto: 5 };
  const sinComite = fila([cargo({})], [empresa({ vinculos: [titular], adjudicaciones: [adj("2025-03-01")] })]);
  assert.equal(alertaD5(sinComite), null);
  const conComite = fila([cargo({})], [empresa({ vinculos: [titular], adjudicaciones: [adj("2025-03-01")], comites: [comite] })]);
  assert.deepEqual(coincidenciasDeclarante(conComite, REGLAS_D5).map((c) => [c.caso, c.nivel]), [["comite", "alta"]]);
});

test("D5 por cédula: la Abogacía agrega empresas no declaradas y confirma las declaradas", () => {
  const abog = vinculo({ seccion: "abogacia", rol: "socio (30 %)", rol_tipo: "propiedad", nombre_declarado: null, palabras: null, declaracion: null });
  // Solo en la Abogacía: no lo declaró a la Contraloría.
  const solo = alertaD5(fila([cargo({})], [empresa({ vinculos: [abog], adjudicaciones: [adj("2025-03-01")] })]))!;
  assert.equal(solo.nivel, "alta");
  assert.ok(solo.motivos.some((m) => m.includes("Según la Abogacía del Tesoro es socio (30 %)") && m.includes("no declaró este vínculo")));
  assert.ok(!solo.motivos.some((m) => m.includes("razón social exacta")), "unido por cédula: no hace falta la advertencia");

  // Declarado con un nombre débil: la cédula lo confirma y el nivel no baja.
  const debil = vinculo({ palabras: 1 });
  const conf = fila([cargo({})], [empresa({ vinculos: [debil, abog], adjudicaciones: [adj("2025-03-01")] })]);
  assert.equal(coincidenciasDeclarante(conf, REGLAS_D5)[0].nivel, "alta");
  const a = alertaD5(conf)!;
  assert.ok(a.motivos.some((m) => m.includes("La Abogacía del Tesoro confirma el vínculo por cédula: socio (30 %)")));
  assert.ok(a.motivos.some((m) => m.includes("(sección D de la declaración)")), "lo declarado sigue siendo el vínculo principal");
  assert.ok(!a.motivos.some((m) => m.includes("una sola palabra distintiva")));

  // Un familiar declarado, pero la Abogacía dice que es él mismo: cuenta como propio.
  const familiar = vinculo({ seccion: "A", parentesco: "HERMANO/A" });
  const propio = fila([cargo({})], [empresa({ vinculos: [familiar, { ...abog, rol: "presidente", rol_tipo: "direccion" }], adjudicaciones: [adj("2025-03-01")] })]);
  assert.equal(coincidenciasDeclarante(propio, REGLAS_D5)[0].relacion, "propio_control");
  const ap = alertaD5(propio)!;
  assert.ok(ap.motivos.some((m) => m.startsWith("En la declaración su hermano/a figura")));
  assert.ok(!ap.motivos.some((m) => m.includes("no declaró este vínculo")), "declaró otro vínculo con la empresa");
});

test("D2: PEP proveedor o vinculado, y otra institución solo durante el cargo de PEP", () => {
  const concejal = cargo({ cargo: "CONCEJAL MUNICIPAL", pep: "electivo", desde: "2021-10-12" });
  const docente = cargo({ cargo: "DOCENTE", institucion: "UNA", instituciones: ["U1"], desde: "2010-01-01" });
  const titular = vinculo({ seccion: "titular", rol: "titular del RUC", nombre_declarado: null, palabras: null });
  const f = fila([concejal, docente], [empresa({ vinculos: [titular], adjudicaciones: [adj("2025-03-01"), adj("2025-05-01", "M2"), adj("2021-01-01", "M2")] })], true);
  assert.deepEqual(coincidenciasDeclarante(f, REGLAS_D2).map((c) => [c.caso, c.nivel]), [["misma_en_funciones", "alta"], ["otra_en_funciones", "media"]]);
  const a = alertaD2(f)!;
  assert.equal(a.id, "D2:1234567");
  assert.ok(a.motivos[0].includes("persona expuesta políticamente"));
  assert.ok(a.motivos.some((m) => m.includes("titular del RUC")));
  assert.ok(!a.motivos.some((m) => m.includes("razón social exacta")));
});

test("D4: cambio de patrón después de asumir, solo con datos de antes", () => {
  assert.equal(sumarMeses("2025-03-31", -1), "2025-02-28");
  assert.equal(sumarMeses("2025-01-15", 12), "2026-01-15");
  const cob = { desde: "2024-01-05", hasta: "2026-11-30" };
  const pres = cargo({ cargo: "PRESIDENTE", pep: "designado", desde: "2025-03-01", institucion: "INDERT" });
  const nueva = empresa({ adjudicaciones: [adj("2025-04-01"), adj("2025-06-01"), adj("2025-09-01"), adj("2024-05-01", "M2")] });
  const [c] = cambiosD4(fila([pres], [nueva], true), cob);
  assert.equal(c.nivel, "alta");
  assert.equal(c.antes.adjudicaciones, 0);
  assert.equal(c.despues.adjudicaciones, 3);

  // Ganaba lo mismo antes: no hay cambio.
  const pareja = empresa({ adjudicaciones: [adj("2024-05-01"), adj("2024-09-01"), adj("2025-04-01"), adj("2025-06-01")] });
  assert.equal(cambiosD4(fila([pres], [pareja], true), cob).length, 0);

  // Asumió antes del período con datos: no se evalúa.
  const viejo = cargo({ cargo: "INTENDENTE", pep: "electivo", desde: "2021-12-01" });
  assert.equal(cambiosD4(fila([viejo], [nueva], true), cob).length, 0);

  // El empleo no cuenta como vínculo de poder.
  const empleo = empresa({ vinculos: [vinculo({ rol: "CAJERO", rol_tipo: "empleo" })], adjudicaciones: nueva.adjudicaciones });
  assert.equal(cambiosD4(fila([pres], [empleo], true), cob).length, 0);

  // Si la institución casi no tiene adjudicaciones antes (año cargado a medias), no se compara.
  const id = pres.instituciones[0];
  const meses = (desde: number, hasta: number, n: number) => Object.fromEntries(Array.from({ length: hasta - desde }, (_, i) => {
    const m = desde + i;
    return [`${2024 + Math.floor(m / 12)}-${String((m % 12) + 1).padStart(2, "0")}`, n];
  }));
  const hueco = { ...cob, actividad: { [id]: { ...meses(2, 14, 1), ...meses(14, 26, 20) } } };
  assert.equal(cambiosD4(fila([pres], [nueva], true), hueco).length, 0);
  const pareja2 = { ...cob, actividad: { [id]: { ...meses(2, 14, 15), ...meses(14, 26, 20) } } };
  assert.equal(cambiosD4(fila([pres], [nueva], true), pareja2).length, 1);
});
