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
  | "no_promedia" // el "promedio" declarado es exactamente el precio de una fuente y no es el promedio de
                  // ellas (ANNP, 474763: Jeroviapy es 7/8 de Fenar, Lemuria 11/12, y el "promedio" es Lemuria).
                  // Con 3 fuentes o más, o con el total confirmado. Puede ser un error del OCR: cotejar.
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
const ORDEN: EstadoFila[] = ["valida", "reparada", "promedio", "no_promedia", "total", "invalida"];

/**
 * Planillas con precio unitario y total por fuente (Policía, 464541: la planilla de la convocante, cada
 * fuente y el promedio, todos con unitario y total). Si los montos vienen de a pares (u, u × cantidad),
 * devuelve los unitarios. Un 0 suelto es una fuente sin precio en esa fila y se descarta (la columna
 * del contrato 456151 está en 0 en casi todas las filas). Null si no todos los montos forman pares.
 */
export function aUnitarios(cant: number, montos: number[], ultimoSuelto = false): number[] | null {
  if (!Number.isFinite(cant) || cant <= 0) return null;
  const out: number[] = [];
  // Códigos de ítem antes de los precios ("12", "Lote 2 17" en Yguazú, 459905): enteros chicos al principio.
  let inicio = 0;
  while (inicio < montos.length && montos[inicio] > 0 && montos[inicio] < 100) inicio++;
  for (let i = inicio; i < montos.length;) {
    const u = montos[i], t = montos[i + 1];
    if (u > 0 && t !== undefined && Math.abs(u * cant - t) <= Math.max(2, t * 0.0005)) { out.push(u); i += 2; }
    else if (u === 0) i++;
    // Con `ultimoSuelto`, el último monto puede venir sin su total (el OCR lo leyó mal: "300.0001").
    else if (ultimoSuelto && i === montos.length - 1) { out.push(u); i++; }
    else return null;
  }
  return out.length >= 3 ? out : null;
}

/** Referencial que es exactamente el precio de una sola de las fuentes, sin ser su promedio. */
function noPromedia(fuentes: number[], referencial: number): boolean {
  const media = fuentes.reduce((s, x) => s + x, 0) / fuentes.length;
  if (fuentes.length < 2 || Math.abs(media - referencial) <= 1) return false;
  // Precios de la misma magnitud: un 0, un número de ítem o una cantidad mezclados con los precios
  // (filas de una lista de ofertas, como [125.000, 1, 4.163.000]) no son una planilla de fuentes.
  if (Math.min(...fuentes) < 100 || Math.max(...fuentes) / Math.min(...fuentes) > 10) return false;
  const i = fuentes.indexOf(referencial);
  if (i < 0 || fuentes.lastIndexOf(referencial) !== i) return false;
  // Los renglones de un presupuesto (mano de obra + materiales = unitario, y el total con cantidad 1)
  // no son de la planilla: ahí el "referencial" es la suma de las otras columnas.
  const resto = fuentes.filter((_, j) => j !== i).reduce((s, x) => s + x, 0);
  return Math.abs(resto - referencial) > 1;
}

function interpretar(cant: number, montos: number[]): Pick<FilaDictamen, "fuentes" | "referencial" | "total" | "estado" | "correccion"> {
  // Unitario y total por fuente: el último par es el referencial y su total.
  const unit = aUnitarios(cant, montos);
  if (unit) {
    const referencial = unit.at(-1)!, total = Math.round(referencial * cant);
    for (let k = unit.length - 1; k >= 2; k--) {
      const fuentes = unit.slice(unit.length - 1 - k, -1);
      if (validarFila(cant, fuentes, referencial, total).estado === "valida") return { fuentes, referencial, total, estado: "valida" };
    }
    const fuentes = unit.slice(0, -1);
    if (noPromedia(fuentes, referencial)) return { fuentes, referencial, total, estado: "no_promedia" };
  }
  // El referencial sin su total: solo cuenta si el promedio cierra, y sin el total queda como "promedio".
  const suelto = unit ? null : aUnitarios(cant, montos, true);
  if (suelto) {
    const referencial = suelto.at(-1)!;
    for (let k = suelto.length - 1; k >= 2; k--) {
      const fuentes = suelto.slice(suelto.length - 1 - k, -1);
      if (Math.abs(fuentes.reduce((x, y) => x + y, 0) / fuentes.length - referencial) <= 1) return { fuentes, referencial, total: null, estado: "promedio" };
    }
  }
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
  // Ninguna variante promedia: ¿el "promedio" declarado es una de las fuentes? Con el total confirmado
  // basta con 2 fuentes; sin total, hacen falta 3, como para el promedio.
  if (!mejor || ORDEN.indexOf((mejor as Lectura).estado) > ORDEN.indexOf("no_promedia")) {
    const conTotal = montos.length >= 4 && Number.isFinite(cant) && Math.abs(cant * montos.at(-2)! - montos.at(-1)!) <= Math.max(2, montos.at(-1)! * 0.0005);
    const fuentes = conTotal ? montos.slice(0, -2) : montos.slice(0, -1);
    const referencial = conTotal ? montos.at(-2)! : montos.at(-1)!;
    if (fuentes.length >= (conTotal ? 2 : 3) && noPromedia(fuentes, referencial)) {
      mejor = { fuentes, referencial, total: conTotal ? montos.at(-1)! : null, estado: "no_promedia" };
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
/** Números de proceso que cita el documento: "ID N° 466596", "ID 466.596", "1D 455141". */
export function idsCitadosEn(paginas: { renglones: { texto: string }[] }[]): number[] {
  const ids = new Set<number>();
  for (const { renglones } of paginas) {
    for (const r of renglones) {
      for (const m of r.texto.matchAll(/\b[1lI]?[1lI]D\s*(?:N[°º*?']?\s*)?(\d{3})\.?(\d{3})\b/g)) ids.add(Number(m[1] + m[2]));
    }
  }
  return [...ids];
}

export function leerDictamen(paginas: { pagina: number; renglones: Renglon[] }[], idsConocidos: Iterable<number> = []): FilaDictamen[] {
  const out: FilaDictamen[] = [];
  // Números de proceso: los que cita el documento ("ID N° 466596", "ID 466.596") y los que pasa quien
  // llama (por ejemplo, los archivos "ID 466596.pdf" de la carpeta). En la columna de adjudicados a veces
  // viene solo el número, y no es un precio.
  const ids = new Set([...idsConocidos, ...idsCitadosEn(paginas)]);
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
  return quitarColumnaCopia(out);
}

const COMPROBADA = new Set<EstadoFila>(["valida", "reparada", "promedio"]);

/**
 * Hay planillas que empiezan con el precio de la propia convocante, que es el referencial copiado
 * (Policía, 464541: "Planilla de especificaciones técnicas y precios" a la izquierda y el cálculo del
 * promedio a la derecha). Esa columna no es una fuente. Se quita la primera columna si es igual al
 * referencial en el 90 % de las filas comprobadas, otra columna también lo es, y sin ella el promedio
 * sigue cerrando. Con una sola columna igual al referencial no se toca: es justamente lo que busca B10.
 */
export function quitarColumnaCopia(filas: FilaDictamen[]): FilaDictamen[] {
  const comprobadas = filas.filter((f) => COMPROBADA.has(f.estado) && f.fuentes.length >= 3);
  const cuenta = new Map<number, number>();
  for (const f of comprobadas) cuenta.set(f.fuentes.length, (cuenta.get(f.fuentes.length) ?? 0) + 1);
  const n = [...cuenta.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
  if (!n) return filas;
  const del = comprobadas.filter((f) => f.fuentes.length === n);
  const igual = (k: number) => del.filter((f) => f.fuentes[k] === f.referencial).length / del.length;
  const otra = Array.from({ length: n - 1 }, (_, k) => igual(k + 1)).some((x) => x >= 0.9);
  const cierra = del.filter((f) => {
    const resto = f.fuentes.slice(1);
    return Math.abs(resto.reduce((s, x) => s + x, 0) / resto.length - f.referencial) <= 1;
  }).length / del.length;
  if (igual(0) < 0.9 || !otra || cierra < 0.9) return filas;
  return filas.map((f) => {
    if (f.fuentes.length !== n || f.fuentes[0] !== f.referencial) return f;
    const fuentes = f.fuentes.slice(1);
    if (f.estado === "no_promedia") return noPromedia(fuentes, f.referencial) ? { ...f, fuentes } : { ...f, fuentes, estado: "invalida" as const };
    if (!COMPROBADA.has(f.estado)) return { ...f, fuentes };
    const v = f.total !== null ? validarFila(f.cantidad, fuentes, f.referencial, f.total) : null;
    const media = fuentes.reduce((s, x) => s + x, 0) / fuentes.length;
    const estado: EstadoFila = v?.estado === "valida" ? "valida" : Math.abs(media - f.referencial) <= 1 ? "promedio" : noPromedia(fuentes, f.referencial) ? "no_promedia" : "invalida";
    return { ...f, fuentes, estado, correccion: undefined };
  });
}

/**
 * Nombres de las fuentes en el encabezado de la planilla: el renglón con "PROMEDIO" (o "COSTO FINAL")
 * y, antes, un grupo de palabras por columna, separados por espacios anchos (ANNP, 474763:
 * "Ítem Descripción de bien, obra o servicio JEROVIAPY LEMURIA FENAR PROMEDIO DE LOS TRES").
 * Se descartan los grupos de palabras de encabezado. Devuelve los últimos `columnas` nombres antes del
 * promedio, o null si no alcanzan.
 */
const DE_ENCABEZADO = /^(item|ítem|n[°º]?|descripci[oó]n|del?|bien|bienes|obras?|o|y|servicios?|c[oó]digo|cat[aá]logo|u\.?m\.?|unidad|medida|cant\.?|cantidad|precios?|unitarios?|totale?s?|referencial|referenciales|rubro|especificaciones|t[eé]cnicas|la|los|las|el|con|en|a|potenciales|oferentes?|presupuestos?|municipalidades|organismos|entidades|conforme|adjudicados?|propia|convocante|datos|publicados|sistema|informaci[oó]n|contrataciones|p[uú]blicas|a[nñ]o|,)$/i;

export function nombresDeColumnas(paginas: { renglones: Renglon[] }[], columnas: number): string[] | null {
  if (columnas < 1) return null;
  for (const { renglones } of paginas) {
    for (const fila of filasPorAltura(renglones)) {
      const ps = fila.flatMap((r) => r.palabras).sort((a, b) => a.x - b.x);
      const iProm = ps.findIndex((p) => /promedio|costo\s*final/i.test(p.texto) || (/^costo$/i.test(p.texto)));
      if (iProm < 1) continue;
      const alto = ps.reduce((s, p) => s + p.alto, 0) / ps.length;
      const grupos: string[][] = [];
      for (let i = 0; i < iProm; i++) {
        const p = ps[i], prev = ps[i - 1];
        if (!prev || p.x - (prev.x + prev.ancho) > 1.5 * alto) grupos.push([]);
        grupos.at(-1)!.push(limpiar(p.texto));
      }
      const nombres = grupos
        .map((g) => g.filter((w) => w && !DE_ENCABEZADO.test(w.replace(/[,.;:]+$/, ""))).join(" ").trim())
        .filter((n) => /\p{L}{2,}/u.test(n));
      const ultimos = nombres.slice(-columnas);
      // Nombres repetidos o sin letras propias son rótulos partidos, no fuentes.
      if (nombres.length >= columnas && new Set(ultimos.map((n) => n.toUpperCase())).size === columnas) return ultimos;
    }
  }
  return null;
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
  /** Filas en que el "promedio" declarado es exactamente una fuente y no es el promedio (estado "no_promedia"). */
  noPromedia: number;
  /** Por columna: en cuántas de esas filas el referencial es el precio de esa fuente. */
  igualNoPromedia: number[];
  /**
   * Fuentes que salen de otra: la diferencia o el cociente con otra columna es el mismo en muchas filas
   * con precios distintos (Policía, 464541: CR es el contrato de Lemuria + 50 Gs y CMGV + 100 Gs; ANNP,
   * 474763: Jeroviapy es Fenar × 0,875 y Lemuria Fenar × 0,9167). Columnas desde 0.
   */
  derivadas: FuenteDerivada[];
}

export interface FuenteDerivada {
  columna: number;
  base: number;
  tipo: "diferencia" | "factor";
  /** Lo que se suma (en Gs) o el factor (redondeado a 4 decimales). */
  valor: number;
  filas: number;
  de: number;
}

/** Al menos tantas filas, y esta parte de las filas comparadas, para decir que una fuente sale de otra. */
const MIN_FILAS_DERIVADA = 8;
const MIN_PARTE_DERIVADA = 0.3;

export function fuentesDerivadas(filas: FilaDictamen[], columnas: number): FuenteDerivada[] {
  const del = filas.filter((f) => f.fuentes.length === columnas);
  const out: FuenteDerivada[] = [];
  for (let a = 0; a < columnas; a++) {
    for (let b = 0; b < columnas; b++) {
      if (a === b) continue;
      const pares = del.map((f) => [f.fuentes[a], f.fuentes[b]]).filter(([x, y]) => x > 0 && y > 0 && x !== y);
      if (pares.length < MIN_FILAS_DERIVADA) continue;
      for (const tipo of ["diferencia", "factor"] as const) {
        if (tipo === "diferencia" && b < a) continue; // la diferencia se cuenta una vez por par
        const cuenta = new Map<number, [number, number][]>();
        for (const [x, y] of pares) {
          const v = tipo === "diferencia" ? y - x : Math.round((1e4 * y) / x) / 1e4;
          cuenta.set(v, [...(cuenta.get(v) ?? []), [x, y]]);
        }
        const [mejor] = [...cuenta.entries()].sort((p, q) => q[1].length - p[1].length);
        if (!mejor) continue;
        const [valor, filasV] = mejor;
        // Distintos ítems con el mismo precio no cuentan dos veces, y precios redondos (de a mil) con la
        // misma diferencia pueden ser casualidad: hace falta un precio no redondo en la mitad de los pares
        // (en la Policía, el contrato de Lemuria es redondo, 1.495.000, y los derivados no, 1.495.050).
        const distintos = new Set(filasV.map(([x]) => x)).size;
        const noRedondos = filasV.filter(([x, y]) => x % 1000 !== 0 || y % 1000 !== 0).length;
        if (distintos < MIN_FILAS_DERIVADA || filasV.length / pares.length < MIN_PARTE_DERIVADA || noRedondos < filasV.length / 2) continue;
        if (tipo === "factor" && Math.abs(valor - 1) < 0.001) continue;
        out.push({ columna: b, base: a, tipo, valor, filas: filasV.length, de: pares.length });
      }
    }
  }
  // Una relación por columna: la de más filas. Con una diferencia, b sale de a; con un factor, se
  // queda la que tiene el factor menor que 1 o la diferencia positiva, para no repetirla al revés.
  const porColumna = new Map<number, FuenteDerivada>();
  for (const d of out.sort((p, q) => q.filas - p.filas)) {
    if (d.tipo === "factor" && d.valor > 1 && out.some((e) => e.tipo === "factor" && e.columna === d.base && e.base === d.columna)) continue;
    if (!porColumna.has(d.columna)) porColumna.set(d.columna, d);
  }
  return [...porColumna.values()].sort((p, q) => p.columna - q.columna);
}

/**
 * Señales de una planilla armada a partir de un precio: si el referencial coincide al guaraní con una
 * fuente en casi todas las filas, el "promedio" no promedia nada. Con tres fuentes, eso equivale a que
 * las otras dos estén a la misma distancia por arriba y por abajo.
 */
export function resumirDictamen(filas: FilaDictamen[]): ResumenDictamen {
  const validas = filas.filter((f) => f.estado === "valida" || f.estado === "reparada" || f.estado === "promedio");
  // Columnas: las más frecuentes entre las filas comprobadas o, si no hay, entre las que no promedian.
  const cuenta = new Map<number, number>();
  const base = validas.length ? validas : filas.filter((f) => f.estado === "no_promedia");
  for (const f of base) cuenta.set(f.fuentes.length, (cuenta.get(f.fuentes.length) ?? 0) + 1);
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
  const noProm = filas.filter((f) => f.estado === "no_promedia" && f.fuentes.length === columnas);
  const igualNo = Array(columnas ?? 0).fill(0);
  for (const f of noProm) f.fuentes.forEach((x, i) => { if (x === f.referencial) igualNo[i]++; });
  const derivadas = columnas ? fuentesDerivadas([...validas, ...noProm], columnas) : [];
  return { filas: filas.length, validas: validas.length, columnas, referencialIgualAFuente: igual, simetricas: sim, dispersion,
    noPromedia: noProm.length, igualNoPromedia: igualNo, derivadas };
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
 * Fuentes que el dictamen o la solicitud nombran con su RUC en el mismo renglón: "b) Constructora San
 * Francisco de Francisco Medina con RUC N° 1190525-5" (Yguazú, 459905). Sirve cuando el presupuesto no
 * trae el RUC de quien lo firma (el de Trece trae solo el de la municipalidad) o el OCR lo lee mal.
 */
export function fuentesConRuc(texto: string): { nombre: string; rucs: string[] }[] {
  const out: { nombre: string; rucs: string[] }[] = [];
  for (const linea of texto.split(/\n/)) {
    const m = /^(.*?)\b(?:con\s+|,\s*)R\.?\s*U\.?\s*C\b/i.exec(linea);
    if (!m) continue;
    const rucs = rucsEnTexto(linea.slice(m.index + m[1].length));
    const nombre = m[1].replace(/^\s*[a-z0-9]\)\s*/i, "").replace(/[\s,;:-]+$/, "").trim();
    if (rucs.length && /\p{L}{3,}/u.test(nombre)) out.push({ nombre, rucs });
  }
  return out;
}

/** Palabras que no distinguen a una fuente de otra al buscarla por el nombre en el texto. */
const NO_DISTINGUEN = new Set(["CONSTRUCTORA", "CONSTRUCCIONES", "CONTRUCCIONES", "EMPRESA", "SERVICIOS", "SERVICIO", "INGENIERIA",
  "REPRESENTACIONES", "COMERCIAL", "CORPORACION", "GRUPO", "IMPORT", "PRESUPUESTO", "PRECIOS", "REFERENCIAL", "COTIZACION", "PARAGUAY"]);

/**
 * RUC de una fuente entre los que nombra el texto (`fuentesConRuc`): los de los renglones que
 * contienen alguna palabra propia del nombre de la fuente ("TRECE", "FRANCISCO", "MACRO").
 */
export function rucsParaFuente(nombre: string, citadas: { nombre: string; rucs: string[] }[]): string[] {
  const propias = normalizeName(nombre).split(" ").filter((w) => w.length >= 4 && !NO_DISTINGUEN.has(w));
  if (!propias.length) return [];
  const out = new Set<string>();
  for (const c of citadas) {
    const palabras = new Set(normalizeName(c.nombre).split(" "));
    if (propias.some((w) => palabras.has(w))) for (const r of c.rucs) out.add(r);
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
 * "PRESUPUESTO Y SOLICITUD DE PRESUPUESTO MF CONSTRUCCIONES" → "MF CONSTRUCCIONES",
 * "5. Presupuesto_Trece Representaciones y Servicios_ok" → "Trece Representaciones y Servicios".
 */
export function nombreDePresupuesto(archivo: string): string {
  return archivo
    .replace(/\.(ocr\.)?(txt|json|pdf)$/i, "")
    // "5. Presupuesto_Trece Representaciones y Servicios_ok" (Yguazú, 459905)
    .replace(/_/g, " ")
    .replace(/^\s*\d{1,2}\s*[.)-]\s*/, "")
    .replace(/\s+ok\s*$/i, "")
    .replace(/\b(y\s+)?(solicitud\s+de\s+)?presupuesto\b/gi, " ")
    .replace(/\b(precios?\s+referencia(l|les)?|cotizaci[oó]n)\b/gi, " ")
    .replace(/[\s_-]+$/, "")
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
  /**
   * "ruc": por el RUC del presupuesto o de la solicitud; "nombre": por el nombre, exacto y único (más débil);
   * "palabra": una palabra propia del nombre ("LEMURIA") está en la razón social de una sola empresa (el más débil).
   */
  cruce: "ruc" | "nombre" | "palabra";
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
  const porPalabra = new Map<string, Set<string>>();
  for (const e of empresas) {
    const n = /^(\d+)-\d$/.exec(e.ruc)?.[1];
    if (n) porNumero.set(n, [...(porNumero.get(n) ?? []), e.ruc]);
    for (const nombre of nombresDeEmpresa(e.razon_social)) {
      const s = porNombre.get(nombre) ?? new Set<string>();
      s.add(e.ruc);
      porNombre.set(nombre, s);
      for (const w of new Set(nombre.split(" "))) {
        if (w.length < 5) continue;
        const sp = porPalabra.get(w) ?? new Set<string>();
        sp.add(e.ruc);
        porPalabra.set(w, sp);
      }
    }
  }
  return { porNumero, porNombre, porPalabra };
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
  if (hallados.size === 1) return { ruc: [...hallados][0], cruce: "nombre" };
  if (hallados.size > 1) return null;
  // El encabezado de la planilla trae nombres cortos ("LEMURIA" por Corporación Lemuria S.A.): cada
  // palabra propia del nombre debe estar en la razón social, y una sola empresa debe tenerlas todas.
  const propias = normalizeName(fuente.nombre_fuente).split(" ").filter((w) => w.length >= 5 && !PALABRAS_GENERICAS.has(w));
  if (!propias.length) return null;
  let comunes = null as Set<string> | null;
  for (const w of propias) {
    const s: Set<string> = indice.porPalabra.get(w) ?? new Set<string>();
    comunes = comunes ? new Set([...comunes].filter((r: string) => s.has(r))) : s;
  }
  return comunes && comunes.size === 1 ? { ruc: [...comunes][0], cruce: "palabra" } : null;
}

/** Palabras que no identifican a una empresa: no sirven para el cruce por palabra. */
const PALABRAS_GENERICAS = new Set(["CONSTRUCCIONES", "CONTRUCCIONES", "CONSTRUCTORA", "INGENIERIA", "EMPRESA", "EMPRENDIMIENTOS", "SERVICIOS",
  "IMPORT", "IMPORTADORA", "COMERCIAL", "CORPORACION", "GRUPO", "INSUMOS", "CONSULTORIA", "INVERSIONES", "SOCIEDAD", "ANONIMA",
  "PARAGUAY", "CONTRATO", "PRESUPUESTO", "PRECIOS", "REFERENCIAL", "REFERENCIALES", "POLICIA", "COTIZACION"]);
