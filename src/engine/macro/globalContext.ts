import type { MacroSeriesId } from "@/data/macro/catalog";
import { describeSeries, PRICE, yieldMeasure, type MarketRow, type Measure, type SeriesRowContext } from "@/engine/macro/overview";
import { changeOverSessions, lastOnOrBefore, oneYearBefore, pctChangeSince } from "@/engine/macro/points";
import type { MacroSeriesPoints } from "@/engine/macro/reservesBridge";
import { formatNumberAR } from "@/lib/format";
import type { MacroPoint, MacroUnit } from "@/types/macro";

/**
 * Lo de afuera que más pesa acá: la tasa de EE.UU., la moneda de Brasil y los precios de lo que el país
 * exporta. Son cierres, con un día o más de atraso: no hay ninguno en vivo.
 */
export type GlobalRowId = "treasury" | "real" | "agro" | "hidrocarburos";

export const GLOBAL_GROUP = "Contexto global, al cierre";

export interface GlobalRow extends Omit<MarketRow, "id" | "group"> {
  id: GlobalRowId;
  group: typeof GLOBAL_GROUP;
}

const CURRENCY: Measure = { ...PRICE, value: (v) => formatNumberAR(v, 2), short: (v) => formatNumberAR(v, 2) };
const COMMODITY_INDEX: Measure = { ...PRICE, value: (v) => formatNumberAR(v, 1) };

const ROWS: ReadonlyArray<{ id: GlobalRowId; series: MacroSeriesId; label: string; note: string; unit: MacroUnit; measure: Measure }> = [
  { id: "treasury", series: "treasury-10", label: "Treasury 10 años", note: "", unit: "TNA_PCT", measure: yieldMeasure(2) },
  { id: "real", series: "real", label: "Dólar en Brasil", note: "En reales", unit: "BRL_PER_USD", measure: CURRENCY },
  { id: "agro", series: "materias-primas-agro", label: "Agro", note: "Índice del BCRA", unit: "INDEX", measure: COMMODITY_INDEX },
  { id: "hidrocarburos", series: "materias-primas-hidrocarburos", label: "Hidrocarburos", note: "Índice del BCRA", unit: "INDEX", measure: COMMODITY_INDEX },
];

/** Las series de estas filas. No van en la pantalla de mesa: si una falla, ahí no se avisa. */
export const GLOBAL_SERIES: readonly MacroSeriesId[] = ROWS.map((row) => row.series);

/** El índice del BCRA repite el viernes los sábados y domingos: sin esto, un lunes el cambio de la rueda daría cero. */
const isWeekday = ([date]: MacroPoint) => new Date(date).getUTCDay() % 6 !== 0;

export const buildGlobalRows = (context: SeriesRowContext): GlobalRow[] =>
  ROWS.map(({ id, series, label, note, unit, measure }) => ({
    id,
    label,
    group: GLOBAL_GROUP,
    note,
    unit,
    ...describeSeries(series, context.series[series].filter(isWeekday), measure, context),
  }));

/** Ruedas de un mes. */
const MONTH_SESSIONS = 20;

const lastYearOf = (points: readonly MacroPoint[], untilISO: string) => points.filter(([date]) => date > oneYearBefore(untilISO) && date <= untilISO);

export interface TreasuryReading {
  last: { date: string; ten: number; two: number | null };
  /** Cambio de la tasa a 10 años en 20 ruedas y en un año, en pb. null si la historia no llega. */
  monthBps: number | null;
  yearBps: number | null;
  /** Lo que la tasa a 10 años supera a la de 2, en pb: hoy y hace un año. */
  slopeBps: number | null;
  slopeYearAgoBps: number | null;
  /** Los últimos 12 meses. */
  days: ReadonlyArray<{ date: string; ten: number; two: number | null }>;
}

const toBps = (pct: number) => Math.round(pct * 100);

export function readTreasury(series: MacroSeriesPoints): TreasuryReading | null {
  const tens = series["treasury-10"];
  const last = tens.at(-1);
  if (!last) return null;
  const twos = new Map(series["treasury-2"]);
  const at = ([date, ten]: MacroPoint) => ({ date, ten, two: twos.get(date) ?? null });
  const slope = ({ ten, two }: { ten: number; two: number | null }) => (two === null ? null : toBps(ten - two));
  const month = changeOverSessions(tens, MONTH_SESSIONS);
  const before = lastOnOrBefore(tens, oneYearBefore(last[0]));
  return {
    last: at(last),
    monthBps: month && toBps(month.change),
    yearBps: before && toBps(last[1] - before[1]),
    slopeBps: slope(at(last)),
    slopeYearAgoBps: before && slope(at(before)),
    days: lastYearOf(tens, last[0]).map(at),
  };
}

export interface RealReading {
  last: MacroPoint;
  /** Variación del dólar en Brasil en 20 ruedas y en un año, en %. Positiva: el real se debilitó. */
  monthPct: number | null;
  yearPct: number | null;
  /** Pesos por real, con el dólar oficial del mismo día, y su variación en un año. null si falta el oficial. */
  pesos: { date: string; value: number; yearPct: number | null } | null;
  days: readonly MacroPoint[];
}

export function readReal(series: MacroSeriesPoints): RealReading | null {
  const points = series.real;
  const last = points.at(-1);
  if (!last) return null;
  const month = changeOverSessions(points, MONTH_SESSIONS);
  const official = new Map(series["dolar-oficial"]);
  const pesos = points.flatMap(([date, reais]): MacroPoint[] => {
    const dollar = official.get(date);
    return dollar === undefined ? [] : [[date, dollar / reais]];
  });
  const lastPesos = pesos.at(-1);
  return {
    last,
    monthPct: month && (month.to[1] / month.from[1] - 1) * 100,
    yearPct: pctChangeSince(points, oneYearBefore(last[0])),
    pesos: lastPesos ? { date: lastPesos[0], value: lastPesos[1], yearPct: pctChangeSince(pesos, oneYearBefore(lastPesos[0])) } : null,
    days: lastYearOf(points, last[0]),
  };
}
