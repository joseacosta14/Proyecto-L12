import { test } from "node:test";
import assert from "node:assert/strict";
import { enAntecedentes, esDocumentoDeEstimacion, esEstimacion, llamadosCitados, nombreComparable, nombresCortos, numerosRuc, oferentesCitados } from "../src/etl/fuentes/estimacion.js";
import { alertaB12, cumpleB12, paresDe, type FilaB12 } from "../src/detectores/b12-precio-de-los-oferentes.js";

test("Estimación: reconoce el dictamen de precios y descarta la evaluación", () => {
  assert.ok(esEstimacion("DICTAMEN UOC N° 13/20\n2. ASUNTO: Estimación de precios para el llamado LCO 06/2020"));
  // La nota de Conatel nombra la evaluación de las ofertas más abajo, no en el título.
  assert.ok(esEstimacion(`PRECIOS REFERENCIALES ADQUISICIÓN DE EQUIPOS\n${"x ".repeat(600)}Durante la evaluación de las ofertas, el Comité…`));
  assert.ok(!esEstimacion("COMITÉ DE EVALUACIÓN\nINFORME DE EVALUACIÓN\n… los precios unitarios referenciales …"));
  assert.ok(!esEstimacion("Nota de pedido de compra sin precios"));
});

test("Estimación: nombres comparables y formas cortas", () => {
  assert.equal(nombreComparable("TSV DEL PARAGUAY S.R.L."), "TSVDELPARAGUAY");
  assert.equal(nombreComparable("Blue Ocean Company S.A."), "BLUEOCEANCOMPANY");
  assert.equal(nombreComparable("ARA S.A."), null);
  assert.deepEqual(nombresCortos("Blue Ocean Company S.A."), [{ pegado: "BLUEOCEAN" }]);
  assert.deepEqual(nombresCortos("TSV DEL PARAGUAY S.R.L."), [{ palabra: "TSV" }]);
  assert.deepEqual(nombresCortos("JAB CONSTRUCTORA"), []);
});

test("Estimación: el paquete de antecedentes cuenta entero, salvo una evaluación", () => {
  const ruta = "data/raw/dncp/iruna/407034/docs/z_antecedentes_de_estimaci_n_de_precios_1647953218074/2. Contrato Nº 04_21.ocr.txt";
  assert.ok(esDocumentoDeEstimacion("CONTRATO PARA LA CONSTRUCCIÓN DE OBRA … la firma A.R. CONSTRUCCIONES", ruta, []));
  assert.ok(esDocumentoDeEstimacion("Presupuesto", "data/raw/dncp/x/x_469979/cotizacion.ocr.txt", ["antecedentes.zip", "cotizacion.pdf"]));
  assert.ok(!esDocumentoDeEstimacion("Presupuesto", "data/raw/dncp/iruna/407034/docs/cuadro.ocr.txt", []));
  assert.ok(!esDocumentoDeEstimacion("INFORME DE EVALUACIÓN de las ofertas", ruta, []));
  assert.ok(enAntecedentes("a/ant/b.txt", []));
});

test("Estimación: RUC con y sin puntos, e ID de llamados citados", () => {
  assert.deepEqual([...numerosRuc("RUC: 80.079.379-0 y 2402609-3; tel 021-338")], ["80079379", "2402609"]);
  assert.deepEqual(llamadosCitados("Contrato Anterior: ID 406952, ID N° 367.107 y TAPITI - ID 390.150"), ["406952", "367107", "390150"]);
});

test("Estimación: oferentes citados por nombre, RUC y contrato anterior", () => {
  const texto = "Empresas que enviaron sus presupuestos: TSV DEL PARAGUAY SRL, PROSECO S.A., BLUEOCEAN S.A. Contrato anterior ID 406.952. "
    + "En un llamado de servicio de seguridad y vigilancia. RUC 4.246.133-2";
  const oferentes = [
    { ruc: "80079379-0", nombres: ["TSV DEL PARAGUAY S.R.L."] },
    { ruc: "80085554-0", nombres: ["BLUE OCEAN COMPANY S.A."] },
    { ruc: "80000001-1", nombres: ["VIGILANCIA SOCIEDAD ANONIMA"] }, // palabra común: necesita la forma jurídica al lado
    { ruc: "4246133-2", nombres: ["ANTONIO RUIZ"] },
    { ruc: "80000002-2", nombres: ["INGENIERIA SISTEMA Y CONSULTORIA SA"] },
  ];
  const citas = oferentesCitados(texto, oferentes, new Map([["406952", ["80000002-2"]]]), "423642");
  assert.deepEqual(citas.map((c) => [c.ruc, c.via]), [
    ["80079379-0", "nombre"], ["80085554-0", "nombre"], ["4246133-2", "ruc"], ["80000002-2", "contrato"],
  ]);
  assert.ok(oferentesCitados("ESCORPION S.R.L. y VIGILANCIA S.A.", oferentes).some((c) => c.ruc === "80000001-1"));
  // El propio llamado no es un contrato anterior.
  assert.equal(oferentesCitados("ID 406952", oferentes, new Map([["406952", ["80000002-2"]]]), "406952").length, 0);
});

const fila = (id: string, oferentes: number, cot: [string, boolean][]): FilaB12 => ({
  elementId: id, ocid: `ocds-03ad3f-${id}-1`, id_llamado: id, titulo: "Mantenimiento", fecha_publicacion: "2022-05-30", monto_estimado: 1e8,
  institucion: "Presidencia", oferentes, archivos: ["a.ocr.txt"], fuente: null,
  cotizantes: cot.map(([ruc, gano]) => ({ ruc, razon_social: ruc === "T" ? "TSV DEL PARAGUAY S.R.L." : "BLUE OCEAN COMPANY S.A.", via: "nombre", como: null, gano })),
  ganadores: cot.filter(([, g]) => g).map(([ruc]) => ({ ruc, razon_social: null, monto: 1e8 })),
});

test("B12: media con dos oferentes que dieron el precio, alta si el par se repite", () => {
  const f = fila("406952", 3, [["B", false], ["T", true]]);
  assert.ok(cumpleB12(f));
  assert.deepEqual(paresDe(f), ["B|T"]);
  assert.equal(alertaB12(f, new Map([["B|T", [f.ocid]]]))!.nivel, "media");
  const a = alertaB12(f, new Map([["B|T", ["x", "y", f.ocid]]]))!;
  assert.equal(a.nivel, "alta");
  assert.match(a.motivos.join(" "), /dio precio y perdió/);
  assert.match(a.motivos.join(" "), /en 3 llamados/);
  // Una sola fuente, o menos de la mitad de los oferentes: no alerta.
  assert.equal(alertaB12(fila("1", 2, [["T", true]]), new Map()), null);
  assert.equal(alertaB12(fila("2", 5, [["B", false], ["T", true]]), new Map()), null);
  // Una lista de contratistas no es "unos pocos fijan el precio".
  const lista = fila("3", 8, [["B", false], ["T", true]]);
  lista.cotizantes = Array.from({ length: 6 }, (_, k) => ({ ...lista.cotizantes[0], ruc: `R${k}` }));
  assert.equal(alertaB12(lista, new Map()), null);
});
