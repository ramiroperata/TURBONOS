import { describe, expect, it } from "vitest";
import { alignSeries } from "@/engine/research/alignSeries";
import { runBacktest } from "@/engine/research/backtest";
import { buildMergedWeights, evaluateMarginalFit, MIN_FIT_SESSIONS } from "@/engine/research/marginalFit";
import type { XrayAssetMeta } from "@/engine/research/xray";
import type { ResearchAssetId, ResearchPortfolioSpec, ResearchSeries } from "@/types/research";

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

function makeSeries(
  id: ResearchAssetId,
  dates: string[],
  returns: readonly number[],
  returnType: ResearchSeries["returnType"] = "total_return"
): ResearchSeries {
  let level = 100;
  const values = [level];
  for (let i = 0; i < dates.length - 1; i++) {
    level *= 1 + returns[i % returns.length];
    values.push(level);
  }
  return {
    id,
    symbol: id.slice(id.lastIndexOf(":") + 1),
    name: id,
    source: id.startsWith("yahoo:") ? "yahoo" : "turbonos",
    returnType,
    currency: "USD",
    dates,
    values,
    fetchedAt: "2026-12-30T00:00:00Z",
    warnings: [],
  };
}

const META: Record<string, XrayAssetMeta> = {
  "yahoo:SPY": { stressGroup: "equity", issuer: "S&P 500", economicGroup: null, region: "global" },
  "yahoo:AGG": { stressGroup: "bonds", issuer: "US Aggregate", economicGroup: null, region: "global" },
  "yahoo:GLD": { stressGroup: "commodity", issuer: "Gold", economicGroup: null, region: "global" },
  "yahoo:YPF": { stressGroup: "argentina", issuer: "YPF", economicGroup: "Grupo YPF", region: "argentina" },
  "turbonos:bonds:YMCXD": { stressGroup: "argentina", issuer: "YPF", economicGroup: "Grupo YPF", region: "argentina" },
  "turbonos:bonds:AL30D": { stressGroup: "argentina", issuer: "Estado Nacional / BCRA", economicGroup: "Estado Nacional / BCRA", region: "argentina" },
  "yahoo:SHORT": { stressGroup: "equity", issuer: "Short", economicGroup: null, region: "global" },
};

const labelOf = (id: ResearchAssetId) => id.slice(id.lastIndexOf(":") + 1);
const metaOf = (id: ResearchAssetId): XrayAssetMeta =>
  META[id] ?? { stressGroup: null, issuer: null, economicGroup: null, region: "unknown" };

const BASE_SPEC: ResearchPortfolioSpec = {
  id: "base",
  name: "Base",
  weights: { "yahoo:SPY": 0.6, "yahoo:AGG": 0.4 },
  rebalance: "quarterly",
  initialCapital: 10_000,
  periodicContribution: 0,
  contributionFreq: "none",
  transactionCostBps: 10,
  annualFeeBps: 0,
};

describe("buildMergedWeights", () => {
  it("prorratea la cartera al sumar un activo nuevo y suma 1", () => {
    const out = buildMergedWeights({ "yahoo:SPY": 0.6, "yahoo:AGG": 0.4 }, "yahoo:GLD", 0.1, { kind: "pro_rata" }, labelOf);
    expect(out.alreadyHeldWeight).toBeCloseTo(0, 8);
    expect(out.effectiveAddWeight).toBeCloseTo(0.1, 8);
    expect(out.weights["yahoo:SPY"]).toBeCloseTo(0.54, 8);
    expect(out.weights["yahoo:AGG"]).toBeCloseTo(0.36, 8);
    expect(out.weights["yahoo:GLD"]).toBeCloseTo(0.1, 8);
    expect(out.warning).toBeNull();
  });

  it("prorratea y suma al peso existente cuando el candidato ya está en cartera", () => {
    const out = buildMergedWeights({ "yahoo:SPY": 0.6, "yahoo:AGG": 0.4 }, "yahoo:SPY", 0.1, { kind: "pro_rata" }, labelOf);
    expect(out.alreadyHeldWeight).toBeCloseTo(0.6, 8);
    expect(out.weights["yahoo:SPY"]).toBeCloseTo(0.64, 8);
    expect(out.weights["yahoo:AGG"]).toBeCloseTo(0.36, 8);
  });

  it("en modo replace recorta si el origen pesa menos que addWeight y avisa", () => {
    const out = buildMergedWeights(
      { "yahoo:SPY": 0.92, "yahoo:AGG": 0.08 },
      "yahoo:GLD",
      0.15,
      { kind: "replace", assetId: "yahoo:AGG" },
      labelOf
    );
    expect(out.effectiveAddWeight).toBeCloseTo(0.08, 8);
    expect(out.weights["yahoo:AGG"]).toBeUndefined();
    expect(out.weights["yahoo:SPY"]).toBeCloseTo(0.92, 8);
    expect(out.weights["yahoo:GLD"]).toBeCloseTo(0.08, 8);
    expect(out.warning).toMatch(/8%/);
  });

  it("en modo replace sobre sí mismo devuelve effectiveAddWeight 0", () => {
    const out = buildMergedWeights(
      { "yahoo:SPY": 0.6, "yahoo:AGG": 0.4 },
      "yahoo:SPY",
      0.1,
      { kind: "replace", assetId: "yahoo:SPY" },
      labelOf
    );
    expect(out.effectiveAddWeight).toBe(0);
    expect(out.warning).not.toBeNull();
  });
});

describe("evaluateMarginalFit", () => {
  it("detecta cuando un activo descorrelacionado baja volatilidad y sube Sharpe", () => {
    const dates = weekdayDates("2023-01-02", 260);
    // SPY oscila con deriva positiva; GLD oscila inversamente con deriva positiva similar.
    const spyR = dates.slice(1).map((_, i) => (i % 2 === 0 ? 0.018 : -0.016));
    const aggR = dates.slice(1).map((_, i) => (i % 3 === 0 ? 0.002 : 0.0005));
    const gldR = dates.slice(1).map((_, i) => (i % 2 === 0 ? -0.015 : 0.0175));

    const summary = evaluateMarginalFit({
      baseSpec: BASE_SPEC,
      candidates: ["yahoo:GLD"],
      addWeight: 0.15,
      funding: { kind: "pro_rata" },
      seriesById: {
        "yahoo:SPY": makeSeries("yahoo:SPY", dates, spyR),
        "yahoo:AGG": makeSeries("yahoo:AGG", dates, aggR),
        "yahoo:GLD": makeSeries("yahoo:GLD", dates, gldR),
      },
      covarianceMethod: "ledoit_wolf",
      riskFreeAnnual: 0.04,
      labelOf,
      metaOf,
    });

    const row = summary.rows[0];
    expect(row.status).toBe("ok");
    expect(row.corrWithPortfolio!).toBeLessThan(0);
    expect(row.deltaVol!).toBeLessThan(0);
    expect(row.deltaSharpe!).toBeGreaterThan(0);
    expect(row.flags.map((f) => f.label)).toContain("Baja vol.");
    expect(row.flags.map((f) => f.label)).toContain("Sube Sharpe");
    expect(row.deltaEffectiveN!).toBeGreaterThan(0);
  });

  it("alinea de a pares: un candidato corto no recorta la muestra de uno largo", () => {
    const longDates = weekdayDates("2022-01-03", 280);
    const shortDates = longDates.slice(180); // 100 ruedas
    const spyR = longDates.slice(1).map((_, i) => (i % 2 === 0 ? 0.01 : -0.008));
    const aggR = longDates.slice(1).map((_, i) => 0.0004 + (i % 5 === 0 ? 0.001 : -0.0005));
    const gldR = longDates.slice(1).map((_, i) => (i % 2 === 0 ? -0.007 : 0.009));

    const summary = evaluateMarginalFit({
      baseSpec: BASE_SPEC,
      candidates: ["yahoo:GLD", "turbonos:bonds:AL30D"],
      addWeight: 0.1,
      funding: { kind: "pro_rata" },
      seriesById: {
        "yahoo:SPY": makeSeries("yahoo:SPY", longDates, spyR),
        "yahoo:AGG": makeSeries("yahoo:AGG", longDates, aggR),
        "yahoo:GLD": makeSeries("yahoo:GLD", longDates, gldR),
        "turbonos:bonds:AL30D": makeSeries("turbonos:bonds:AL30D", shortDates, gldR.slice(0, shortDates.length - 1), "price_return"),
      },
      covarianceMethod: "sample",
      riskFreeAnnual: 0.03,
      labelOf,
      metaOf,
    });

    const gld = summary.rows.find((r) => r.assetId === "yahoo:GLD")!;
    const al30 = summary.rows.find((r) => r.assetId === "turbonos:bonds:AL30D")!;
    expect(gld.tradingDays).toBe(280);
    expect(gld.shortenedByCandidate).toBe(false);
    expect(al30.tradingDays).toBe(100);
    expect(al30.shortenedByCandidate).toBe(true);
    expect(al30.flags.map((f) => f.label)).toContain("Acorta muestra");
    expect(al30.flags.map((f) => f.label)).toContain("Solo precio");
  });

  it("devuelve insufficient_history con métricas null cuando hay menos de MIN_FIT_SESSIONS ruedas", () => {
    const longDates = weekdayDates("2023-01-02", 180);
    const shortDates = longDates.slice(longDates.length - (MIN_FIT_SESSIONS - 10));
    const ret = longDates.slice(1).map((_, i) => (i % 2 === 0 ? 0.006 : -0.004));

    const summary = evaluateMarginalFit({
      baseSpec: BASE_SPEC,
      candidates: ["yahoo:SHORT"],
      addWeight: 0.05,
      funding: { kind: "pro_rata" },
      seriesById: {
        "yahoo:SPY": makeSeries("yahoo:SPY", longDates, ret),
        "yahoo:AGG": makeSeries("yahoo:AGG", longDates, ret.map((v) => v * 0.2)),
        "yahoo:SHORT": makeSeries("yahoo:SHORT", shortDates, ret.slice(0, shortDates.length - 1)),
      },
      covarianceMethod: "ledoit_wolf",
      riskFreeAnnual: 0.04,
      labelOf,
      metaOf,
    });

    const row = summary.rows[0];
    expect(row.status).toBe("insufficient_history");
    expect(row.deltaSharpe).toBeNull();
    expect(row.deltaVol).toBeNull();
    expect(row.corrWithPortfolio).toBeNull();
    expect(row.candidateRiskSharePct).toBeNull();
  });

  it("marca grupo económico compartido al sumar un activo del mismo dueño", () => {
    const dates = weekdayDates("2023-01-02", 180);
    const r1 = dates.slice(1).map((_, i) => (i % 2 === 0 ? 0.01 : -0.007));
    const r2 = dates.slice(1).map((_, i) => (i % 3 === 0 ? 0.005 : -0.003));

    const summary = evaluateMarginalFit({
      baseSpec: { ...BASE_SPEC, weights: { "yahoo:SPY": 0.7, "turbonos:bonds:YMCXD": 0.3 } },
      candidates: ["yahoo:YPF"],
      addWeight: 0.1,
      funding: { kind: "pro_rata" },
      seriesById: {
        "yahoo:SPY": makeSeries("yahoo:SPY", dates, r1),
        "turbonos:bonds:YMCXD": makeSeries("turbonos:bonds:YMCXD", dates, r2),
        "yahoo:YPF": makeSeries("yahoo:YPF", dates, r1.map((v) => v * 1.2)),
      },
      covarianceMethod: "ledoit_wolf",
      riskFreeAnnual: 0.04,
      labelOf,
      metaOf,
    });

    const row = summary.rows[0];
    expect(row.sharesEconomicGroup).toBe(true);
    expect(row.economicGroup).toBe("Grupo YPF");
    expect(row.economicGroupBeforePct).toBeCloseTo(30, 5);
    expect(row.economicGroupAfterPct).toBeCloseTo(37, 5);
    expect(row.flags.map((f) => f.label)).toContain("Mismo grupo");
  });

  it("en modo replace reproduce exactamente los resultados de runBacktest con mergedWeights", () => {
    const dates = weekdayDates("2023-01-02", 200);
    const spyR = dates.slice(1).map((_, i) => (i % 2 === 0 ? 0.012 : -0.009));
    const aggR = dates.slice(1).map((_, i) => (i % 4 === 0 ? 0.002 : -0.0005));
    const gldR = dates.slice(1).map((_, i) => (i % 3 === 0 ? 0.008 : -0.004));
    const seriesById = {
      "yahoo:SPY": makeSeries("yahoo:SPY", dates, spyR),
      "yahoo:AGG": makeSeries("yahoo:AGG", dates, aggR),
      "yahoo:GLD": makeSeries("yahoo:GLD", dates, gldR),
    };

    const summary = evaluateMarginalFit({
      baseSpec: BASE_SPEC,
      candidates: ["yahoo:GLD"],
      addWeight: 0.1,
      funding: { kind: "replace", assetId: "yahoo:AGG" },
      seriesById,
      covarianceMethod: "ledoit_wolf",
      riskFreeAnnual: 0.04,
      labelOf,
      metaOf,
    });

    const row = summary.rows[0];
    const dataset = alignSeries([seriesById["yahoo:SPY"], seriesById["yahoo:AGG"], seriesById["yahoo:GLD"]]);
    const direct = runBacktest(dataset, { ...BASE_SPEC, weights: row.mergedWeights }, { riskFreeAnnual: 0.04 })!;
    expect(row.afterSharpe).toBeCloseTo(direct.metrics.sharpe!, 10);
    expect(row.afterVol).toBeCloseTo(direct.metrics.volatility!, 10);
    expect(row.afterCagr).toBeCloseTo(direct.metrics.cagr!, 10);
  });
});
