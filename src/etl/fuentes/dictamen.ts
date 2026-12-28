/**
 * Lector de la "planilla de comparación de precios" de los dictámenes de estimación de costos
 * de la UOC (Res. DNCP 454/2024), a partir del OCR con posiciones (scripts/ocr-pdf.ts).
 *
 * Cada fila de ítem trae: descripción, unidad, cantidad, dos o más precios unitarios de las
 * fuentes (presupuestos de potenciales oferentes, precios adjudicados en otro ID), el precio
 * referencial (promedio) y el total. Como el OCR se equivoca, cada fila se valida con su propia
 * aritmética: el promedio de las fuentes debe dar el referencial y la cantidad por el
 * referencial debe dar el total. Solo las filas "valida" sirven como evidencia.
 */
import { normalizeName } from "../normalize.js";
import { filasPorAltura, montoGs, type Palabra, type Renglon } from "./ocr.js";

export type EstadoFila =
  | "valida"      // cierran el promedio y el total
  | "reparada"    // el total cierra y una sola fuente no da el promedio; se despeja la que lo daría
                  // (ver `correccion`). Puede ser un error del OCR o del propio documento: en la 461292 el
                  // escaneo dice 56.000 y 62.000, y el presupuesto de MF, 26.100 y 32.100. Cotejar siempre.
  | "promedio"    // solo cierra el promedio (el total está mal leído, cortado o falta)
  | "total"       // solo cierra el total (alguna fuente está mal leída y no se puede despejar)
  | "invalida";

export interface FilaDictamen {
  pagina: number;
  y: number;
  grupo: string | null;
  item: number | null;
  descripcion: string;
  unidad: string | null;
  cantidad: number;
  fuentes: number[];       // precios unitarios en el orden de las columnas
  referencial: number;     // el que figura en la planilla
  total: number | null;    // null si estaba cortado o ilegible
  estado: EstadoFila;
  /** Si estado = "reparada": columna que no cierra, valor leído y valor que daría el promedio declarado. */
  correccion?: { columna: number; leido: number; despejado: number };
}

const UNIDAD = /^\|?(m2|m3|m²|m³|ml\.?|m\.?l\.?|un\.?|unid\.?|u\.?|gl\.?|global|kg|lt|lts|jgo|m|pza|ha)\|?$/i;
const CANTIDAD = /^\|?(\d{1,3}(?:\.\d{3})*|\d+),(\d{1,3})\|?$/;
// Referencias a otros procesos ("ID 464591", "|ID464591", "1D 464591"): no son montos.
const ES_ID = /^\|?[1lI|]?[1lI]D\|?$|^\|?[1lI|]?[1lI]D\d{5,7}\|?$/;
const ES_ID_NUMERO = /^\|?\d{6}\|?$/;

function limpiar(t: string): string {
  return t.replace(/^[|:;!\[\]()]+|[|:;!\[\]]+$/g, "");
}

export function cantidad(t: string): number | null {
  const m = CANTIDAD.exec(t.trim());
  if (!m) return null;
  return Number(m[1].replace(/\./g, "") + "." + m[2]);
}

function yMedioPalabras(ps: Palabra[]): number {
  return ps.reduce((s, p) => s + p.y + p.alto / 2, 0) / ps.length;
}

/** Valida una fila con su aritmética. Redondeos admitidos: 1 Gs en el promedio, 0,05 % en el total. */
export function validarFila(cant: number, fuentes: number[], referencial: number, total: number): Pick<FilaDictamen, "estado" | "correccion"> {
  const media = fuentes.reduce((s, x) => s + x, 0) / fuentes.length;
  const cierraTotal = Math.abs(cant * referencial - total) <= Math.max(2, total * 0.0005);
  // Con una sola fuente, que esté a 1 Gs del referencial no prueba nada si el total no lo confirma
  // (los años 2016, 2017 y 2018 de un cuadro de índices financieros cerraban así).
  const cierraProm = Math.abs(media - referencial) <= 1 && (fuentes.length >= 2 || cierraTotal);
  if (cierraProm && cierraTotal) return { estado: "valida" };
  if (cierraProm) return { estado: "promedio" };
  if (cierraTotal && fuentes.length >= 2) {
    // ¿Una sola fuente mal leída? Despejarla del promedio y ver si queda un número con forma de precio
    // que difiere de lo leído en pocos dígitos (como 56.000 leído por 26.100).
    const suma = fuentes.reduce((s, x) => s + x, 0);
    const candidatas = fuentes
      .map((leido, columna) => ({ columna, leido, despejado: Math.round(referencial * fuentes.length - (suma - leido)) }))
      .filter((c) => c.despejado > 0 && digitosDistintos(c.leido, c.despejado) <= 2);
    if (candidatas.length === 1) return { estado: "reparada", correccion: candidatas[0] };
    return { estado: "total" };
  }
  return { estado: "invalida" };
}

function digitosDistintos(a: number, b: number): number {
  const x = String(a), y = String(b);
  if (x.length !== y.length) return Infinity;
  let d = 0;
  for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) d++;
  return d;
}

/**
 * Reparte los montos de una fila entre fuentes, referencial y total. Lo normal es que los dos últimos
 * sean el referencial y el total, y todo lo anterior las fuentes. Como el OCR mete valores de más
 * (números de ítem de la columna de adjudicados, una cantidad repetida) o pierde el total, se prueban
 * variantes y se queda la de mejor estado: con total o sin él (el último es el referencial), sin los
 * enteros menores que 100, y con solo las últimas 2 a 4 fuentes. Que una variante cualquiera cierre el
 * promedio al guaraní y además el total por casualidad es muy improbable.
 */
const ORDEN: EstadoFila[] = ["valida", "reparada", "promedio", "total", "invalida"];

function interpretar(cant: number, montos: number[]): Pick<FilaDictamen, "fuentes" | "referencial" | "total" | "estado" | "correccion"> {
  const variantes: number[][] = [montos];
  const sinChicos = montos.filter((m) => m >= 100);
  if (sinChicos.length !== montos.length && sinChicos.length >= 3) variantes.push(sinChicos);
  type Lectura = ReturnType<typeof interpretar>;
  let mejor: Lectura | null = null;
  const probar = (l: Lectura) => {
    if (!mejor || ORDEN.indexOf(l.estado) < ORDEN.indexOf(mejor.estado)) mejor = l;
  };
  for (const v of variantes) {
    for (const conTotal of [true, false]) {
      const cola = conTotal ? 2 : 1;
      const disponibles = v.length - cola;
      for (let k = disponibles; k >= 2 && k >= disponibles - 2; k--) {
        const fuentes = v.slice(disponibles - k, disponibles);
        const referencial = v[disponibles];
        if (conTotal) {
          probar({ fuentes, referencial, total: v[disponibles + 1], ...validarFila(cant, fuentes, referencial, v[disponibles + 1]) });
        } else {
          const media = fuentes.reduce((x, y) => x + y, 0) / fuentes.length;
          if (Math.abs(media - referencial) <= 1) probar({ fuentes, referencial, total: null, estado: "promedio" });
        }
      }
    }
  }
  // Si nada cierra, se prueban fuentes que no quedan pegadas al referencial: hay planillas con promedios
  // parciales en el medio (ANDE: promedio de los oferentes y promedio de las licitaciones, y después el
  // referencial, que es el promedio de todas las fuentes). Solo con 3 fuentes o más, para que un par de
  // números no cierre por casualidad.
  if (!mejor || (mejor as Lectura).estado === "invalida") {
    for (const v of variantes) {
      for (let r = v.length - 1; r >= Math.max(3, v.length - 3) && !mejor; r--) {
        for (let fin = r - 1; fin >= 3 && !mejor; fin--) {
          for (let k = Math.min(6, fin); k >= 3; k--) {
            const fuentes = v.slice(fin - k, fin);
            const media = fuentes.reduce((x, y) => x + y, 0) / fuentes.length;
            if (Math.abs(media - v[r]) <= 1) { mejor = { fuentes, referencial: v[r], total: null, estado: "promedio" }; break; }
          }
        }
      }
    }
  }
  // Sin cantidad no hay total que confirme: con menos de 3 fuentes cierran por casualidad los cuadros de
  // índices financieros de los informes de evaluación (capital 2.000.000.000 repetido, años seguidos).
  if (mejor && !Number.isFinite(cant) && (mejor as Lectura).fuentes.length < 3) mejor = null;
  // Sin ninguna lectura útil, se informa la lectura por defecto.
  if (!mejor || (mejor as Lectura).estado === "invalida") {
    const fuentes = montos.slice(0, -2);
    const v = validarFila(cant, fuentes, montos.at(-2)!, montos.at(-1)!);
    return { fuentes, referencial: montos.at(-2)!, total: montos.at(-1)!, ...(!Number.isFinite(cant) && fuentes.length < 3 ? { estado: "invalida" as const } : v) };
  }
  return mejor;
}

/**
 * Lee las filas de ítems de las páginas de un dictamen. Una fila de ítem es un renglón (o varios a la
 * misma altura) con una cantidad con coma decimal y al menos tres montos a su derecha: dos o más
 * fuentes, el referencial y el total. Los renglones sin cantidad que quedan entre dos ítems son la
 * descripción partida en varias líneas y se asignan al ítem más cercano en altura.
 */
export function leerDictamen(paginas: { pagina: number; renglones: Renglon[] }[], idsConocidos: Iterable<number> = []): FilaDictamen[] {
  const out: FilaDictamen[] = [];
  // Números de proceso: los que cita el documento ("ID N° 466596", "ID 466.596") y los que pasa quien
  // llama (por ejemplo, los archivos "ID 466596.pdf" de la carpeta). En la columna de adjudicados a veces
  // viene solo el número, y no es un precio.
  const ids = new Set(idsConocidos);
  for (const { renglones } of paginas) {
    for (const r of renglones) {
      for (const m of r.texto.matchAll(/\b[1lI]?[1lI]D\s*(?:N[°º*?']?\s*)?(\d{3})\.?(\d{3})\b/g)) ids.add(Number(m[1] + m[2]));
    }
  }
  let grupo: string | null = null;
  for (const { pagina, renglones } of paginas) {
    const filas = filasPorAltura(renglones);
    const items: { fila: FilaDictamen; y: number; xCant: number }[] = [];
    const sueltos: { y: number; palabras: Palabra[] }[] = [];
    for (const f of filas) {
      const ps = f.flatMap((r) => r.palabras).sort((a, b) => a.x - b.x);
      const texto = ps.map((p) => p.texto).join(" ");
      const g = /\bGRUPO\s*(\d+)\b.*$/i.exec(texto);
      if (g) {
        grupo = g[0].replace(/\s+/g, " ").trim();
        continue;
      }
      let iCant = ps.findIndex((p) => cantidad(p.texto) !== null);
      // Planillas sin columna de cantidad (ANDE): la fila empieza en la primera palabra con letras y los
      // montos son lo que viene después. Se marca con cantidad NaN: el total no se puede comprobar.
      let sinCantidad = false;
      if (iCant < 0) {
        const iDesc = ps.findIndex((p) => /\p{L}{3,}/u.test(p.texto));
        const montosFila = iDesc < 0 ? [] : ps.slice(iDesc + 1).filter((p) => (montoGs(limpiar(p.texto)) ?? 0) >= 1000);
        if (montosFila.length < 3) {
          sueltos.push({ y: yMedioPalabras(ps), palabras: ps });
          continue;
        }
        iCant = ps.indexOf(montosFila[0]) - 1;
        sinCantidad = true;
      }
      const montos: number[] = [];
      let trasId = false;
      for (const p of ps.slice(iCant + 1)) {
        if (ES_ID.test(p.texto) || ES_ID_NUMERO.test(p.texto)) {
          // "ID" suelto: el número que sigue es el del proceso, aunque venga con punto ("466.596").
          trasId = /D\|?$/.test(p.texto);
          continue;
        }
        const v = montoGs(limpiar(p.texto));
        if (v === null) continue;
        if ((trasId && v >= 100_000 && v < 1_000_000) || ids.has(v)) { trasId = false; continue; }
        trasId = false;
        montos.push(v);
      }
      if (montos.length < (sinCantidad ? 3 : 4)) {
        sueltos.push({ y: yMedioPalabras(ps), palabras: ps });
        continue;
      }
      const cant = sinCantidad ? NaN : cantidad(ps[iCant].texto)!;
      const corte = sinCantidad ? iCant + 1 : iCant; // sin cantidad, la descripción llega hasta el primer monto
      const izquierda = ps.slice(0, corte);
      let iUnidad = -1;
      izquierda.forEach((p, i) => { if (UNIDAD.test(p.texto)) iUnidad = i; });
      const unidad = iUnidad >= 0 ? limpiar(izquierda[iUnidad].texto).toUpperCase() : null;
      const resto = izquierda.filter((_, i) => i !== iUnidad).map((p) => limpiar(p.texto)).filter(Boolean);
      // El número de ítem es un entero suelto a la izquierda de la descripción.
      const iItem = resto.findIndex((w) => /^\d{1,3}$/.test(w));
      const item = iItem >= 0 && iItem <= 1 ? Number(resto[iItem]) : null;
      const desc = resto.filter((_, i) => i !== (item !== null ? iItem : -1));
      items.push({
        y: yMedioPalabras(ps),
        xCant: ps[corte].x,
        fila: { pagina, y: Math.round(yMedioPalabras(ps)), grupo, item, descripcion: desc.join(" "), unidad, cantidad: cant, ...interpretar(cant, montos) },
      });
    }
    // Descripción partida: cada renglón suelto entre ítems va al ítem más cercano en altura,
    // solo con las palabras que quedan a la izquierda de la columna de cantidad.
    for (const s of sueltos) {
      if (!items.length) break;
      const cerca = items.reduce((a, b) => (Math.abs(a.y - s.y) <= Math.abs(b.y - s.y) ? a : b));
      if (Math.abs(cerca.y - s.y) > 250) continue;
      const palabras = s.palabras.filter((p) => p.x < cerca.xCant).map((p) => limpiar(p.texto)).filter((w) => w && !/^\d+$/.test(w));
      const antes = s.y < cerca.y;
      cerca.fila.descripcion = antes
        ? `${palabras.join(" ")} ${cerca.fila.descripcion}`.trim()
        : `${cerca.fila.descripcion} ${palabras.join(" ")}`.trim();
    }
    out.push(...items.map((i) => i.fila));
  }
  return out;
}

export interface ResumenDictamen {
  filas: number;
  validas: number;            // con el promedio comprobado: "valida", "reparada" y "promedio"
  columnas: number | null;    // cantidad de fuentes más frecuente
  /** Por columna: en cuántas de esas filas el referencial es exactamente el precio de esa fuente. */
  referencialIgualAFuente: number[];
  /** Filas válidas en que las demás fuentes quedan simétricas alrededor de una (su suma es el doble). */
  simetricas: number[];
  /**
   * Mediana, entre las filas válidas, de la distancia entre la fuente más cara y la más barata sobre el
   * referencial. Presupuestos de empresas que compiten de verdad difieren en decenas por ciento; en la
   * 464541 de la Policía difieren en 50 Gs por ítem (0,003 %).
   */
  dispersion: number | null;
}

/**
 * Señales de una planilla armada a partir de un precio: si el referencial coincide al guaraní con una
 * fuente en casi todas las filas, el "promedio" no promedia nada. Con tres fuentes, eso equivale a que
 * las otras dos estén a la misma distancia por arriba y por abajo.
 */
export function resumirDictamen(filas: FilaDictamen[]): ResumenDictamen {
  const validas = filas.filter((f) => f.estado === "valida" || f.estado === "reparada" || f.estado === "promedio");
  const cuenta = new Map<number, number>();
  for (const f of validas) cuenta.set(f.fuentes.length, (cuenta.get(f.fuentes.length) ?? 0) + 1);
  const columnas = [...cuenta.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
  const igual = Array(columnas ?? 0).fill(0), sim = Array(columnas ?? 0).fill(0);
  for (const f of validas) {
    if (f.fuentes.length !== columnas) continue;
    const fuentes = f.correccion ? f.fuentes.map((x, i) => (i === f.correccion!.columna ? f.correccion!.despejado : x)) : f.fuentes;
    fuentes.forEach((x, i) => {
      if (x === f.referencial) igual[i]++;
      const otras = fuentes.filter((_, j) => j !== i);
      if (otras.length >= 2 && otras.every((o) => o !== x) && Math.abs(otras.reduce((s, o) => s + o, 0) - x * otras.length) <= 1) sim[i]++;
    });
  }
  const rangos = validas.filter((f) => f.referencial > 0 && f.fuentes.length >= 2)
    .map((f) => (Math.max(...f.fuentes) - Math.min(...f.fuentes)) / f.referencial).sort((a, b) => a - b);
  const dispersion = rangos.length ? Math.round(1e5 * rangos[Math.floor(rangos.length / 2)]) / 1e5 : null;
  return { filas: filas.length, validas: validas.length, columnas, referencialIgualAFuente: igual, simetricas: sim, dispersion };
}

/**
 * RUC que aparecen en el texto de un presupuesto o de una solicitud: "R.U.C: 5111973-0",
 * "RUC N° 5.111.973-0", "RUC N* 4066000-1" (el OCR lee mal el °), "RUC: 4086000 - 1". Normalizados
 * como en el OCDS (sin puntos, con guion). El dígito verificador puede venir mal (del OCR o del
 * propio documento): para cruzar con el grafo conviene usar solo el número.
 */
export function rucsEnTexto(texto: string): string[] {
  const out = new Set<string>();
  for (const m of texto.matchAll(/\bR\.?\s*U\.?\s*C\b[.:;,]?\s*(?:N[^\s\d]{0,3}\s*)?[.:;,]?\s*(\d{1,3}(?:\.\d{3}){1,2}|\d{5,9})\s*[-–]\s*(\d)\b/gi)) {
    out.add(`${m[1].replace(/\./g, "").replace(/^0+/, "")}-${m[2]}`);
  }
  return [...out];
}

/**
 * Número de llamado al que pertenece un dictamen, por la carpeta en que está guardado:
 * "…/x_461292/DICTAMEN….json" o "…/461292/…". Null si la ruta no lo dice.
 */
export function idLlamadoDeRuta(ruta: string): string | null {
  const partes = ruta.split(/[\\/]/).slice(0, -1).reverse();
  for (const p of partes) {
    const m = /^(?:x_)?(\d{6})$/.exec(p);
    if (m) return m[1];
  }
  return null;
}

/**
 * Nombre del oferente a partir del nombre del archivo de su presupuesto:
 * "PRESUPUESTO DE LA EMPRESA CSE CONSTRUCCIONES" → "CSE CONSTRUCCIONES",
 * "PRESUPUESTO Y SOLICITUD DE PRESUPUESTO MF CONSTRUCCIONES" → "MF CONSTRUCCIONES".
 */
export function nombreDePresupuesto(archivo: string): string {
  return archivo
    .replace(/\.(ocr\.)?(txt|json|pdf)$/i, "")
    .replace(/\b(y\s+)?(solicitud\s+de\s+)?presupuesto\b/gi, " ")
    .replace(/^\s*(de\s+)?(la\s+)?(empresa\s+)?(del?\s+)?/i, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** Lo que el cruce necesita de cada `Empresa` del grafo. */
export interface EmpresaParaCruce {
  ruc: string;
  razon_social: string | null;
}

export interface CruceFuente {
  ruc: string;
  /** "ruc": por el RUC del presupuesto o de la solicitud; "nombre": por el nombre, exacto y único (más débil). */
  cruce: "ruc" | "nombre";
  /** El RUC del documento, si su dígito verificador no es el del grafo (error del OCR o del documento). */
  ruc_documento?: string;
}

/** Nombres con que se puede reconocer a una empresa: la razón social y el nombre de fantasía. */
function nombresDeEmpresa(razon: string | null): string[] {
  if (!razon) return [];
  const [propio, fantasia] = razon.split(/\bnombre\s+fantas[ií]a\s*:/i);
  return [propio, fantasia].map((n) => normalizeName(n)).filter(Boolean);
}

/** Índice del grafo para cruzar: por número de RUC (sin DV) y por nombre normalizado. */
export function indiceEmpresas(empresas: EmpresaParaCruce[]) {
  const porNumero = new Map<string, string[]>();
  const porNombre = new Map<string, Set<string>>();
  for (const e of empresas) {
    const n = /^(\d+)-\d$/.exec(e.ruc)?.[1];
    if (n) porNumero.set(n, [...(porNumero.get(n) ?? []), e.ruc]);
    for (const nombre of nombresDeEmpresa(e.razon_social)) {
      const s = porNombre.get(nombre) ?? new Set<string>();
      s.add(e.ruc);
      porNombre.set(nombre, s);
    }
  }
  return { porNumero, porNombre };
}

/**
 * Empresa del grafo que corresponde a la fuente de una columna. Primero por los RUC que cita el
 * presupuesto; si no trae, por los de las solicitudes dirigidas a esa fuente, sin el de la convocante.
 * Se cruza por el número sin el DV, porque el OCR y los propios documentos lo equivocan (Mario
 * Fleitas figura con 3.938.422-4 y el OCDS lo tiene como 3938422-5). Si ningún RUC cruza, por el
 * nombre: debe ser igual a la razón social o al nombre de fantasía de una sola empresa.
 * Si los RUC llevan a más de una empresa, no se cruza.
 */
export function cruzarFuente(
  fuente: { nombre_fuente: string; rucs: string[]; rucs_solicitud: string[] },
  indice: ReturnType<typeof indiceEmpresas>,
  rucConvocante: string | null = null,
): CruceFuente | null {
  const numeroConvocante = rucConvocante ? /^(\d+)-?\d?$/.exec(rucConvocante)?.[1] : null;
  for (const rucs of [fuente.rucs, fuente.rucs_solicitud]) {
    const hallados = new Map<string, string>(); // RUC del grafo → RUC del documento
    for (const r of rucs) {
      const n = /^(\d+)-\d$/.exec(r)?.[1];
      if (!n || n === numeroConvocante) continue;
      for (const g of indice.porNumero.get(n) ?? []) if (!hallados.has(g)) hallados.set(g, r);
    }
    if (hallados.size === 1) {
      const [[ruc, doc]] = [...hallados];
      return doc === ruc ? { ruc, cruce: "ruc" } : { ruc, cruce: "ruc", ruc_documento: doc };
    }
    if (hallados.size > 1) return null;
  }
  // "MARIO FLEITAS-MF CONSTRUCCIONES": se prueba el nombre entero y cada parte.
  const nombres = [fuente.nombre_fuente, ...fuente.nombre_fuente.split(/\s+-\s+|-/)].map((n) => normalizeName(n)).filter((n) => n.length >= 6);
  const hallados = new Set<string>();
  for (const n of nombres) for (const r of indice.porNombre.get(n) ?? []) hallados.add(r);
  return hallados.size === 1 ? { ruc: [...hallados][0], cruce: "nombre" } : null;
}
