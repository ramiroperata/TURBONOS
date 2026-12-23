import { tamarTnaToTea, teaToTem } from "@/engine/dcfEngine";
import { tnaToTea } from "@/engine/decisionEngine";
import { endOfMonthISO, shiftMonth } from "@/engine/macro/months";
import { averageOf, lastOnOrBefore } from "@/engine/macro/points";
import type { MacroSeriesPoints } from "@/engine/macro/reservesBridge";
import { DAYS_PER_MONTH } from "@/lib/dayCount";
import type { MacroPoint } from "@/types/macro";

/**
 * Tasa real: lo que paga un depósito en pesos por encima de la inflación,
 * (1 + tasa efectiva mensual) / (1 + inflación) − 1. Todo en % mensual.
 */
export const realRatePct = (temPct: number, inflationPct: number) => ((1 + temPct / 100) / (1 + inflationPct / 100) - 1) * 100;

/** Una tasa mensual llevada a un año. */
export const annualizePct = (monthlyPct: number) => (Math.pow(1 + monthlyPct / 100, 12) - 1) * 100;

/** Días del plazo fijo minorista. */
const RETAIL_DAYS = 30;
export const tamarTem = (tna: number) => teaToTem(tamarTnaToTea(tna));
export const depositTem = (tna: number, days: number) => teaToTem(tnaToTea(tna, days));

/** Inflación esperada por mes (YYYY-MM), en %. */
export type InflationByMonth = ReadonlyMap<string, number>;

/**
 * Inflación esperada de los próximos `days` días, en % por mes de 30,4 días: la misma base que una TEM,
 * para que se puedan restar. Cada día suma lo que le toca de su mes. null si falta algún mes: no se
 * completa con otro.
 */
export function expectedInflationPct(fromISO: string, days: number, byMonth: InflationByMonth): number | null {
  let log = 0;
  const start = Date.parse(`${fromISO}T00:00:00Z`);
  for (let i = 1; i <= days; i++) {
    const month = new Date(start + i * 86_400_000).toISOString().slice(0, 7);
    const monthly = byMonth.get(month);
    if (monthly === undefined) return null;
    log += Math.log(1 + monthly / 100) / Number(endOfMonthISO(month).slice(8));
  }
  return (Math.exp((log * DAYS_PER_MONTH) / days) - 1) * 100;
}

export interface RealRateRow {
  key: string;
  label: string;
  tna: number;
  /** De cuándo es la tasa. */
  when: string;
  tem: number;
  /** Tasa real mensual con cada inflación esperada. null si no hay pronóstico para esos días. */
  realRem: number | null;
  realMarket: number | null;
}

export interface RealRateReading {
  rows: RealRateRow[];
  /** Inflación esperada de los próximos 30 días, en % mensual. */
  expectedRem: number | null;
  expectedMarket: number | null;
}

export const HORIZON_DAYS = 30;

/** Las tasas de hoy contra la inflación que esperan el REM y los bonos para los próximos 30 días. */
export function readRealRates(input: {
  series: MacroSeriesPoints;
  caucion: { days: number; tna: number; when: string } | null;
  /** Inflación que descuentan los bonos. null si no hay precios para medirla. */
  market: ReadonlyArray<{ month: string; inflationMonthlyPct: number }> | null;
  todayISO: string;
  formatDate: (dateISO: string) => string;
}): RealRateReading {
  const { series, caucion, market, todayISO, formatDate } = input;
  const rem = new Map(series["rem-inflacion"].map(([date, value]) => [date.slice(0, 7), value]));
  const expectedRem = expectedInflationPct(todayISO, HORIZON_DAYS, rem);
  const expectedMarket = market ? expectedInflationPct(todayISO, HORIZON_DAYS, new Map(market.map((m) => [m.month, m.inflationMonthlyPct]))) : null;
  const row = (key: string, label: string, tna: number, when: string, tem: number): RealRateRow => ({
    key,
    label,
    tna,
    when,
    tem,
    realRem: expectedRem === null ? null : realRatePct(tem, expectedRem),
    realMarket: expectedMarket === null ? null : realRatePct(tem, expectedMarket),
  });
  const retail = series["plazo-fijo-tasa"].at(-1);
  const tamar = series.tamar.at(-1);
  return {
    expectedRem,
    expectedMarket,
    rows: [
      ...(caucion ? [row("caucion", `Caución a ${caucion.days} ${caucion.days === 1 ? "día" : "días"}`, caucion.tna, caucion.when, depositTem(caucion.tna, caucion.days))] : []),
      ...(retail ? [row("minorista", "Plazo fijo a 30 días", retail[1], formatDate(retail[0]), depositTem(retail[1], RETAIL_DAYS))] : []),
      ...(tamar ? [row("tamar", "TAMAR", tamar[1], formatDate(tamar[0]), tamarTem(tamar[1]))] : []),
    ],
  };
}

export interface RealRateMonth {
  /** Último día del mes. */
  date: string;
  /** Lo que rindió en los días de ese mes, con la tasa promedio. */
  yieldPct: number;
  inflation: number | null;
  /** Contra la inflación que publicó el INDEC. */
  real: number | null;
  /** Contra la del REM, en los meses sin IPC. */
  realExpected: number | null;
  /** Cambio del A3500 entre cierres de mes. */
  devaluation: number | null;
  /** Lo que rindió la tasa en dólares al A3500. */
  inUsd: number | null;
}

/** Con menos ruedas, el promedio no es el del mes. */
const MIN_SESSIONS = 10;

/** La TAMAR de cada mes contra la inflación y contra el dólar de ese mismo mes. */
export function buildRealRateMonths(series: MacroSeriesPoints): RealRateMonth[] {
  const byMonth = new Map<string, MacroPoint[]>();
  for (const point of series.tamar) {
    const month = point[0].slice(0, 7);
    byMonth.set(month, [...(byMonth.get(month) ?? []), point]);
  }
  const ipc = new Map(series["inflacion-mensual"]);
  const rem = new Map(series["rem-inflacion"]);
  const lastFx = series["dolar-oficial"].at(-1)?.[0] ?? "";
  return [...byMonth].flatMap(([month, points]): RealRateMonth[] => {
    if (points.length < MIN_SESSIONS) return [];
    const date = endOfMonthISO(month);
    // El IPC y el dólar son de todo el mes: febrero rinde 28 días y no 30,4.
    const yieldPct = (Math.pow(1 + tamarTnaToTea(averageOf(points)!) / 100, Number(date.slice(8)) / 365) - 1) * 100;
    const inflation = ipc.get(date) ?? null;
    const expected = rem.get(date) ?? null;
    const devaluation = lastFx.slice(0, 7) > month ? monthChange(series["dolar-oficial"], month) : null;
    return [
      {
        date,
        yieldPct,
        inflation,
        real: inflation === null ? null : realRatePct(yieldPct, inflation),
        realExpected: inflation === null && expected !== null ? realRatePct(yieldPct, expected) : null,
        devaluation,
        inUsd: devaluation === null ? null : realRatePct(yieldPct, devaluation),
      },
    ];
  });
}

function monthChange(points: readonly MacroPoint[], month: string): number | null {
  const previous = shiftMonth(month, -1);
  const from = lastOnOrBefore(points, endOfMonthISO(previous));
  const to = lastOnOrBefore(points, endOfMonthISO(month));
  return from?.[0].startsWith(previous) && to?.[0].startsWith(month) ? (to[1] / from[1] - 1) * 100 : null;
}

/** Rendimiento acumulado de los `months` meses que terminan en `untilISO`. null si falta alguno. */
export function compoundUntil(rows: readonly RealRateMonth[], key: "real" | "inUsd", untilISO: string, months: number): number | null {
  const values = rows.filter((r) => r.date <= untilISO).slice(-months).map((r) => r[key]);
  if (values.length < months || values.includes(null)) return null;
  return (values.reduce<number>((total, value) => total * (1 + value! / 100), 1) - 1) * 100;
}
