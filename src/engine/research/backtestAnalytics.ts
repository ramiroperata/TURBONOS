/**
 * Analítica derivada de un backtest: atribución por activo (Carino), sensibilidad a la fecha de entrada
 * (cohortes móviles) y comportamiento en crisis históricas. Módulo puro, sin React ni red.
 */
import { SESSIONS_PER_YEAR } from "@/engine/portfolio/stats";
import { cagrOf, drawdownCurve, finiteOrNull } from "@/engine/research/stats";
import { isoToDayNum } from "@/lib/calendarAR";
import type {
  AssetAttributionRow,
  CohortHorizonStats,
  CrisisPerformanceRow,
  CrisisScenario,
  DrawdownEpisode,
  ResearchAssetId,
} from "@/types/research";

const ZERO_EPS = 1e-9;
const MIN_CRISIS_SESSIONS = 10;
const MAX_CRISIS_START_LAG_DAYS = 10;
export const DEFAULT_COHORT_HORIZONS = [1, 3, 5, 10] as const;

/**
 * Enlace logarítmico de Carino sobre retornos diarios brutos para que los aportes por activo
 * sumen exactamente el retorno compuesto del tramo `[from, to)` (índice de retorno).
 */
function linkCarino(
  assetReturns: readonly (readonly number[])[],
  weightSeries: readonly (readonly number[])[],
  from: number,
  to: number
): number[] {
  const count = assetReturns.length;
  const sum = Array.from({ length: count }, () => 0);
  if (to <= from) return sum;

  let grossFactor = 1;
  const dailyPort: number[] = [];
  for (let t = from; t < to; t++) {
    let dayReturn = 0;
    for (let a = 0; a < count; a++) dayReturn += weightSeries[a][t] * assetReturns[a][t];
    dailyPort.push(dayReturn);
    grossFactor *= 1 + dayReturn;
  }
  const totalReturn = grossFactor - 1;
  if (!(grossFactor > 0) || !Number.isFinite(totalReturn)) return sum;

  const kTotal = Math.abs(totalReturn) > ZERO_EPS ? Math.log(grossFactor) / totalReturn : 1;
  for (let i = 0; i < dailyPort.length; i++) {
    const t = from + i;
    const r = dailyPort[i];
    if (!(1 + r > 0)) continue;
    const kDay = Math.abs(r) > ZERO_EPS ? Math.log(1 + r) / r : 1;
    const scale = kDay / kTotal;
    for (let a = 0; a < count; a++) {
      sum[a] += scale * weightSeries[a][t] * assetReturns[a][t];
    }
  }
  return sum;
}

export function computeAssetAttribution<T extends string = ResearchAssetId>(params: {
  assetIds: readonly T[];
  targetWeights: readonly number[];
  assetReturns: readonly (readonly number[])[];
  /** Pesos al cierre `[activo][t]` (largo `dates.length`). */
  weightSeries: readonly (readonly number[])[];
  dates: readonly string[];
  worstDrawdown: DrawdownEpisode | null;
}): Array<Omit<AssetAttributionRow, "assetId"> & { assetId: T }> {
  const { assetIds, targetWeights, assetReturns, weightSeries, dates, worstDrawdown } = params;
  const n = dates.length - 1;
  const periodContrib = linkCarino(assetReturns, weightSeries, 0, n);

  let ddContrib: number[] | null = null;
  if (worstDrawdown) {
    const peakIdx = dates.indexOf(worstDrawdown.peakDate);
    const troughIdx = dates.indexOf(worstDrawdown.troughDate);
    if (peakIdx >= 0 && troughIdx > peakIdx) {
      ddContrib = linkCarino(assetReturns, weightSeries, peakIdx, troughIdx);
    }
  }

  return assetIds.map((assetId, a) => {
    const weights = weightSeries[a];
    const rets = assetReturns[a];
    let avg = 0;
    let factor = 1;
    for (let t = 0; t < n; t++) {
      avg += weights[t];
      factor *= 1 + rets[t];
    }
    return {
      assetId,
      targetWeight: targetWeights[a],
      averageWeight: n > 0 ? avg / n : targetWeights[a],
      finalWeight: weights[n] ?? targetWeights[a],
      assetTotalReturn: n > 0 ? finiteOrNull(factor - 1) : null,
      returnContribution: finiteOrNull(periodContrib[a]) ?? 0,
      worstDrawdownContribution: ddContrib ? (finiteOrNull(ddContrib[a]) ?? 0) : null,
    };
  });
}

function quantile(sorted: readonly number[], p: number): number {
  if (sorted.length === 1) return sorted[0];
  const pos = (sorted.length - 1) * p;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

/**
 * Distribución de CAGR anualizada entrando en todas las ruedas históricas posibles
 * con ventana completa de `Y` años (`Y × 252` ruedas).
 */
export function computeCohortAnalysis(
  dates: readonly string[],
  dailyReturns: readonly number[],
  horizons: readonly number[] = DEFAULT_COHORT_HORIZONS
): CohortHorizonStats[] {
  const n = dailyReturns.length;
  if (n === 0 || dates.length !== n + 1) return [];
  const levels = [1];
  for (const r of dailyReturns) levels.push(levels[levels.length - 1] * (1 + r));
  const dayNums = dates.map(isoToDayNum);

  const out: CohortHorizonStats[] = [];
  for (const years of horizons) {
    const sessions = years * SESSIONS_PER_YEAR;
    if (n < sessions) continue;
    const windows: Array<{ cagr: number; from: string; to: string }> = [];
    for (let i = 0; i <= n - sessions; i++) {
      const ratio = levels[i + sessions] / levels[i];
      const calDays = dayNums[i + sessions] - dayNums[i];
      const cagr = cagrOf(ratio, calDays);
      if (cagr !== null) windows.push({ cagr, from: dates[i], to: dates[i + sessions] });
    }
    if (windows.length === 0) continue;
    windows.sort((a, b) => a.cagr - b.cagr);
    const values = windows.map((w) => w.cagr);
    const positives = values.filter((v) => v >= 0).length;
    out.push({
      years,
      sessions,
      count: windows.length,
      positivePct: positives / windows.length,
      minCagr: values[0],
      p25Cagr: quantile(values, 0.25),
      medianCagr: quantile(values, 0.5),
      p75Cagr: quantile(values, 0.75),
      maxCagr: values[values.length - 1],
      worstPeriod: { from: windows[0].from, to: windows[0].to },
      bestPeriod: { from: windows[windows.length - 1].from, to: windows[windows.length - 1].to },
    });
  }
  return out;
}

/** Retorno acumulado y peor caída dentro de cada crisis histórica cubierta por la serie. */
export function evaluateCrises(
  dates: readonly string[],
  dailyReturns: readonly number[],
  crises: readonly CrisisScenario[]
): CrisisPerformanceRow[] {
  return crises.map((crisis) => {
    const startIdx = dates.findIndex((d) => d >= crisis.from && d <= crisis.to);
    if (startIdx < 0) return { crisis, covered: false, totalReturn: null, maxDrawdown: null };
    let endIdx = startIdx;
    for (let i = startIdx; i < dates.length && dates[i] <= crisis.to; i++) endIdx = i;
    const count = endIdx - startIdx + 1;
    const lagDays = isoToDayNum(dates[startIdx]) - isoToDayNum(crisis.from);
    if (count < MIN_CRISIS_SESSIONS || lagDays > MAX_CRISIS_START_LAG_DAYS) {
      return { crisis, covered: false, totalReturn: null, maxDrawdown: null };
    }
    const subReturns = dailyReturns.slice(startIdx, endIdx);
    const growth = subReturns.reduce((g, r) => g * (1 + r), 1);
    const dd = drawdownCurve(subReturns);
    const maxDrawdown = dd.reduce((min, v) => Math.min(min, v), 0);
    return {
      crisis,
      covered: true,
      totalReturn: finiteOrNull(growth - 1),
      maxDrawdown: finiteOrNull(maxDrawdown),
    };
  });
}
