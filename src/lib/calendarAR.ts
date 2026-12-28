import { addDays, format, parseISO } from "date-fns";

/**
 * Feriados nacionales, trasladables, puentes turísticos y asuetos bancarios/BYMA
 * de la República Argentina (2022–2030). De ella dependen los rezagos del CER y la
 * liquidación: un cambio va con su fuente y con la huella nueva en el test. Desde 2031 ver
 * getHolidaysForYear.
 *
 * El 24/12, el 31/12 y el 6/11 (Día del Bancario) tampoco lo son. Van en la tabla porque el BCRA no
 * publica ese día ni el A3500 ni las tasas y BYMA no liquida, aunque los bancos atiendan. Los años
 * 2022 a 2026 coinciden, día por día, con las fechas en que el BCRA publicó el A3500.
 *
 * El Jueves Santo no es feriado de la Ley 27.399, pero no hay bancos ni mercado (listado de
 * feriados bancarios del BCRA) y el Tesoro no lo cuenta en los 10 días hábiles del CER.
 * Formato ISO: YYYY-MM-DD.
 */
export const ARG_HOLIDAYS_SET: ReadonlySet<string> = new Set<string>([
  // 2022 (incluye Censo Nacional 18/05/2022)
  "2022-01-01",
  "2022-02-28",
  "2022-03-01",
  "2022-03-24",
  "2022-04-02",
  "2022-04-14", // Jueves Santo
  "2022-04-15",
  "2022-05-01",
  "2022-05-18",
  "2022-05-25",
  "2022-06-17",
  "2022-06-20",
  "2022-07-09",
  "2022-08-15",
  "2022-09-02", // Feriado nacional (Decreto 573/2022)
  "2022-10-07",
  "2022-10-10",
  "2022-11-21",
  "2022-12-08",
  "2022-12-09",
  "2022-12-24",
  "2022-12-25",
  "2022-12-31",

  // 2023
  "2023-01-01",
  "2023-02-20",
  "2023-02-21",
  "2023-03-24",
  "2023-04-02",
  "2023-04-06", // Jueves Santo
  "2023-04-07",
  "2023-05-01",
  "2023-05-25",
  "2023-05-26",
  "2023-06-19",
  "2023-06-20",
  "2023-07-09",
  "2023-08-21",
  "2023-10-13",
  "2023-10-16",
  "2023-11-06", // Día del Bancario
  "2023-11-20",
  "2023-12-08",
  "2023-12-24",
  "2023-12-25",
  "2023-12-31",

  // 2024
  "2024-01-01",
  "2024-02-12",
  "2024-02-13",
  "2024-03-24",
  "2024-03-28", // Jueves Santo
  "2024-03-29",
  "2024-04-01",
  "2024-04-02",
  "2024-05-01",
  "2024-05-25",
  "2024-06-17",
  "2024-06-20",
  "2024-06-21",
  "2024-07-09",
  "2024-08-17",
  "2024-10-11",
  "2024-11-06", // Día del Bancario
  "2024-11-18",
  "2024-12-08",
  "2024-12-24",
  "2024-12-25",
  "2024-12-31",

  // 2025
  "2025-01-01",
  "2025-03-03",
  "2025-03-04",
  "2025-03-24",
  "2025-04-02",
  "2025-04-17", // Jueves Santo
  "2025-04-18",
  "2025-05-01",
  "2025-05-02",
  "2025-05-25",
  "2025-06-16",
  "2025-06-20",
  "2025-07-09",
  "2025-08-15",
  "2025-10-10",
  "2025-11-06", // Día del Bancario
  "2025-11-21",
  "2025-11-24",
  "2025-12-08",
  "2025-12-24",
  "2025-12-25",
  "2025-12-31",

  // 2026
  "2026-01-01",
  "2026-02-16",
  "2026-02-17",
  "2026-03-23",
  "2026-03-24",
  "2026-04-02",
  "2026-04-03",
  "2026-05-01",
  "2026-05-25",
  "2026-06-15",
  "2026-06-20",
  "2026-07-09",
  "2026-07-10",
  "2026-08-17",
  "2026-10-12",
  "2026-11-06", // Día del Bancario
  "2026-11-09", // Visita del Papa: feriado nacional el 9 y bancario el 10 (BCRA, Com. A 8487)
  "2026-11-10",
  "2026-11-23",
  "2026-12-07",
  "2026-12-08",
  "2026-12-24",
  "2026-12-25",
  "2026-12-31",

  // 2027
  "2027-01-01",
  "2027-02-08",
  "2027-02-09",
  "2027-03-24",
  "2027-03-25", // Jueves Santo
  "2027-03-26",
  "2027-04-02",
  "2027-05-01",
  "2027-05-25",
  "2027-06-21", // Güemes (17/6 jueves → lunes siguiente, Ley 27.399)
  "2027-06-20",
  "2027-07-09",
  "2027-08-16",
  "2027-10-11",
  "2027-12-08",
  "2027-12-24",
  "2027-12-25",
  "2027-12-31",

  // 2028
  "2028-01-01",
  "2028-02-28",
  "2028-02-29",
  "2028-03-24",
  "2028-04-02",
  "2028-04-13", // Jueves Santo
  "2028-04-14",
  "2028-05-01",
  "2028-05-25",
  "2028-06-17",
  "2028-06-20",
  "2028-07-09",
  "2028-08-21",
  "2028-10-16", // Diversidad Cultural (12/10 jueves → lunes siguiente)
  "2028-11-06", // Día del Bancario
  "2028-11-20",
  "2028-12-08",
  "2028-12-24",
  "2028-12-25",
  "2028-12-31",

  // 2029
  "2029-01-01",
  "2029-02-12",
  "2029-02-13",
  "2029-03-24",
  "2029-03-29", // Jueves Santo
  "2029-03-30",
  "2029-04-02",
  "2029-05-01",
  "2029-05-25",
  "2029-06-17",
  "2029-06-20",
  "2029-07-09",
  "2029-08-20", // San Martín (17/8 viernes → lunes siguiente)
  "2029-10-15", // Diversidad Cultural (12/10 viernes → lunes siguiente)
  "2029-11-06", // Día del Bancario
  "2029-11-19",
  "2029-12-08",
  "2029-12-24",
  "2029-12-25",
  "2029-12-31",

  // 2030
  "2030-01-01",
  "2030-03-04",
  "2030-03-05",
  "2030-03-24",
  "2030-04-02",
  "2030-04-18", // Jueves Santo
  "2030-04-19",
  "2030-05-01",
  "2030-05-25",
  "2030-06-17",
  "2030-06-20",
  "2030-07-09",
  "2030-08-17",
  "2030-11-06", // Día del Bancario
  "2030-11-18",
  "2030-12-08",
  "2030-12-24",
  "2030-12-25",
  "2030-12-31",
]);

// ---------------------------------------------------------------------------
// Aritmética de fechas con enteros (días desde 1970-01-01 UTC).
//
// Las funciones de este módulo se llaman miles de veces por cada recálculo de
// la cartera (cada tick de precios). Parsear y formatear con date-fns día por
// día era ~80% del CPU del pipeline, así que trabajamos con números de día y
// una tabla de días hábiles acumulados construida una sola vez.
// ---------------------------------------------------------------------------

const MS_PER_DAY = 86_400_000;
const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

// Las mismas fechas (liquidación, pagos, cortes de mes) se convierten miles de veces por recálculo.
const DAY_NUM_CACHE_LIMIT = 20_000;
const dayNumCache = new Map<string, number>();

/** Número de día UTC para una fecha ISO YYYY-MM-DD, o NaN si no es válida. */
export function isoToDayNum(isoDate: string): number {
  const hit = dayNumCache.get(isoDate);
  if (hit !== undefined) return hit;
  const dayNum = parseDayNum(isoDate);
  if (dayNumCache.size >= DAY_NUM_CACHE_LIMIT) dayNumCache.clear();
  dayNumCache.set(isoDate, dayNum);
  return dayNum;
}

function parseDayNum(isoDate: string): number {
  const m = ISO_DATE_RE.exec(isoDate);
  if (!m) return NaN;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const t = Date.UTC(y, mo - 1, d);
  const check = new Date(t);
  // Rechaza fechas inexistentes (ej. 2027-02-30), igual que parseISO.
  if (check.getUTCMonth() !== mo - 1 || check.getUTCDate() !== d) return NaN;
  return Math.round(t / MS_PER_DAY);
}

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

/** Fecha ISO YYYY-MM-DD para un número de día UTC. */
export function dayNumToIso(dayNum: number): string {
  const dt = new Date(dayNum * MS_PER_DAY);
  return `${dt.getUTCFullYear()}-${pad2(dt.getUTCMonth() + 1)}-${pad2(dt.getUTCDate())}`;
}

/** 0 = domingo … 6 = sábado (1970-01-01 fue jueves). */
function dayOfWeek(dayNum: number): number {
  return (((dayNum + 4) % 7) + 7) % 7;
}

const HOLIDAY_DAY_NUMS: ReadonlySet<number> = new Set(
  Array.from(ARG_HOLIDAYS_SET, isoToDayNum).filter((n) => Number.isFinite(n))
);

// ---------------------------------------------------------------------------
// Feriados algorítmicos desde 2031 (Ley 27.399).
//
// Hasta 2030 manda la tabla fija de arriba (publicada, con puentes y asuetos). Desde
// 2031 se generan por año, de forma determinística:
// - Inamovibles: 1/1, 24/3, 2/4, 1/5, 25/5, 20/6, 9/7, 8/12 y 25/12.
// - Religiosos móviles: lunes y martes de Carnaval (Pascua − 48 y − 47 días) y Viernes
//   Santo (Pascua − 2), con el Domingo de Pascua por Butcher-Meeus.
// - Trasladables (art. 6): 17/6, 17/8, 12/10 y 20/11. Martes y miércoles pasan al lunes
//   anterior; jueves y viernes, al lunes siguiente; sábado y domingo no se trasladan.
//
// - Jueves Santo (Pascua − 3): día no laborable, sin bancos ni mercado.
// - Días fijos sin liquidación: 6/11, 24/12 y 31/12. No son feriados de la ley, pero todos los
//   años el BCRA no publica tasas ni A3500 y BYMA no liquida (están en toda la tabla
//   2022–2030); asumirlos mantiene la continuidad de los lags de 10 hábiles y de las
//   fechas de registro de los pagos de principios de enero.
//
// Los feriados puente turísticos dependen de un decreto anual, así que después de 2030
// no se asumen.
// ---------------------------------------------------------------------------

/** Primer año que se genera por algoritmo en lugar de la tabla fija. */
export const ALGORITHMIC_HOLIDAYS_FROM_YEAR = 2031;

const FIXED_TABLE_LAST_DAY = isoToDayNum(`${ALGORITHMIC_HOLIDAYS_FROM_YEAR - 1}-12-31`);

const INAMOVIBLES_MMDD = ["01-01", "03-24", "04-02", "05-01", "05-25", "06-20", "07-09", "12-08", "12-25"];
const TRASLADABLES_MMDD = ["06-17", "08-17", "10-12", "11-20"];
/** Días sin liquidación que se repiten todos los años (no son de la Ley 27.399). */
const NO_SETTLEMENT_MMDD = ["11-06", "12-24", "12-31"];

/** Desplazamiento en días según el día de la semana (0 = domingo), art. 6 Ley 27.399. */
const TRASLADO_OFFSET_BY_DOW: readonly number[] = [0, 0, -1, -2, 4, 3, 0];

/** Domingo de Pascua (calendario gregoriano) por el algoritmo de Butcher-Meeus. */
export function easterSundayISO(year: number): string {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return `${year}-${pad2(month)}-${pad2(day)}`;
}

/** Fecha efectiva de un feriado trasladable según el art. 6 de la Ley 27.399. */
export function applyTrasladoLey27399(isoDate: string): string {
  const n = isoToDayNum(isoDate);
  if (!Number.isFinite(n)) return isoDate;
  return dayNumToIso(n + TRASLADO_OFFSET_BY_DOW[dayOfWeek(n)]);
}

function generateHolidaysForYear(year: number): Set<string> {
  const out = new Set<string>();
  for (const mmdd of INAMOVIBLES_MMDD) out.add(`${year}-${mmdd}`);
  const easter = isoToDayNum(easterSundayISO(year));
  out.add(dayNumToIso(easter - 48)); // lunes de Carnaval
  out.add(dayNumToIso(easter - 47)); // martes de Carnaval
  out.add(dayNumToIso(easter - 3)); // Jueves Santo
  out.add(dayNumToIso(easter - 2)); // Viernes Santo
  for (const mmdd of TRASLADABLES_MMDD) out.add(applyTrasladoLey27399(`${year}-${mmdd}`));
  for (const mmdd of NO_SETTLEMENT_MMDD) out.add(`${year}-${mmdd}`);
  return out;
}

const holidaysByYearCache = new Map<number, ReadonlySet<string>>();
const holidayDayNumsByYearCache = new Map<number, ReadonlySet<number>>();

/**
 * Feriados de un año como fechas ISO. Hasta 2030 es la tabla fija (vacía antes de 2022);
 * desde 2031, el generador de la Ley 27.399. Cacheado por año.
 */
export function getHolidaysForYear(year: number): ReadonlySet<string> {
  const cached = holidaysByYearCache.get(year);
  if (cached) return cached;
  let set: Set<string>;
  if (year >= ALGORITHMIC_HOLIDAYS_FROM_YEAR) {
    set = generateHolidaysForYear(year);
  } else {
    const prefix = `${year}-`;
    set = new Set(Array.from(ARG_HOLIDAYS_SET).filter((iso) => iso.startsWith(prefix)));
  }
  holidaysByYearCache.set(year, set);
  return set;
}

function getGeneratedHolidayDayNums(year: number): ReadonlySet<number> {
  const cached = holidayDayNumsByYearCache.get(year);
  if (cached) return cached;
  const set = new Set(Array.from(getHolidaysForYear(year), isoToDayNum));
  holidayDayNumsByYearCache.set(year, set);
  return set;
}

function isHolidayDayNum(dayNum: number): boolean {
  if (dayNum <= FIXED_TABLE_LAST_DAY) return HOLIDAY_DAY_NUMS.has(dayNum);
  const year = new Date(dayNum * MS_PER_DAY).getUTCFullYear();
  return getGeneratedHolidayDayNums(year).has(dayNum);
}

function isBusinessDayNum(dayNum: number): boolean {
  const dow = dayOfWeek(dayNum);
  if (dow === 0 || dow === 6) return false;
  return !isHolidayDayNum(dayNum);
}

// Tabla de días hábiles acumulados: CUM[i] = hábiles en [TABLE_START, TABLE_START + i].
// Cubre 1990–2100; fuera de ese rango se cuenta con un bucle entero.
const TABLE_START = isoToDayNum("1990-01-01");
const TABLE_END = isoToDayNum("2100-12-31");
let cumulativeBusinessDays: Uint32Array | null = null;

function getCumulativeTable(): Uint32Array {
  if (cumulativeBusinessDays) return cumulativeBusinessDays;
  const size = TABLE_END - TABLE_START + 1;
  const table = new Uint32Array(size);
  let acc = 0;
  for (let i = 0; i < size; i++) {
    if (isBusinessDayNum(TABLE_START + i)) acc += 1;
    table[i] = acc;
  }
  cumulativeBusinessDays = table;
  return table;
}

// Implementaciones originales con date-fns: solo como respaldo para entradas
// que no son fechas ISO simples, para conservar exactamente el comportamiento.
function toLocalNoonDate(isoDate: string): Date {
  // Parsear al mediodía local evita corrimientos por DST / timezone.
  return parseISO(`${isoDate}T12:00:00`);
}

function toIsoDate(date: Date): string {
  return format(date, "yyyy-MM-dd");
}

/** Igual que `isoToDayNum`, y para lo que no es una fecha ISO simple decide date-fns. */
export function calendarDayNum(isoDate: string): number {
  const dayNum = isoToDayNum(isoDate);
  if (Number.isFinite(dayNum)) return dayNum;
  const date = toLocalNoonDate(isoDate);
  return Math.round(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / MS_PER_DAY);
}

/**
 * Indica si la fecha ISO es un feriado o un día sin liquidación en Argentina.
 */
export function isArgHoliday(isoDate: string): boolean {
  if (ARG_HOLIDAYS_SET.has(isoDate)) return true;
  const year = Number(isoDate.slice(0, 4));
  if (!Number.isInteger(year) || year < ALGORITHMIC_HOLIDAYS_FROM_YEAR) return false;
  return getHolidaysForYear(year).has(isoDate);
}

/**
 * Indica si la fecha ISO es día hábil bursátil en Argentina (lunes a viernes y no feriado).
 */
export function isArgBusinessDay(isoDate: string): boolean {
  const n = isoToDayNum(isoDate);
  if (Number.isFinite(n)) return isBusinessDayNum(n);
  const dow = toLocalNoonDate(isoDate).getDay();
  if (dow === 0 || dow === 6) return false;
  return !isArgHoliday(isoDate);
}

/**
 * Suma (o resta si n < 0) `n` días hábiles argentinos a una fecha ISO.
 */
export function addArgBusinessDays(isoDate: string, n: number): string {
  if (n === 0) return isoDate;
  const step = n > 0 ? 1 : -1;
  let remaining = Math.abs(Math.trunc(n));

  let dayNum = isoToDayNum(isoDate);
  if (Number.isFinite(dayNum)) {
    while (remaining > 0) {
      dayNum += step;
      if (isBusinessDayNum(dayNum)) remaining -= 1;
    }
    return dayNumToIso(dayNum);
  }

  let cursor = toLocalNoonDate(isoDate);
  while (remaining > 0) {
    cursor = addDays(cursor, step);
    if (isArgBusinessDay(toIsoDate(cursor))) remaining -= 1;
  }
  return toIsoDate(cursor);
}

/**
 * Resta `n` días hábiles argentinos a una fecha ISO.
 */
export function subArgBusinessDays(isoDate: string, n: number): string {
  return addArgBusinessDays(isoDate, -n);
}

/** Último día hábil de un mes: ahí vencen los futuros de dólar. */
export function getLastArgBusinessDayOfMonth(year: number, month1To12: number): string {
  return subArgBusinessDays(new Date(Date.UTC(year, month1To12, 1)).toISOString().slice(0, 10), 1);
}

/**
 * Convención Following Business Day: si `isoDate` no es día hábil AR,
 * avanza día a día hasta el primer día hábil inmediato posterior.
 */
export function adjustFollowingBusinessDay(isoDate: string): string {
  let dayNum = isoToDayNum(isoDate);
  if (Number.isFinite(dayNum)) {
    if (isBusinessDayNum(dayNum)) return isoDate;
    do {
      dayNum += 1;
    } while (!isBusinessDayNum(dayNum));
    return dayNumToIso(dayNum);
  }

  let cursor = toLocalNoonDate(isoDate);
  while (!isArgBusinessDay(toIsoDate(cursor))) {
    cursor = addDays(cursor, 1);
  }
  return toIsoDate(cursor);
}

/**
 * Cuenta la cantidad de días hábiles argentinos en el intervalo (startISO, endISO].
 * Devuelve 0 si endISO <= startISO.
 */
export function countArgBusinessDays(startISO: string, endISO: string): number {
  if (endISO <= startISO) return 0;

  const a = isoToDayNum(startISO);
  const b = isoToDayNum(endISO);
  if (Number.isFinite(a) && Number.isFinite(b)) {
    if (b <= a) return 0;
    if (a >= TABLE_START && b <= TABLE_END) {
      const table = getCumulativeTable();
      return table[b - TABLE_START] - table[a - TABLE_START];
    }
    let count = 0;
    for (let d = a + 1; d <= b; d++) {
      if (isBusinessDayNum(d)) count += 1;
    }
    return count;
  }

  let cursor = addDays(toLocalNoonDate(startISO), 1);
  const end = toLocalNoonDate(endISO);
  let count = 0;
  while (cursor <= end) {
    if (isArgBusinessDay(toIsoDate(cursor))) count += 1;
    cursor = addDays(cursor, 1);
  }
  return count;
}

export type MarketSessionAR = "OPEN" | "CLOSED";

/**
 * Apertura y cierre de una rueda común de bonos, letras y ONs en BYMA, en minutos desde la medianoche
 * de Buenos Aires. BYMA, Comunicado 19031, vigente desde el 2/11/2026.
 */
export const MARKET_OPEN_MINUTES_AR = 10 * 60 + 30;
export const MARKET_CLOSE_MINUTES_AR = 17 * 60;

/**
 * Días en que BYMA negocia y no liquida, con el minuto en que cierra. Para la liquidación y los
 * rezagos del CER, TAMAR y A3500 no son hábiles: el BCRA no publica tasas ni tipo de cambio, y lo
 * operado liquida el hábil siguiente. Sin liquidación en el día tampoco hay contado inmediato ni
 * caución.
 *
 * BYMA los define cada año, así que no se suponen: son el 24/12, el 6/11 (Día del Bancario) y, desde
 * fines de 2025, los puentes turísticos. El 31/12 no se negocia.
 */
export const TRADING_ONLY_DAYS: ReadonlyMap<string, number> = new Map([
  ["2024-11-06", MARKET_CLOSE_MINUTES_AR], // Operado de ese día en Data912
  ["2024-12-24", 15 * 60], // BYMA, Comunicado 18674
  ["2025-11-06", MARKET_CLOSE_MINUTES_AR], // Operado de ese día en Data912
  ["2025-11-21", MARKET_CLOSE_MINUTES_AR], // Operado de ese día en Data912
  ["2025-12-24", 15 * 60], // BYMA, Comunicado 18897
  // BYMA, calendario bursátil 2026: tres puentes turísticos y el Día del Bancario.
  ["2026-03-23", MARKET_CLOSE_MINUTES_AR],
  ["2026-07-10", MARKET_CLOSE_MINUTES_AR],
  ["2026-11-06", MARKET_CLOSE_MINUTES_AR],
  ["2026-12-07", MARKET_CLOSE_MINUTES_AR],
  ["2026-12-24", 15 * 60], // BYMA, calendario bursátil 2026; la hora, Infobae del 21/12/2026
]);

const TRADING_ONLY_DAY_NUMS: ReadonlySet<number> = new Set(Array.from(TRADING_ONLY_DAYS.keys(), isoToDayNum));

/** true si ese día se negocia solo a 24 hs, sin contado inmediato ni caución. */
export function isTradingOnlyDay(isoDate: string): boolean {
  return TRADING_ONLY_DAYS.has(isoDate);
}

/** Indica si BYMA negocia ese día. Para liquidar o contar rezagos va `isArgBusinessDay`. */
export function isArgTradingDay(isoDate: string): boolean {
  return isArgBusinessDay(isoDate) || isTradingOnlyDay(isoDate);
}

/** La rueda de `n` ruedas antes de `isoDate`, que no se cuenta. */
export function subArgSessions(isoDate: string, n: number): string {
  let dayNum = isoToDayNum(isoDate);
  if (!Number.isFinite(dayNum)) return subArgBusinessDays(isoDate, n);
  for (let remaining = n; remaining > 0; ) {
    dayNum -= 1;
    if (isBusinessDayNum(dayNum) || TRADING_ONLY_DAY_NUMS.has(dayNum)) remaining -= 1;
  }
  return dayNumToIso(dayNum);
}

/** Minuto en que cierra la rueda de ese día. null si no se negocia. */
export function marketCloseMinutesAR(isoDate: string): number | null {
  return TRADING_ONLY_DAYS.get(isoDate) ?? (isArgBusinessDay(isoDate) ? MARKET_CLOSE_MINUTES_AR : null);
}

/**
 * Acciones, CEDEARs y opciones a 24 hs cierran una hora después que la renta fija desde el 2/11/2026
 * (BYMA, Comunicado 19031). Su contado inmediato sigue hasta las 17:00.
 */
export const EQUITY_CLOSE_MINUTES_AR = 18 * 60;
const EQUITY_LATE_CLOSE_SINCE = "2026-11-02";

/** Minuto en que cierra ese día la rueda de acciones y CEDEARs a 24 hs. null si no se negocia. */
export function equityCloseMinutesAR(isoDate: string): number | null {
  const close = marketCloseMinutesAR(isoDate);
  // Un cierre temprano, como el del 24/12, es el mismo para todos.
  if (close === null || close < MARKET_CLOSE_MINUTES_AR || isoDate < EQUITY_LATE_CLOSE_SINCE) return close;
  return EQUITY_CLOSE_MINUTES_AR;
}

type CloseOf = (isoDate: string) => number | null;

/** Qué parte de la rueda pasó, de 0 a 1. null con el mercado cerrado. */
function openSessionShare(now: Date, closeOf: CloseOf): number | null {
  const ba = new Date(now.getTime() - 3 * 60 * 60 * 1000);
  const close = closeOf(ba.toISOString().slice(0, 10));
  const minutes = ba.getUTCHours() * 60 + ba.getUTCMinutes();
  if (close === null || minutes < MARKET_OPEN_MINUTES_AR || minutes >= close) return null;
  return (minutes - MARKET_OPEN_MINUTES_AR) / (close - MARKET_OPEN_MINUTES_AR);
}

/**
 * Estado de la rueda en Buenos Aires (UTC−3, sin horario de verano): abierta los días de
 * negociación desde las 10:30 y hasta las 17:00, o antes si BYMA cierra temprano.
 * Pura: el llamador pasa `now`. Es la de renta fija; para acciones y CEDEARs va `getEquitySessionAR`.
 */
export function getMarketSessionAR(now: Date): MarketSessionAR {
  return openSessionShare(now, marketCloseMinutesAR) === null ? "CLOSED" : "OPEN";
}

/** Estado de la rueda de acciones y CEDEARs a 24 hs: abre con la de renta fija y cierra a las 18:00. */
export function getEquitySessionAR(now: Date): MarketSessionAR {
  return openSessionShare(now, equityCloseMinutesAR) === null ? "CLOSED" : "OPEN";
}

/** Qué parte de la rueda pasó, de 0 a 1. Con el mercado cerrado es 1: los precios son de una rueda completa. */
export function getSessionElapsedAR(now: Date): number {
  return openSessionShare(now, marketCloseMinutesAR) ?? 1;
}

/** Lo mismo que `getSessionElapsedAR`, para acciones y CEDEARs. */
export function getEquitySessionElapsedAR(now: Date): number {
  return openSessionShare(now, equityCloseMinutesAR) ?? 1;
}

/**
 * Rueda a la que corresponden los últimos precios: hoy desde que abre; antes, la anterior.
 * Es la fecha de valuación: con la de hoy, el cierre de ayer se descontaría desde el T+1 de hoy
 * y las tasas cortas darían de más hasta la apertura. Vale también para acciones y CEDEARs, que abren a la misma hora.
 */
export function getLatestSessionISO(now: Date): string {
  const ba = new Date(now.getTime() - 3 * 60 * 60 * 1000);
  const iso = ba.toISOString().slice(0, 10);
  const opened = ba.getUTCHours() * 60 + ba.getUTCMinutes() >= MARKET_OPEN_MINUTES_AR;
  return isArgTradingDay(iso) && opened ? iso : subArgSessions(iso, 1);
}
