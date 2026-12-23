import { endOfMonthISO, shiftMonth } from "@/engine/macro/months";
import { lastOnOrBefore, pointsBetween } from "@/engine/macro/points";
import type { MacroSeriesPoints } from "@/engine/macro/reservesBridge";
import type { MacroPoint } from "@/types/macro";

/** El dato del mismo mes del año anterior. null si no está. */
export function yearAgo(points: readonly MacroPoint[], dateISO: string): number | null {
  const date = endOfMonthISO(shiftMonth(dateISO.slice(0, 7), -12));
  return points.find(([d]) => d === date)?.[1] ?? null;
}

/** Suma de los 12 meses hasta `dateISO`. null si falta alguno. */
export function sumOfTwelveMonths(points: readonly MacroPoint[], dateISO: string): number | null {
  const window = pointsBetween(points, endOfMonthISO(shiftMonth(dateISO.slice(0, 7), -12)), dateISO);
  return window.length === 12 ? window.reduce((sum, [, value]) => sum + value, 0) : null;
}

export interface TradeRow {
  key: "exportaciones" | "importaciones" | "saldo";
  label: string;
  value: number;
  yearAgo: number | null;
  /** Suma de 12 meses, y la de los 12 anteriores. */
  twelve: number | null;
  twelveBefore: number | null;
  /** Mediana del REM. En el saldo, la de exportaciones menos la de importaciones. */
  expected: number | null;
}

export interface TradeReading {
  date: string;
  rows: TradeRow[];
}

/** La balanza del último mes contra el año anterior, contra 12 meses y contra lo que esperaba el REM. */
export function readTrade(series: MacroSeriesPoints): TradeReading | null {
  const date = series["saldo-comercial"].at(-1)?.[0];
  if (!date) return null;
  const expectedAt = (points: readonly MacroPoint[]) => points.find(([d]) => d === date)?.[1] ?? null;
  const exports = expectedAt(series["rem-exportaciones"]);
  const imports = expectedAt(series["rem-importaciones"]);
  const before = endOfMonthISO(shiftMonth(date.slice(0, 7), -12));
  const row = (key: TradeRow["key"], label: string, points: readonly MacroPoint[], expected: number | null): TradeRow[] => {
    const last = lastOnOrBefore(points, date);
    if (!last || last[0] !== date) return [];
    return [
      {
        key,
        label,
        value: last[1],
        yearAgo: yearAgo(points, date),
        twelve: sumOfTwelveMonths(points, date),
        twelveBefore: sumOfTwelveMonths(points, before),
        expected,
      },
    ];
  };
  return {
    date,
    rows: [
      ...row("exportaciones", "Exportaciones", series.exportaciones, exports),
      ...row("importaciones", "Importaciones", series.importaciones, imports),
      ...row("saldo", "Saldo", series["saldo-comercial"], exports !== null && imports !== null ? exports - imports : null),
    ],
  };
}

/** Suma móvil de 12 meses del saldo: sin la parte del año, que en el campo pesa mucho. */
export function rollingBalance(points: readonly MacroPoint[]): MacroPoint[] {
  return points.flatMap(([date]): MacroPoint[] => {
    const total = sumOfTwelveMonths(points, date);
    return total === null ? [] : [[date, total]];
  });
}

export interface TradeChartRow {
  date: string;
  exports: number | null;
  imports: number | null;
  balance: number | null;
}

export function buildTradeRows(series: MacroSeriesPoints, months: number): TradeChartRow[] {
  const exports = new Map(series.exportaciones);
  const imports = new Map(series.importaciones);
  return series["saldo-comercial"].slice(-months).map(([date, balance]) => ({
    date,
    exports: exports.get(date) ?? null,
    imports: imports.get(date) ?? null,
    balance,
  }));
}
