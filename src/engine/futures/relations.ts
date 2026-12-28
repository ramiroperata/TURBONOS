import { ratesFromRatio } from "@/engine/futures/rateConversion";
import { isoToDayNum } from "@/lib/calendarAR";

/**
 * Cómo se comportó una relación (un mes contra el oficial, o un mes contra el siguiente) en los
 * contratos anteriores, a la misma cantidad de días del vencimiento.
 */

/** Un cierre: [fecha, ajuste]. Ordenados por fecha. */
export type Settlement = readonly [string, number];

export interface ContractSeries {
  symbol: string;
  maturityDate: string;
  settlements: readonly Settlement[];
}

/** Con menos contratos no se muestra promedio, mínimo ni máximo. */
export const MIN_CONTRACTS_FOR_RANGE = 8;
/** Con menos contratos no se muestran las bandas de desvío. */
export const MIN_CONTRACTS_FOR_BANDS = 12;
/** Un feriado largo no deja el hueco: vale el último cierre de hasta estos días antes. */
const MAX_STALE_DAYS = 3;

/** TNA simple de la relación cada día en que hay los dos precios, por días al vencimiento de la primera pata. */
export function relationByDays(
  contract: ContractSeries,
  /** El contrato siguiente, o null para medir contra el A3500. */
  next: ContractSeries | null,
  spot: ReadonlyMap<string, number>
): Map<number, number> {
  const expiry = isoToDayNum(contract.maturityDate);
  const far = next && new Map(next.settlements);
  const span = next && isoToDayNum(next.maturityDate) - expiry;
  const out = new Map<number, number>();
  for (const [date, price] of contract.settlements) {
    const days = expiry - isoToDayNum(date);
    const other = far ? far.get(date) : spot.get(date);
    if (days < 0 || !other || !(price > 0)) continue;
    const rates = far ? ratesFromRatio(other / price, span!) : ratesFromRatio(price / other, days);
    if (rates) out.set(days, rates.tnaPct);
  }
  return out;
}

export interface RelationStats {
  /** Cuántos contratos tienen dato a esa distancia del vencimiento. */
  count: number;
  range: { min: number; max: number; average: number } | null;
  /** Desvío muestral (n − 1). */
  deviation: number | null;
}

/** El valor a `days` del vencimiento: el de ese día o el del último cierre, si es de hasta 3 días antes. */
export function relationAt(series: ReadonlyMap<number, number>, days: number): number | null {
  for (let back = 0; back <= MAX_STALE_DAYS; back++) {
    const value = series.get(days + back);
    if (value !== undefined) return value;
  }
  return null;
}

/** `previous`: los contratos anteriores. El vigente no va: se compararía contra sí mismo. */
export function relationStats(previous: ReadonlyArray<ReadonlyMap<number, number>>, days: number): RelationStats {
  const values = previous.flatMap((series) => relationAt(series, days) ?? []);
  const count = values.length;
  if (count < MIN_CONTRACTS_FOR_RANGE) return { count, range: null, deviation: null };
  const average = values.reduce((sum, v) => sum + v, 0) / count;
  const variance = values.reduce((sum, v) => sum + (v - average) ** 2, 0) / (count - 1);
  return {
    count,
    range: { min: Math.min(...values), max: Math.max(...values), average },
    deviation: count < MIN_CONTRACTS_FOR_BANDS ? null : Math.sqrt(variance),
  };
}
