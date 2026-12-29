/**
 * Radiografía descriptiva de cartera en dólares.
 *
 * Resume en plata real, concentración efectiva, grupos económicos compartidos,
 * aporte al riesgo, crisis históricas y escenarios de estrés sobre los motores
 * existentes (`backtest`, `evaluateCrises`, `riskContribution`, `stressTest`).
 * No inventa puntajes ni da recomendaciones de compra o venta.
 * Módulo puro: sin React, Next, red ni variables de entorno.
 */
import { evaluateCrises } from "./backtestAnalytics";
import { riskContribution } from "./covariance";
import { runCustomStressTest, shocksForScenario, STRESS_SCENARIOS } from "./stressTest";
import type {
  BacktestResult,
  CovarianceAnalysis,
  CrisisPerformanceRow,
  CrisisScenario,
  ResearchAssetId,
  StressGroupKey,
  StressTestResult,
} from "@/types/research";

export interface XrayAssetMeta {
  stressGroup: StressGroupKey | null;
  issuer: string | null;
  economicGroup: string | null;
  region: "argentina" | "global" | "unknown";
}

export interface XrayFinding {
  id: string;
  severity: "warn" | "info";
  title: string;
  detail: string;
}

export interface XrayMoneySummary {
  initialCapital: number;
  netContributed: number;
  finalValue: number;
  netGainUsd: number;
  totalReturnPct: number | null;
  cagrPct: number | null;
  worstDrawdownPct: number | null;
  /** Pérdida en US$ medida del pico al valle sobre `backtest.points`. */
  worstDrawdownUsd: number | null;
  longestRecoveryDays: number | null;
  stillUnderwater: boolean;
  vsBenchmarkReturnPct: number | null;
  vsBenchmarkFinalUsd: number | null;
  annualizedVolPct: number | null;
  sharpe: number | null;
  tradingDays: number;
  startDate: string | null;
  endDate: string | null;
}

export interface XrayGroupWeight {
  key: StressGroupKey | "other";
  label: string;
  weightPct: number;
}

export interface XrayEconomicGroup {
  name: string;
  weightPct: number;
  tickers: string[];
}

export interface XrayConcentration {
  assetCount: number;
  /** Número efectivo de activos: 1 / Σ w_i². */
  effectiveN: number;
  top1: { id: ResearchAssetId; label: string; weightPct: number } | null;
  top3Pct: number;
  byGroup: XrayGroupWeight[];
  argentinaWeightPct: number;
  economicGroups: XrayEconomicGroup[];
}

export interface XrayRiskRow {
  id: ResearchAssetId;
  label: string;
  weightPct: number;
  riskSharePct: number;
  mismatchPp: number;
}

export interface XrayRiskBalance {
  rows: XrayRiskRow[];
  topRiskContributor: XrayRiskRow | null;
}

export interface PortfolioXrayInput {
  backtest: BacktestResult;
  benchmark?: { label: string; result: BacktestResult } | null;
  covariance?: CovarianceAnalysis | null;
  crises: readonly CrisisScenario[];
  labelOf: (id: ResearchAssetId) => string;
  metaOf: (id: ResearchAssetId) => XrayAssetMeta;
  priceOnlyLabels?: readonly string[];
}

export interface PortfolioXrayResult {
  moneySummary: XrayMoneySummary;
  concentration: XrayConcentration;
  riskBalance: XrayRiskBalance | null;
  crises: {
    covered: Array<{ portfolio: CrisisPerformanceRow; benchmark: CrisisPerformanceRow | null }>;
    uncoveredCount: number;
  };
  stress: Array<{ scenario: (typeof STRESS_SCENARIOS)[number]; result: StressTestResult }>;
  findings: XrayFinding[];
}

const GROUP_LABEL: Record<StressGroupKey | "other", string> = {
  equity: "Acciones globales",
  bonds: "Bonos globales / caja",
  commodity: "Materias primas",
  argentina: "Argentina",
  other: "Sin clasificar",
};

const pct1 = (v: number) => `${v.toFixed(1).replace(".", ",")}%`;

function peakToTroughUsd(points: BacktestResult["points"], initialCapital: number): number | null {
  if (points.length === 0) return null;
  let peakValue = initialCapital * points[0].twrIndex;
  let worstLoss = 0;
  for (const pt of points) {
    const scaled = initialCapital * pt.twrIndex;
    if (scaled > peakValue) peakValue = scaled;
    const loss = scaled - peakValue;
    if (loss < worstLoss) worstLoss = loss;
  }
  return worstLoss < 0 ? worstLoss : 0;
}

function normalizedWeights(specWeights: Record<string, number>): Array<[ResearchAssetId, number]> {
  const positive = Object.entries(specWeights).filter(([, w]) => Number.isFinite(w) && w > 0);
  const sum = positive.reduce((s, [, w]) => s + w, 0);
  if (!(sum > 0)) return [];
  return positive
    .map(([id, w]): [ResearchAssetId, number] => [id as ResearchAssetId, w / sum])
    .sort((a, b) => b[1] - a[1]);
}

export function buildPortfolioXray(input: PortfolioXrayInput): PortfolioXrayResult {
  const { backtest, benchmark = null, covariance = null, crises, labelOf, metaOf, priceOnlyLabels = [] } = input;
  const { points, metrics, spec, finalValue, netContributed } = backtest;
  const entries = normalizedWeights(spec.weights);

  // 1. Resumen en plata real
  const topDrawdowns = metrics.topDrawdowns;
  const recoveryValues = topDrawdowns.map((d) => d.daysToRecovery).filter((d): d is number => d !== null);
  const stillUnderwater = topDrawdowns.some((d) => d.recoveryDate === null);
  const longestRecoveryDays = recoveryValues.length > 0 ? Math.max(...recoveryValues) : null;
  const totalReturnPct = metrics.totalReturn === null ? null : metrics.totalReturn * 100;
  const benchReturnPct = benchmark?.result.metrics.totalReturn != null ? benchmark.result.metrics.totalReturn * 100 : null;
  const vsBenchmarkReturnPct =
    totalReturnPct !== null && benchReturnPct !== null ? totalReturnPct - benchReturnPct : null;
  const vsBenchmarkFinalUsd = benchmark ? finalValue - benchmark.result.finalValue : null;

  const moneySummary: XrayMoneySummary = {
    initialCapital: spec.initialCapital,
    netContributed,
    finalValue,
    netGainUsd: finalValue - netContributed,
    totalReturnPct,
    cagrPct: metrics.cagr === null ? null : metrics.cagr * 100,
    worstDrawdownPct: metrics.maxDrawdown === null ? null : metrics.maxDrawdown * 100,
    worstDrawdownUsd: peakToTroughUsd(points, spec.initialCapital),
    longestRecoveryDays,
    stillUnderwater,
    vsBenchmarkReturnPct,
    vsBenchmarkFinalUsd,
    annualizedVolPct: metrics.volatility === null ? null : metrics.volatility * 100,
    sharpe: metrics.sharpe,
    tradingDays: metrics.observations,
    startDate: points[0]?.date ?? null,
    endDate: points.at(-1)?.date ?? null,
  };

  // 2. Concentración efectiva y grupos económicos
  const sumSq = entries.reduce((s, [, w]) => s + w * w, 0);
  const effectiveN = sumSq > 0 ? 1 / sumSq : 0;
  const top1 = entries[0]
    ? { id: entries[0][0], label: labelOf(entries[0][0]), weightPct: entries[0][1] * 100 }
    : null;
  const top3Pct = entries.slice(0, 3).reduce((s, [, w]) => s + w, 0) * 100;

  const groupTotals = new Map<StressGroupKey | "other", number>();
  let argentinaWeightPct = 0;
  const econMap = new Map<string, { weightPct: number; tickers: string[] }>();

  for (const [id, w] of entries) {
    const meta = metaOf(id);
    const key: StressGroupKey | "other" = meta.stressGroup ?? "other";
    const wPct = w * 100;
    groupTotals.set(key, (groupTotals.get(key) ?? 0) + wPct);
    if (meta.region === "argentina") argentinaWeightPct += wPct;
    if (meta.economicGroup) {
      const prev = econMap.get(meta.economicGroup) ?? { weightPct: 0, tickers: [] };
      prev.weightPct += wPct;
      const ticker = labelOf(id);
      if (!prev.tickers.includes(ticker)) prev.tickers.push(ticker);
      econMap.set(meta.economicGroup, prev);
    }
  }

  const byGroup: XrayGroupWeight[] = [...groupTotals.entries()]
    .map(([key, weightPct]) => ({ key, label: GROUP_LABEL[key], weightPct }))
    .sort((a, b) => b.weightPct - a.weightPct);

  const economicGroups: XrayEconomicGroup[] = [...econMap.entries()]
    .map(([name, info]) => ({ name, ...info }))
    .sort((a, b) => b.weightPct - a.weightPct);

  const concentration: XrayConcentration = {
    assetCount: entries.length,
    effectiveN,
    top1,
    top3Pct,
    byGroup,
    argentinaWeightPct,
    economicGroups,
  };

  // 3. Peso vs aporte al riesgo
  let riskBalance: XrayRiskBalance | null = null;
  if (covariance && covariance.assetIds.length > 0) {
    const weightMap = new Map(entries);
    const rawAligned = covariance.assetIds.map((id) => weightMap.get(id) ?? 0);
    const alignedSum = rawAligned.reduce((s, w) => s + w, 0);
    if (alignedSum > 0) {
      const aligned = rawAligned.map((w) => w / alignedSum);
      const contrib = riskContribution(covariance.assetIds, covariance.matrix, aligned);
      if (contrib) {
        const rows: XrayRiskRow[] = contrib.assetIds
          .map((id, i) => {
            const weightPct = contrib.weights[i] * 100;
            const riskSharePct = contrib.percent[i] * 100;
            return {
              id,
              label: labelOf(id),
              weightPct,
              riskSharePct,
              mismatchPp: riskSharePct - weightPct,
            };
          })
          .filter((r) => r.weightPct > 0.05 || Math.abs(r.riskSharePct) > 0.05)
          .sort((a, b) => b.riskSharePct - a.riskSharePct);
        riskBalance = { rows, topRiskContributor: rows[0] ?? null };
      }
    }
  }

  // 4. Crisis históricas
  const dates = points.map((p) => p.date);
  const portfolioCrises = evaluateCrises(dates, backtest.dailyReturns, crises);
  const benchmarkCrises = benchmark
    ? evaluateCrises(
        benchmark.result.points.map((p) => p.date),
        benchmark.result.dailyReturns,
        crises
      )
    : null;

  const covered: PortfolioXrayResult["crises"]["covered"] = [];
  let uncoveredCount = 0;
  portfolioCrises.forEach((row, i) => {
    if (row.covered) {
      covered.push({
        portfolio: row,
        benchmark: benchmarkCrises?.[i]?.covered ? benchmarkCrises[i] : null,
      });
    } else {
      uncoveredCount += 1;
    }
  });

  // 5. Escenarios de estrés
  const assetIds = entries.map(([id]) => id);
  const weights = entries.map(([, w]) => w);
  const stress = STRESS_SCENARIOS.map((scenario) => {
    const mapped = shocksForScenario(assetIds, scenario, (id) => metaOf(id).stressGroup);
    const result = runCustomStressTest({
      label: scenario.label,
      assetIds,
      weights,
      shocksByAsset: mapped.shocksByAsset,
      initialCapital: spec.initialCapital,
      ungroupedIds: mapped.ungroupedIds,
    });
    return { scenario, result };
  });

  // 6. Hallazgos objetivos (sin puntajes ni consejos)
  const findings: XrayFinding[] = [];
  if (top1 && top1.weightPct >= 35) {
    findings.push({
      id: "top1",
      severity: "warn",
      title: `Un solo activo concentra ${pct1(top1.weightPct)} de la cartera`,
      detail: `${top1.label} pesa más de un tercio del capital inicial.`,
    });
  }
  if (entries.length >= 3 && effectiveN < 2.5) {
    findings.push({
      id: "effective-n",
      severity: "warn",
      title: `Diversificación efectiva baja (${effectiveN.toFixed(1).replace(".", ",")} activos equivalentes de ${entries.length})`,
      detail: "Aunque haya varios tickers, la mayor parte del peso está concentrada en pocos.",
    });
  }
  if (argentinaWeightPct >= 50) {
    findings.push({
      id: "argentina",
      severity: "warn",
      title: `Alta exposición a riesgo Argentina (${pct1(argentinaWeightPct)})`,
      detail: "Más de la mitad de la cartera depende de activos locales o riesgo soberano argentino.",
    });
  }
  for (const eg of economicGroups) {
    if (eg.tickers.length >= 2 && eg.weightPct >= 25) {
      findings.push({
        id: `econ-${eg.name}`,
        severity: "warn",
        title: `Varios papeles del mismo emisor o grupo (${eg.name}: ${eg.tickers.join(", ")})`,
        detail: `En conjunto suman ${pct1(eg.weightPct)} de la cartera.`,
      });
    }
  }
  if (
    riskBalance?.topRiskContributor &&
    riskBalance.topRiskContributor.riskSharePct >= 50 &&
    riskBalance.topRiskContributor.mismatchPp >= 15
  ) {
    const top = riskBalance.topRiskContributor;
    findings.push({
      id: "risk-mismatch",
      severity: "warn",
      title: `El riesgo está concentrado en ${top.label}: pesa ${pct1(top.weightPct)} pero explica ${pct1(top.riskSharePct)} de la volatilidad`,
      detail: "La diversificación por monto no garantiza diversificación por riesgo.",
    });
  }
  if (moneySummary.worstDrawdownPct !== null && moneySummary.worstDrawdownPct <= -30) {
    findings.push({
      id: "drawdown",
      severity: "warn",
      title: `Caída histórica severa (${pct1(moneySummary.worstDrawdownPct)})`,
      detail: "En el período analizado, la cartera llegó a perder al menos 30% desde su máximo en dólares.",
    });
  }
  if (benchmark && vsBenchmarkReturnPct !== null && vsBenchmarkReturnPct < -5) {
    findings.push({
      id: "vs-benchmark",
      severity: "info",
      title: `Rindió ${pct1(Math.abs(vsBenchmarkReturnPct)).replace("%", "")} pp menos que ${benchmark.label} en el mismo período`,
      detail: "Comparación directa sobre las mismas ruedas comunes en dólares.",
    });
  }
  if (moneySummary.tradingDays < 252) {
    findings.push({
      id: "short-sample",
      severity: "info",
      title: `Muestra corta (${moneySummary.tradingDays} ruedas): los promedios cambian fuerte con pocos meses`,
      detail: "Al menos un activo limita la historia común a menos de un año de mercado.",
    });
  }
  if (priceOnlyLabels.length > 0) {
    findings.push({
      id: "price-only",
      severity: "info",
      title: `Series sin dividendos/intereses: ${priceOnlyLabels.join(", ")}`,
      detail: "El retorno total real fue mayor si esos activos pagaron rentas durante el período.",
    });
  }

  return {
    moneySummary,
    concentration,
    riskBalance,
    crises: { covered, uncoveredCount },
    stress,
    findings,
  };
}
