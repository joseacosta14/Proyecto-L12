import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { armarCronologia, registroOcds, type SancionOferente } from "../src/api/cronologia.js";

const doc = (titulo: string, fecha: string, tipo: string | null = null, url = `https://x/${titulo}`) =>
  ({ title: titulo, datePublished: `${fecha}T09:00:00-04:00`, url, documentTypeDetails: tipo });

const RELEASE = {
  planning: { estimatedDate: "2022-08-31T00:00:00-04:00" },
  tender: {
    datePublished: "2022-09-30T13:16:27-04:00",
    procurementMethodDetails: "Licitación Pública Nacional",
    value: { amount: 1000 },
    tenderPeriod: { endDate: "2022-11-16T09:00:00-04:00", durationInDays: 46 },
    enquiryPeriod: { endDate: "2022-10-19T08:00:00-04:00" },
    bidOpening: { date: "2022-11-16T09:15:00-04:00" },
    enquiries: [{ date: "2022-10-14T10:00:00-04:00", dateAnswered: "2022-10-15" }, { date: "2022-10-05T10:00:00-04:00" }],
    documents: [
      doc("llamado.pdf", "2022-09-30", "Llamado publicado"),
      doc("adenda_1.pdf", "2022-10-20", "Adenda"),
      doc("acta.pdf", "2022-11-16", "Acta de Apertura"),
      { title: "URL de la Convocatoria", url: "https://portal/x.html", format: "text/html" },
    ],
  },
  awards: [
    { date: "2022-12-28T12:00:00-04:00", status: "active", value: { amount: 600 }, suppliers: [{ id: "A" }], documents: [doc("res_adj.pdf", "2022-12-28", "Resolución de Adjudicación"), doc("informe.pdf", "2022-12-20", "Informe de Evaluación")] },
    { date: "2022-12-28T12:00:00-04:00", status: "active", value: { amount: 300 }, suppliers: [{ id: "B" }], documents: [doc("res_adj.pdf", "2022-12-28", "Resolución de Adjudicación")] },
  ],
  complaints: [{
    events: [
      { type: "Notificación final", description: "Cierre de Protesta - N° 1/23", period: { startDate: "2023-03-07T10:00:00-04:00" } },
      { type: "Escrito de Protesta", description: "Protestante: MATHER COMPANY SRL", period: { startDate: "2023-01-13T10:00:00-04:00" } },
    ],
    documents: [doc("res_DNCP_667_23.pdf", "2023-03-07", "Resolución DNCP")],
  }],
  contracts: [
    { dateSigned: "2023-01-27T12:00:00-04:00", value: { amount: 600 }, period: { endDate: "2024-12-31T00:00:00-04:00" },
      amendments: [{ date: "2024-12-30T00:00:00-04:00", description: "Ampliación de Plazo" }],
      implementation: { transactions: [{ date: "2023-07-06T00:00:00-04:00", value: { amount: 100 } }, { date: "2023-08-01T00:00:00-04:00", value: { amount: 50 } }] } },
    { dateSigned: "2023-01-27T12:00:00-04:00", value: { amount: 300 } },
  ],
};

test("cronología: ordena el proceso de la planificación a la ejecución", () => {
  const ev = armarCronologia(RELEASE, [], 12);
  const titulos = ev.map((e) => `${e.fecha} ${e.titulo}`);
  assert.deepEqual(titulos, [
    "2022-08-31 Fecha estimada en el Programa Anual de Contrataciones",
    "2022-09-30 Publicación del llamado",
    "2022-10-05 Consultas de los interesados: 2 preguntas",
    "2022-10-19 Cierre del período de consultas",
    "2022-10-20 Adenda",
    "2022-11-16 Apertura de ofertas",
    "2022-12-20 Informe de Evaluación",
    "2022-12-28 Adjudicación",
    "2023-01-13 Protesta de MATHER COMPANY SRL",
    "2023-01-27 Firma de 2 contratos",
    "2023-03-07 Resolución DNCP N° 667/23 (protesta de MATHER COMPANY SRL)",
    "2023-07-06 Pagos: 2 pagos por Gs 150",
    "2024-12-30 Enmienda: Ampliación de Plazo",
    "2024-12-31 Fin previsto del último contrato",
  ]);
  const adj = ev.find((e) => e.titulo === "Adjudicación")!;
  assert.equal(adj.detalle, "2 adjudicaciones a 2 proveedores por Gs 900");
  assert.equal(adj.documentos?.length, 1, "el documento repetido en cada adjudicación se muestra una vez");
  assert.equal(ev.find((e) => e.titulo === "Apertura de ofertas")!.detalle, "12 oferentes · a las 09:15");
  assert.deepEqual(ev.find((e) => e.titulo === "Apertura de ofertas")!.documentos?.map((d) => d.titulo), ["acta.pdf"], "el acta va con la apertura");
  assert.equal(ev.find((e) => e.titulo.startsWith("Protesta"))!.detalle, "Cerrada el 07/03/2023 (53 días).");
  assert.equal(ev.find((e) => e.titulo.startsWith("Consultas"))!.detalle, "Del 05/10/2022 al 14/10/2022; 1 sin respuesta registrada.");
  assert.ok(!ev.some((e) => e.documentos?.some((d) => d.url.endsWith(".html"))), "la página del portal no es un documento");
  assert.equal(ev.filter((e) => e.hito).length, 4);
});

test("cronología: una sanción entra si se cruza con el proceso y se marca si estaba vigente al adjudicar", () => {
  const s = (x: Partial<SancionOferente>): SancionOferente =>
    ({ ruc: "1-1", razon_social: "ALFA SA", tipo: "inhabilitacion", desde: null, hasta: null, motivo: null, gano: true, ...x });
  const ev = armarCronologia(RELEASE, [
    s({ desde: "2022-12-01", hasta: "2023-06-01" }), // vigente al adjudicar
    s({ razon_social: "BETA SA", desde: "2016-11-10", hasta: "2017-05-10" }), // años antes: no entra
    s({ razon_social: "GAMA SA", tipo: "amonestacion", desde: "2023-02-01", gano: false }), // puntual, dentro
  ]).filter((e) => e.etapa === "sancion");
  assert.deepEqual(ev.map((e) => [e.titulo, e.atencion]), [
    ["Inhabilitación de ALFA SA", true],
    ["Amonestación a GAMA SA", false],
  ]);
  assert.match(ev[0].detalle!, /vigente el día de la adjudicación/);
});

test("cronología: sin datos no inventa eventos", () => {
  assert.deepEqual(armarCronologia({}), []);
  assert.deepEqual(armarCronologia({ tender: { datePublished: "no es fecha" } }), []);
});

test("registro OCDS: usa el del disco y, si no está, lo descarga y lo guarda", async () => {
  const dir = await mkdtemp(join(tmpdir(), "ocds-"));
  try {
    const ocid = "ocds-03ad3f-1-1";
    const paquete = { records: [{ ocid, compiledRelease: { tender: { datePublished: "2020-01-01" } } }] };
    await mkdir(join(dir, "1"));
    await writeFile(join(dir, "1", "record.json"), JSON.stringify(paquete));
    const local = await registroOcds(ocid, "1", { dir, descargar: () => { throw new Error("no debería descargar"); } });
    assert.equal(local.descargado, false);

    let pedidas = 0;
    const otro = "ocds-03ad3f-2-1";
    const bajado = await registroOcds(otro, "2", { dir, descargar: async (url) => { pedidas++; assert.match(url, /ocds-03ad3f-2-1$/); return { records: [{ ocid: otro, compiledRelease: { x: 1 } }] }; } });
    assert.equal(bajado.descargado, true);
    assert.deepEqual(bajado.compiled, { x: 1 });
    assert.ok(JSON.parse(await readFile(join(dir, "ocds", `${otro}.json`), "utf8")).records);
    await registroOcds(otro, "2", { dir, descargar: async () => { pedidas++; return null; } });
    assert.equal(pedidas, 1, "la segunda vez lo lee del disco");

    await assert.rejects(registroOcds("ocds-03ad3f-3-1", null, { dir, descargar: async () => ({ records: [] }) }));
    await assert.rejects(registroOcds("ocds-03ad3f-4-1", "../../etc", { dir, descargar: async () => { throw new Error("caída"); } }), /caída/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
