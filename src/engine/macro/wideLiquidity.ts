import { averageOf, lastOnOrBefore, oneYearBefore, pointsBetween } from "@/engine/macro/points";
import { movingAverage } from "@/engine/macro/liquidity";
import type { MacroSeriesPoints } from "@/engine/macro/reservesBridge";
import type { MacroPoint } from "@/types/macro";

/**
 * Liquidez ampliada de los bancos: los pesos que tienen en el BCRA, en cuentas corrientes y en REPO,
 * sobre los depósitos privados en pesos. El REPO solo se queda corto cuando los bancos pasan de una
 * cuenta a la otra para cumplir encajes.
 */

/** Antes los bancos tenían la liquidez en LEFI, que vencieron en esta fecha: no es comparable. */
export const COMPARABLE_FROM = "2025-07-15";
export const LIQUIDITY_SESSIONS = 5;

export interface WideLiquidityRow {
  date: string;
  /** % de los depósitos privados en pesos. */
  value: number;
  /** Promedio de 5 ruedas. null hasta completar la ventana. */
  average: number | null;
}

export function buildWideLiquidity(series: MacroSeriesPoints): WideLiquidityRow[] {
  const repo = new Map(series["repo-saldo"]);
  const deposits = new Map(series["depositos-privados-pesos"]);
  const lastRepo = series["repo-saldo"].at(-1)?.[0] ?? "";
  const daily = series["cuentas-corrientes-bancos"].flatMap(([date, accounts]): MacroPoint[] => {
    const total = deposits.get(date);
    // Un día sin REPO es un saldo cero; después del último publicado, un dato que falta.
    if (date < COMPARABLE_FROM || date > lastRepo || !total) return [];
    return [[date, ((accounts + (repo.get(date) ?? 0)) / total) * 100]];
  });
  const average = new Map(movingAverage(daily, LIQUIDITY_SESSIONS));
  return daily.map(([date, value]) => ({ date, value, average: average.get(date) ?? null }));
}

export interface WideLiquidityReading {
  last: WideLiquidityRow;
  /** Promedio de los últimos 12 meses, y desde cuándo hay datos si son menos. */
  yearAverage: number;
  /** El promedio de 5 ruedas de un año antes. */
  yearAgo: number | null;
}

export function readWideLiquidity(rows: readonly WideLiquidityRow[]): WideLiquidityReading | null {
  const last = rows.at(-1);
  if (!last || last.average === null) return null;
  const from = oneYearBefore(last.date);
  const averages = rows.flatMap((r): MacroPoint[] => (r.average === null ? [] : [[r.date, r.average]]));
  return {
    last,
    yearAverage: averageOf(pointsBetween(rows.map((r) => [r.date, r.value]), from, last.date))!,
    yearAgo: lastOnOrBefore(averages, from)?.[1] ?? null,
  };
}
