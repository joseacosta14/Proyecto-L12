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
};
const NOMBRES = {
  Licitacion: "Licitación", Empresa: "Empresa", Institucion: "Institución",
  Persona: "Persona", Contacto: "Contacto", Direccion: "Dirección",
  EntidadPublica: "Entidad (SFP)", Sancion: "Sanción",
};
const ARISTAS = {
  OFERTO_EN: "ofertó", GANO: "ganó", CONVOCA: "convoca", COMPARTE_CONTACTO: "usa",
  UBICADA_EN: "ubicada en", ES_TITULAR_DE: "titular de",
  TRABAJA_EN: "en nómina de", PERTENECE_A: "es", SANCIONADA: "sancionada",
};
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
        label: "data(etiqueta)",
        "font-size": 9,
        color: "#1d232b",
        "text-valign": "bottom",
        "text-margin-y": 4,
        "text-wrap": "ellipsis",
        "text-max-width": 130,
        "text-background-color": "#fff",
        "text-background-opacity": 0.75,
        "text-background-padding": 1,
        width: 22,
        height: 22,
      },
    },
    { selector: "node[tipo = 'Licitacion']", style: { shape: "round-rectangle", width: 26, height: 18 } },
    { selector: "node[tipo = 'Institucion']", style: { shape: "hexagon", width: 28, height: 28 } },
    { selector: "node[tipo = 'Contacto'], node[tipo = 'Direccion']", style: { shape: "diamond", width: 18, height: 18 } },
    { selector: "node.sujeto", style: { "border-width": 4, "border-color": "#c62828", width: 32, height: 32 } },
    { selector: "node:selected", style: { "border-width": 3, "border-color": "#111" } },
    {
      selector: "edge",
      style: {
        width: 1.2,
        "line-color": "#b8c0ca",
        "target-arrow-color": "#b8c0ca",
        "target-arrow-shape": "triangle",
        "arrow-scale": 0.7,
        "curve-style": "bezier",
        label: (e) => ARISTAS[e.data("tipo")] ?? e.data("tipo"),
        "font-size": 7,
        color: "#5d6875",
        "text-rotation": "autorotate",
        "text-background-color": "#fff",
        "text-background-opacity": 0.8,
      },
    },
    { selector: "edge[tipo = 'GANO']", style: { "line-color": "#0f9d76", "target-arrow-color": "#0f9d76", width: 2.5 } },
    {
      selector: "edge[tipo = 'COMPARTE_CONTACTO'], edge[tipo = 'UBICADA_EN'], edge[tipo = 'ES_TITULAR_DE']",
      style: { "line-color": "#d97706", "target-arrow-color": "#d97706", "line-style": "dashed", width: 2 },
    },
    { selector: "edge[tipo = 'TRABAJA_EN']", style: { "line-color": "#d0477f", "target-arrow-color": "#d0477f", width: 2.5 } },
    { selector: "edge[tipo = 'PERTENECE_A']", style: { "line-color": "#5b6b7f", "target-arrow-color": "#5b6b7f", "line-style": "dotted", width: 2 } },
    { selector: "edge[tipo = 'SANCIONADA']", style: { "line-color": "#c62828", "target-arrow-color": "#c62828", width: 2.5 } },
    { selector: "node[tipo = 'EntidadPublica']", style: { shape: "round-rectangle", width: 26, height: 26 } },
    { selector: "node[tipo = 'Sancion']", style: { shape: "octagon", width: 24, height: 24 } },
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

function reordenar() {
  cy.layout({
    name: "cose", animate: false, nodeRepulsion: () => 9000, idealEdgeLength: () => 90,
    nodeOverlap: 12, padding: 30, randomize: false,
    // Con pocos nodos el ajuste automático amplía demasiado: se limita el zoom.
    stop: () => { if (cy.zoom() > 1.2) { cy.zoom(1.2); cy.center(); } },
  }).run();
}

function leyenda() {
  $("leyenda").replaceChildren(
    ...Object.entries(COLORES).map(([t, c]) => {
      const s = el("span", {}, NOMBRES[t]);
      s.style.setProperty("--c", c);
      return s;
    }),
    el("span", {}, "— ganó (verde) · - - comparte (naranja)"),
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
  const qs = new URLSearchParams({ limite: POR_PAGINA, desde: estado.desde });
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
$("limpiar").addEventListener("click", () => { cy.elements().remove(); $("vacio").hidden = false; });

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
    ...evidenciaLegible(a),
    el("h3", {}, `Empresas involucradas (${a.empresas.length})`),
    el("ul", {}, a.empresas.map((e) =>
      el("li", {}, el("span", { class: "enlace-alerta", onclick: () => verNodo(e.elementId) }, e.razon_social ?? e.ruc), ` · RUC ${e.ruc}`))),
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
    return [
      el("h3", {}, "Licitación"),
      el("dl", {}, filas.flatMap(([t, v]) => [el("dt", {}, t), el("dd", {}, v)])),
      enlaceSeguro(l.url, "Ver el llamado en la DNCP"),
    ];
  }
  if (a.detector === "A5" && Array.isArray(ev.empresas)) {
    return [
      el("h3", {}, "Empresas vinculadas"),
      el("ul", {}, ev.empresas.map((e) =>
        el("li", {}, `${e.razon_social ?? e.ruc} · ganó ${plural(e.licitaciones_ganadas, "licitación", "licitaciones")}`))),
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

// --- Detalle de un nodo ----------------------------------------------------------

const CAMPOS = {
  Empresa: [["razon_social", "Razón social"], ["ruc", "RUC"], ["tipo_persona", "Tipo"], ["tipo_entidad", "Forma"], ["ciudad", "Ciudad"], ["departamento", "Departamento"], ["contacto_nombre", "Contacto (sin verificar)"], ["razon_social_set", "Razón social (SET)"], ["estado_set", "Estado del RUC (SET)"], ["dv_coincide_set", "DV coincide con la SET", (v) => (v ? "sí" : "no")]],
  Licitacion: [["titulo", "Título"], ["ocid", "OCID"], ["id_llamado", "ID llamado"], ["modalidad", "Modalidad"], ["estado", "Estado"], ["monto_estimado", "Monto estimado", fmtGs], ["fecha_publicacion", "Publicada", fmtFecha], ["numero_oferentes", "Oferentes"], ["n_protestas", "Protestas"], ["n_enmiendas", "Enmiendas"]],
  Institucion: [["nombre", "Nombre"], ["id_dncp", "ID DNCP"], ["nivel_entidad", "Nivel"], ["tipo_entidad", "Tipo"]],
  Persona: [["nombre_normalizado", "Nombre"], ["documento", "Documento"]],
  EntidadPublica: [["nombre_sfp", "Nombre (SFP)"], ["codigo", "Código PGN"], ["nivel_nombre", "Nivel"], ["meses_sfp", "Meses con nómina", (v) => `${v.length} (${v[0]} a ${v[v.length - 1]})`]],
  Sancion: [["tipo_original", "Tipo"], ["desde", "Desde"], ["hasta", "Hasta"], ["resolucion", "Resolución"], ["motivo", "Motivo"], ["razon_social", "Proveedor"]],
  Contacto: [["tipo", "Tipo"], ["valor", "Valor"]],
  Direccion: [["texto_original", "Dirección"], ["ciudad", "Ciudad"], ["departamento", "Departamento"]],
};

async function verNodo(id) {
  try {
    const n = await api(`/api/nodos/${encodeURIComponent(id)}`);
    const campos = CAMPOS[n.tipo] ?? Object.keys(n.props).map((k) => [k, k]);
    ponerDetalle(
      el("h2", {}, `${NOMBRES[n.tipo] ?? n.tipo}: ${n.etiqueta}`),
      el("dl", {}, campos.flatMap(([k, t, f]) =>
        n.props[k] === undefined || n.props[k] === null ? [] : [el("dt", {}, t), el("dd", {}, f ? f(n.props[k]) : String(n.props[k]))])),
      enlaceSeguro(n.props.url, "Ver en la DNCP"),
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

// --- Inicio ----------------------------------------------------------------------

async function inicio() {
  leyenda();
  try {
    const s = await api("/api/estadisticas");
    const n = s.nodos;
    const total = s.alertas.reduce((t, x) => t + x.n, 0);
    $("resumen").textContent =
      `${fmtNum(n.licitaciones)} licitaciones (${fmtFecha(n.desde)} a ${fmtFecha(n.hasta)}) · ` +
      `${fmtNum(n.empresas)} empresas · ${fmtNum(total)} alertas`;
  } catch (e) {
    $("resumen").textContent = `Sin conexión con la API: ${e.message}`;
  }
  cargarAlertas();
}

inicio();
