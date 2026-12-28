import { test } from "node:test";
import assert from "node:assert/strict";
import { filtrosObjetivo, fuerzaObjetivo, objetivosDeFicha } from "../src/casos/vigilancia.js";

const semilla = (texto: string, nota = "imputado") => ({ texto, documento: null, palabras: [], nota });
const vacio = { propia: [], empresas: [], contactos: [], empresas_contacto: [] };

test("Vigilancia: proveedores de una ficha, con su vínculo y sin repetir RUC", () => {
  const ficha = [
    // Contacto en el OCDS a nombre de dos semillas: un solo objetivo con dos vínculos.
    { semilla: semilla("OLGA ELENA DE SOUZA"), confianza: "parcial", documento: null, abogacia: { empresas: [] },
      dncp: { ...vacio, empresas_contacto: [{ ruc: "80061977-3", nombre: "ITAPOPO MATERIALES S.A.", contacto: "OLGA ELENA REICHARDT DE SOUZA - ALEXANDRE REICHARDT DE SOUZA" }] },
      hermanas: { "80061977": [
        { ruc: "80061978", nombre: "LOGÍSTICA ITAPOPO S.A.", razones: ["mismo correo (x@hotmail.com)"], fuerte: true },
        { ruc: "80016165", nombre: "CERÁMICA ITAPOPO S.A.", razones: ["nombre con «ITAPOPO»"], fuerte: false },
      ] } },
    { semilla: semilla("ALEXANDRE REICHARDT DE SOUZA"), confianza: "sin_padron", documento: null, abogacia: { empresas: [] },
      dncp: { ...vacio, empresas_contacto: [{ ruc: "80061977-3", nombre: "ITAPOPO MATERIALES S.A.", contacto: "OLGA ELENA REICHARDT DE SOUZA - ALEXANDRE REICHARDT DE SOUZA" }] } },
    // Nombre único en el padrón: la persona y su empresa por cédula, sin confirmar.
    { semilla: semilla("GUSTAVO ANIBAL MEDINA CARNEIRO"), confianza: "nombre_unico", documento: "4177713", dncp: vacio,
      abogacia: { empresas: [{ rol: "directivo", ruc: "80078832", detalle: "DIRECTOR TITULAR", entidad: { nombre: "EMPRENDIMIENTOS DEL NORTE S.A." } }] } },
    // Documento dado: confirmado.
    { semilla: { texto: "80031037", documento: "80031037", palabras: [], nota: "acusada" }, confianza: "documento", documento: "80031037",
      dncp: { ...vacio, propia: [{ ruc: "80031037-3", nombre: "GRANOS S.A." }] }, abogacia: { empresas: [] } },
    // Homónimos: la cédula no se sigue.
    { semilla: semilla("JUAN PEREZ GOMEZ"), confianza: "homonimos", documento: null, dncp: vacio, abogacia: { empresas: [] } },
  ];
  const os = objetivosDeFicha(ficha, "pavo-real");
  const por = new Map(os.map((o) => [o.ruc, o]));
  assert.deepEqual([...por.keys()].sort(), ["4177713", "80031037", "80061977", "80061978", "80078832"]);
  assert.equal(fuerzaObjetivo(por.get("80031037")!), "documento");
  assert.equal(fuerzaObjetivo(por.get("4177713")!), "sin_confirmar");
  assert.equal(fuerzaObjetivo(por.get("80078832")!), "sin_confirmar");
  assert.equal(por.get("80061977")!.vinculos.length, 1);
  assert.match(por.get("80061977")!.vinculos[0].texto, /de las semillas «OLGA ELENA DE SOUZA» \(imputado\) y «ALEXANDRE REICHARDT DE SOUZA» \(imputado\)$/);
  assert.equal(fuerzaObjetivo(por.get("80061978")!), "hermana");
  assert.ok(!por.has("80016165")); // hermana solo por el nombre: no se vigila
  assert.equal(os[0].ruc, "80031037"); // primero lo confirmado, al final las hermanas
  assert.equal(os.at(-1)!.ruc, "80061978");
  assert.match(por.get("80078832")!.vinculos[0].texto, /directivo \(director titular\).*nombre único/);
  assert.deepEqual(filtrosObjetivo(por.get("80061977")!), ["tender.tenderers.id=PY-RUC-80061977-3", "awards.suppliers.id=PY-RUC-80061977-3"]);
});

test("Vigilancia: no se encadenan hermanas de hermanas", () => {
  const ficha = [{ semilla: semilla("X"), confianza: "parcial", documento: null, abogacia: { empresas: [] }, dncp: vacio,
    hermanas: { "80000001": [{ ruc: "80000002", nombre: "B", razones: [], fuerte: true }] } }];
  assert.deepEqual(objetivosDeFicha(ficha, "c"), []);
});
