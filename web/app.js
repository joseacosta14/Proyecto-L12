/* Visor de señales de riesgo. Todo el texto que viene de los datos se inserta con
   textContent (nunca innerHTML), porque los nombres y títulos los escriben terceros. */

const cytoscape = window.cytoscape;

const COLORES = {
  Licitacion: "#2459c9",
  Empresa: "#0f9d76",
  Institucion: "#7b3fb8",
  Persona: "#d0477f",
  Contacto: "#d97706",
  Direccion: "#8a6d3b",
  EntidadPublica: "#5b6b7f",
  Sancion: "#c62828",
  ListaInternacional: "#8e1b1b",
  DeclaracionJurada: "#00838f",
  Cliente: "#2e8b57",
  Cuenta: "#4a6fa5",
};
const NOMBRES = {
  Licitacion: "Licitación", Empresa: "Empresa", Institucion: "Institución",
  Persona: "Persona", Contacto: "Contacto", Direccion: "Dirección",
  EntidadPublica: "Entidad (SFP)", Sancion: "Sanción", ListaInternacional: "Lista internacional", DeclaracionJurada: "Declaración jurada",
  Cliente: "Cliente", Cuenta: "Cuenta",
};
const ARISTAS = {
  OFERTO_EN: "ofertó", GANO: "ganó", PRESUPUESTO: "presupuestó", CONVOCA: "convoca", COMPARTE_CONTACTO: "usa",
  UBICADA_EN: "ubicada en", ES_TITULAR_DE: "titular de", CORREO_REGISTRO: "registró el correo",
  TRABAJA_EN: "en nómina de", PERTENECE_A: "es", SANCIONADA: "sancionada", EN_LISTA: "figura en",
  PRESENTO: "presentó", DECLARA_VINCULO: "declara vínculo", DECLARA_CARGO: "declara cargo", DECLARA_COMITE: "en comité de",
  TITULAR_DE: "titular de", TRANSFIERE: "transfirió", DEPOSITA_EFECTIVO: "depositó efectivo",
  TIENE_CONTACTO: "usa", RESIDE_EN: "reside en", ES_EMPRESA: "es la empresa", ES_PERSONA: "es la persona",
};

/** Qué muestra el visor de cada dominio (los datos de cada uno vienen de /api/dominios). */
const VISOR = {
  dncp: {
    titulo: "Señales de riesgo en contrataciones públicas",
    pagina: "Motor de grafos · Señales de riesgo en contrataciones (DNCP)",
    tipos: ["Licitacion", "Empresa", "Institucion", "Persona", "Contacto", "Direccion", "EntidadPublica", "Sancion", "DeclaracionJurada"],
    aristas: "— ganó (verde) · — ofertó (gris) · - - comparte (naranja) · - - presupuestó (violeta) · borde rojo: empresa señalada",
    buscar: "Buscar empresa, institución, RUC u OCID",
    filtro: "Texto del título o RUC",
    familias: { A: "competencia", B: "proceso y precio", C: "proveedor", D: "conflicto de interés" },
    intro: [
      ["Cómo leer las alertas", "Una alerta es una señal de riesgo, no una acusación. Indica que un patrón aparece en los datos, junto con la evidencia y los motivos de su nivel, para que una persona decida si vale la pena investigarlo."],
      [null, "El puntaje de riesgo de una licitación suma las señales que la afectan, con un peso por detector y por nivel. Sirve para ordenar qué revisar primero; el reporte de cada licitación muestra de dónde sale cada punto."],
      [null, "Fuente: DNCP, datos abiertos OCDS vía OCP Data Registry (CC BY 4.0)."],
    ],
  },
  aml: {
    titulo: "Señales de lavado de dinero (AML)",
    pagina: "Motor de grafos · Señales de lavado de dinero (AML)",
    tipos: ["Cliente", "Cuenta", "Contacto", "Direccion", "Empresa", "Persona"],
    aristas: "→ transfirió (azul) · efectivo (rojo) · - - comparte (naranja) · borde rojo: cliente señalado",
    buscar: "Buscar cliente, empresa, persona o id",
    filtro: "Texto del título o id de cliente",
    intro: [
      ["Cómo leer las alertas", "Una alerta es una señal de riesgo, no una acusación ni un reporte de operación sospechosa: muestra un patrón en los movimientos, con su evidencia, para que el oficial de cumplimiento decida si lo analiza."],
      [null, "El puntaje de un cliente suma las señales que lo afectan, con un peso por detector y por nivel, igual que en la DNCP. Ordena qué clientes revisar primero."],
      [null, "Los movimientos entre dos cuentas se dibujan en una sola arista, con la cantidad y el monto total. Doble clic en una cuenta para ver sus contrapartes."],
      ["Datos sintéticos", "Si la fuente dice «datos sintéticos», los clientes y movimientos son ficticios, generados con tipologías plantadas para probar los detectores (npm run aml:generar). No describen a ninguna persona ni empresa real."],
    ],
  },
  societario: {
    titulo: "Rasgos de empresa de fachada en proveedores del Estado",
    pagina: "Motor de grafos · Empresas de fachada (datos públicos)",
    tipos: ["Empresa", "Persona", "Contacto", "Licitacion", "Institucion"],
    aristas: "— ganó (verde) · — ofertó (gris) · titular de · registró el correo · borde rojo: empresa señalada",
    buscar: "Buscar empresa, persona o RUC",
    filtro: "Texto del título o RUC",
    intro: [
      ["Cómo leer las alertas", "Son empresas y personas reales. Una alerta es una señal de riesgo, no una acusación: dice que lo declarado en el registro público no explica lo que la empresa gana, y puede haber una razón legítima."],
      [null, "Estos datos no muestran movimientos de dinero: no permiten afirmar que hubo lavado. Un rasgo solo queda en nivel bajo; el nivel sube cuando coinciden rasgos independientes."],
      [null, "Fuentes: registro de la Abogacía del Tesoro (casi todo presentado entre 2017 y 2020) y DNCP. Que una empresa no aparezca no prueba nada: la cobertura es parcial."],
    ],
  },
};
const dominios = {}; // id -> datos de /api/dominios
let dom = "dncp";
const POR_PAGINA = 50;

// --- Utilidades ------------------------------------------------------------------

const $ = (id) => document.getElementById(id);

function el(tag, attrs = {}, ...hijos) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === "class") n.className = v;
    else if (k.startsWith("on")) n.addEventListener(k.slice(2), v);
    else n.setAttribute(k, v === true ? "" : String(v));
  }
  for (const h of hijos.flat()) if (h !== null && h !== undefined && h !== false) n.append(h instanceof Node ? h : String(h));
  return n;
}

async function api(ruta) {
  const r = await fetch(ruta);
  const cuerpo = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(cuerpo.error ?? `Error ${r.status}`);
  return cuerpo;
}

const fmtNum = (n) => (typeof n === "number" ? n.toLocaleString("es-PY", { maximumFractionDigits: 0 }) : "—");
const fmtGs = (n) => (typeof n === "number" ? `₲ ${fmtNum(n)}` : "—");
const fmtFecha = (s) => (s ? String(s).slice(0, 10) : "—");
const plural = (n, uno, varios) => `${fmtNum(n)} ${n === 1 ? uno : varios}`;
const nivel = (n) => el("span", { class: `nivel ${n}` }, n);

/** Solo enlaces web: un dato con "javascript:" no debe volverse un enlace. */
function enlaceSeguro(url, texto) {
  return /^https?:\/\//i.test(url ?? "") ? el("a", { href: url, target: "_blank", rel: "noopener noreferrer" }, texto) : null;
}

/** Reemplaza el contenido del panel de detalle, ignorando los hijos nulos. */
function ponerDetalle(...hijos) {
  $("detalle").replaceChildren(...hijos.flat().filter((h) => h !== null && h !== undefined));
}

function mostrarError(e) {
  $("detalle").replaceChildren(el("p", { class: "aviso" }, `No se pudo cargar: ${e.message}`));
}

// --- Grafo -----------------------------------------------------------------------

const cy = cytoscape({
  container: $("grafo"),
  wheelSensitivity: 0.25,
  minZoom: 0.15,
  maxZoom: 3,
  style: [
    {
      selector: "node",
      style: {
        "background-color": (n) => COLORES[n.data("tipo")] ?? "#999",
        label: (n) => etiquetaCorta(n.data("etiqueta")),
        "font-size": 12,
        color: "#1d232b",
        "text-valign": "bottom",
        "text-margin-y": 4,
        "text-wrap": "wrap",
        "text-max-width": 150,
        "text-background-color": "#fff",
        "text-background-opacity": 0.9,
        "text-background-padding": 2,
        "text-background-shape": "round-rectangle",
        "min-zoomed-font-size": 0,
        width: 22,
        height: 22,
      },
    },
    // Disposición en estrella: cada etiqueta va en su propia fila, hacia afuera, sin pisarse.
    { selector: "node.izq", style: { "text-halign": "left", "text-valign": "center", "text-margin-x": -6, "text-margin-y": 0, "text-wrap": "ellipsis", "text-max-width": 290 } },
    { selector: "node.der", style: { "text-halign": "right", "text-valign": "center", "text-margin-x": 6, "text-margin-y": 0, "text-wrap": "ellipsis", "text-max-width": 290 } },
    { selector: "node.arriba", style: { "text-valign": "top", "text-margin-y": -4, "text-max-width": 260 } },
    { selector: "node[tipo = 'Licitacion']", style: { shape: "round-rectangle", width: 26, height: 18 } },
    { selector: "node[tipo = 'Institucion']", style: { shape: "hexagon", width: 28, height: 28 } },
    { selector: "node[tipo = 'Contacto'], node[tipo = 'Direccion']", style: { shape: "diamond", width: 18, height: 18 } },
    { selector: "node.sujeto", style: { "border-width": 4, "border-color": "#c62828", width: 32, height: 32 } },
    { selector: "node:selected", style: { "border-width": 3, "border-color": "#111" } },
    { selector: "node.sujeto", style: { "font-weight": 600, "text-max-width": 240 } },
    { selector: "node.senalada", style: { "border-width": 3, "border-color": "#c62828", color: "#a31515", "font-weight": 600 } },
    { selector: ".tenue", style: { opacity: 0.18 } },
    { selector: "node.foco", style: { "z-index": 20, "text-background-opacity": 1 } },
    {
      selector: "edge",
      style: {
        width: 1.2,
        "line-color": "#b8c0ca",
        "target-arrow-color": "#b8c0ca",
        "target-arrow-shape": "triangle",
        "arrow-scale": 0.7,
        "curve-style": "bezier",
        label: "",
        "font-size": 10,
        color: "#5d6875",
        "text-rotation": "autorotate",
        "text-background-color": "#fff",
        "text-background-opacity": 0.8,
      },
    },
    {
      // El rótulo de la arista solo aparece al pasar el mouse o con pocos nodos, para no tapar los nombres.
      selector: "edge.rotulo",
      style: {
        label: (e) => {
          const n = e.data("props")?.movimientos;
          return `${ARISTAS[e.data("tipo")] ?? e.data("tipo")}${n > 1 ? ` ×${n}` : ""}`;
        },
        "z-index": 15,
      },
    },
    { selector: "edge[tipo = 'GANO']", style: { "line-color": "#0f9d76", "target-arrow-color": "#0f9d76", width: 2.5 } },
    {
      selector: "edge[tipo = 'COMPARTE_CONTACTO'], edge[tipo = 'UBICADA_EN'], edge[tipo = 'ES_TITULAR_DE']",
      style: { "line-color": "#d97706", "target-arrow-color": "#d97706", "line-style": "dashed", width: 2 },
    },
    { selector: "edge[tipo = 'PRESUPUESTO']", style: { "line-color": "#7c4dbe", "target-arrow-color": "#7c4dbe", "line-style": "dashed", width: 2.5 } },
    { selector: "edge[tipo = 'TRABAJA_EN']", style: { "line-color": "#d0477f", "target-arrow-color": "#d0477f", width: 2.5 } },
    { selector: "edge[tipo = 'PERTENECE_A']", style: { "line-color": "#5b6b7f", "target-arrow-color": "#5b6b7f", "line-style": "dotted", width: 2 } },
    { selector: "edge[tipo = 'SANCIONADA']", style: { "line-color": "#c62828", "target-arrow-color": "#c62828", width: 2.5 } },
    { selector: "node[tipo = 'EntidadPublica']", style: { shape: "round-rectangle", width: 26, height: 26 } },
    { selector: "node[tipo = 'ListaInternacional']", style: { shape: "octagon", width: 26, height: 26 } },
    { selector: "node[tipo = 'Sancion']", style: { shape: "octagon", width: 24, height: 24 } },
    { selector: "node[tipo = 'DeclaracionJurada']", style: { shape: "tag", width: 22, height: 22 } },
    { selector: "node[tipo = 'Cuenta']", style: { shape: "round-rectangle", width: 24, height: 16 } },
    { selector: "edge[tipo = 'TRANSFIERE']", style: { "line-color": "#4a6fa5", "target-arrow-color": "#4a6fa5", width: (e) => Math.min(6, 1.5 + Math.log10(1 + (e.data("props")?.movimientos ?? 1))) * 1.2 } },
    { selector: "edge[tipo = 'DEPOSITA_EFECTIVO']", style: { "line-color": "#c62828", "target-arrow-color": "#c62828", width: 2.5 } },
    {
      selector: "edge[tipo = 'TIENE_CONTACTO'], edge[tipo = 'RESIDE_EN']",
      style: { "line-color": "#d97706", "target-arrow-color": "#d97706", "line-style": "dashed", width: 2 },
    },
    { selector: "edge[tipo = 'ES_EMPRESA'], edge[tipo = 'ES_PERSONA']", style: { "line-color": "#5b6b7f", "target-arrow-color": "#5b6b7f", "line-style": "dotted", width: 2 } },
  ],
});

function agregarSubgrafo({ nodos, aristas }, { reemplazar = false, sujeto = null } = {}) {
  if (reemplazar) cy.elements().remove();
  const nuevos = [];
  for (const n of nodos) {
    if (cy.getElementById(n.id).nonempty()) continue;
    nuevos.push({ group: "nodes", data: { id: n.id, tipo: n.tipo, etiqueta: n.etiqueta, props: n.props } });
  }
  for (const a of aristas) {
    if (cy.getElementById(a.id).nonempty()) continue;
    nuevos.push({ group: "edges", data: { id: a.id, source: a.origen, target: a.destino, tipo: a.tipo, props: a.props } });
  }
  cy.add(nuevos);
  if (sujeto) cy.getElementById(sujeto).addClass("sujeto");
  $("vacio").hidden = cy.nodes().length > 0;
  if (nuevos.length) reordenar();
}

/** Acorta formas societarias largas para que el nombre entre en la etiqueta (el nombre completo queda en el panel). */
function etiquetaCorta(t) {
  return String(t ?? "")
    .replace(/\s+/g, " ").trim()
    .replace(/\bSOCIEDAD AN[OÓ]NIMA\b/gi, "S.A.")
    .replace(/\bSOCIEDAD DE RESPONSABILIDAD LIMITADA\b/gi, "S.R.L.")
    .replace(/\bCOMERCIAL E INDUSTRIAL\b/gi, "C. e I.");
}

const ORDEN_TIPO = { Institucion: 0, Licitacion: 1, Empresa: 2, Persona: 3, EntidadPublica: 4, Sancion: 5, DeclaracionJurada: 6, Contacto: 7, Direccion: 8 };

/**
 * Si el grafo es una estrella (un nodo central unido a todos los demás, como el vecindario de una
 * licitación), devuelve ese nodo; si no, null.
 */
function centroEstrella() {
  const nodos = cy.nodes();
  if (nodos.length < 6) return null;
  const sujeto = cy.nodes(".sujeto");
  const centro = sujeto.nonempty() ? sujeto[0] : nodos.max((n) => n.degree(false)).ele;
  const vecinos = centro.neighborhood("node").length;
  return vecinos === nodos.length - 1 ? centro : null;
}

/**
 * Estrella legible: el centro al medio, la institución arriba y el resto en dos columnas
 * curvas (izquierda y derecha) con las etiquetas hacia afuera, una por fila.
 */
function disposicionEstrella(centro) {
  const FILA = 30, ANCHO = 170;
  cy.nodes().removeClass("izq der arriba");
  const hojas = centro.neighborhood("node").sort((a, b) => {
    const t = (ORDEN_TIPO[a.data("tipo")] ?? 9) - (ORDEN_TIPO[b.data("tipo")] ?? 9);
    if (t) return t;
    // Primero las que ganaron (arista GANO con el centro), después el resto; dentro, por nombre.
    const g = (n) => (n.edgesWith(centro).some((e) => e.data("tipo") === "GANO") ? 0 : 1);
    return g(a) - g(b) || String(a.data("etiqueta")).localeCompare(String(b.data("etiqueta")), "es");
  });
  const arriba = hojas.filter((n) => n.data("tipo") === "Institucion").slice(0, 1);
  const resto = hojas.filter((n) => !arriba.includes(n));
  const filas = Math.ceil(resto.length / 2);
  const radioY = ((filas - 1) / 2) * FILA + FILA;
  const pos = new Map([[centro.id(), { x: 0, y: 0 }]]);
  resto.forEach((n, i) => {
    const lado = i < filas ? -1 : 1;
    const k = i < filas ? i : i - filas;
    const y = (k - (filas - 1) / 2) * FILA;
    const x = lado * (60 + ANCHO * Math.sqrt(Math.max(0, 1 - (y / radioY) ** 2)));
    pos.set(n.id(), { x, y });
    n.addClass(lado < 0 ? "izq" : "der");
  });
  arriba.forEach((n) => { pos.set(n.id(), { x: 0, y: -radioY - FILA * 1.5 }); n.addClass("arriba"); });
  cy.layout({ name: "preset", positions: (n) => pos.get(n.id()), padding: 20, fit: true }).run();
}

function reordenar() {
  const centro = centroEstrella();
  if (centro) disposicionEstrella(centro);
  else {
    cy.nodes().removeClass("izq der arriba");
    cy.layout({
      name: "cose", animate: false, nodeRepulsion: () => 30000, idealEdgeLength: () => 110,
      nodeOverlap: 20, padding: 30, randomize: false, nodeDimensionsIncludeLabels: true,
      componentSpacing: 80,
    }).run();
  }
  // Con pocos nodos el ajuste automático amplía demasiado: se limita el zoom.
  if (cy.zoom() > 1.2) { cy.zoom(1.2); cy.center(); }
  cy.edges().toggleClass("rotulo", cy.edges().length <= 12);
}

// Al pasar el mouse por un nodo se resaltan él y sus vecinos, con los rótulos de sus aristas.
cy.on("mouseover", "node", (ev) => {
  const n = ev.target;
  cy.elements().addClass("tenue");
  n.closedNeighborhood().removeClass("tenue").addClass("foco");
  n.connectedEdges().addClass("rotulo");
});
cy.on("mouseout", "node", () => {
  cy.elements().removeClass("tenue foco");
  cy.edges().toggleClass("rotulo", cy.edges().length <= 12);
  if (focoHallazgo) resaltar(focoHallazgo);
});
cy.on("mouseover", "edge", (ev) => ev.target.addClass("rotulo"));
cy.on("mouseout", "edge", (ev) => { if (cy.edges().length > 12) ev.target.removeClass("rotulo"); });

let focoHallazgo = null; // elementIds que destaca la señal elegida en el panel

/** Destaca en el grafo los nodos de una señal y atenúa el resto; con null, vuelve a mostrar todo. */
function resaltar(ids) {
  focoHallazgo = ids;
  cy.elements().removeClass("tenue foco");
  if (!ids?.length) return;
  const nodos = cy.collection(ids.map((id) => cy.getElementById(id)).filter((n) => n.nonempty()));
  if (nodos.empty()) return;
  const sujeto = cy.nodes(".sujeto");
  const conjunto = nodos.union(sujeto);
  const visibles = conjunto.union(conjunto.connectedEdges().filter((e) => conjunto.contains(e.source()) && conjunto.contains(e.target())));
  cy.elements().not(visibles).addClass("tenue");
  visibles.nodes().addClass("foco");
}

function leyenda() {
  $("leyenda").replaceChildren(
    ...VISOR[dom].tipos.map((t) => {
      const s = el("span", {}, NOMBRES[t]);
      s.style.setProperty("--c", COLORES[t]);
      return s;
    }),
    el("span", {}, VISOR[dom].aristas),
  );
}

cy.on("tap", "node", (ev) => verNodo(ev.target.id()));
cy.on("dbltap", "node", (ev) => expandir(ev.target.id()));

async function expandir(id) {
  try {
    const v = await api(`/api/nodos/${encodeURIComponent(id)}/vecindario`);
    agregarSubgrafo(v);
    avisoVecinos(v);
    return v;
  } catch (e) { mostrarError(e); return null; }
}

function avisoVecinos(v) {
  if (v && v.grado > v.limite) aviso(`Este nodo tiene ${fmtNum(v.grado)} vecinos; se muestran los primeros ${v.limite}.`);
}

function aviso(texto) {
  const p = el("p", { class: "aviso" }, texto);
  $("detalle").prepend(p);
}

// --- Lista de alertas ------------------------------------------------------------

const estado = { desde: 0, total: 0, seleccionada: null };

async function cargarAlertas() {
  const qs = new URLSearchParams({ dominio: dom, limite: POR_PAGINA, desde: estado.desde });
  if ($("f-detector").value) qs.set("detector", $("f-detector").value);
  if ($("f-nivel").value) qs.set("nivel", $("f-nivel").value);
  if ($("f-q").value.trim()) qs.set("q", $("f-q").value.trim());
  try {
    const r = await api(`/api/alertas?${qs}`);
    estado.total = r.total;
    $("conteo").textContent = r.total
      ? `${fmtNum(r.total)} alertas · ${r.desde + 1}–${Math.min(r.desde + r.alertas.length, r.total)}`
      : "Ninguna alerta con estos filtros.";
    $("alertas").replaceChildren(...r.alertas.map((a) =>
      el("li", {
        role: "option", tabindex: 0, "aria-selected": String(a.id === estado.seleccionada), "data-id": a.id,
        "aria-label": `${a.nivel} · ${a.detector} · ${a.titulo}`,
        onclick: () => verAlerta(a.id),
        onkeydown: (e) => { if (e.key === "Enter") verAlerta(a.id); },
      }, el("div", { class: "recorte", title: a.titulo }, nivel(a.nivel), el("span", { class: "det" }, a.detector), a.titulo)),
    ));
    $("anterior").disabled = estado.desde === 0;
    $("siguiente").disabled = estado.desde + POR_PAGINA >= r.total;
  } catch (e) {
    $("conteo").textContent = `No se pudieron cargar las alertas: ${e.message}`;
  }
}

let espera;
for (const id of ["f-detector", "f-nivel"]) $(id).addEventListener("change", () => { estado.desde = 0; cargarAlertas(); });
$("f-q").addEventListener("input", () => {
  clearTimeout(espera);
  espera = setTimeout(() => { estado.desde = 0; cargarAlertas(); }, 300);
});
$("anterior").addEventListener("click", () => { estado.desde = Math.max(0, estado.desde - POR_PAGINA); cargarAlertas(); });
$("siguiente").addEventListener("click", () => { estado.desde += POR_PAGINA; cargarAlertas(); });
$("reordenar").addEventListener("click", reordenar);
$("limpiar").addEventListener("click", limpiarGrafo);

function limpiarGrafo() { cy.elements().remove(); resaltar(null); $("vacio").hidden = false; }

// --- Detalle de una alerta -------------------------------------------------------

async function verAlerta(id) {
  estado.seleccionada = id;
  for (const li of $("alertas").children) li.setAttribute("aria-selected", String(li.dataset.id === id));
  try {
    const [a, g] = await Promise.all([
      api(`/api/alertas/${encodeURIComponent(id)}`),
      api(`/api/alertas/${encodeURIComponent(id)}/subgrafo`),
    ]);
    agregarSubgrafo(g, { reemplazar: true, sujeto: g.sujeto });
    ponerDetalle(detalleAlerta(a));
  } catch (e) { mostrarError(e); }
}

function detalleAlerta(a) {
  return [
    el("h2", {}, nivel(a.nivel), a.titulo),
    el("p", { class: "aviso" }, "Señal de riesgo, no una acusación: verifique la evidencia en la fuente antes de sacar conclusiones."),
    el("h3", {}, "Motivos"),
    el("ul", {}, a.motivos.map((m) => el("li", {}, m))),
    ...(a.dominio === "aml" ? evidenciaAml(a) : evidenciaLegible(a)),
    ...(a.dominio === "aml"
      ? [
        el("h3", {}, `Clientes involucrados (${a.involucrados.length})`),
        el("ul", {}, a.involucrados.map((c) =>
          el("li", {}, el("span", { class: "enlace-alerta", onclick: () => verUnidad(c.clave) }, c.nombre ?? c.clave), ` · ${c.clave}`))),
      ]
      : [
        el("h3", {}, `Empresas involucradas (${a.empresas.length})`),
        el("ul", {}, a.empresas.map((e) =>
          el("li", {}, el("span", { class: "enlace-alerta", onclick: () => verNodo(e.elementId) }, e.razon_social ?? e.ruc), ` · RUC ${e.ruc}`))),
      ]),
    el("h3", {}, "Fuente"),
    el("ul", {}, a.fuentes.map((f) => el("li", {}, f))),
    el("p", {}, el("small", {}, `Detector ${a.detector} · generada ${fmtFecha(a.generada)} · id ${a.id}`)),
    el("details", {}, el("summary", {}, "Evidencia completa (JSON)"), el("pre", {}, JSON.stringify(a.evidencia, null, 2))),
  ];
}

/** Resumen legible de la evidencia según el detector; el JSON completo queda abajo. */
function evidenciaLegible(a) {
  const ev = a.evidencia;
  if (ev.licitacion) {
    const l = ev.licitacion;
    const filas = [
      ["Título", l.titulo ?? "—"], ["OCID", l.ocid], ["Institución", l.institucion ?? "—"],
      ["Modalidad", l.modalidad ?? "—"], ["Estado", l.estado ?? "—"], ["Monto estimado", fmtGs(l.monto_estimado)],
      ["Publicada", fmtFecha(l.fecha_publicacion)],
    ];
    if (l.fecha_fin_ofertas) filas.push(["Cierre de ofertas", fmtFecha(l.fecha_fin_ofertas)]);
    if (l.monto_adjudicado !== undefined) filas.push(["Monto adjudicado", fmtGs(l.monto_adjudicado)]);
    if (l.monto_contratado !== undefined) filas.push(["Monto contratado", fmtGs(l.monto_contratado)], ["Ampliaciones", fmtGs(l.monto_enmiendas)]);
    const oferentes = l.n_oferentes ?? l.numero_oferentes;
    if (oferentes !== undefined) filas.push(["Oferentes", fmtNum(oferentes)]);
    if (Array.isArray(ev.protestantes_distintos) && ev.protestantes_distintos.length) filas.push(["Protestantes", ev.protestantes_distintos.join("; ")]);
    const veces = (x) => `${x.toLocaleString("es-PY", { maximumFractionDigits: 1 })}×`;
    const items = a.detector === "B8" && Array.isArray(ev.items)
      ? [
        el("h3", {}, `Ítems sobre la mediana (${ev.items.length}) · ${fmtGs(ev.exceso_total)} de diferencia`),
        el("ul", {}, ev.items.map((it) => el("li", {},
          `${it.descripcion ?? it.codigo} · ${fmtNum(it.cantidad)} ${String(it.unidad).toLowerCase()} a ${fmtGs(it.precio_unitario)} · ` +
          `${veces(it.veces_mediana)} la mediana (${fmtGs(it.mediana)}, ${plural(it.n_referencia, "adjudicación", "adjudicaciones")}) · ${it.razon_social ?? it.proveedor ?? "—"}`))),
        ev.posibles_errores_carga?.length ? el("h3", {}, `Probables errores de carga (${ev.posibles_errores_carga.length}, no suman)`) : null,
        ev.posibles_errores_carga?.length
          ? el("ul", {}, ev.posibles_errores_carga.map((it) => el("li", {}, `${it.descripcion ?? it.codigo} · ${fmtGs(it.precio_unitario)} · ${veces(it.veces_mediana)} la mediana`)))
          : null,
      ]
      : [];
    return [
      el("h3", {}, "Licitación"),
      el("dl", {}, filas.flatMap(([t, v]) => [el("dt", {}, t), el("dd", {}, v)])),
      enlaceSeguro(l.url, "Ver el llamado en la DNCP"),
      ...items,
    ];
  }
  if (a.detector === "S4" && Array.isArray(ev.empresas)) {
    return [
      el("h3", {}, "Sociedades de la red con adjudicaciones"),
      el("ul", {}, ev.empresas.map((e) => el("li", {}, `${e.razon_social ?? e.ruc} · adjudicado ${fmtGs(e.adjudicado)}`))),
    ];
  }
  if (a.detector === "A5" && Array.isArray(ev.empresas)) {
    const inter = (e) => e.centralidad ? ` · intermediación en co-ofertas: percentil ${Math.round(e.centralidad.pct_intermediacion * 100)}` : "";
    return [
      el("h3", {}, "Empresas vinculadas"),
      el("ul", {}, ev.empresas.map((e) =>
        el("li", {}, `${e.razon_social ?? e.ruc} · ganó ${plural(e.licitaciones_ganadas, "licitación", "licitaciones")}${inter(e)}`))),
    ];
  }
  if (a.detector === "C4" && Array.isArray(ev.fuera_de_rubro)) {
    return [
      el("h3", {}, `Licitaciones fuera de su rubro (${ev.fuera_de_rubro.length})`),
      el("ul", {}, ev.fuera_de_rubro.map((x) => el("li", {},
        `${fmtFecha(x.fecha)} · ${x.rubro_nombre} · ${fmtGs(x.monto)} · ${x.titulo ?? x.ocid}${x.institucion ? ` · ${x.institucion}` : ""} · ` +
        `historial de ${plural(x.historial, "licitación", "licitaciones")} · afinidad ${Math.round(x.afinidad * 100)} % · nivel ${x.nivel}`))),
    ];
  }
  if (a.detector === "D1" && Array.isArray(ev.coincidencias)) {
    const TIPO = { misma_entidad_en_funciones: "en la nómina ese mes", misma_entidad_cerca: "cerca de la nómina", otra_entidad_en_funciones: "funcionario de otra entidad" };
    return [
      el("h3", {}, `Nómina de la SFP (${ev.vinculos.length})`),
      el("ul", {}, ev.vinculos.map((v) =>
        el("li", {}, `${v.entidad ?? v.codigo} · ${v.desde} a ${v.hasta} (${plural(v.meses.length, "mes", "meses")}) · ${v.estados.join("/").toLowerCase()} · ${v.cargos.slice(0, 2).join("; ")}`))),
      el("h3", {}, `Adjudicaciones que coinciden (${ev.total_coincidencias})`),
      el("ul", {}, ev.coincidencias.map((c) =>
        el("li", {}, `${fmtFecha(c.fecha)} · ${c.institucion ?? "—"} · ${c.titulo ?? c.ocid} · ${fmtGs(c.monto)} · ${TIPO[c.tipo] ?? c.tipo}`))),
    ];
  }
  if ((a.detector === "A3" || a.detector === "A6") && Array.isArray(ev.miembros)) {
    const lics = (l) => el("li", {}, `${fmtFecha(l.fecha)} · ${l.institucion ?? "—"} · ${l.titulo ?? l.ocid} · ${plural(l.oferentes, "oferente", "oferentes")} · ganó ${l.ganadores.map(nombreDe).join(", ") || "nadie"}`);
    const nombres = Object.fromEntries(ev.miembros.map((m) => [m.ruc, m.razon_social ?? m.ruc]));
    const nombreDe = (r) => nombres[r] ?? r;
    return [
      el("h3", {}, `Empresas del grupo (${ev.miembros.length})`),
      el("ul", {}, ev.miembros.map((m) => el("li", {}, `${m.razon_social ?? m.ruc} · ${plural(m.victorias_unicas, "victoria", "victorias")}` +
        (m.centralidad ? ` · intermediación en co-ofertas: percentil ${Math.round(m.centralidad.pct_intermediacion * 100)}` : "")))),
      ev.externos?.length ? el("h3", {}, "Quiénes compiten desde afuera") : null,
      ev.externos?.length ? el("ul", {}, ev.externos.slice(0, 5).map((x) => el("li", {}, `${x.razon_social ?? x.ruc} · ${plural(x.ofertas, "oferta", "ofertas")}`))) : null,
      el("h3", {}, `Licitaciones compartidas (últimas ${ev.licitaciones.length})`),
      el("ul", {}, ev.licitaciones.map(lics)),
    ];
  }
  if (a.detector === "A4" && ev.beneficiario) {
    return [
      el("h3", {}, "Quién gana cuando pierde"),
      el("ul", {}, [
        el("li", {}, `${ev.beneficiario.razon_social ?? ev.beneficiario.ruc} · ${ev.ganadas_por_beneficiario} de ${ev.ofertas}`),
        ...ev.otros_ganadores.map((g) => el("li", {}, `${g.razon_social ?? g.ruc} · ${g.veces}`)),
      ]),
      el("h3", {}, `Licitaciones que ganó ${ev.beneficiario.razon_social ?? ev.beneficiario.ruc} (${ev.licitaciones.length})`),
      el("ul", {}, ev.licitaciones.map((l) => el("li", {}, `${fmtFecha(l.fecha)} · ${l.institucion ?? "—"} · ${l.titulo ?? l.ocid} · ${fmtGs(l.monto_adjudicado)}`))),
    ];
  }
  if ((a.detector === "D2" || a.detector === "D5") && Array.isArray(ev.coincidencias)) {
    const CASO = {
      comite: "en su comité de evaluación", misma_en_funciones: "en su institución, durante el cargo",
      misma_fuera: "en su institución, fuera de fechas", otra_en_funciones: "en otra institución, durante el cargo",
    };
    const vinc = (v) => v.seccion === "titular" ? "titular del RUC (cédula)"
      : `${v.seccion === "A" ? `${(v.parentesco ?? "familiar").toLowerCase()}: ` : ""}${(v.rol ?? "vínculo").toLowerCase()} · declarado como "${v.nombre_declarado}"`;
    return [
      el("h3", {}, `Cargos declarados (${ev.cargos.length})`),
      el("ul", {}, ev.cargos.slice(0, 15).map((c) =>
        el("li", {}, `${c.cargo} · ${c.institucion} · ${c.desde ?? "?"} a ${c.hasta ?? "sin fin"}${c.pep ? " · PEP" : ""}${c.contrataciones ? " · contrataciones" : ""}`))),
      el("h3", {}, `Empresas vinculadas (${ev.empresas.length})`),
      el("ul", {}, ev.empresas.map((e) => el("li", {}, `${e.razon_social ?? e.ruc} · ${e.vinculos.map(vinc).join("; ")}`))),
      el("h3", {}, `Coincidencias (${ev.total_coincidencias})`),
      el("ul", {}, ev.coincidencias.map((c) =>
        el("li", {}, `${c.nivel} · ${c.fecha ? fmtFecha(c.fecha) : "—"} · ${c.razon_social ?? c.ruc} · ${c.titulo ?? c.ocid} · ${CASO[c.caso] ?? c.caso}${c.monto ? ` · ${fmtGs(c.monto)}` : ""}`))),
      el("h3", {}, "Declaraciones"),
      el("ul", {}, ev.declaraciones.map((d) => el("li", {}, [`${d.fecha_presentacion ?? "—"} · ${d.motivo ?? ""} `, enlaceSeguro(d.url, "PDF")]))),
    ];
  }
  if (a.detector === "D4" && ev.antes && ev.despues) {
    return [
      el("h3", {}, "Antes y después de asumir"),
      el("dl", {}, [
        el("dt", {}, "Cargo"), el("dd", {}, `${ev.cargo.cargo} · ${ev.cargo.institucion} · desde ${ev.cargo.desde}`),
        el("dt", {}, `Antes (${ev.antes.desde} a ${ev.antes.hasta})`), el("dd", {}, `${plural(ev.antes.adjudicaciones, "adjudicación", "adjudicaciones")} · ${fmtGs(ev.antes.monto)}`),
        el("dt", {}, `Después (${ev.despues.desde} a ${ev.despues.hasta})`), el("dd", {}, `${plural(ev.despues.adjudicaciones, "adjudicación", "adjudicaciones")} · ${fmtGs(ev.despues.monto)}`),
      ]),
      el("h3", {}, `Adjudicaciones en la institución (${ev.licitaciones.length})`),
      el("ul", {}, ev.licitaciones.map((l) => el("li", {}, `${fmtFecha(l.fecha)} · ${l.titulo ?? l.ocid} · ${fmtGs(l.monto)}`))),
    ];
  }
  if (a.detector === "C3" && Array.isArray(ev.coincidencias)) {
    return [
      el("h3", {}, `Sanciones (${ev.sanciones.length})`),
      el("ul", {}, ev.sanciones.map((s) =>
        el("li", {}, `${s.tipo_original ?? s.tipo} · ${s.desde} a ${s.hasta ?? "sin fin"}${s.resolucion ? ` · resolución ${s.resolucion}` : ""}`))),
      el("h3", {}, `Durante la sanción (${ev.total_coincidencias})`),
      el("ul", {}, ev.coincidencias.map((c) =>
        el("li", {}, `${fmtFecha(c.fecha)} · ${c.gano ? "adjudicada" : "ofertó"} · ${c.institucion ?? "—"} · ${c.titulo ?? c.ocid}${c.gano ? ` · ${fmtGs(c.monto)}` : ""}`))),
    ];
  }
  if (Array.isArray(ev.licitaciones) && ev.licitaciones.length) {
    const TITULOS = {
      A2: "Licitaciones sin competencia", B2: "Licitaciones por excepción de mayor monto", B3: "Llamados del grupo",
      B6: "Adjudicaciones de fin de año de mayor monto", C1: "Adjudicaciones en sus primeros meses", C2: "Sus licitaciones de mayor monto",
    };
    return [
      el("h3", {}, `${TITULOS[a.detector] ?? "Licitaciones"} (${ev.licitaciones.length})`),
      el("ul", {}, ev.licitaciones.map((l) => {
        const fecha = l.fecha_adjudicacion ?? l.fecha_publicacion;
        const monto = l.monto_adjudicado ?? l.monto ?? l.monto_estimado;
        return el("li", {}, `${fmtFecha(fecha)} · ${l.titulo ?? l.ocid} · ${fmtGs(monto)}`);
      })),
    ];
  }
  return [];
}

/** Evidencia legible de las alertas del dominio AML (L1 a L7). */
function evidenciaAml(a) {
  const ev = a.evidencia;
  const pct = (x) => `${Math.round(x * 100)} %`;
  const hora = (s) => (s ? String(s).slice(0, 16).replace("T", " ") : "—");
  const dl = (filas) => el("dl", {}, filas.filter(([, v]) => v !== undefined && v !== null).flatMap(([t, v]) => [el("dt", {}, t), el("dd", {}, v)]));
  switch (a.detector) {
    case "L1":
      return [
        el("h3", {}, `Depósitos de la ventana (${ev.ventana.length})`),
        dl([["Cuenta", ev.cuenta], ["Total", fmtGs(ev.total_ventana)], ["Umbral de reporte", fmtGs(ev.umbral)], ["Depósitos bajo el umbral en el período", fmtNum(ev.depositos_bajo_umbral)]]),
        el("ul", {}, ev.ventana.map((d) => el("li", {}, `${hora(d.fecha)} · ${d.depositante} · ${fmtGs(d.monto)} · ${d.sucursal ?? "—"}`))),
      ];
    case "L2":
      return [
        el("h3", {}, `Ciclos (${ev.ciclos_total})`),
        el("ul", {}, ev.ciclos.map((c) => el("li", {},
          c.cuentas.join(" → "), el("br"),
          el("small", {}, c.montos.map((m, i) => `${fmtFecha(c.fechas[i])} ${fmtGs(m)}`).join(" · "))))),
      ];
    case "L3":
      return [
        el("h3", {}, "Cuenta de paso"),
        dl([["Cuenta", ev.cuenta], ["Apertura", fmtFecha(ev.apertura)], ["Entró", fmtGs(ev.total_entradas)], ["Reenviado en 2 días", pct(ev.paso)],
          ["Orígenes", fmtNum(ev.origenes)], ["Destinos", fmtNum(ev.destinos)]]),
        el("h3", {}, `Entradas (${ev.entradas.length})`),
        el("ul", {}, ev.entradas.map((m) => el("li", {}, `${hora(m.fecha)} · de ${m.contraparte} · ${fmtGs(m.monto)}`))),
        el("h3", {}, `Salidas (${ev.salidas.length})`),
        el("ul", {}, ev.salidas.map((m) => el("li", {}, `${hora(m.fecha)} · a ${m.contraparte} · ${fmtGs(m.monto)}`))),
      ];
    case "L4":
      return [
        el("h3", {}, "Perfil declarado y movimientos"),
        dl([["Actividad", ev.actividad ?? "—"], ["Ingreso mensual declarado", fmtGs(ev.ingreso_mensual)], ["Peor mes", `${Math.round(ev.veces)} veces el ingreso`]]),
        el("ul", {}, ev.meses_fuera_de_perfil.map((m) => el("li", {}, `${m.mes} · ${fmtGs(m.total)} en ${plural(m.n, "movimiento", "movimientos")}`))),
      ];
    case "L5":
      return [
        el("h3", {}, "Dato compartido"),
        dl([["Tipo", ev.tipo], ["Valor", ev.valor], ["Transferencias entre ellos", fmtNum(ev.transferencias_internas)], ["Cuentas donde depositan en común", fmtNum(ev.cuentas_comunes)]]),
      ];
    case "L6":
      return [
        el("h3", {}, "Persona expuesta políticamente"),
        dl([["Declarada por el sujeto obligado", ev.pep_declarado ? "sí" : "no"], ["Según la Contraloría", ev.pep_djci ? "sí" : "no"],
          ["Cargos", ev.cargos_pep?.length ? ev.cargos_pep.join("; ") : null], ["Recibido de terceros", fmtGs(ev.total_terceros)],
          ["Proveedores del Estado que pagan", ev.proveedores_estado?.length ? ev.proveedores_estado.join(", ") : null]]),
        el("h3", {}, `Pagos (${ev.pagos.length})`),
        el("ul", {}, ev.pagos.map((x) => el("li", {}, `${fmtFecha(x.fecha)} · ${x.nombre ?? x.cliente} · ${fmtGs(x.monto)}${x.proveedor_estado ? ` · proveedor del Estado (RUC ${x.proveedor_estado})` : ""}`))),
      ];
    case "L7":
      return [
        el("h3", {}, `Red de ${ev.cuentas.length} cuentas`),
        dl([["Movido entre ellas", fmtGs(ev.interno)], ["Parte de lo que mueven", pct(ev.cerramiento)], ["Transferencias internas", fmtNum(ev.transferencias_internas)],
          ["Cuentas de menos de un año", fmtNum(ev.cuentas_nuevas)]]),
        el("ul", {}, ev.titulares.map((t) => el("li", {}, `${t.nombre ?? t.id} · ${t.id}`))),
        ev.datos_compartidos.length ? el("h3", {}, "Datos que comparten los titulares") : null,
        ev.datos_compartidos.length ? el("ul", {}, ev.datos_compartidos.map((d) => el("li", {}, `${d.tipo} · ${d.valor} · ${plural(d.clientes, "cliente", "clientes")}`))) : null,
      ];
    default:
      return [];
  }
}

// --- Ranking de riesgo -----------------------------------------------------------

const familia = (f) => (VISOR[dom].familias ?? dominios[dom]?.familias ?? {})[f] ?? f;
const ESTADOS = { ya_contada: "ya contada", mismo_grupo: "mismo grupo", contexto: "contexto", sin_peso: "sin peso" };
const ranking = { desde: 0, seleccionada: null };

function pestana(cual) {
  for (const [tab, vista] of [["tab-riesgo", "vista-riesgo"], ["tab-alertas", "vista-alertas"]]) {
    const activa = tab === `tab-${cual}`;
    $(tab).setAttribute("aria-selected", String(activa));
    $(vista).hidden = !activa;
  }
}
$("tab-riesgo").addEventListener("click", () => pestana("riesgo"));
$("tab-alertas").addEventListener("click", () => pestana("alertas"));

async function cargarRanking() {
  if (dom !== "dncp") return cargarRankingUnidades();
  const qs = new URLSearchParams({ limite: POR_PAGINA, desde: ranking.desde });
  if ($("r-detector").value) qs.set("detector", $("r-detector").value);
  if ($("r-familias").value) qs.set("familias", $("r-familias").value);
  const anio = $("r-anio").value.trim();
  if (/^\d{4}$/.test(anio)) qs.set("anio", anio);
  if ($("r-agrupar").checked) qs.set("agrupar", "1");
  try {
    const r = await api(`/api/riesgo?${qs}`);
    $("r-conteo").textContent = r.total
      ? `${fmtNum(r.total)} ${r.agrupado ? "casos" : "licitaciones con puntaje"} · ${r.desde + 1}–${Math.min(r.desde + r.licitaciones.length, r.total)}`
      : "Ninguna licitación con estos filtros.";
    $("ranking").replaceChildren(...r.licitaciones.map((l, i) =>
      el("li", {
        role: "option", tabindex: 0, "aria-selected": String(l.ocid === ranking.seleccionada), "data-id": l.ocid,
        "aria-label": `${l.puntaje} puntos · ${l.titulo ?? l.ocid}`,
        onclick: () => verRiesgo(l.ocid),
        onkeydown: (e) => { if (e.key === "Enter") verRiesgo(l.ocid); },
      },
      el("div", { class: "recorte", title: l.titulo ?? l.ocid }, el("span", { class: "puntos" }, l.puntaje), `${r.desde + i + 1}. ${l.titulo ?? l.ocid}`),
      el("span", { class: "chips" }, `${l.detectores.join(" + ")} · ${l.institucion ?? "—"} · ${fmtFecha(l.fecha_publicacion)}`),
      l.n_caso > 1
        ? el("span", { class: "chips" }, r.agrupado
          ? `Mismo caso en ${fmtNum(l.n_caso - 1)} licitación(es) más`
          : `Caso repetido en ${fmtNum(l.n_caso)} licitaciones`)
        : null),
    ));
    $("r-anterior").disabled = ranking.desde === 0;
    $("r-siguiente").disabled = ranking.desde + POR_PAGINA >= r.total;
  } catch (e) {
    $("r-conteo").textContent = `No se pudo cargar el ranking: ${e.message}`;
  }
}

/** Ranking genérico de los dominios que no son la DNCP (clientes de AML, empresas del societario). */
async function cargarRankingUnidades() {
  const d = dominios[dom];
  const qs = new URLSearchParams({ limite: POR_PAGINA, desde: ranking.desde });
  if ($("r-detector").value) qs.set("detector", $("r-detector").value);
  if ($("r-familias").value) qs.set("familias", $("r-familias").value);
  try {
    const r = await api(`/api/dominios/${dom}/riesgo?${qs}`);
    $("r-conteo").textContent = r.total
      ? `${fmtNum(r.total)} ${d.unidad.plural} con puntaje · ${r.desde + 1}–${Math.min(r.desde + r.unidades.length, r.total)}`
      : `Ningún ${d.unidad.nombre} con estos filtros.`;
    $("ranking").replaceChildren(...r.unidades.map((u, i) => {
      const [principal, ...resto] = d.unidad.mostrar.map((k) => u.datos[k]);
      const titulo = principal ?? u.clave;
      return el("li", {
        role: "option", tabindex: 0, "aria-selected": String(u.clave === ranking.seleccionada), "data-id": u.clave,
        "aria-label": `${u.puntaje} puntos · ${titulo}`,
        onclick: () => verUnidad(u.clave),
        onkeydown: (e) => { if (e.key === "Enter") verUnidad(u.clave); },
      },
      el("div", { class: "recorte", title: titulo }, el("span", { class: "puntos" }, u.puntaje), `${r.desde + i + 1}. ${titulo}`),
      el("span", { class: "chips" }, [u.detectores.join(" + "), u.clave, ...resto.filter(Boolean)].join(" · ")));
    }));
    $("r-anterior").disabled = ranking.desde === 0;
    $("r-siguiente").disabled = ranking.desde + POR_PAGINA >= r.total;
  } catch (e) {
    $("r-conteo").textContent = `No se pudo cargar el ranking: ${e.message}`;
  }
}

async function verUnidad(clave) {
  ranking.seleccionada = clave;
  for (const li of $("ranking").children) li.setAttribute("aria-selected", String(li.dataset.id === clave));
  try {
    const u = await api(`/api/dominios/${dom}/unidades/${encodeURIComponent(clave)}`);
    cy.elements().remove();
    resaltar(null);
    const v = await expandir(u.elementId);
    // Cada señal que suma trae sus motivos y el subgrafo del patrón (cuentas, contrapartes, datos compartidos):
    // se suman al grafo para que el problema se vea sin abrir cada alerta.
    const alertas = {};
    await Promise.all(u.desglose.map(async (x) => {
      try {
        const [a, g] = await Promise.all([
          api(`/api/alertas/${encodeURIComponent(x.alerta)}`),
          x.estado === "suma" ? api(`/api/alertas/${encodeURIComponent(x.alerta)}/subgrafo`) : null,
        ]);
        alertas[x.alerta] = { alerta: a, subgrafo: g };
      } catch { alertas[x.alerta] = {}; }
    }));
    cy.batch(() => { for (const { subgrafo } of Object.values(alertas)) if (subgrafo) agregarSubgrafo(subgrafo); });
    cy.getElementById(u.elementId).addClass("sujeto");
    for (const { alerta } of Object.values(alertas)) {
      const otros = (alerta?.involucrados ?? []).filter((c) => c.elementId !== u.elementId);
      if (otros.length <= 6) for (const c of otros) cy.getElementById(c.elementId).addClass("senalada");
    }
    reordenar();
    ponerDetalle(detalleUnidad({ ...u, desglose: u.desglose.map((x) => ({ ...x, motivos: alertas[x.alerta]?.alerta?.motivos ?? [] })) }, alertas));
    avisoVecinos(v);
  } catch (e) { mostrarError(e); }
}

function detalleUnidad(u, alertas = {}) {
  const d = dominios[dom];
  const p = u.props;
  const sintetico = /sint[ée]tico/i.test(String(p.fuente ?? ""));
  return [
    el("h2", {}, el("span", { class: "puntos" }, u.puntaje), p.nombre ?? p.razon_social ?? u.clave),
    el("p", { class: "aviso" }, dom === "aml"
      ? "Señal de riesgo, no una acusación: el puntaje ordena qué revisar primero y no reemplaza el análisis del oficial de cumplimiento."
      : "Señal de riesgo, no una acusación: el puntaje ordena qué revisar primero. Verifique cada dato en la fuente."),
    sintetico ? el("p", { class: "aviso" }, "Datos sintéticos: este cliente y sus movimientos son ficticios.") : null,
    el("p", {}, u.puntaje > 0
      ? `Puesto ${fmtNum(u.posicion)} de ${fmtNum(u.total_con_puntaje)}. Señales de ${plural(u.familias.length, "familia", "familias")}: ${u.familias.map((f) => `${f} (${familia(f).toLowerCase()})`).join(", ")}.`
      : `Ninguna señal suma puntos para este ${d.unidad.nombre}.`),
    resumenHallazgos(u),
    el("h3", {}, "Qué se encontró, señal por señal"),
    u.desglose.length
      ? el("div", { class: "hallazgos" }, u.desglose.map((x) => {
        const { alerta, subgrafo } = alertas[x.alerta] ?? {};
        return tarjetaHallazgo(x, {}, {
          ids: (subgrafo?.nodos ?? []).map((n) => n.id),
          quienes: (alerta?.involucrados ?? []).map((c) => ({ nombre: c.nombre ?? c.clave, abrir: () => verUnidad(c.clave) })),
          plural: d.unidad.plural,
        });
      }))
      : el("p", {}, "Sin alertas."),
    u.desglose.some((x) => alertas[x.alerta]?.subgrafo)
      ? el("p", {}, el("small", {}, "Clic en una señal para resaltar en el grafo los nodos del patrón; otro clic vuelve a mostrar todo."))
      : null,
    el("h3", {}, NOMBRES[d.unidad.etiqueta] ?? d.unidad.etiqueta),
    camposNodo(d.unidad.etiqueta, p),
    el("p", {}, el("small", {}, `Calculado ${fmtFecha(u.calculado)}. Fuente: ${p.fuente ?? "—"}. Pesos y método: docs/${dom === "aml" ? "AML" : "SOCIETARIO"}.md.`)),
  ];
}

for (const id of ["r-detector", "r-familias", "r-agrupar"]) $(id).addEventListener("change", () => { ranking.desde = 0; cargarRanking(); });
let esperaAnio;
$("r-anio").addEventListener("input", () => {
  clearTimeout(esperaAnio);
  esperaAnio = setTimeout(() => { ranking.desde = 0; cargarRanking(); }, 400);
});
$("r-anterior").addEventListener("click", () => { ranking.desde = Math.max(0, ranking.desde - POR_PAGINA); cargarRanking(); });
$("r-siguiente").addEventListener("click", () => { ranking.desde += POR_PAGINA; cargarRanking(); });

async function verRiesgo(ocid) {
  ranking.seleccionada = ocid;
  for (const li of $("ranking").children) li.setAttribute("aria-selected", String(li.dataset.id === ocid));
  try {
    const r = await api(`/api/licitaciones/${encodeURIComponent(ocid)}/riesgo`);
    cy.elements().remove();
    resaltar(null);
    const v = await expandir(r.licitacion.elementId);
    cy.getElementById(r.licitacion.elementId).addClass("sujeto");
    reordenar();
    // Empresas que nombra cada señal que suma: se marcan en el grafo y en el panel.
    const empresas = {};
    await Promise.all(r.desglose.filter((x) => x.estado === "suma").map(async (x) => {
      try { empresas[x.alerta] = (await api(`/api/alertas/${encodeURIComponent(x.alerta)}`)).empresas ?? []; } catch { empresas[x.alerta] = []; }
    }));
    // Solo las señales que apuntan a pocas empresas (B7, por ejemplo, nombra a todas las adjudicadas).
    for (const lista of Object.values(empresas)) if (lista.length <= 6) for (const e of lista) cy.getElementById(e.elementId).addClass("senalada");
    ponerDetalle(detalleRiesgo(r, empresas));
    avisoVecinos(v);
    cargarCronologia(ocid);
  } catch (e) { mostrarError(e); }
}

// --- Línea de tiempo del caso ------------------------------------------------------

const ETAPAS = {
  planificacion: "Planificación", convocatoria: "Convocatoria", ofertas: "Ofertas", evaluacion: "Evaluación",
  adjudicacion: "Adjudicación", protesta: "Protestas y DNCP", contrato: "Contrato", ejecucion: "Ejecución", sancion: "Sanciones",
};
const fechaPy = (f) => `${f.slice(8, 10)}/${f.slice(5, 7)}/${f.slice(0, 4)}`;
const diasEntre = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 86_400_000);

async function cargarCronologia(ocid) {
  const caja = $("cronologia");
  if (!caja) return;
  try {
    const c = await api(`/api/licitaciones/${encodeURIComponent(ocid)}/cronologia`);
    // Si mientras tanto se abrió otro caso, no se pisa su panel.
    if (ranking.seleccionada !== ocid || !caja.isConnected) return;
    caja.replaceChildren(...lineaDeTiempo(c));
  } catch (e) {
    if (caja.isConnected) caja.replaceChildren(el("p", { class: "aviso" }, `No se pudo armar la línea de tiempo: ${e.message}`));
  }
}

/**
 * Por omisión se muestra el proceso hasta la primera firma de contrato (cómo se llegó a la adjudicación),
 * más lo que pide atención. Un botón muestra también la ejecución: protestas posteriores, enmiendas, pagos.
 */
function lineaDeTiempo(c) {
  const ev = c.eventos;
  if (!ev.length) return [el("p", {}, "La DNCP no publica fechas del proceso para esta licitación.")];
  const firma = ev.find((e) => e.etapa === "contrato" && e.hito)?.fecha ?? null;
  const antes = (e) => !firma || e.fecha <= firma || e.atencion;
  const despues = ev.filter((e) => !antes(e)).length;
  const lista = el("ol", { class: "linea" });
  const pintar = (todo) => {
    let previa = null;
    lista.replaceChildren(...ev.filter((e) => todo || antes(e)).map((e) => {
      const salto = previa && e.fecha !== previa ? diasEntre(previa, e.fecha) : 0;
      previa = e.fecha;
      return eventoLinea(e, salto);
    }));
  };
  pintar(false);
  const etapas = [...new Set(ev.map((e) => e.etapa))];
  const boton = despues
    ? el("button", { class: "boton", type: "button", onclick: (b) => {
      const todo = b.currentTarget.dataset.todo !== "1";
      b.currentTarget.dataset.todo = todo ? "1" : "0";
      b.currentTarget.textContent = todo ? "Ver solo hasta la firma del contrato" : `Ver también la ejecución (${despues} eventos más)`;
      pintar(todo);
    } }, `Ver también la ejecución (${despues} eventos más)`)
    : null;
  const inicio = ev.find((e) => e.etapa === "convocatoria" && e.hito)?.fecha;
  const adj = ev.find((e) => e.etapa === "adjudicacion" && e.hito)?.fecha;
  return [
    c.aviso ? el("p", { class: "aviso" }, c.aviso) : null,
    inicio && adj ? el("p", {}, `De la publicación a la adjudicación: ${plural(diasEntre(inicio, adj), "día", "días")}${firma ? `; a la firma: ${plural(diasEntre(inicio, firma), "día", "días")}` : ""}.`) : null,
    el("p", { class: "etapas" }, etapas.map((x) => el("span", { class: `etapa ${x}` }, ETAPAS[x] ?? x))),
    lista,
    boton,
    el("p", {}, el("small", {}, "Fuente: ", enlaceSeguro(c.fuente.url, "registro OCDS de la DNCP") ?? "registro OCDS de la DNCP",
      c.fuente.descargado ? " (descargado ahora y guardado)." : ".", " Las sanciones salen del registro de proveedores.")),
  ].filter(Boolean);
}

function eventoLinea(e, salto) {
  const docs = e.documentos ?? [];
  const enlaces = (xs) => xs.map((d) => el("li", {}, enlaceSeguro(d.url, d.tipo && d.tipo !== d.titulo ? `${d.tipo}: ${d.titulo}` : d.titulo) ?? d.titulo));
  return el("li", { class: `evento ${e.etapa}${e.hito ? " hito" : ""}${e.atencion ? " atencion" : ""}` },
    salto ? el("span", { class: "salto" }, `+${plural(salto, "día", "días")}`) : null,
    el("div", { class: "cuando" }, el("time", { datetime: e.fecha }, fechaPy(e.fecha)), el("span", { class: `etapa ${e.etapa}` }, ETAPAS[e.etapa] ?? e.etapa)),
    el("strong", {}, e.titulo),
    e.detalle ? el("p", {}, e.detalle) : null,
    docs.length && docs.length <= 3 ? el("ul", { class: "docs" }, enlaces(docs)) : null,
    docs.length > 3 ? el("details", {}, el("summary", {}, `${docs.length} documentos`), el("ul", { class: "docs" }, enlaces(docs))) : null,
  );
}

/** Nombre corto del detector (de /api/dominios). */
function nombreDetector(id) {
  return dominios[dom]?.detectores?.find((d) => d.id === id)?.nombre ?? id;
}

/** El título de la alerta repite el de la licitación; en el reporte del caso sobra. */
function tituloSinLicitacion(titulo, l) {
  const t = String(titulo ?? "");
  const lic = String(l.titulo ?? "").trim();
  if (!lic || !t.includes(lic)) return t;
  return t.replace(lic, "").replace(/\s+(en|de|del)\s*$/i, "").replace(/\s+$/, "").trim() || t;
}

/** Los motivos que son advertencias metodológicas («verificar», «puede») se muestran aparte, en gris. */
const esSalvedad = (m) => /verificar|puede abarcar|puede ser|comparar con el pliego|el resultado de cada|se unieron por/i.test(m);

/** Una tarjeta por señal: qué se encontró, a quién afecta y cuántos puntos aporta. */
/**
 * info: { ids: nodos que se resaltan en el grafo, quienes: [{ nombre, abrir }], plural: "empresas" | "clientes" }.
 */
function tarjetaHallazgo(x, l, info = {}) {
  const suma = x.estado === "suma";
  const ids = info.ids ?? [];
  const quienes = info.quienes ?? [];
  const hechos = x.motivos.filter((m) => !esSalvedad(m));
  const salvedades = x.motivos.filter(esSalvedad);
  const tarjeta = el("article", { class: `hallazgo ${x.nivel}${suma ? "" : " no-suma"}` },
    el("header", {},
      nivel(x.nivel),
      el("strong", {}, `${x.detector} · ${nombreDetector(x.detector)}`),
      el("span", { class: "pts" }, suma ? `+${x.puntos}` : `0 · ${ESTADOS[x.estado] ?? x.estado}`)),
    el("p", { class: "que" }, tituloSinLicitacion(x.titulo, l)),
    el("ul", {}, hechos.map((m) => el("li", {}, m))),
    quienes.length && quienes.length <= 6
      ? el("p", { class: "quienes" }, "Involucra a: ", quienes.flatMap((q, i) => [i ? ", " : "",
        el("span", { class: "enlace-alerta", onclick: (ev) => { ev.stopPropagation(); q.abrir(); } }, q.nombre)]))
      : quienes.length ? el("p", { class: "quienes" }, `Involucra a ${quienes.length} ${info.plural ?? "empresas"} (resaltadas en el grafo).`) : null,
    salvedades.length ? el("p", { class: "salvedad" }, salvedades.join(" ")) : null,
    el("footer", {},
      el("small", {}, x.explicacion),
      el("button", { class: "boton", type: "button", onclick: (ev) => { ev.stopPropagation(); verAlerta(x.alerta); } }, "Evidencia completa")),
  );
  if (ids.length) {
    tarjeta.classList.add("con-foco");
    tarjeta.title = "Clic para resaltar en el grafo";
    tarjeta.addEventListener("click", () => {
      const activa = tarjeta.classList.toggle("activa");
      for (const t of tarjeta.parentElement.children) if (t !== tarjeta) t.classList.remove("activa");
      resaltar(activa ? ids : null);
    });
  }
  return tarjeta;
}

/** Una línea por señal que suma, en lenguaje llano: lo que se ve sin abrir nada. */
function resumenHallazgos(r) {
  const suman = r.desglose.filter((x) => x.estado === "suma");
  if (!suman.length) return null;
  return el("div", { class: "resumen-caso" },
    el("p", {}, el("strong", {}, `Por qué tiene ${r.puntaje} puntos:`)),
    el("ol", {}, suman.map((x) => {
      const hecho = x.motivos.filter((m) => !esSalvedad(m));
      // El primer motivo suele ser la regla general; el segundo, el caso concreto.
      // Se salta si no nombra a nadie (palabra en mayúsculas) ni da un monto o porcentaje.
      const general = (m) => !/[A-ZÁÉÍÓÚÑ]{3,}/.test(m) && !/Gs|%/.test(m);
      const concreto = hecho.length > 1 && general(hecho[0]) ? hecho[1] : hecho[0];
      return el("li", {}, el("strong", {}, `${nombreDetector(x.detector)} (+${x.puntos}): `), concreto ?? tituloSinLicitacion(x.titulo, r.licitacion ?? {}));
    })));
}

function detalleRiesgo(r, empresas = {}) {
  const l = r.licitacion;
  return [
    el("h2", {}, el("span", { class: "puntos" }, r.puntaje), l.titulo ?? l.ocid),
    el("p", { class: "aviso" }, r.aviso),
    el("p", {}, r.puntaje > 0
      ? `Puesto ${fmtNum(r.posicion)} de ${fmtNum(r.total_con_puntaje)}. Señales de ${plural(r.familias.length, "familia", "familias")}: ${r.familias.map((f) => `${f} (${familia(f)})`).join(", ")}.`
      : "Ninguna señal suma puntos para esta licitación."),
    resumenHallazgos(r),
    el("h3", {}, "Cómo se llegó a la adjudicación"),
    el("section", { id: "cronologia", class: "cronologia" }, el("p", { class: "conteo" }, "Armando la línea de tiempo…")),
    el("h3", {}, "Qué se encontró, señal por señal"),
    r.desglose.length
      ? el("div", { class: "hallazgos" }, r.desglose.map((x) => tarjetaHallazgo(x, l, {
        ids: (empresas[x.alerta] ?? []).map((e) => e.elementId),
        quienes: (empresas[x.alerta] ?? []).map((e) => ({ nombre: e.razon_social ?? e.ruc, abrir: () => verNodo(e.elementId) })),
      })))
      : el("p", {}, "Sin alertas."),
    r.desglose.some((x) => empresas[x.alerta]?.length)
      ? el("p", {}, el("small", {}, "Clic en una señal para resaltar en el grafo a las empresas que involucra; otro clic vuelve a mostrar todo."))
      : null,
    el("h3", {}, "Licitación"),
    el("dl", {}, [
      ["OCID", l.ocid], ["Institución", l.institucion ?? "—"], ["Modalidad", l.modalidad ?? "—"], ["Estado", l.estado ?? "—"],
      ["Publicada", fmtFecha(l.fecha_publicacion)], ["Monto estimado", fmtGs(l.monto_estimado)],
    ].flatMap(([t, v]) => [el("dt", {}, t), el("dd", {}, v)])),
    el("h3", {}, `Oferentes (${r.oferentes.length})`),
    el("ul", {}, r.oferentes.map((o) => el("li", {}, `${o.razon_social ?? o.ruc} · RUC ${o.ruc}${o.gano ? ` · ganó ${fmtGs(o.monto_adjudicado)}` : ""}`))),
    r.contexto_institucion.length ? el("h3", {}, "Contexto de la institución (no suma)") : null,
    r.contexto_institucion.length ? el("ul", {}, r.contexto_institucion.map((a) =>
      el("li", {}, nivel(a.nivel), el("span", { class: "enlace-alerta", onclick: () => verAlerta(a.id) }, `${a.detector} · ${a.titulo}`)))) : null,
    r.antecedentes_oferentes.length ? el("h3", {}, `Otras señales de los oferentes (${r.antecedentes_oferentes.length})`) : null,
    r.antecedentes_oferentes.length ? el("ul", {}, r.antecedentes_oferentes.map((a) =>
      el("li", {}, nivel(a.nivel), el("span", { class: "enlace-alerta", onclick: () => verAlerta(a.id) }, `${a.detector} · ${a.titulo}`)))) : null,
    el("a", { class: "boton", href: `/api/licitaciones/${encodeURIComponent(l.ocid)}/reporte.md`, download: true }, "Descargar reporte (Markdown)"),
    el("p", {}, el("small", {}, `Calculado ${fmtFecha(r.calculado)}. Pesos y método: docs/PUNTAJE.md.`)),
  ];
}

// --- Detalle de un nodo ----------------------------------------------------------

const CAMPOS = {
  Empresa: [["razon_social", "Razón social"], ["ruc", "RUC"], ["tipo_persona", "Tipo"], ["tipo_entidad", "Forma"], ["ciudad", "Ciudad"], ["departamento", "Departamento"], ["contacto_nombre", "Contacto (sin verificar)"], ["razon_social_set", "Razón social (SET)"], ["estado_set", "Estado del RUC (SET)"], ["dv_coincide_set", "DV coincide con la SET", (v) => (v ? "sí" : "no")]],
  Licitacion: [["titulo", "Título"], ["ocid", "OCID"], ["id_llamado", "ID llamado"], ["modalidad", "Modalidad"], ["estado", "Estado"], ["monto_estimado", "Monto estimado", fmtGs], ["fecha_publicacion", "Publicada", fmtFecha], ["numero_oferentes", "Oferentes"], ["n_protestas", "Protestas"], ["n_enmiendas", "Enmiendas"]],
  Institucion: [["nombre", "Nombre"], ["id_dncp", "ID DNCP"], ["nivel_entidad", "Nivel"], ["tipo_entidad", "Tipo"]],
  Persona: [["nombre_normalizado", "Nombre"], ["documento", "Documento"], ["pep_djci", "PEP (por su declaración)", (v) => (v ? "sí" : "no")]],
  DeclaracionJurada: [["tipo", "Tipo"], ["motivo", "Motivo"], ["fecha_presentacion", "Presentada"], ["cargos_pep", "Cargos de PEP", (v) => v.join("; ")]],
  EntidadPublica: [["nombre_sfp", "Nombre (SFP)"], ["codigo", "Código PGN"], ["nivel_nombre", "Nivel"], ["meses_sfp", "Meses con nómina", (v) => `${v.length} (${v[0]} a ${v[v.length - 1]})`]],
  Sancion: [["tipo_original", "Tipo"], ["desde", "Desde"], ["hasta", "Hasta"], ["resolucion", "Resolución"], ["motivo", "Motivo"], ["razon_social", "Proveedor"]],
  ListaInternacional: [["lista", "Lista"], ["nombre", "Nombre en la lista"], ["sancion", "Medida"], ["desde", "Desde"], ["hasta", "Hasta"], ["fuente", "Fuente"]],
  Contacto: [["tipo", "Tipo"], ["valor", "Valor"]],
  Direccion: [["texto_original", "Dirección"], ["ciudad", "Ciudad"], ["departamento", "Departamento"]],
  Cliente: [["nombre", "Nombre"], ["id", "Id"], ["tipo", "Tipo", (v) => (v === "juridica" ? "persona jurídica" : "persona física")], ["ruc", "RUC"],
    ["actividad", "Actividad"], ["ingreso_mensual", "Ingreso mensual declarado", fmtGs], ["pep", "PEP declarada", (v) => (v ? "sí" : "no")], ["alta", "Cliente desde", fmtFecha]],
  Cuenta: [["id", "Cuenta"], ["banco", "Entidad"], ["tipo", "Tipo"], ["moneda", "Moneda"], ["apertura", "Apertura", fmtFecha], ["externa", "De otra entidad", (v) => (v ? "sí" : "no")]],
};

function camposNodo(tipo, props) {
  const campos = CAMPOS[tipo] ?? Object.keys(props).map((k) => [k, k]);
  return el("dl", {}, campos.flatMap(([k, t, f]) =>
    props[k] === undefined || props[k] === null || props[k] === "" ? [] : [el("dt", {}, t), el("dd", {}, f ? f(props[k]) : String(props[k]))]));
}

async function verNodo(id) {
  try {
    const n = await api(`/api/nodos/${encodeURIComponent(id)}`);
    ponerDetalle(
      el("h2", {}, `${NOMBRES[n.tipo] ?? n.tipo}: ${n.etiqueta}`),
      camposNodo(n.tipo, n.props),
      enlaceSeguro(n.props.url, "Ver en la DNCP"),
      n.tipo === "Licitacion" && n.props.riesgo_puntaje > 0
        ? el("button", { class: "boton", type: "button", onclick: () => irADominio("dncp", () => verRiesgo(n.props.ocid)) }, `Ver reporte de riesgo (${n.props.riesgo_puntaje} puntos)`)
        : null,
      n.tipo === "Cliente" && n.props.riesgo_puntaje > 0
        ? el("button", { class: "boton", type: "button", onclick: () => irADominio("aml", () => verUnidad(n.props.id)) }, `Ver puntaje de riesgo (${n.props.riesgo_puntaje} puntos)`)
        : null,
      n.tipo === "Empresa" && n.props.riesgo_puntaje > 0
        ? el("button", { class: "boton", type: "button", onclick: () => irADominio("societario", () => verUnidad(n.props.ruc)) }, `Ver rasgos de fachada (${n.props.riesgo_puntaje} puntos)`)
        : null,
      el("h3", {}, `Alertas (${n.alertas.length})`),
      n.alertas.length
        ? el("ul", {}, n.alertas.map((a) =>
          el("li", {}, nivel(a.nivel), el("span", { class: "enlace-alerta", onclick: () => verAlerta(a.id) }, `${a.detector} · ${a.titulo}`))))
        : el("p", {}, "Ninguna alerta recae sobre este nodo."),
      el("p", {}, el("small", {}, `Doble clic en el nodo para ver sus vecinos. Fuente: ${n.props.fuente ?? "—"}`)),
    );
  } catch (e) { mostrarError(e); }
}

// --- Búsqueda --------------------------------------------------------------------

const lista = $("resultados-busqueda");
let esperaBusqueda;

$("buscar").addEventListener("input", () => {
  clearTimeout(esperaBusqueda);
  const q = $("buscar").value.trim();
  if (q.length < 2) { lista.hidden = true; return; }
  esperaBusqueda = setTimeout(async () => {
    try {
      const r = await api(`/api/buscar?q=${encodeURIComponent(q)}`);
      lista.replaceChildren(...(r.length ? r.map((x) => {
        const tipo = x.labels.find((l) => NOMBRES[l]) ?? x.labels[0];
        return el("li", {
          tabindex: 0,
          onclick: () => abrirResultado(x.id),
          onkeydown: (e) => { if (e.key === "Enter") abrirResultado(x.id); },
        }, x.nombre ?? x.clave, " ", el("small", {}, `${NOMBRES[tipo] ?? tipo} · ${x.clave ?? ""}${x.alertas ? ` · ${x.alertas} alertas` : ""}`));
      }) : [el("li", {}, "Sin resultados")]));
      lista.hidden = false;
    } catch (e) {
      lista.replaceChildren(el("li", {}, e.message));
      lista.hidden = false;
    }
  }, 250);
});
$("form-buscar").addEventListener("submit", (e) => e.preventDefault());
document.addEventListener("click", (e) => { if (!$("form-buscar").contains(e.target)) lista.hidden = true; });

async function abrirResultado(id) {
  lista.hidden = true;
  cy.elements().remove();
  const v = await expandir(id);
  cy.getElementById(id).addClass("sujeto");
  await verNodo(id);
  avisoVecinos(v);
}

// --- Dominios e inicio -----------------------------------------------------------

function introDominio() {
  ponerDetalle(VISOR[dom].intro.flatMap(([h, p]) => [h ? el("h2", {}, h) : null, el("p", {}, p)]));
}

async function resumenDominio() {
  try {
    const s = await api(`/api/estadisticas?dominio=${dom}`);
    const n = s.nodos;
    const total = s.alertas.reduce((t, x) => t + x.n, 0);
    $("resumen").textContent = dom === "aml"
      ? `${fmtNum(n.clientes)} clientes · ${fmtNum(n.cuentas)} cuentas · ${fmtNum(n.transferencias)} transferencias y ${fmtNum(n.depositos)} depósitos (${fmtFecha(n.desde)} a ${fmtFecha(n.hasta)}) · ${fmtNum(total)} alertas` +
        (n.fuentes.some((f) => /sint[ée]tico/i.test(f)) ? " · datos sintéticos" : "")
      : `${fmtNum(n.licitaciones)} licitaciones (${fmtFecha(n.desde)} a ${fmtFecha(n.hasta)}) · ${fmtNum(n.empresas)} empresas · ${fmtNum(total)} alertas`;
  } catch (e) {
    $("resumen").textContent = `Sin conexión con la API: ${e.message}`;
  }
}

/** Cambia el dominio del visor: textos, filtros, ranking, alertas y grafo. */
function aplicarDominio(id) {
  dom = dominios[id] ? id : "dncp";
  try { localStorage.setItem("dominio", dom); } catch { /* sin almacenamiento: no pasa nada */ }
  const v = VISOR[dom];
  $("dominio").value = dom;
  $("titulo").textContent = v.titulo;
  document.title = v.pagina;
  $("buscar").placeholder = v.buscar;
  $("buscar-etiqueta").textContent = v.buscar;
  $("f-q").placeholder = v.filtro;
  $("r-anio-etiqueta").hidden = dom !== "dncp";
  $("r-agrupar-etiqueta").hidden = dom !== "dncp";
  $("r-anio").value = "";
  const opciones = () => [el("option", { value: "" }, "Todos"), ...dominios[dom].detectores.map((d) => el("option", { value: d.id }, `${d.id} · ${d.nombre}`))];
  $("f-detector").replaceChildren(...opciones());
  $("r-detector").replaceChildren(...opciones());
  $("r-familias").value = "";
  $("f-nivel").value = "";
  $("f-q").value = "";
  Object.assign(ranking, { desde: 0, seleccionada: null });
  Object.assign(estado, { desde: 0, seleccionada: null });
  limpiarGrafo();
  leyenda();
  introDominio();
  resumenDominio();
  cargarRanking();
  cargarAlertas();
}

/** Abre algo de otro dominio (por ejemplo, desde un nodo compartido) cambiando antes de dominio. */
function irADominio(id, accion) {
  if (id !== dom) aplicarDominio(id);
  accion();
}

$("dominio").addEventListener("change", () => aplicarDominio($("dominio").value));

async function inicio() {
  try {
    for (const d of await api("/api/dominios")) dominios[d.id] = d;
  } catch (e) {
    $("resumen").textContent = `Sin conexión con la API: ${e.message}`;
    return;
  }
  $("dominio").replaceChildren(...Object.values(dominios).filter((d) => VISOR[d.id]).map((d) => el("option", { value: d.id }, d.nombre)));
  let guardado = null;
  try { guardado = localStorage.getItem("dominio"); } catch { /* idem */ }
  const pedido = new URLSearchParams(location.search).get("dominio");
  aplicarDominio(pedido ?? guardado ?? "dncp");
}

inicio();
