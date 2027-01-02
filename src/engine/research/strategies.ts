/**
 * Estrategias dinámicas causales y validación Walk-Forward fuera de muestra (OOS).
 *
 * Invariante de causalidad: toda decisión tomada al cierre de la rueda `t` usa exclusivamente precios
 * hasta `t` (`levels[a][0..t]`) y retornos hasta `t - 1` (`returns[a][0..t-1]`). Se ejecuta al cierre
 * pagando `transactionCostBps` por punta operada (activos no efectivo) y rige recién desde la rueda `t + 1`.
 *
 * Si el refugio defensivo es `cash:USD`, rinde 0%: nunca se proyecta la tasa UST 3M de hoy hacia atrás.
 * Módulo puro, sin React, Next, red ni variables de entorno.
 */
import { SESSIONS_PER_YEAR, stdev } from "@/engine/portfolio/stats";
import { computeXirr, type XirrCashFlow } from "@/engine/portfolio/xirr";
import { calendarReturns, periodEnds, resolveWeights, rollingSeries, runBacktest } from "@/engine/research/backtest";
import { computeAssetAttribution } from "@/engine/research/backtestAnalytics";
import { defaultConstraints, solveSinglePortfolio } from "@/engine/research/optimizer";
import { projectWeights } from "@/engine/research/projection";
import { computePortfolioMetrics, drawdownCurve } from "@/engine/research/stats";
import { averageRate, type RiskFree } from "@/engine/riskFreeHistory";
import { isoToDayNum } from "@/lib/calendarAR";
import {
  CASH_ASSET_ID,
  type AlignedDataset,
  type BacktestPoint,
  type BacktestResult,
  type OptimizationConstraints,
  type ResearchContributionFreq,
  type ResearchPortfolioSpec,
  type StrategyAssetId,
  type StrategyBacktestResult,
  type StrategyConfig,
  type StrategyRebalanceEvent,
} from "@/types/research";

const FLAT = 1e-12;
const MIN_OOS_SESSIONS = 20;
const MOVE_EPS = 1e-6;
const WEIGHT_FLOOR = 1e-9;

export const DEFAULT_STRATEGY_CONFIG: StrategyConfig = {
  kind: "walk_forward",
  rebalanceFreq: "quarterly",
  optimizerKind: "hrp",
  trainDays: 252,
  windowType: "rolling",
  momentumLookback: 126,
  momentumTopK: 2,
  absoluteFilter: true,
  smaDays: 200,
  volWindowDays: 63,
  maxWeightCap: 1,
  targetVolAnnual: 0.12,
  baseWeightsMode: "portfolio",
  defensiveAssetId: CASH_ASSET_ID,
};

export interface StrategyCapitalSpec {
  initialCapital: number;
  periodicContribution: number;
  contributionFreq: ResearchContributionFreq;
  transactionCostBps: number;
  annualFeeBps?: number;
}

export interface StrategyRunInput {
  dataset: AlignedDataset;
  config: StrategyConfig;
  capital: StrategyCapitalSpec;
  riskFree: RiskFree;
  /** Pesos de la cartera elegida (para `baseWeightsMode: "portfolio"` y fallback). */
  portfolioWeights?: Readonly<Record<string, number>>;
  /** Límites activos de la pestaña Optimización (para `walk_forward`). */
  constraints?: OptimizationConstraints;
  /** Retornos diarios del benchmark alineados con `dataset.returns`. */
  benchmarkReturns?: readonly number[] | null;
}

export interface StrategyComparison {
  strategy: StrategyBacktestResult;
  activeFixed: BacktestResult | null;
  equalWeight: BacktestResult | null;
  benchmark: BacktestResult | null;
  /** Solo para `walk_forward`: misma optimización ajustada una sola vez sobre todo el tramo OOS. */
  inSample: BacktestResult | null;
  /** `OOS − In-Sample`. Negativo indica degradación fuera de muestra. */
  sharpeGap: number | null;
  cagrGap: number | null;
}

export function strategyUsesDefensive(config: StrategyConfig): boolean {
  return config.kind === "trend_sma" || config.kind === "vol_target" || (config.kind === "momentum" && config.absoluteFilter);
}

/** Ruedas de historia previas necesarias para tomar la primera decisión causal. */
export function strategyWarmupDays(config: StrategyConfig): number {
  switch (config.kind) {
    case "walk_forward":
      return Math.max(60, Math.round(config.trainDays));
    case "momentum":
      return Math.max(5, Math.round(config.momentumLookback));
    case "trend_sma":
      return Math.max(5, Math.round(config.smaDays) - 1);
    case "inverse_vol":
    case "vol_target":
      return Math.max(10, Math.round(config.volWindowDays));
  }
}

/** Recorta el dataset desde la rueda `startIndex` (inclusive). */
export function sliceDatasetFrom(dataset: AlignedDataset, startIndex: number): AlignedDataset {
  const from = Math.max(0, Math.min(startIndex, dataset.dates.length));
  const dates = dataset.dates.slice(from);
  return {
    ...dataset,
    dates,
    returns: dataset.returns.map((col) => col.slice(from)),
    effectiveStartDate: dates[0] ?? null,
    effectiveEndDate: dates.at(-1) ?? null,
    tradingDays: dates.length,
  };
}

function buildLevels(returns: readonly (readonly number[])[], n: number): number[][] {
  return returns.map((col) => {
    const out = new Array<number>(n + 1);
    out[0] = 1;
    for (let t = 1; t <= n; t++) out[t] = out[t - 1] * (1 + col[t - 1]);
    return out;
  });
}

function weightsRecord(ids: readonly string[], weights: readonly number[]): Record<string, number> {
  return Object.fromEntries(ids.map((id, i) => [id, weights[i]]));
}

function normalizeWeights(raw: readonly number[]): number[] {
  const sum = raw.reduce((s, v) => s + v, 0);
  if (!(sum > 0)) return raw.map(() => 1 / raw.length);
  return raw.map((v) => v / sum);
}

function baseWeightsFor(
  assetIds: readonly string[],
  mode: StrategyConfig["baseWeightsMode"],
  portfolioWeights?: Readonly<Record<string, number>>
): number[] {
  if (mode === "portfolio" && portfolioWeights) {
    const resolved = resolveWeights(portfolioWeights, assetIds);
    if (resolved) return resolved.target;
  }
  return assetIds.map(() => 1 / assetIds.length);
}

function minAssetsRequired(kind: StrategyConfig["kind"]): number {
  return kind === "trend_sma" || kind === "vol_target" ? 1 : 2;
}

/**
 * Simula una estrategia dinámica causal desde `warmupDays` hasta el final de `dataset`.
 * Devuelve null si el universo o la historia no alcanzan para cubrir calentamiento + 20 ruedas OOS.
 */
export function runStrategyBacktest(input: StrategyRunInput): StrategyBacktestResult | null {
  const { dataset, config, capital, riskFree, portfolioWeights, constraints, benchmarkReturns = null } = input;
  const { dates, returns, assetIds } = dataset;
  const n = dates.length - 1;
  const numAssets = assetIds.length;
  if (!(capital.initialCapital > 0) || numAssets < minAssetsRequired(config.kind)) return null;

  const warmupDays = strategyWarmupDays(config);
  const startIndex = warmupDays;
  const oosN = n - startIndex;
  if (oosN < MIN_OOS_SESSIONS) return null;

  const usesDef = strategyUsesDefensive(config);
  const defInUniverseIdx = assetIds.indexOf(config.defensiveAssetId as (typeof assetIds)[number]);
  const effectiveDefId: StrategyAssetId =
    usesDef && defInUniverseIdx >= 0 ? assetIds[defInUniverseIdx] : CASH_ASSET_ID;
  const usesCash = usesDef && effectiveDefId === CASH_ASSET_ID;

  const simAssetIds: StrategyAssetId[] = usesCash ? [...assetIds, CASH_ASSET_ID] : [...assetIds];
  const simCount = simAssetIds.length;
  const defIdx = usesDef ? (usesCash ? numAssets : defInUniverseIdx) : -1;

  const simReturns: number[][] = usesCash
    ? [...returns.map((col) => [...col]), Array.from({ length: n }, () => 0)]
    : returns.map((col) => [...col]);

  const levels = buildLevels(returns, n);
  const baseAssetWeights = baseWeightsFor(assetIds, config.baseWeightsMode, portfolioWeights);
  const baseSimWeights = new Array<number>(simCount).fill(0);
  for (let a = 0; a < numAssets; a++) baseSimWeights[a] = baseAssetWeights[a];

  const oosDates = dates.slice(startIndex);
  const oosSimReturns = simReturns.map((col) => col.slice(startIndex));
  const oosBenchmark = benchmarkReturns ? benchmarkReturns.slice(startIndex) : null;
  const isRebalanceDay = periodEnds(oosDates, config.rebalanceFreq);
  const isFlowDay = periodEnds(oosDates, capital.contributionFreq);

  const annualFeeRate = Math.min(0.99, Math.max(0, capital.annualFeeBps ?? 0) / 10_000);
  const dailyFeeFactor = annualFeeRate > 0 ? (1 - annualFeeRate) ** (1 / SESSIONS_PER_YEAR) : 1;
  const wfConstraints: OptimizationConstraints = {
    ...(constraints ?? defaultConstraints()),
    expectedReturnMode: "historical",
  };

  const computeSignalAt = (t: number, prevWeights: readonly number[]): { weights: number[]; usedFallback: boolean } => {
    const next = new Array<number>(simCount).fill(0);

    if (config.kind === "momentum") {
      const lookback = Math.max(5, Math.round(config.momentumLookback));
      const trail = levels.map((lv) => lv[t] / lv[t - lookback] - 1);
      const excludeDef = config.absoluteFilter && !usesCash && defIdx >= 0 && numAssets >= 2;
      const candidates = assetIds.map((_, a) => a).filter((a) => !excludeDef || a !== defIdx);
      const k = Math.max(1, Math.min(Math.round(config.momentumTopK), candidates.length));
      const ranked = [...candidates].sort((a, b) => trail[b] - trail[a] || a - b);
      const hurdle = excludeDef ? trail[defIdx] : 0;
      const slice = 1 / k;
      for (const idx of ranked.slice(0, k)) {
        if (config.absoluteFilter && trail[idx] <= hurdle) next[defIdx] += slice;
        else next[idx] += slice;
      }
      return { weights: normalizeWeights(next), usedFallback: false };
    }

    if (config.kind === "trend_sma") {
      const window = Math.max(5, Math.round(config.smaDays));
      const from = t - window + 1;
      for (let a = 0; a < numAssets; a++) {
        if (a === defIdx) {
          next[a] += baseAssetWeights[a];
          continue;
        }
        let sum = 0;
        for (let i = from; i <= t; i++) sum += levels[a][i];
        const sma = sum / window;
        if (levels[a][t] >= sma) next[a] += baseAssetWeights[a];
        else next[defIdx] += baseAssetWeights[a];
      }
      return { weights: normalizeWeights(next), usedFallback: false };
    }

    if (config.kind === "inverse_vol") {
      const window = Math.max(10, Math.round(config.volWindowDays));
      const sds = returns.map((col) => stdev(col.slice(t - window, t)));
      if (sds.some((sd) => sd === null || sd < FLAT)) {
        for (let a = 0; a < numAssets; a++) next[a] = 1 / numAssets;
        return { weights: next, usedFallback: true };
      }
      const raw = normalizeWeights(sds.map((sd) => 1 / sd!));
      const cap = Math.min(1, Math.max(config.maxWeightCap, 1 / numAssets + WEIGHT_FLOOR));
      const projected = projectWeights(raw, {
        lower: raw.map(() => 0),
        upper: raw.map(() => cap),
        groups: [],
      });
      for (let a = 0; a < numAssets; a++) next[a] = projected[a];
      return { weights: normalizeWeights(next), usedFallback: false };
    }

    if (config.kind === "vol_target") {
      const window = Math.max(10, Math.round(config.volWindowDays));
      const portSlice = new Array<number>(window);
      for (let i = 0; i < window; i++) {
        const retIdx = t - window + i;
        let r = 0;
        for (let a = 0; a < numAssets; a++) r += baseAssetWeights[a] * returns[a][retIdx];
        portSlice[i] = r;
      }
      const sd = stdev(portSlice);
      const realizedVol = sd !== null ? sd * Math.sqrt(SESSIONS_PER_YEAR) : 0;
      const targetVol = Math.max(0.01, config.targetVolAnnual);
      const scale = realizedVol > 1e-8 ? Math.min(1, targetVol / realizedVol) : 1;
      for (let a = 0; a < numAssets; a++) next[a] += scale * baseAssetWeights[a];
      next[defIdx] += 1 - scale;
      return { weights: normalizeWeights(next), usedFallback: false };
    }

    // walk_forward
    const trainLen = Math.max(60, Math.round(config.trainDays));
    const winStart = config.windowType === "expanding" ? 0 : Math.max(0, t - trainLen);
    const winDataset: AlignedDataset = {
      ...dataset,
      dates: dates.slice(winStart, t + 1),
      returns: returns.map((col) => col.slice(winStart, t)),
      effectiveStartDate: dates[winStart],
      effectiveEndDate: dates[t],
      tradingDays: t - winStart + 1,
    };
    // El retorno esperado es el promedio de la ventana: la tasa también, y no la de hoy, que entonces no se sabía.
    const solved = solveSinglePortfolio(
      { dataset: winDataset, constraints: wfConstraints, riskFreeAnnual: averageRate(riskFree, winDataset.dates) },
      config.optimizerKind
    );
    if (!solved) {
      return { weights: normalizeWeights(prevWeights), usedFallback: true };
    }
    for (let a = 0; a < numAssets; a++) next[a] = solved.weights[a];
    return { weights: normalizeWeights(next), usedFallback: solved.usedFallback };
  };

  const initialSignal = computeSignalAt(startIndex, baseSimWeights);
  let weights = [...initialSignal.weights];
  let value = capital.initialCapital;
  let index = 1;
  let netContributed = capital.initialCapital;
  let turnover = 0;
  let rebalanceCount = 0;
  let totalCostsPaid = 0;
  let totalAnnualFeesPaid = 0;
  let depletedDate: string | null = null;
  let fallbackCount = initialSignal.usedFallback ? 1 : 0;
  let totalWindows = 1;

  const dailyReturns: number[] = [];
  const levelsOut: Array<{ value: number; index: number }> = [{ value, index }];
  const weightSeries: number[][] = simAssetIds.map((_, a) => [weights[a]]);
  const xirrFlows: XirrCashFlow[] = [{ date: oosDates[0], amount: -capital.initialCapital }];
  const rebalanceHistory: StrategyRebalanceEvent[] = [
    {
      date: oosDates[0],
      turnover: 0,
      weights: weightsRecord(simAssetIds, weights),
      ...(initialSignal.usedFallback ? { usedFallback: true } : {}),
    },
  ];

  for (let k = 1; k <= oosN; k++) {
    const t = startIndex + k;
    let growth = 0;
    const grown = weights.map((w, a) => {
      const g = w * (1 + oosSimReturns[a][k - 1]);
      growth += g;
      return g;
    });
    weights = grown.map((g) => g / growth);

    let cost = 0;
    if (isRebalanceDay[k]) {
      const signal = computeSignalAt(t, weights);
      const moved = weights.reduce((s, w, a) => s + Math.abs(signal.weights[a] - w), 0) / 2;
      const traded = weights.reduce(
        (s, w, a) => (simAssetIds[a] === CASH_ASSET_ID ? s : s + Math.abs(signal.weights[a] - w)),
        0
      );
      cost = (Math.max(0, capital.transactionCostBps) / 10_000) * traded;
      turnover += moved;
      if (moved > MOVE_EPS) rebalanceCount += 1;
      totalCostsPaid += value * growth * cost;
      weights = [...signal.weights];
      totalWindows += 1;
      if (signal.usedFallback) fallbackCount += 1;
      rebalanceHistory.push({
        date: oosDates[k],
        turnover: moved,
        weights: weightsRecord(simAssetIds, weights),
        ...(signal.usedFallback ? { usedFallback: true } : {}),
      });
    }

    const afterRebal = growth * (1 - cost);
    if (dailyFeeFactor < 1) totalAnnualFeesPaid += value * afterRebal * (1 - dailyFeeFactor);
    const factor = afterRebal * dailyFeeFactor;
    dailyReturns.push(factor - 1);
    index *= factor;
    value *= factor;

    if (isFlowDay[k] && depletedDate === null && capital.periodicContribution !== 0) {
      const flow = Math.max(capital.periodicContribution, -value);
      value += flow;
      netContributed += flow;
      if (flow !== 0) xirrFlows.push({ date: oosDates[k], amount: -flow });
      if (value <= 0) depletedDate = oosDates[k];
    }

    levelsOut.push({ value, index });
    for (let a = 0; a < simCount; a++) weightSeries[a].push(weights[a]);
  }

  if (value > 0) xirrFlows.push({ date: oosDates[oosN], amount: value });
  const xirr = computeXirr(xirrFlows);
  const drawdowns = drawdownCurve(dailyReturns);
  const calendarDays = isoToDayNum(oosDates[oosN]) - isoToDayNum(oosDates[0]);
  const metrics = computePortfolioMetrics({ dates: oosDates, returns: dailyReturns, riskFree, benchmark: oosBenchmark });

  const latestRaw = computeSignalAt(n, weights);
  const latestTurnover = weights.reduce((s, w, a) => s + Math.abs(latestRaw.weights[a] - w), 0) / 2;
  const latestSignal: StrategyRebalanceEvent = {
    date: oosDates[oosN],
    turnover: latestTurnover,
    weights: weightsRecord(simAssetIds, latestRaw.weights),
    ...(latestRaw.usedFallback ? { usedFallback: true } : {}),
  };

  const attribution = computeAssetAttribution<StrategyAssetId>({
    assetIds: simAssetIds,
    targetWeights: initialSignal.weights,
    assetReturns: oosSimReturns,
    weightSeries,
    dates: oosDates,
    worstDrawdown: metrics.topDrawdowns[0] ?? null,
  });

  const avgDefensiveWeight = defIdx >= 0 ? attribution[defIdx].averageWeight : null;
  const warnings: string[] = [];
  if (usesCash) {
    warnings.push("El efectivo en dólares rinde 0%: no cobra la tasa sin riesgo, así que le resta al Sharpe.");
  }
  if (config.kind === "walk_forward" && fallbackCount > 0) {
    warnings.push(
      `En ${fallbackCount} de ${totalWindows} ventanas no hubo solución óptima (o ningún activo superó la tasa sin riesgo) y se usó respaldo.`
    );
  }
  if (config.kind === "inverse_vol" && fallbackCount > 0) {
    warnings.push(`En ${fallbackCount} de ${totalWindows} decisiones hubo un activo quieto y se repartió en partes iguales.`);
  }
  if (depletedDate !== null) {
    warnings.push("Los retiros agotaron el capital. El rendimiento sigue midiendo la estrategia, sin plata adentro.");
  }
  if (config.kind === "trend_sma" && numAssets === 1 && !usesCash) {
    warnings.push("Con un solo activo, elegí Efectivo US$ (0%) como refugio para que el filtro de tendencia pueda salir del mercado.");
  }

  return {
    config,
    assetIds: simAssetIds,
    startDate: oosDates[0],
    endDate: oosDates[oosN],
    warmupDays,
    points: levelsOut.map((l, i): BacktestPoint => ({ date: oosDates[i], value: l.value, twrIndex: l.index, drawdown: drawdowns[i] })),
    dailyReturns,
    metrics,
    rolling: rollingSeries(oosDates, dailyReturns, riskFree, oosBenchmark),
    calendar: calendarReturns(oosDates, dailyReturns),
    finalValue: value,
    netContributed,
    turnoverAnnualized: calendarDays > 0 ? turnover / (calendarDays / 365) : null,
    rebalanceCount,
    totalCostsPaid,
    totalAnnualFeesPaid,
    investorXirr: xirr.status === "ok" ? xirr.rate : null,
    depletedDate,
    finalWeights: weightsRecord(simAssetIds, weights),
    latestSignal,
    weightSeries,
    assetAttribution: attribution.map(({ assetId, averageWeight, finalWeight, assetTotalReturn, returnContribution, worstDrawdownContribution }) => ({
      assetId,
      averageWeight,
      finalWeight,
      assetTotalReturn,
      returnContribution,
      worstDrawdownContribution,
    })),
    avgDefensiveWeight,
    fallbackCount,
    totalWindows,
    rebalanceHistory,
    warnings,
  };
}

/** Construye una serie sintética de benchmark alineada con `oosDates` para comparar curvas en el tramo OOS. */
function runBenchmarkOnOos(
  oosDates: readonly string[],
  oosBenchmarkReturns: readonly number[] | null,
  capital: StrategyCapitalSpec,
  riskFree: RiskFree
): BacktestResult | null {
  if (!oosBenchmarkReturns || oosBenchmarkReturns.length !== oosDates.length - 1) return null;
  const benchId = "yahoo:BENCH" as const;
  const benchDataset: AlignedDataset = {
    assetIds: [benchId],
    dates: [...oosDates],
    returns: [[...oosBenchmarkReturns]],
    effectiveStartDate: oosDates[0] ?? null,
    effectiveEndDate: oosDates.at(-1) ?? null,
    tradingDays: oosDates.length,
    limitingAssetId: null,
    droppedDaysByAsset: { [benchId]: 0 },
    warnings: [],
  };
  return runBacktest(
    benchDataset,
    {
      id: "bench-oos",
      name: "Benchmark",
      weights: { [benchId]: 1 },
      rebalance: "none",
      initialCapital: capital.initialCapital,
      periodicContribution: capital.contributionFreq === "none" ? 0 : capital.periodicContribution,
      contributionFreq: capital.contributionFreq,
      transactionCostBps: 0,
      annualFeeBps: 0,
    },
    { riskFree }
  );
}

/**
 * Compara la estrategia fuera de muestra contra la cartera fija elegida, 1/N, el benchmark y —en
 * Walk-Forward— contra el ajuste In-Sample hecho una sola vez sobre las mismas fechas OOS.
 */
export function buildStrategyComparison(
  input: StrategyRunInput & { activeSpec: ResearchPortfolioSpec }
): StrategyComparison | null {
  const strategy = runStrategyBacktest(input);
  if (!strategy) return null;

  const { dataset, config, capital, riskFree, constraints, benchmarkReturns = null, activeSpec } = input;
  const oosDataset = sliceDatasetFrom(dataset, strategy.warmupDays);
  const oosBench = benchmarkReturns ? benchmarkReturns.slice(strategy.warmupDays) : null;
  const opts = { riskFree, benchmarkReturns: oosBench };

  const activeFixed = runBacktest(oosDataset, activeSpec, opts);

  const eqWeight = 1 / oosDataset.assetIds.length;
  const equalSpec: ResearchPortfolioSpec = {
    id: "equal-weight-oos",
    name: "1/N",
    weights: Object.fromEntries(oosDataset.assetIds.map((id) => [id, eqWeight])),
    rebalance: config.rebalanceFreq,
    initialCapital: capital.initialCapital,
    periodicContribution: capital.contributionFreq === "none" ? 0 : capital.periodicContribution,
    contributionFreq: capital.contributionFreq,
    transactionCostBps: capital.transactionCostBps,
    annualFeeBps: capital.annualFeeBps,
  };
  const equalWeight = runBacktest(oosDataset, equalSpec, opts);
  const benchmark = runBenchmarkOnOos(oosDataset.dates, oosBench, capital, riskFree);

  let inSample: BacktestResult | null = null;
  if (config.kind === "walk_forward") {
    const wfConstraints: OptimizationConstraints = {
      ...(constraints ?? defaultConstraints()),
      expectedReturnMode: "historical",
    };
    const solved = solveSinglePortfolio({ dataset: oosDataset, constraints: wfConstraints, riskFreeAnnual: averageRate(riskFree, oosDataset.dates) }, config.optimizerKind);
    if (solved) {
      const inSampleSpec: ResearchPortfolioSpec = {
        ...activeSpec,
        id: "in-sample-oos",
        name: "In-Sample",
        weights: weightsRecord(oosDataset.assetIds, solved.weights),
        rebalance: config.rebalanceFreq,
      };
      inSample = runBacktest(oosDataset, inSampleSpec, opts);
    }
  }

  const sharpeGap =
    inSample && strategy.metrics.sharpe !== null && inSample.metrics.sharpe !== null
      ? strategy.metrics.sharpe - inSample.metrics.sharpe
      : null;
  const cagrGap =
    inSample && strategy.metrics.cagr !== null && inSample.metrics.cagr !== null
      ? strategy.metrics.cagr - inSample.metrics.cagr
      : null;

  return { strategy, activeFixed, equalWeight, benchmark, inSample, sharpeGap, cagrGap };
}
