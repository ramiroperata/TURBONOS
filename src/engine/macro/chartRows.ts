import type { BandProjector } from "@/engine/macro/bandProjection";
import { COMFORTABLE_PCT_OF_BASE, movingAverage, PACE_SESSIONS } from "@/engine/macro/liquidity";
import { lastOnOrBefore } from "@/engine/macro/points";
import type { MacroSeriesPoints } from "@/engine/macro/reservesBridge";
import { addArgBusinessDays } from "@/lib/calendarAR";
import type { MacroPoint } from "@/types/macro";

/** Mediodía UTC: la fecha se lee igual en cualquier huso. */
export const toTimestamp = (dateISO: string) => Date.parse(`${dateISO}T12:00:00Z`);
export const toDateISO = (timestamp: number) => new Date(timestamp).toISOString().slice(0, 10);

/** Primer día de cada mes entre las dos fechas, para las marcas del eje. */
export function monthStarts(fromISO: string, untilISO: string): string[] {
  const out: string[] = [];
  let [year, month] = fromISO.split("-").map(Number);
  for (;;) {
    const first = `${year}-${String(month).padStart(2, "0")}-01`;
    if (first > untilISO) return out;
    if (first >= fromISO) out.push(first);
    month += 1;
    if (month > 12) [year, month] = [year + 1, 1];
  }
}

export interface BandChartRow {
  date: string;
  ts: number;
  official: number | null;
  /** [piso, techo] que publicó el BCRA. */
  published: [number, number] | null;
  /** [piso, techo] estimados. Arranca en el último día publicado para que la línea no se corte. */
  estimated: [number, number] | null;
  /** Futuro que vence ese día. */
  future: number | null;
}

/** Historia del dólar y la banda, y hacia adelante la banda y los futuros hasta el último contrato. */
export function buildBandRows(input: {
  official: readonly MacroPoint[];
  ceiling: readonly MacroPoint[];
  band: BandProjector;
  futures: ReadonlyArray<{ maturityDate: string; settlement: number }>;
  fromISO: string;
}): BandChartRow[] {
  const { official, ceiling, band, futures, fromISO } = input;
  const officialByDate = new Map(official);
  const futureByDate = new Map(futures.filter((f) => f.settlement > 0).map((f) => [f.maturityDate, f.settlement]));
  const lastFuture = [...futureByDate.keys()].sort().at(-1) ?? band.lastPublished;
  const dates = new Set([
    ...ceiling.map(([date]) => date),
    ...officialByDate.keys(),
    ...futureByDate.keys(),
  ]);
  return [...dates]
    .filter((date) => date >= fromISO && date <= (lastFuture > band.lastPublished ? lastFuture : band.lastPublished))
    .sort()
    .map((date) => {
      const at = band.at(date);
      const range = at ? ([at.floor, at.ceiling] as [number, number]) : null;
      return {
        date,
        ts: toTimestamp(date),
        official: officialByDate.get(date) ?? null,
        published: at && !at.projected ? range : null,
        estimated: at && (at.projected || date === band.lastPublished) ? range : null,
        future: futureByDate.get(date) ?? null,
      };
    });
}

export interface PurchaseRow {
  date: string;
  bought: number;
  average: number | null;
}

/** Últimas `sessions` ruedas con el promedio móvil de un mes. */
export function buildPurchaseRows(points: readonly MacroPoint[], sessions: number): PurchaseRow[] {
  const average = new Map(movingAverage(points, PACE_SESSIONS));
  return points.slice(-sessions).map(([date, bought]) => ({ date, bought, average: average.get(date) ?? null }));
}

export interface MonthlyTotal {
  /** YYYY-MM */
  month: string;
  total: number;
  /** Último día con dato. */
  until: string;
  /** false si todavía faltan ruedas del mes. */
  closed: boolean;
}

/** Suma por mes, del más viejo al más nuevo. */
export function sumByMonth(points: readonly MacroPoint[], maxMonths: number): MonthlyTotal[] {
  const months = new Map<string, MonthlyTotal>();
  for (const [date, value] of points) {
    const month = date.slice(0, 7);
    const row = months.get(month) ?? { month, total: 0, until: date, closed: false };
    row.total += value;
    row.until = date;
    months.set(month, row);
  }
  return [...months.values()]
    .map((row) => ({ ...row, closed: addArgBusinessDays(row.until, 1).slice(0, 7) !== row.month }))
    .slice(-maxMonths);
}

export interface PesosRow {
  date: string;
  /** Saldo de REPO, en billones de pesos. */
  repo: number | null;
  baibar: number | null;
  tamar: number | null;
}

/** Saldo y tasas sobre las mismas fechas, para que los dos gráficos compartan el eje. */
export function buildPesosRows(series: MacroSeriesPoints, sessions: number): PesosRow[] {
  const repo = new Map(series["repo-saldo"]);
  const baibar = new Map(series.baibar);
  const tamar = new Map(series.tamar);
  const dates = [...new Set([...repo.keys(), ...baibar.keys(), ...tamar.keys()])].sort().slice(-sessions);
  return dates.map((date) => {
    const balance = repo.get(date);
    return {
      date,
      repo: balance === undefined ? null : balance / 1e6,
      baibar: baibar.get(date) ?? null,
      tamar: tamar.get(date) ?? null,
    };
  });
}

export interface RateStress {
  /** Ruedas en que la BAIBAR superó a la TAMAR. */
  tense: number;
  total: number;
}

/** Cada cuánto la tasa entre bancos supera a la TAMAR, con y sin margen de pesos en el BCRA. */
export function rateStressByLiquidity(series: MacroSeriesPoints, afterISO: string): { ample: RateStress; tight: RateStress } {
  const baibar = new Map(series.baibar);
  const tamar = new Map(series.tamar);
  const ample = { tense: 0, total: 0 };
  const tight = { tense: 0, total: 0 };
  for (const [date, balance] of series["repo-saldo"]) {
    const rate = baibar.get(date);
    const reference = tamar.get(date);
    const base = lastOnOrBefore(series["base-monetaria"], date);
    if (date <= afterISO || rate === undefined || reference === undefined || !base) continue;
    const bucket = (balance / base[1]) * 100 >= COMFORTABLE_PCT_OF_BASE ? ample : tight;
    bucket.total += 1;
    if (rate > reference) bucket.tense += 1;
  }
  return { ample, tight };
}

export interface Extremes {
  min: MacroPoint;
  max: MacroPoint;
}

export function extremesOf(points: readonly MacroPoint[]): Extremes | null {
  if (points.length === 0) return null;
  return {
    min: points.reduce((a, b) => (b[1] < a[1] ? b : a)),
    max: points.reduce((a, b) => (b[1] > a[1] ? b : a)),
  };
}
