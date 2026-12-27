/** Las cuentas del gráfico de la ficha: medias móviles, comparación en base 100 y escala logarítmica. */
import { priceSeries, type PricePoint } from "@/engine/equity/priceSeries";
import { rawScale, type EquityCurrency } from "@/engine/equity/periodReturns";
import { alignLevels, type LevelPoint } from "@/engine/equity/riskProfile";
import type { ReturnPanel } from "@/engine/portfolio/returnPanel";
import type { FeedKey } from "@/types/portfolio";

/** Promedio simple de los últimos `sessions` cierres. Una rueda sin precio no cuenta, y antes de juntarlos no hay promedio. */
export function movingAverage(values: ReadonlyArray<number | null>, sessions: number): Array<number | null> {
  const window: number[] = [];
  return values.map((v) => {
    if (v === null) return null;
    window.push(v);
    if (window.length > sessions) window.shift();
    return window.length < sessions ? null : window.reduce((sum, x) => sum + x, 0) / sessions;
  });
}

/** Cuánto está el último precio por encima (o por debajo) de su media, en %. */
export function distancePct(price: number | null, average: number | null): number | null {
  return price === null || average === null || !(average > 0) ? null : (price / average - 1) * 100;
}

/**
 * Los precios solo en las ruedas en que hay dólar o CER de ese día. El gráfico del precio repite el último, pero medir
 * con uno repetido inventa quietud y después un salto: en 2022 al CCL le faltan hasta 38 ruedas seguidas.
 */
export function measuredLevels(panel: ReturnPanel, points: readonly PricePoint[], currency: EquityCurrency): LevelPoint[] {
  const scale = rawScale(panel, currency);
  const at = new Map(panel.dates.map((date, i) => [date, i]));
  return points.map(({ date, price }) => ({ date, value: scale && (scale[at.get(date) ?? -1] ?? null) === null ? null : price }));
}

export interface Rebased {
  /** Solo las ruedas en que todas tienen precio. */
  dates: string[];
  /** Una por serie, con la primera fecha común en 100. */
  levels: number[][];
}

const BASE = 100;

/** Todas en 100 en la primera rueda común desde `from`. Una rueda que le falta a una sale de todas. */
export function rebase(series: ReadonlyArray<readonly LevelPoint[]>, from?: string): Rebased {
  const { dates, returns } = alignLevels(series, from);
  if (dates.length === 0) return { dates, levels: series.map(() => []) };
  return {
    dates,
    levels: returns.map((changes) => {
      const levels = [BASE];
      for (const r of changes) levels.push(levels[levels.length - 1] * (1 + r));
      return levels;
    }),
  };
}

/** Un índice o un precio en pesos, por fecha, para comparar con el papel. */
export interface PesoSeries {
  dates: readonly string[];
  values: ReadonlyArray<number | null>;
}

const REFERENCE_KEY: FeedKey = "stocks:REFERENCIA";

/** Una serie en pesos en la moneda elegida, con el dólar y el CER del panel: el mismo cambio que usa el papel. */
export function referencePoints(panel: ReturnPanel, { dates, values }: PesoSeries, currency: EquityCurrency): PricePoint[] {
  const byDate = new Map(dates.map((d, i) => [d, values[i]]));
  const closes = panel.dates.map((d) => byDate.get(d) ?? null);
  return priceSeries({ ...panel, history: { ...panel.history, prices: { [REFERENCE_KEY]: closes } } }, REFERENCE_KEY, currency);
}

/** La escala logarítmica no puede mostrar un cero ni un negativo. */
export const canUseLog = (values: readonly number[]): boolean => values.length > 0 && values.every((v) => Number.isFinite(v) && v > 0);

const LOG_STEPS = [
  [1],
  [1, 3],
  [1, 2, 5],
  [1, 1.5, 2, 3, 5, 7],
] as const;
const MIN_LOG_TICKS = 4;

/** Marcas redondas entre dos valores positivos, repartidas parejo en escala logarítmica. Vacío si no entran al menos dos. */
export function logTicks(low: number, high: number): number[] {
  if (!canUseLog([low, high])) return [];
  let ticks: number[] = [];
  for (const steps of LOG_STEPS) {
    ticks = [];
    for (let power = Math.floor(Math.log10(low)); power <= Math.ceil(Math.log10(high)); power++) {
      for (const step of steps) {
        const tick = Number((step * 10 ** power).toPrecision(2));
        if (tick >= low && tick <= high) ticks.push(tick);
      }
    }
    if (ticks.length >= MIN_LOG_TICKS) break;
  }
  return ticks.length >= 2 ? ticks : [];
}
