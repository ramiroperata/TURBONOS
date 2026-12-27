/**
 * Dónde está un múltiplo contra su propia historia. Dos reglas para no usar en una rueda lo que todavía no se sabía:
 *
 * - El balance es el último presentado hasta esa rueda, por su fecha de presentación y no por la de cierre.
 * - En las que ajustan por inflación (NIC 29), el balance se lleva de su cierre a esa rueda con el último IPC ya publicado.
 *
 * En las de moneda funcional dólar, el precio va al CCL de la rueda y el balance queda en dólares. Los múltiplos son los
 * mismos de la ficha (`multiples.ts`): el último punto de la historia es el número de la tarjeta.
 */
import { quantile } from "@/engine/portfolio/risk";
import type { EquityModel } from "@/types/equityData";
import type { FundamentalBase } from "./fundamentals";
import { computeMultiples, marketCapIn } from "./multiples";

/** Un balance con lo que piden los múltiplos. Millones, en dólares o en pesos del cierre. Los resultados, de 12 meses. */
export interface ValuationReport {
  closeISO: string;
  /** Cuándo se presentó en la CNV o en la SEC: desde ese día se conoce. */
  filedISO: string;
  /** En acciones de hoy, como el precio. */
  sharesM: number | null;
  netIncomeOwners: number | null;
  equityOwners: number | null;
  /** Lo que cobra antes que la acción: otros socios de las controladas y acciones preferidas. */
  minorityInterest: number | null;
  netDebt: number | null;
  ebitda: number | null;
  associates?: number | null;
}

export type BandMultiple = "pe" | "evEbitda" | "pb";

export interface MultiplePoint extends Record<BandMultiple, number | null> {
  date: string;
  /** El cierre del balance que se conocía ese día. null: ninguno todavía. */
  closeISO: string | null;
}

/**
 * El INDEC publica el IPC de un mes entre el 10 y el 15 del siguiente. Desde el 16 lo usa el CER, así que ese día ya está
 * publicado siempre.
 */
const IPC_KNOWN_DAY = 16;

/** El último mes (YYYY-MM) con IPC publicado en una fecha. */
export function publishedIpcMonth(dateISO: string): string {
  const [year, month, day] = dateISO.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1 - (day >= IPC_KNOWN_DAY ? 1 : 2), 1)).toISOString().slice(0, 7);
}

/** El último balance presentado hasta esa fecha. `reports`, del cierre más viejo al más nuevo. */
export const reportKnownAt = (reports: readonly ValuationReport[], dateISO: string): ValuationReport | null =>
  reports.findLast((r) => r.filedISO <= dateISO) ?? null;

export interface MultipleHistoryInput {
  model: EquityModel;
  /** ARS: el balance ajusta por inflación y el precio va en pesos. */
  base: FundamentalBase;
  reports: readonly ValuationReport[];
  /** IPC por mes. Solo para la base ARS. */
  ipc: Readonly<Record<string, number>>;
  dates: readonly string[];
  /** Precio de cada rueda, ajustado por splits y sin los dividendos. */
  prices: ReadonlyArray<number | null>;
  /** Pesos por dólar de cada rueda. Sin esto el precio ya está en la moneda del balance. */
  ccl?: ReadonlyArray<number | null>;
}

/** Cuánto suben los pesos del cierre hasta el último IPC publicado en la rueda. null: falta el índice. */
function inflationSince(closeISO: string, dateISO: string, ipc: Readonly<Record<string, number>>, lastMonth: string): number | null {
  const close = closeISO.slice(0, 7);
  const published = [publishedIpcMonth(dateISO), lastMonth].sort()[0];
  // Si se presentó antes de que saliera el IPC de su propio cierre, ya está en pesos de ese mes.
  if (published <= close) return 1;
  const factor = ipc[published] / ipc[close];
  return Number.isFinite(factor) ? factor : null;
}

/** Los múltiplos de cada rueda con precio. Los que no se pueden calcular van en null: nunca se rellenan. */
export function multipleHistory({ model, base, reports, ipc, dates, prices, ccl }: MultipleHistoryInput): MultiplePoint[] {
  const lastMonth = Object.keys(ipc).sort().at(-1) ?? "";
  return dates.flatMap((date, i): MultiplePoint[] => {
    const price = prices[i] ?? null;
    if (price === null) return [];
    const report = reportKnownAt(reports, date);
    const scale = !report ? null : base === "ARS" ? inflationSince(report.closeISO, date, ipc, lastMonth) : 1;
    if (!report || scale === null) return [{ date, closeISO: report?.closeISO ?? null, pe: null, pb: null, evEbitda: null }];
    const at = (value: number | null | undefined) => (value == null ? null : value * scale);
    const { pe, pb, evEbitda } = computeMultiples({
      model,
      marketCap: marketCapIn(base, { priceArs: price, sharesM: report.sharesM, ccl: ccl ? (ccl[i] ?? null) : 1 }),
      netIncomeOwners: at(report.netIncomeOwners),
      equityOwners: at(report.equityOwners),
      minorityInterest: at(report.minorityInterest),
      netDebt: at(report.netDebt),
      ebitda: at(report.ebitda),
      associates: at(report.associates),
    });
    return [{ date, closeISO: report.closeISO, pe: pe.value, pb: pb.value, evEbitda: evEbitda.value }];
  });
}

/** Con menos de un año de ruedas, un percentil no dice nada de la historia. */
export const MIN_SESSIONS = 250;

export interface Band {
  p10: number;
  p25: number;
  p50: number;
  p75: number;
  p90: number;
  /** Las ruedas con el múltiplo positivo: las de pérdida o sin dato no cuentan. */
  validSessions: number;
  sessions: number;
  /** La primera y la última que cuentan. */
  startISO: string;
  endISO: string;
  /** El de la última rueda. null: ese día no se puede calcular. */
  current: number | null;
  /** En qué porcentaje de las ruedas estuvo por debajo del actual, de 0 a 100. */
  currentPercentile: number | null;
}

/** null: menos de un año de ruedas. */
export function bandOf(points: readonly MultiplePoint[], key: BandMultiple, fromISO: string): Band | null {
  const inside = points.filter((p) => p.date >= fromISO);
  const valid = inside.flatMap((p) => (p[key] !== null && p[key] > 0 ? [{ date: p.date, value: p[key] }] : []));
  if (valid.length < MIN_SESSIONS) return null;
  const values = valid.map((p) => p.value);
  const at = (p: number) => quantile(values, p)!;
  const last = inside.at(-1)![key];
  const current = last !== null && last > 0 ? last : null;
  return {
    p10: at(0.1),
    p25: at(0.25),
    p50: at(0.5),
    p75: at(0.75),
    p90: at(0.9),
    validSessions: valid.length,
    sessions: inside.length,
    startISO: valid[0].date,
    endISO: valid.at(-1)!.date,
    current,
    currentPercentile: current === null ? null : (values.filter((v) => v < current).length / values.length) * 100,
  };
}

export interface DateRange {
  from: string;
  to: string;
}

/** Desde esta brecha, el CCL de la rueda mide el control de cambios tanto como a la empresa. */
export const WIDE_GAP = 0.2;
/** Unas ruedas sueltas por debajo no parten el tramo. */
const MERGE_SESSIONS = 10;

/** Los tramos con el CCL a más de 20% del A3500. Una rueda sin alguno de los dos no abre ni cierra ninguno. */
export function cepoRanges(dates: readonly string[], ccl: ReadonlyArray<number | null>, official: ReadonlyArray<number | null>): DateRange[] {
  const ranges: DateRange[] = [];
  let calm = Infinity;
  dates.forEach((date, i) => {
    const [free, bank] = [ccl[i] ?? null, official[i] ?? null];
    if (free === null || bank === null || !(bank > 0)) return;
    if (free / bank - 1 <= WIDE_GAP) {
      calm++;
      return;
    }
    const open = ranges.at(-1);
    if (open && calm <= MERGE_SESSIONS) open.to = date;
    else ranges.push({ from: date, to: date });
    calm = 0;
  });
  return ranges;
}

// ---------------------------------------------------------------------------
// Ventanas y texto
// ---------------------------------------------------------------------------

export const BAND_YEARS = [3, 5, 10] as const;
export type BandYears = (typeof BAND_YEARS)[number];

export const windowStart = (endISO: string, years: number): string => {
  const [year, month, day] = endISO.split("-").map(Number);
  return new Date(Date.UTC(year - years, month - 1, day)).toISOString().slice(0, 10);
};

/** Las ventanas que agregan algo: una más larga va solo si la historia pasa de la anterior. */
export function windowsOf(points: readonly MultiplePoint[], longest: BandYears): BandYears[] {
  const [first, last] = [points.find((p) => p.pe !== null || p.pb !== null || p.evEbitda !== null), points.at(-1)];
  if (!first || !last) return [BAND_YEARS[0]];
  return BAND_YEARS.filter((years, i) => years <= longest && (i === 0 || first.date < windowStart(last.date, BAND_YEARS[i - 1])));
}

/** La historia puede empezar unos días después de la ventana sin que falte nada. */
const COMPLETE_WITHIN_DAYS = 45;

/** Si la historia cubre la ventana. Si no, hay que decir desde cuándo va. */
export const coversWindow = (band: Pick<Band, "startISO">, fromISO: string): boolean =>
  Date.parse(band.startISO) - Date.parse(fromISO) <= COMPLETE_WITHIN_DAYS * 86_400_000;

/** El percentil en palabras. Es una posición contra su historia: no dice si el precio está bien o mal. */
export function percentileText({ currentPercentile }: Pick<Band, "currentPercentile">, period: string): string | null {
  // Se redondea para abajo: "el 100%" sería más alto que él mismo.
  return currentPercentile === null ? null : `Más alto que en el ${Math.floor(currentPercentile)}% de las ruedas ${period}`;
}
