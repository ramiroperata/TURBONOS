/**
 * Tasa sin riesgo en dólares, rueda por rueda. La usan Investigación y Cartera: con la tasa de hoy para todo
 * el período, los años con tasas en cero quedaban con un Sharpe más bajo del que tuvieron.
 */
import { SESSIONS_PER_YEAR } from "@/engine/portfolio/stats";
import { isoToDayNum } from "@/lib/calendarAR";

export interface RiskFreeHistory {
  /** Del más viejo al más nuevo. */
  dates: readonly string[];
  /** Tasa anual de cada fecha, en fracción. */
  rates: readonly number[];
}

/** Más de una semana sin dato es un hueco de la fuente, no un feriado. */
const MAX_GAP_DAYS = 7;

/** Tasa anual efectiva llevada a una rueda. */
export const dailyRate = (annualRate: number): number => (1 + annualRate) ** (1 / SESSIONS_PER_YEAR) - 1;

/** La última tasa publicada hasta esa fecha. null si no hay o es de hace más de una semana. */
export function rateAt({ dates, rates }: RiskFreeHistory, date: string): number | null {
  let low = 0;
  let high = dates.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (dates[mid] <= date) low = mid + 1;
    else high = mid;
  }
  if (low === 0 || isoToDayNum(date) - isoToDayNum(dates[low - 1]) > MAX_GAP_DAYS) return null;
  return rates[low - 1];
}

/** Una tasa fija para todo el período, o la de cada fecha. null: no hay tasa. */
export type RiskFree = number | RiskFreeHistory | null;

/** La tasa anual que se conocía en una fecha. */
export const annualRateAt = (riskFree: RiskFree, date: string): number | null =>
  riskFree === null || typeof riskFree === "number" ? riskFree : rateAt(riskFree, date);

/**
 * Lo que rindió la tasa en cada rueda. `dates` tiene una fecha más que los retornos: el de una rueda va con la
 * tasa de la anterior, que es la que se conocía al empezar.
 */
export const dailyRiskFree = (riskFree: RiskFree, dates: readonly string[]): Array<number | null> =>
  dates.slice(0, -1).map((date) => {
    const annual = annualRateAt(riskFree, date);
    return annual === null ? null : dailyRate(annual);
  });

/** Sin la tasa de alguna rueda no hay ratio: no se completa con cero. */
export const isCovered = (rates: ReadonlyArray<number | null>): rates is number[] => rates.length > 0 && !rates.includes(null);

/** Promedio simple de las tasas anuales entre la primera y la última rueda. null si falta alguna. */
export function averageRate(riskFree: RiskFree, dates: readonly string[]): number | null {
  const rates = dates.slice(0, -1).map((d) => annualRateAt(riskFree, d));
  return isCovered(rates) ? rates.reduce((s, r) => s + r, 0) / rates.length : null;
}
