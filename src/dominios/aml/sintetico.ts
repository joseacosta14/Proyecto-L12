/**
 * Generador de datos AML sintéticos, reproducible por semilla.
 *
 * No hay datos públicos de transacciones bancarias: para probar el dominio se
 * genera una población de fondo (sueldos, pagos a comercios, transferencias
 * entre personas, depósitos de ventas) y se plantan tipologías conocidas, que
 * quedan en `esperado` para medir si los detectores las encuentran.
 *
 * Todo es claramente ficticio y no puede cruzarse con datos reales: nombres
 * "PERSONA SINTÉTICA 0123", documentos y RUC con prefijo SINT-, teléfonos que
 * empiezan con 0000 (no existen en Paraguay), emails en ejemplo.invalid
 * (dominio reservado) y direcciones en "Ciudad Sintética".
 */
type Fila = Record<string, string>;

export interface CasoEsperado {
  tipologia: string;
  /** Detectores que deberían señalarlo. */
  detectores: string[];
  clientes: string[];
  descripcion: string;
}

export interface Sintetico {
  clientes: Fila[];
  cuentas: Fila[];
  movimientos: Fila[];
  esperado: CasoEsperado[];
}

/** PRNG mulberry32: rápido y reproducible. */
export function prng(semilla: number): () => number {
  let a = semilla >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface OpcionesSintetico { semilla?: number; personas?: number; empresas?: number; desde?: string; meses?: number }

const pad = (n: number, w = 4) => String(n).padStart(w, "0");

export function generarSintetico(o: OpcionesSintetico = {}): Sintetico {
  const r = prng(o.semilla ?? 42);
  const nPersonas = o.personas ?? 360, nEmpresas = o.empresas ?? 40, meses = o.meses ?? 6;
  const inicio = Date.parse(`${o.desde ?? "2026-01-01"}T00:00:00Z`);
  const entre = (a: number, b: number) => a + r() * (b - a);
  const entero = (a: number, b: number) => Math.floor(entre(a, b + 1));
  const elegir = <T>(xs: T[]) => xs[Math.floor(r() * xs.length)];
  const monto = (a: number, b: number) => Math.round(entre(a, b) / 1000) * 1000;
  const fecha = (dia: number, hora = entero(8, 18)) => new Date(inicio + dia * 86_400_000 + hora * 3_600_000 + entero(0, 59) * 60_000).toISOString().slice(0, 19);
  const diasTotal = Math.round((Date.UTC(new Date(inicio).getUTCFullYear(), new Date(inicio).getUTCMonth() + meses, 1) - inicio) / 86_400_000);

  const clientes: Fila[] = [], cuentas: Fila[] = [], movimientos: Fila[] = [];
  let nTel = 100_000, nMov = 0, nDir = 0;
  const direcciones = Array.from({ length: Math.round(nPersonas * 0.72) }, () => `Calle Ficticia ${++nDir} N ${entero(100, 9999)}`);
  const cuentasDe = new Map<string, string[]>();

  function cliente(id: string, tipo: "fisica" | "juridica", nombre: string, extra: Partial<Fila> = {}): string {
    const tel = `0000${++nTel}`;
    clientes.push({
      id, tipo, nombre, documento: tipo === "fisica" ? `SINT-${id}` : "", ruc: tipo === "juridica" ? `SINT-${id}-0` : "",
      actividad: tipo === "fisica" ? elegir(["asalariado", "comerciante", "profesional independiente", "estudiante"]) : elegir(["comercio", "servicios", "construcción", "importación"]),
      ingreso_mensual: "", pep: "no", alta: `20${entero(15, 24)}-${pad(entero(1, 12), 2)}-${pad(entero(1, 28), 2)}`,
      telefono: tel, email: r() < 0.5 ? `${id.toLowerCase()}@ejemplo.invalid` : "",
      direccion: tipo === "fisica" ? elegir(direcciones) : `Avenida Sintética ${entero(1, 5000)}`, ciudad: "Ciudad Sintética",
      ...extra,
    });
    return id;
  }
  function cuenta(titular: string | null, extra: Partial<Fila> = {}): string {
    const id = titular ? `CTA-${titular}-${(cuentasDe.get(titular)?.length ?? 0) + 1}` : `EXT-${pad(cuentas.length, 3)}`;
    cuentas.push({ id, titular: titular ?? "", banco: titular ? "Banco Sintético" : elegir(["Banco Externo A", "Banco Externo B", "Banco del Exterior"]), tipo: "caja de ahorro", moneda: "PYG", apertura: `20${entero(15, 24)}-${pad(entero(1, 12), 2)}-${pad(entero(1, 28), 2)}`, ...extra });
    if (titular) cuentasDe.set(titular, [...(cuentasDe.get(titular) ?? []), id]);
    return id;
  }
  const cta = (c: string) => cuentasDe.get(c)![0];
  const transferir = (origen: string, destino: string, m: number, f: string) =>
    movimientos.push({ id: `MOV-${pad(++nMov, 6)}`, tipo: "transferencia", origen, destino, depositante: "", monto: String(m), moneda: "PYG", fecha: f, sucursal: "" });
  const depositar = (depositante: string, destino: string, m: number, f: string) =>
    movimientos.push({ id: `MOV-${pad(++nMov, 6)}`, tipo: "efectivo", origen: "", destino, depositante, monto: String(m), moneda: "PYG", fecha: f, sucursal: `Sucursal ${entero(1, 12)}` });

  // --- Población de fondo ---------------------------------------------------
  const empresas: string[] = [], personas: string[] = [];
  for (let i = 1; i <= nEmpresas; i++) {
    const id = cliente(`J${pad(i)}`, "juridica", `EMPRESA SINTÉTICA ${pad(i, 3)} S.A.`, { ingreso_mensual: String(monto(80e6, 800e6)) });
    cuenta(id);
    if (r() < 0.4) cuenta(id);
    empresas.push(id);
  }
  for (let i = 1; i <= nPersonas; i++) {
    const id = cliente(`F${pad(i)}`, "fisica", `PERSONA SINTÉTICA ${pad(i)}`, { ingreso_mensual: String(monto(2.5e6, 25e6)) });
    cuenta(id);
    if (r() < 0.2) cuenta(id);
    personas.push(id);
  }
  const externas = Array.from({ length: 15 }, () => cuenta(null));
  const ingreso = (id: string) => Number(clientes.find((c) => c.id === id)!.ingreso_mensual);
  const empleador = new Map(personas.map((p) => [p, elegir(empresas)]));

  for (let m = 0; m < meses; m++) {
    const d0 = Math.round((m * diasTotal) / meses);
    for (const p of personas) {
      const act = clientes.find((c) => c.id === p)!.actividad;
      if (act === "asalariado" || act === "profesional independiente" || r() < 0.5) {
        transferir(cta(empleador.get(p)!), cta(p), Math.round(ingreso(p) * entre(0.9, 1)), fecha(d0 + entero(0, 4)));
      }
      for (let k = entero(2, 6); k > 0; k--) transferir(elegir(cuentasDe.get(p)!), elegir(cuentasDe.get(elegir(empresas))!), monto(50e3, 2e6), fecha(d0 + entero(0, 27)));
      if (r() < 0.2) transferir(cta(p), cta(elegir(personas)), monto(100e3, 5e6), fecha(d0 + entero(0, 27)));
      if (r() < 0.3) depositar(p, cta(p), monto(500e3, 10e6), fecha(d0 + entero(0, 27)));
    }
    for (const e of empresas) {
      for (let s = 0; s < 4; s++) depositar(e, elegir(cuentasDe.get(e)!), monto(5e6, 60e6), fecha(d0 + s * 7 + entero(0, 2)));
      for (let k = entero(2, 5); k > 0; k--) transferir(elegir(cuentasDe.get(e)!), elegir(cuentasDe.get(elegir(empresas.filter((x) => x !== e)))!), monto(5e6, 80e6), fecha(d0 + entero(0, 27)));
      if (r() < 0.3) transferir(cta(e), elegir(externas), monto(10e6, 150e6), fecha(d0 + entero(0, 27)));
    }
  }

  // --- Tipologías plantadas -------------------------------------------------
  const esperado: CasoEsperado[] = [];
  const dia = (iso: string) => Math.round((Date.parse(`${iso}T00:00:00Z`) - inicio) / 86_400_000);

  // T1 Pitufeo: cuatro personas depositan en efectivo, justo bajo el umbral, en la cuenta de un tercero; tres viven en la misma dirección.
  const t1 = cliente("T1", "fisica", "PERSONA SINTÉTICA T1", { ingreso_mensual: "5000000", actividad: "comerciante" });
  cuenta(t1);
  const dirPitufos = "Calle Ficticia Pitufos N 77";
  const pitufos = [1, 2, 3, 4].map((i) => cliente(`T1P${i}`, "fisica", `PERSONA SINTÉTICA T1P${i}`, { ingreso_mensual: "3000000", direccion: i <= 3 ? dirPitufos : elegir(direcciones), alta: "2026-02-20" }));
  for (const [i, p] of pitufos.entries()) for (const k of [0, 1]) depositar(p, cta(t1), monto(60e6, 71e6), fecha(dia("2026-03-10") + i + k * 2));
  transferir(cta(t1), elegir(externas), 480e6, fecha(dia("2026-03-17")));
  esperado.push({ tipologia: "pitufeo", detectores: ["L1", "L5"], clientes: [t1, ...pitufos], descripcion: "8 depósitos en efectivo de 4 personas bajo el umbral en 7 días, en la cuenta de un tercero que después transfiere todo afuera." });

  // T2 Estructuración propia: un comerciante deposita en su cuenta cuatro veces bajo el umbral en seis días.
  const t2 = cliente("T2", "fisica", "PERSONA SINTÉTICA T2", { ingreso_mensual: "15000000", actividad: "comerciante" });
  cuenta(t2);
  for (const k of [0, 1, 3, 5]) depositar(t2, cta(t2), monto(64e6, 70e6), fecha(dia("2026-05-04") + k));
  esperado.push({ tipologia: "estructuración", detectores: ["L1", "L4"], clientes: [t2], descripcion: "4 depósitos propios en efectivo de 64 a 70 millones en 6 días." });

  // T3 Ciclo: una empresa manda fondos por tres sociedades de fachada que vuelven a otra cuenta suya; las fachadas comparten teléfono y dirección.
  const t3 = cliente("T3", "juridica", "EMPRESA SINTÉTICA T3 S.A.", { ingreso_mensual: "400000000" });
  cuenta(t3); cuenta(t3);
  const [a3, b3] = cuentasDe.get(t3)!;
  const fachadas = [1, 2, 3].map((i) => cliente(`S${i}`, "juridica", `EMPRESA SINTÉTICA FACHADA S${i} S.R.L.`, { ingreso_mensual: "20000000", telefono: "0000999001", direccion: "Avenida Sintética Fachadas 10", alta: "2025-12-01" }));
  for (const s of fachadas) cuenta(s, { apertura: "2025-12-05" });
  const [s1, s2, s3] = fachadas.map(cta);
  transferir(a3, s1, 300e6, fecha(dia("2026-02-03")));
  transferir(s1, s2, 295e6, fecha(dia("2026-02-05")));
  transferir(s2, s3, 290e6, fecha(dia("2026-02-08")));
  transferir(s3, b3, 285e6, fecha(dia("2026-02-11")));
  transferir(a3, s2, 200e6, fecha(dia("2026-04-06")));
  transferir(s2, s1, 196e6, fecha(dia("2026-04-08")));
  transferir(s1, a3, 190e6, fecha(dia("2026-04-10")));
  for (let k = 0; k < 6; k++) transferir(elegir([s1, s2, s3]), elegir([s1, s2, s3].filter((x) => x !== s1)), monto(40e6, 60e6), fecha(dia("2026-01-15") + k * 20));
  esperado.push({ tipologia: "ciclo por fachadas", detectores: ["L2", "L5", "L7"], clientes: [t3, ...fachadas], descripcion: "Dos ciclos de 300 y 200 millones que vuelven a la empresa por sociedades nuevas que comparten teléfono y dirección." });

  // T4 Mulas: cuentas recién abiertas que reciben de muchas personas y reenvían casi todo al exterior en el día.
  const mulas = [1, 2, 3].map((i) => cliente(`M${i}`, "fisica", `PERSONA SINTÉTICA M${i}`, { ingreso_mensual: "3000000", actividad: "estudiante", alta: "2026-02-01" }));
  for (const m of mulas) {
    cuenta(m, { apertura: "2026-02-01" });
    const destino = elegir(externas);
    const origenes = [...personas].sort(() => r() - 0.5).slice(0, entero(6, 8));
    for (const [k, o] of origenes.entries()) {
      const d = dia("2026-02-15") + k * 6 + entero(0, 2);
      const mm = monto(8e6, 25e6);
      transferir(cta(o), cta(m), mm, fecha(d, 10));
      transferir(cta(m), destino, Math.round(mm * 0.96), fecha(d, 16));
    }
  }
  esperado.push({ tipologia: "cuentas mula", detectores: ["L3", "L4"], clientes: mulas, descripcion: "Cuentas nuevas que reciben de 6 a 8 personas y reenvían el 96 % al exterior el mismo día." });

  // T5 Perfil: una persona con ingreso declarado de 4 millones recibe 350 millones en un mes y los guarda.
  const t5 = cliente("T5", "fisica", "PERSONA SINTÉTICA T5", { ingreso_mensual: "4000000", actividad: "asalariado" });
  cuenta(t5);
  const pagador = elegir(empresas);
  for (const [k, mm] of [120e6, 110e6, 120e6].entries()) transferir(cta(pagador), cta(t5), mm, fecha(dia("2026-05-05") + k * 8));
  esperado.push({ tipologia: "perfil inconsistente", detectores: ["L4"], clientes: [t5], descripcion: "350 millones en un mes contra un ingreso declarado de 4 millones." });

  // T6 PEP: una persona expuesta políticamente recibe pagos de una de las fachadas.
  const t6 = cliente("T6", "fisica", "PERSONA SINTÉTICA T6", { ingreso_mensual: "20000000", actividad: "funcionario público", pep: "si" });
  cuenta(t6);
  for (let k = 0; k < 4; k++) transferir(s3, cta(t6), 60e6, fecha(dia("2026-03-02") + k * 25));
  esperado.push({ tipologia: "PEP con fondos de terceros", detectores: ["L6"], clientes: [t6, "S3"], descripcion: "Una PEP recibe 240 millones de una sociedad de fachada." });

  movimientos.sort((a, b) => a.fecha.localeCompare(b.fecha) || a.id.localeCompare(b.id));
  return { clientes, cuentas, movimientos, esperado };
}

/** Filas a CSV con encabezado (comillas solo cuando hacen falta). */
export function aCsv(filas: Fila[], columnas: string[]): string {
  const q = (s: string) => (/[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
  return [columnas.join(","), ...filas.map((f) => columnas.map((c) => q(f[c] ?? "")).join(","))].join("\n") + "\n";
}

export const COLUMNAS = {
  clientes: ["id", "tipo", "nombre", "documento", "ruc", "actividad", "ingreso_mensual", "pep", "alta", "telefono", "email", "direccion", "ciudad"],
  cuentas: ["id", "titular", "banco", "tipo", "moneda", "apertura"],
  movimientos: ["id", "tipo", "origen", "destino", "depositante", "monto", "moneda", "fecha", "sucursal"],
};
