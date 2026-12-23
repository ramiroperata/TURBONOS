import { simulateCurve, type CurveFamilyKey, type FamilyCurveRow } from "./curveSimulator";

/**
 * Mapa de calor del simulador: cuánto cambia el precio de cada bono si pasa a rendir cada nivel
 * de TIR. La cuenta es la misma de "Tasa objetivo" (`simulateCurve`), un nivel por columna.
 */

export const HEATMAP_STEPS_PCT = [0.5, 1, 2] as const;
export type HeatmapStepPct = (typeof HEATMAP_STEPS_PCT)[number];

/** Seis niveles a cada lado del centro. */
const COLUMNS_PER_SIDE = 6;

export interface YieldHeatmapCell {
  levelPct: number;
  /** De la TIR de hoy a la de la columna, en pb. */
  deltaBps: number;
  price: number | null;
  priceChangePct: number | null;
}

export interface YieldHeatmapRow {
  row: FamilyCurveRow;
  cells: YieldHeatmapCell[];
  /** Columna más cercana a la TIR de hoy; null si queda fuera del rango. */
  currentIndex: number | null;
}

/**
 * Centro de las columnas: la mediana de las TIR, en puntos enteros. Con `previous`, el centro no se
 * mueve hasta que la mediana se aleja más de un punto: si no, las columnas saltarían con cada precio.
 */
export function heatmapCenterPct(rows: readonly FamilyCurveRow[], previous: number | null = null): number | null {
  if (rows.length === 0) return previous;
  const yields = rows.map((r) => r.yieldPct).sort((a, b) => a - b);
  const mid = yields.length >> 1;
  const median = yields.length % 2 ? yields[mid] : (yields[mid - 1] + yields[mid]) / 2;
  return previous !== null && Math.abs(median - previous) <= 1 ? previous : Math.round(median);
}

/** Niveles de TIR de las columnas, de menor a mayor y siempre positivos. */
export function heatmapLevels(centerPct: number, stepPct: HeatmapStepPct): number[] {
  let first = centerPct - COLUMNS_PER_SIDE * stepPct;
  while (first <= 0) first += stepPct;
  return Array.from({ length: 2 * COLUMNS_PER_SIDE + 1 }, (_, i) => first + i * stepPct);
}

/** Una fila por bono, por vencimiento. */
export function buildYieldHeatmap(
  rows: readonly FamilyCurveRow[],
  family: CurveFamilyKey,
  levels: readonly number[]
): YieldHeatmapRow[] {
  const ordered = [...rows].sort((a, b) => a.daysToMaturity - b.daysToMaturity || a.ticker.localeCompare(b.ticker));
  const byLevel = levels.map((level) => simulateCurve(ordered, family, "target", level).items);
  const halfStep = levels.length > 1 ? (levels[1] - levels[0]) / 2 : 0;

  return ordered.map((row, i) => {
    const cells = byLevel.map((items, j) => ({
      levelPct: levels[j],
      deltaBps: items[i].deltaBps,
      price: items[i].simulatedPrice,
      priceChangePct: items[i].priceChangePct,
    }));
    const nearest = cells.reduce(
      (best, cell, j) => (best < 0 || Math.abs(cell.deltaBps) < Math.abs(cells[best].deltaBps) ? j : best),
      -1
    );
    const inRange = nearest >= 0 && Math.abs(cells[nearest].deltaBps) <= halfStep * 100 + 1e-6;
    return { row, cells, currentIndex: inRange ? nearest : null };
  });
}
