import { describe, expect, it } from "vitest";
import { HISTORICAL_CRISES } from "@/data/research/presets";
import { runBacktest } from "@/engine/research/backtest";
import { analyzeCovariance } from "@/engine/research/covariance";
import { STRESS_SCENARIOS } from "@/engine/research/stressTest";
import { buildPortfolioXray, type XrayAssetMeta } from "@/engine/research/xray";
import type { AlignedDataset, ResearchAssetId, ResearchPortfolioSpec } from "@/types/research";

function weekdayDates(startISO: string, count: number): string[] {
  const out: string[] = [];
  const d = new Date(`${startISO}T12:00:00Z`);
  while (out.length < count) {
    const day = d.getUTCDay();
    if (day !== 0 && day !== 6) out.push(d.toISOString().slice(0, 10));
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return out;
}

const META: Record<string, XrayAssetMeta> = {
  "turbonos:bonds:AL30D": {
    stressGroup: "argentina",
    issuer: "Estado Nacional / BCRA",
    economicGroup: "Estado Nacional / BCRA",
    region: "argentina",
  },
  "yahoo:YPF": {
    stressGroup: "argentina",
    issuer: "YPF",
    economicGroup: "Grupo YPF",
    region: "argentina",
  },
  "turbonos:bonds:YMCXD": {
    stressGroup: "argentina",
    issuer: "YPF",
    economicGroup: "Grupo YPF",
    region: "argentina",
  },
  "yahoo:SPY": {
    stressGroup: "equity",
    issuer: "S&P 500",
    economicGroup: null,
    region: "global",
  },
  "yahoo:AGG": {
    stressGroup: "bonds",
    issuer: "US Aggregate",
    economicGroup: null,
    region: "global",
  },
};

const labelOf = (id: ResearchAssetId) => id.slice(id.lastIndexOf(":") + 1);
const metaOf = (id: ResearchAssetId): XrayAssetMeta =>
  META[id] ?? { stressGroup: null, issuer: null, economicGroup: null, region: "unknown" };

describe("buildPortfolioXray", () => {
  it("calcula resumen en US$, concentración, grupos económicos, crisis, estrés y hallazgos", () => {
    const dates = weekdayDates("2020-01-02", 320);
    const n = dates.length - 1;
    const al30 = dates.slice(1).map((d, i) => (d >= "2020-02-20" && d <= "2020-03-23" ? -0.025 : 0.0008 + (i % 5 - 2) * 0.0005));
    const ypf = dates.slice(1).map((d, i) => (d >= "2020-02-20" && d <= "2020-03-23" ? -0.032 : 0.001 + (i % 3 - 1) * 0.004));
    const ymcxd = dates.slice(1).map((d, i) => (d >= "2020-02-20" && d <= "2020-03-23" ? -0.018 : 0.0006 + (i % 4 - 1.5) * 0.001));
    const spy = dates.slice(1).map(() => 0.0015);
    expect(al30).toHaveLength(n);

    const portfolioIds: ResearchAssetId[] = [
      "turbonos:bonds:AL30D",
      "yahoo:YPF",
      "turbonos:bonds:YMCXD",
      "yahoo:SPY",
    ];
    const portfolioDataset: AlignedDataset = {
      dates,
      assetIds: portfolioIds,
      returns: [al30, ypf, ymcxd, spy],
      effectiveStartDate: dates[0],
      effectiveEndDate: dates[n],
      tradingDays: dates.length,
      limitingAssetId: null,
      droppedDaysByAsset: {},
      warnings: [],
    };
    const benchDataset: AlignedDataset = {
      dates,
      assetIds: ["yahoo:SPY"],
      returns: [spy],
      effectiveStartDate: dates[0],
      effectiveEndDate: dates[n],
      tradingDays: dates.length,
      limitingAssetId: null,
      droppedDaysByAsset: {},
      warnings: [],
    };

    const spec: ResearchPortfolioSpec = {
      id: "p1",
      name: "AR pesada",
      weights: {
        "turbonos:bonds:AL30D": 0.6,
        "yahoo:YPF": 0.2,
        "turbonos:bonds:YMCXD": 0.1,
        "yahoo:SPY": 0.1,
      },
      rebalance: "quarterly",
      initialCapital: 10_000,
      periodicContribution: 0,
      contributionFreq: "none",
      transactionCostBps: 10,
      annualFeeBps: 0,
    };
    const benchSpec: ResearchPortfolioSpec = {
      ...spec,
      id: "b1",
      name: "SPY",
      weights: { "yahoo:SPY": 1 },
      rebalance: "none",
    };

    const backtest = runBacktest(portfolioDataset, spec, { riskFreeAnnual: 0.04, benchmarkReturns: spy })!;
    const benchBt = runBacktest(benchDataset, benchSpec, { riskFreeAnnual: 0.04 })!;
    const cov = analyzeCovariance(portfolioDataset.assetIds, portfolioDataset.returns, "ledoit_wolf");

    const xray = buildPortfolioXray({
      backtest,
      benchmark: { label: "SPY", result: benchBt },
      covariance: cov,
      crises: HISTORICAL_CRISES,
      labelOf,
      metaOf,
      priceOnlyLabels: ["AL30D"],
    });

    // Resumen en plata real
    expect(xray.moneySummary.initialCapital).toBe(10_000);
    expect(xray.moneySummary.netContributed).toBe(10_000);
    expect(xray.moneySummary.netGainUsd).toBeCloseTo(backtest.finalValue - backtest.netContributed, 6);
    expect(xray.moneySummary.worstDrawdownUsd).not.toBeNull();
    expect(xray.moneySummary.worstDrawdownUsd!).toBeLessThan(0);
    expect(xray.moneySummary.vsBenchmarkReturnPct).toBeCloseTo(
      ((backtest.metrics.totalReturn ?? 0) - (benchBt.metrics.totalReturn ?? 0)) * 100,
      6
    );
    expect(xray.moneySummary.vsBenchmarkFinalUsd).toBeCloseTo(backtest.finalValue - benchBt.finalValue, 6);
    expect(Number.isNaN(xray.moneySummary.cagrPct ?? 0)).toBe(false);

    // Concentración y grupos económicos
    const expectedEffectiveN = 1 / (0.6 ** 2 + 0.2 ** 2 + 0.1 ** 2 + 0.1 ** 2);
    expect(xray.concentration.effectiveN).toBeCloseTo(expectedEffectiveN, 6);
    expect(xray.concentration.top1?.label).toBe("AL30D");
    expect(xray.concentration.top1?.weightPct).toBeCloseTo(60, 6);
    expect(xray.concentration.top3Pct).toBeCloseTo(90, 6);
    expect(xray.concentration.argentinaWeightPct).toBeCloseTo(90, 6);
    const grupoYpf = xray.concentration.economicGroups.find((g) => g.name === "Grupo YPF");
    expect(grupoYpf).toBeDefined();
    expect(grupoYpf!.weightPct).toBeCloseTo(30, 6);
    expect(grupoYpf!.tickers).toEqual(expect.arrayContaining(["YPF", "YMCXD"]));

    // Crisis: solo COVID-19 queda cubierta en 2020-01..2021-03
    expect(xray.crises.covered.map((c) => c.portfolio.crisis.id)).toEqual(["covid_2020"]);
    expect(xray.crises.uncoveredCount).toBe(HISTORICAL_CRISES.length - 1);

    // Estrés: los 4 escenarios con PnL finito
    expect(xray.stress).toHaveLength(STRESS_SCENARIOS.length);
    for (const s of xray.stress) {
      expect(Number.isFinite(s.result.pnlUsd)).toBe(true);
    }

    // Hallazgos objetivos según umbrales
    const findingIds = new Set(xray.findings.map((f) => f.id));
    expect(findingIds.has("top1")).toBe(true);
    expect(findingIds.has("effective-n")).toBe(true);
    expect(findingIds.has("argentina")).toBe(true);
    expect(findingIds.has("econ-Grupo YPF")).toBe(true);
    expect(findingIds.has("drawdown")).toBe(true);
    expect(findingIds.has("vs-benchmark")).toBe(true);
    expect(findingIds.has("price-only")).toBe(true);
    expect(findingIds.has("short-sample")).toBe(false);
  });

  it("detecta desbalance peso vs riesgo cuando un activo volátil concentra la volatilidad", () => {
    const dates = weekdayDates("2023-01-02", 280);
    const n = dates.length - 1;
    // AGG casi plano, YPF muy volátil y ortogonal
    const agg = Array.from({ length: n }, (_, i) => (i % 2 === 0 ? 0.001 : -0.0008));
    const ypf = Array.from({ length: n }, (_, i) => (i % 4 < 2 ? 0.04 : -0.039));

    const dataset: AlignedDataset = {
      dates,
      assetIds: ["yahoo:AGG", "yahoo:YPF"],
      returns: [agg, ypf],
      effectiveStartDate: dates[0],
      effectiveEndDate: dates[n],
      tradingDays: dates.length,
      limitingAssetId: null,
      droppedDaysByAsset: {},
      warnings: [],
    };
    const spec: ResearchPortfolioSpec = {
      id: "risk-mismatch",
      name: "70/30",
      weights: { "yahoo:AGG": 0.7, "yahoo:YPF": 0.3 },
      rebalance: "quarterly",
      initialCapital: 10_000,
      periodicContribution: 0,
      contributionFreq: "none",
      transactionCostBps: 0,
      annualFeeBps: 0,
    };

    const bt = runBacktest(dataset, spec, { riskFreeAnnual: 0.04 })!;
    const cov = analyzeCovariance(dataset.assetIds, dataset.returns, "sample");
    const xray = buildPortfolioXray({
      backtest: bt,
      covariance: cov,
      crises: HISTORICAL_CRISES,
      labelOf,
      metaOf,
    });

    const top = xray.riskBalance?.topRiskContributor;
    expect(top?.label).toBe("YPF");
    expect(top?.riskSharePct).toBeGreaterThan(90);
    expect(top?.mismatchPp).toBeGreaterThan(60);
    expect(xray.findings.some((f) => f.id === "risk-mismatch")).toBe(true);
  });

  it("no confunde retiros periódicos con pérdidas de mercado en worstDrawdownUsd y marca muestra corta", () => {
    const dates = weekdayDates("2025-01-02", 180);
    const n = dates.length - 1;
    const steady = Array.from({ length: n }, () => 0.001);

    const dataset: AlignedDataset = {
      dates,
      assetIds: ["yahoo:SPY"],
      returns: [steady],
      effectiveStartDate: dates[0],
      effectiveEndDate: dates[n],
      tradingDays: dates.length,
      limitingAssetId: null,
      droppedDaysByAsset: {},
      warnings: [],
    };
    const spec: ResearchPortfolioSpec = {
      id: "withdraw",
      name: "Retiros",
      weights: { "yahoo:SPY": 1 },
      rebalance: "none",
      initialCapital: 10_000,
      periodicContribution: -500,
      contributionFreq: "monthly",
      transactionCostBps: 0,
      annualFeeBps: 0,
    };

    const bt = runBacktest(dataset, spec, { riskFreeAnnual: 0.04 })!;
    const xray = buildPortfolioXray({
      backtest: bt,
      covariance: null,
      crises: HISTORICAL_CRISES,
      labelOf,
      metaOf,
    });

    expect(xray.moneySummary.netContributed).toBeLessThan(10_000);
    expect(xray.moneySummary.netGainUsd).toBeCloseTo(bt.finalValue - bt.netContributed, 6);
    expect(xray.moneySummary.worstDrawdownUsd).toBe(0);
    expect(xray.moneySummary.worstDrawdownPct).toBe(0);
    expect(xray.findings.some((f) => f.id === "short-sample")).toBe(true);
  });
});
