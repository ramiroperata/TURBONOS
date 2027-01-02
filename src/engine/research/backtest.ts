/**
 * Simulación día por día de una cartera con pesos objetivo. Entre rebalanceos los pesos se mueven solos
 * con los precios.
 *
 * Orden de cada rueda: primero el mercado, después el rebalanceo si toca (al cierre) y al final el aporte
 * o el retiro. El aporte entra repartido según los pesos de ese momento, así que cambia el capital pero no
 * la composición: el rendimiento (`twrIndex`) es el mismo con aportes o sin ellos.
 *
 * El costo es de una sola punta, (pb / 10.000) × ½ × Σ|peso nuevo − peso viejo|, y baja el rendimiento. La
 * compra inicial y los aportes no llevan costo.
 */
import { mean, SESSIONS_PER_YEAR, stdev, correlation } from "@/engine/portfolio/stats";
import { computeXirr, type XirrCashFlow } from "@/engine/portfolio/xirr";
import { computeAssetAttribution } from "@/engine/research/backtestAnalytics";
import { cagrOf, computePortfolioMetrics, drawdownCurve } from "@/engine/research/stats";
import { dailyRiskFree, isCovered, type RiskFree } from "@/engine/riskFreeHistory";
import { dayNumToIso, isoToDayNum } from "@/lib/calendarAR";
import type {
  AlignedDataset,
  BacktestPoint,
  BacktestResult,
  CalendarReturnRow,
  RebalanceComparisonRow,
  ResearchContributionFreq,
  ResearchPortfolioSpec,
  ResearchRebalance,
  RollingPoint,
} from "@/types/research";

export const REBALANCE_BAND = 0.05;
const REBALANCE_BANDS: Partial<Record<ResearchRebalance, number>> = {
  band_3pct: 0.03,
  band_5pct: 0.05,
  band_10pct: 0.1,
};
const WEIGHT_TOLERANCE = 1e-6;
/** Para que un desvío exacto en el borde de la banda no dependa del redondeo. */
const BAND_EPS = 1e-12;
const FLAT = 1e-12;
const ROLLING_1Y = SESSIONS_PER_YEAR;
const ROLLING_3Y = 3 * SESSIONS_PER_YEAR;

export interface BacktestOptions {
  riskFree: RiskFree;
  /** Retornos diarios del benchmark en las mismas ruedas que `dataset`. */
  benchmarkReturns?: readonly number[] | null;
}

/** Pesos en el orden del dataset, llevados a sumar 1. null si no se puede armar una cartera con ellos. */
export function resolveWeights(
  weights: Readonly<Record<string, number>>,
  assetIds: readonly string[]
): { target: number[]; wasRescaled: boolean } | null {
  const used = Object.entries(weights).filter(([, w]) => w !== 0);
  if (used.some(([id, w]) => !(w > 0) || !Number.isFinite(w) || !assetIds.includes(id))) return null;
  const total = used.reduce((s, [, w]) => s + w, 0);
  if (!(total > 0)) return null;
  return { target: assetIds.map((id) => (weights[id] ?? 0) / total), wasRescaled: Math.abs(total - 1) > WEIGHT_TOLERANCE };
}

/** Número de período de una fecha: cambia cuando empieza otro mes, trimestre o año. */
function periodOf(iso: string, freq: "monthly" | "quarterly" | "annual"): number {
  const year = Number(iso.slice(0, 4));
  const month = Number(iso.slice(5, 7)) - 1;
  if (freq === "annual") return year;
  return freq === "quarterly" ? year * 4 + Math.floor(month / 3) : year * 12 + month;
}

/** true en la última rueda de cada período. La última de la muestra no cuenta: puede faltar parte del período. */
export function periodEnds(dates: readonly string[], freq: ResearchRebalance | ResearchContributionFreq): boolean[] {
  if (freq === "none" || freq === "cashflow_only" || freq in REBALANCE_BANDS) return dates.map(() => false);
  return dates.map((d, i) => i + 1 < dates.length && periodOf(d, freq as "monthly" | "quarterly" | "annual") !== periodOf(dates[i + 1], freq as "monthly" | "quarterly" | "annual"));
}

/** Reparte el aporte o retiro hacia los pesos objetivo sin generar ventas/compras cruzadas. */
function weightsAfterCashFlow(weights: readonly number[], target: readonly number[], valueBefore: number, flow: number): number[] {
  const vPost = valueBefore + flow;
  if (!(vPost > 0)) return [...weights];
  const holdings = weights.map((w) => valueBefore * w);
  if (flow > 0) {
    const deficits = holdings.map((h, a) => Math.max(0, target[a] * vPost - h));
    const sumDef = deficits.reduce((s, d) => s + d, 0);
    const toDef = Math.min(flow, sumDef);
    const remainder = Math.max(0, flow - sumDef);
    return holdings.map((h, a) => (h + (sumDef > 0 ? toDef * (deficits[a] / sumDef) : 0) + remainder * target[a]) / vPost);
  }
  const outflow = -flow;
  const excesses = holdings.map((h, a) => Math.max(0, h - target[a] * vPost));
  const sumExc = excesses.reduce((s, e) => s + e, 0);
  const fromExc = Math.min(outflow, sumExc);
  const afterExc = holdings.map((h, a) => h - (sumExc > 0 ? fromExc * (excesses[a] / sumExc) : 0));
  const remOut = Math.max(0, outflow - sumExc);
  const remSum = afterExc.reduce((s, h) => s + h, 0);
  return afterExc.map((h) => Math.max(0, h - (remSum > 0 ? remOut * (h / remSum) : 0)) / vPost);
}

/** null: no hay ruedas en común o los pesos no arman una cartera. */
export function runBacktest(dataset: AlignedDataset, spec: ResearchPortfolioSpec, options: BacktestOptions): BacktestResult | null {
  const { dates, returns, assetIds } = dataset;
  const resolved = resolveWeights(spec.weights, assetIds);
  const n = dates.length - 1;
  if (!resolved || n < 1 || !(spec.initialCapital > 0)) return null;
  const { target, wasRescaled } = resolved;
  const isRebalanceDay = periodEnds(dates, spec.rebalance);
  const isFlowDay = periodEnds(dates, spec.contributionFreq);
  const band = REBALANCE_BANDS[spec.rebalance];
  const annualFeeRate = Math.min(0.99, Math.max(0, spec.annualFeeBps ?? 0) / 10_000);
  const dailyFeeFactor = annualFeeRate > 0 ? (1 - annualFeeRate) ** (1 / SESSIONS_PER_YEAR) : 1;

  let weights = [...target];
  let value = spec.initialCapital;
  let index = 1;
  let netContributed = spec.initialCapital;
  let turnover = 0;
  let rebalanceCount = 0;
  let totalCostsPaid = 0;
  let totalAnnualFeesPaid = 0;
  let depletedDate: string | null = null;
  const dailyReturns: number[] = [];
  const levels: Array<{ value: number; index: number }> = [{ value, index }];
  const weightSeries: number[][] = assetIds.map((_, a) => [weights[a]]);
  const xirrFlows: XirrCashFlow[] = [{ date: dates[0], amount: -spec.initialCapital }];

  for (let t = 1; t <= n; t++) {
    let growth = 0;
    const grown = weights.map((w, a) => {
      const g = w * (1 + returns[a][t - 1]);
      growth += g;
      return g;
    });
    weights = grown.map((g) => g / growth);

    const isOutOfBand = band !== undefined && weights.some((w, a) => Math.abs(w - target[a]) > band + BAND_EPS);
    let cost = 0;
    if (isRebalanceDay[t] || isOutOfBand) {
      const moved = weights.reduce((s, w, a) => s + Math.abs(target[a] - w), 0) / 2;
      cost = (Math.max(0, spec.transactionCostBps) / 10_000) * (2 * moved);
      turnover += moved;
      rebalanceCount += 1;
      totalCostsPaid += value * growth * cost;
      weights = [...target];
    }

    const afterRebal = growth * (1 - cost);
    if (dailyFeeFactor < 1) totalAnnualFeesPaid += value * afterRebal * (1 - dailyFeeFactor);
    const factor = afterRebal * dailyFeeFactor;
    dailyReturns.push(factor - 1);
    index *= factor;
    value *= factor;

    if (isFlowDay[t] && depletedDate === null && spec.periodicContribution !== 0) {
      const flow = Math.max(spec.periodicContribution, -value);
      if (spec.rebalance === "cashflow_only" && value + flow > 0 && flow !== 0) {
        weights = weightsAfterCashFlow(weights, target, value, flow);
      }
      value += flow;
      netContributed += flow;
      if (flow !== 0) xirrFlows.push({ date: dates[t], amount: -flow });
      if (value <= 0) depletedDate = dates[t];
    }
    levels.push({ value, index });
    for (let a = 0; a < assetIds.length; a++) weightSeries[a].push(weights[a]);
  }

  if (value > 0) xirrFlows.push({ date: dates[n], amount: value });
  const xirr = computeXirr(xirrFlows);
  const drawdowns = drawdownCurve(dailyReturns);
  const calendarDays = isoToDayNum(dates[n]) - isoToDayNum(dates[0]);
  const benchmark = options.benchmarkReturns ?? null;
  const metrics = computePortfolioMetrics({ dates, returns: dailyReturns, riskFree: options.riskFree, benchmark });
  const warnings: string[] = [];
  if (wasRescaled) warnings.push("Los pesos no suman 100%: se llevaron a 100% manteniendo la proporción.");
  if (depletedDate !== null) warnings.push("Los retiros agotaron el capital. El rendimiento sigue midiendo la estrategia, sin plata adentro.");
  if (spec.rebalance === "cashflow_only" && (spec.contributionFreq === "none" || spec.periodicContribution === 0)) {
    warnings.push("Elegiste rebalancear solo con aportes, pero no hay aportes ni retiros cargados: la cartera corre sin rebalanceo.");
  }

  return {
    spec,
    points: levels.map((l, i): BacktestPoint => ({ date: dates[i], value: l.value, twrIndex: l.index, drawdown: drawdowns[i] })),
    dailyReturns,
    metrics,
    rolling: rollingSeries(dates, dailyReturns, options.riskFree, benchmark),
    calendar: calendarReturns(dates, dailyReturns),
    finalValue: value,
    netContributed,
    turnoverAnnualized: calendarDays > 0 ? turnover / (calendarDays / 365) : null,
    rebalanceCount,
    totalCostsPaid,
    totalAnnualFeesPaid,
    investorXirr: xirr.status === "ok" ? xirr.rate : null,
    depletedDate,
    finalWeights: Object.fromEntries(assetIds.map((id, a) => [id, weights[a]])),
    weightSeries,
    assetAttribution: computeAssetAttribution({
      assetIds,
      targetWeights: target,
      assetReturns: returns,
      weightSeries,
      dates,
      worstDrawdown: metrics.topDrawdowns[0] ?? null,
    }),
    warnings,
  };
}

/** Compara la misma cartera bajo distintas reglas de rebalanceo con idénticos costos y flujos. */
export function compareRebalanceRules(
  dataset: AlignedDataset,
  spec: ResearchPortfolioSpec,
  options: BacktestOptions
): RebalanceComparisonRow[] {
  const hasFlows = spec.contributionFreq !== "none" && spec.periodicContribution !== 0;
  const rules: ResearchRebalance[] = [
    "none",
    "annual",
    "quarterly",
    "monthly",
    "band_5pct",
    ...(hasFlows || spec.rebalance === "cashflow_only" ? (["cashflow_only"] as const) : []),
  ];
  return rules.flatMap((rebalance) => {
    const res = runBacktest(dataset, { ...spec, rebalance }, options);
    if (!res) return [];
    return [
      {
        rebalance,
        cagr: res.metrics.cagr,
        volatility: res.metrics.volatility,
        sharpe: res.metrics.sharpe,
        maxDrawdown: res.metrics.maxDrawdown,
        rebalanceCount: res.rebalanceCount,
        turnoverAnnualized: res.turnoverAnnualized,
        totalCostsPaid: res.totalCostsPaid,
        finalValue: res.finalValue,
      },
    ];
  });
}

/** Solo ventanas completas: antes de la primera no hay puntos. */
export function rollingSeries(
  dates: readonly string[],
  returns: readonly number[],
  riskFree: RiskFree,
  benchmark: readonly number[] | null
): RollingPoint[] {
  const levels = [1];
  for (const r of returns) levels.push(levels[levels.length - 1] * (1 + r));
  const rates = dailyRiskFree(riskFree, dates);
  const cagrSince = (from: number, to: number) => cagrOf(levels[to] / levels[from], isoToDayNum(dates[to]) - isoToDayNum(dates[from]));
  const out: RollingPoint[] = [];
  for (let i = ROLLING_1Y; i < dates.length; i++) {
    const window = returns.slice(i - ROLLING_1Y, i);
    const sd = stdev(window)!;
    const rf = rates.slice(i - ROLLING_1Y, i);
    const excess = isCovered(rf) ? window.map((r, k) => r - rf[k]) : null;
    const excessSd = excess && stdev(excess)!;
    out.push({
      date: dates[i],
      cagr1Y: cagrSince(i - ROLLING_1Y, i),
      vol1Y: sd * Math.sqrt(SESSIONS_PER_YEAR),
      sharpe1Y: excess === null || excessSd === null || excessSd < FLAT ? null : (mean(excess)! / excessSd) * Math.sqrt(SESSIONS_PER_YEAR),
      corrBenchmark1Y: benchmark ? correlation(window, benchmark.slice(i - ROLLING_1Y, i)) : null,
      cagr3Y: i >= ROLLING_3Y ? cagrSince(i - ROLLING_3Y, i) : null,
    });
  }
  return out;
}

/** true si después de la fecha queda algún día de semana en el mismo mes. */
function hasWeekdayLeft(iso: string): boolean {
  const month = iso.slice(0, 7);
  for (let day = isoToDayNum(iso) + 1; dayNumToIso(day).startsWith(month); day++) {
    const weekday = new Date(day * 86_400_000).getUTCDay();
    if (weekday !== 0 && weekday !== 6) return true;
  }
  return false;
}

/** Retorno de cada mes y de cada año. El primer y el último mes se marcan si la muestra no los cubre enteros. */
export function calendarReturns(dates: readonly string[], returns: readonly number[]): CalendarReturnRow[] {
  if (returns.length === 0) return [];
  const months = new Map<string, number>();
  returns.forEach((r, i) => {
    const month = dates[i + 1].slice(0, 7);
    months.set(month, (months.get(month) ?? 1) * (1 + r));
  });
  const first = dates[0];
  const last = dates[dates.length - 1];
  const partial = new Set<string>();
  // La base es el cierre del mes anterior solo si después de ella no quedaban ruedas en ese mes.
  if (hasWeekdayLeft(first)) partial.add(first.slice(0, 7));
  if (hasWeekdayLeft(last)) partial.add(last.slice(0, 7));

  const rows = new Map<number, CalendarReturnRow>();
  for (const [month, factor] of months) {
    const year = Number(month.slice(0, 4));
    const m = Number(month.slice(5, 7)) - 1;
    const row = rows.get(year) ?? { year, months: Array.from({ length: 12 }, () => null), partialMonths: [], total: 1, isPartial: false };
    row.months[m] = factor - 1;
    row.total *= factor;
    if (partial.has(month)) row.partialMonths.push(m);
    rows.set(year, row);
  }
  return [...rows.values()]
    .sort((a, b) => a.year - b.year)
    .map((row) => ({ ...row, total: row.total - 1, isPartial: row.partialMonths.length > 0 || row.months.some((m) => m === null) }));
}
