import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { alignSeries } from "@/engine/research/alignSeries";
import { calendarReturns, compareRebalanceRules, resolveWeights, runBacktest } from "@/engine/research/backtest";
import { computeCohortAnalysis, evaluateCrises } from "@/engine/research/backtestAnalytics";
import { analyzeCovariance, isPositiveDefinite, portfolioVolatility, riskContribution } from "@/engine/research/covariance";
import { defaultConstraints, optimizePortfolios, solveMeanVariance, solveSinglePortfolio } from "@/engine/research/optimizer";
import { DEFAULT_MONTE_CARLO_CONFIG, runMonteCarlo } from "@/engine/research/monteCarlo";
import { isWithin, projectWeights } from "@/engine/research/projection";
import { runParameterSensitivity } from "@/engine/research/sensitivity";
import { computePortfolioMetrics, topDrawdowns } from "@/engine/research/stats";
import { buildStrategyComparison, DEFAULT_STRATEGY_CONFIG, runStrategyBacktest } from "@/engine/research/strategies";
import { runConditionalStressTest, runCustomStressTest, shocksForScenario, STRESS_SCENARIOS } from "@/engine/research/stressTest";
import { dayNumToIso, isoToDayNum } from "@/lib/calendarAR";
import { CASH_ASSET_ID, type AlignedDataset, type OptimizationConstraints, type ResearchAssetId, type ResearchPortfolioSpec, type StrategyConfig } from "@/types/research";

const id = (s: string): ResearchAssetId => `yahoo:${s}`;
const [A, B, C, D] = ["A", "B", "C", "D"].map(id);

/** Generador con semilla: los casos al azar son siempre los mismos. */
function mulberry(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function gaussian(next: () => number): () => number {
  return () => Math.sqrt(-2 * Math.log(1 - next())) * Math.cos(2 * Math.PI * next());
}

/** Días de semana seguidos desde una fecha. */
function weekdays(from: string, count: number): string[] {
  const out: string[] = [];
  for (let day = isoToDayNum(from); out.length < count; day++) {
    const weekday = new Date(day * 86_400_000).getUTCDay();
    if (weekday !== 0 && weekday !== 6) out.push(dayNumToIso(day));
  }
  return out;
}

function datasetOf(returns: number[][], ids = [A, B, C, D].slice(0, returns.length), from = "2020-01-01"): AlignedDataset {
  const dates = weekdays(from, returns[0].length + 1);
  return alignSeries(
    returns.map((r, i) => ({ id: ids[i], dates, values: r.reduce((levels, x) => [...levels, levels[levels.length - 1] * (1 + x)], [100]) }))
  );
}

/** Retornos con volatilidad diaria `vol`, media `drift` y un factor común de peso `load`. */
function factorReturns(assets: Array<{ drift: number; vol: number; load: number }>, n: number, seed: number): number[][] {
  const normal = gaussian(mulberry(seed));
  const factor = Array.from({ length: n }, normal);
  return assets.map(({ drift, vol, load }) => factor.map((f) => drift + vol * (load * f + Math.sqrt(1 - load * load) * normal())));
}

const spec = (over: Partial<ResearchPortfolioSpec> = {}): ResearchPortfolioSpec => ({
  id: "p",
  name: "Prueba",
  weights: { [A]: 0.6, [B]: 0.4 },
  rebalance: "none",
  initialCapital: 10_000,
  periodicContribution: 0,
  contributionFreq: "none",
  transactionCostBps: 0,
  ...over,
});

const constraints = (over: Partial<OptimizationConstraints> = {}): OptimizationConstraints => ({ ...defaultConstraints(), ...over });

function expectNoBadNumbers(value: unknown, where = "resultado"): void {
  if (typeof value === "number") expect(Number.isFinite(value), where).toBe(true);
  else if (Array.isArray(value)) value.forEach((v, i) => expectNoBadNumbers(v, `${where}[${i}]`));
  else if (value !== null && typeof value === "object") Object.entries(value).forEach(([k, v]) => expectNoBadNumbers(v, `${where}.${k}`));
}

const FOUR = factorReturns(
  [
    { drift: 0.0005, vol: 0.012, load: 0.7 },
    { drift: 0.0003, vol: 0.008, load: 0.4 },
    { drift: 0.0001, vol: 0.004, load: -0.2 },
    { drift: 0.0006, vol: 0.018, load: 0.6 },
  ],
  1000,
  7
);

describe("motor de Investigación: casos R-01 a R-13", () => {
  it("R-01 alinea solo por fechas comunes, sin repetir precios ni completar con 0%", () => {
    const aligned = alignSeries([
      { id: A, dates: ["2024-01-02", "2024-01-03", "2024-01-04", "2024-01-05", "2024-01-08"], values: [100, 110, 121, 133.1, 146.41] },
      { id: B, dates: ["2024-01-03", "2024-01-05", "2024-01-08", "2024-01-09"], values: [50, 55, 44, 60] },
    ]);
    expect(aligned.dates).toEqual(["2024-01-03", "2024-01-05", "2024-01-08"]);
    expect(aligned.tradingDays).toBe(3);
    // El 4/1 le falta a B: A junta los dos días (110 → 133,1) en lugar de mostrar un día en 0%.
    expect(aligned.returns[0][0]).toBeCloseTo(0.21, 12);
    expect(aligned.returns[0][1]).toBeCloseTo(0.1, 12);
    expect(aligned.returns[1][0]).toBeCloseTo(0.1, 12);
    expect(aligned.returns[1][1]).toBeCloseTo(-0.2, 12);
    expect(aligned.limitingAssetId).toBe(B);
    expect([aligned.effectiveStartDate, aligned.effectiveEndDate]).toEqual(["2024-01-03", "2024-01-08"]);
    expect(aligned.droppedDaysByAsset).toEqual({ [A]: 2, [B]: 1 });
  });

  it("R-01 un valor en cero o inválido no es una rueda, y sin fechas comunes no hay muestra", () => {
    const dates = ["2024-01-02", "2024-01-03", "2024-01-04"];
    const aligned = alignSeries([
      { id: A, dates, values: [100, 0, 102] },
      { id: B, dates, values: [10, 11, Number.NaN] },
    ]);
    expect(aligned.dates).toEqual(["2024-01-02"]);
    expect(aligned.returns).toEqual([[], []]);
    const empty = alignSeries([
      { id: A, dates: ["2024-01-02"], values: [1] },
      { id: B, dates: ["2024-01-03"], values: [1] },
    ]);
    expect(empty.effectiveStartDate).toBeNull();
    expect(runBacktest(empty, spec(), { riskFreeAnnual: 0 })).toBeNull();
  });

  it("R-02 60/40 con rebalanceo mensual y 100 pb de costo", () => {
    const dataset = alignSeries([
      { id: A, dates: ["2024-01-30", "2024-01-31", "2024-02-01"], values: [100, 110, 121] },
      { id: B, dates: ["2024-01-30", "2024-01-31", "2024-02-01"], values: [100, 100, 100] },
    ]);
    const free = runBacktest(dataset, spec({ rebalance: "monthly" }), { riskFreeAnnual: 0 })!;
    const costly = runBacktest(dataset, spec({ rebalance: "monthly", transactionCostBps: 100 }), { riskFreeAnnual: 0 })!;
    // Al 31/1: 60 × 1,1 + 40 = 106; A pesa 66/106 y hay que mover 66/106 − 0,6 = 0,0226415.
    const moved = 66 / 106 - 0.6;
    expect(free.points[1].twrIndex).toBeCloseTo(1.06, 12);
    expect(free.finalValue).toBeCloseTo(10_000 * 1.06 * 1.06, 8);
    expect(costly.points[1].twrIndex).toBeCloseTo(1.06 * (1 - 0.01 * 2 * moved), 12);
    expect(costly.totalCostsPaid).toBeCloseTo(10_600 * 0.01 * 2 * moved, 10);
    expect(costly.finalValue).toBeCloseTo(10_600 * (1 - 0.01 * 2 * moved) * 1.06, 8);
    expect(costly.rebalanceCount).toBe(1);
    expect(costly.turnoverAnnualized).toBeCloseTo(moved / (2 / 365), 10);
    // Sin rebalancear, cada parte crece por su lado.
    const held = runBacktest(dataset, spec({ transactionCostBps: 100 }), { riskFreeAnnual: 0 })!;
    expect(held.finalValue).toBeCloseTo(6000 * 1.21 + 4000, 8);
    expect(held.totalCostsPaid).toBe(0);
    expect(held.finalWeights[A]).toBeCloseTo(7260 / 11_260, 12);
  });

  it.each(["none", "monthly", "quarterly", "band_5pct"] as const)("R-03 con aportes o retiros, el mismo TWR y el mismo Sharpe (%s)", (rebalance) => {
    const dataset = datasetOf(FOUR.slice(0, 2));
    const options = { riskFreeAnnual: 0.04 };
    const base = runBacktest(dataset, spec({ rebalance, transactionCostBps: 25 }), options)!;
    for (const periodicContribution of [500, -50]) {
      const flows = runBacktest(dataset, spec({ rebalance, transactionCostBps: 25, periodicContribution, contributionFreq: "monthly" }), options)!;
      expect(flows.points.map((p) => p.twrIndex)).toEqual(base.points.map((p) => p.twrIndex));
      expect(flows.metrics.sharpe).toBe(base.metrics.sharpe);
      expect(flows.netContributed).not.toBe(base.netContributed);
      expect(flows.finalValue).not.toBeCloseTo(base.finalValue, 0);
    }
  });

  it("R-03 un retiro mayor que el capital lo agota sin dejarlo negativo", () => {
    const dataset = datasetOf(FOUR.slice(0, 2));
    const out = runBacktest(dataset, spec({ periodicContribution: -6000, contributionFreq: "monthly" }), { riskFreeAnnual: 0.04 })!;
    expect(out.depletedDate).toBe("2020-02-28");
    expect(Math.min(...out.points.map((p) => p.value))).toBe(0);
    expect(out.finalValue).toBe(0);
    expectNoBadNumbers(out);
  });

  it("R-04 la banda rebalancea solo cuando un activo se aleja más de 5 puntos", () => {
    const dates = weekdays("2024-03-04", 4);
    const flat = [100, 100, 100, 100];
    // Con 50/50: 21% de suba lleva A a 54,75%; 23%, a 55,16%.
    const run = (values: number[]) =>
      runBacktest(
        alignSeries([
          { id: A, dates, values },
          { id: B, dates, values: flat },
        ]),
        spec({ weights: { [A]: 0.5, [B]: 0.5 }, rebalance: "band_5pct" }),
        { riskFreeAnnual: 0 }
      )!;
    const inside = run([100, 121, 121, 121]);
    expect(inside.rebalanceCount).toBe(0);
    expect(inside.finalWeights[A]).toBeCloseTo(1.21 / 2.21, 12);
    const outside = run([100, 123, 123, 123]);
    expect(outside.rebalanceCount).toBe(1);
    expect(outside.finalWeights[A]).toBe(0.5);
  });

  it("R-05 métricas contra su fórmula cerrada", () => {
    const n = 504;
    const returns = Array.from({ length: n }, (_, i) => (i % 2 === 0 ? 0.02 : -0.01));
    const dates = weekdays("2020-01-01", n + 1);
    const m = computePortfolioMetrics({ dates, returns, riskFreeAnnual: 0, benchmark: returns.map((r) => r / 2) });
    const sd = 0.015 * Math.sqrt(n / (n - 1));
    const days = isoToDayNum(dates[n]) - isoToDayNum(dates[0]);
    const growth = (1.02 * 0.99) ** (n / 2);
    expect(m.cagr).toBeCloseTo(growth ** (365 / days) - 1, 10);
    expect(m.volatility).toBeCloseTo(sd * Math.sqrt(252), 12);
    expect(m.sharpe).toBeCloseTo((0.005 / sd) * Math.sqrt(252), 10);
    expect(m.sortino).toBeCloseTo((0.005 / Math.sqrt(0.0001 / 2)) * Math.sqrt(252), 10);
    expect(m.omega).toBeCloseTo(2, 10);
    expect(m.maxDrawdown).toBeCloseTo(-0.01, 12);
    expect(m.calmar).toBeCloseTo(m.cagr! / 0.01, 8);
    // Media rueda en el máximo y media en −1%; la base cuenta como una rueda en 0.
    expect(m.ulcerIndex).toBeCloseTo(Math.sqrt((0.0001 * (n / 2)) / (n + 1)), 12);
    expect(m.var95).toBeCloseTo(-0.01, 12);
    expect(m.cvar95).toBeCloseTo(-0.01, 12);
    expect(m.skewness).toBeCloseTo(0, 10);
    expect(m.excessKurtosis).toBeCloseTo(((n - 1) / ((n - 2) * (n - 3))) * ((n + 1) * (1 - 3) + 6), 8);
    expect(m.relative!.beta).toBeCloseTo(2, 10);
    expect(m.relative!.alphaAnnual).toBeCloseTo(0, 10);
    expect(m.relative!.correlation).toBeCloseTo(1, 10);
    expect(m.relative!.trackingErrorAnnual).toBeCloseTo((sd / 2) * Math.sqrt(252), 10);
    expect(m.relative!.upCapture).toBeCloseTo(2, 10);
    expect(m.relative!.downCapture).toBeCloseTo(2, 10);
  });

  it("R-05 las caídas van del pico a la recuperación, y la que sigue abierta no la inventa", () => {
    const levels = [100, 120, 90, 108, 120, 130, 117, 125];
    const dates = weekdays("2024-01-01", levels.length);
    const found = topDrawdowns(dates, levels.slice(1).map((v, i) => v / levels[i] - 1));
    expect(found).toHaveLength(2);
    expect(found[0]).toMatchObject({ peakDate: dates[1], troughDate: dates[2], recoveryDate: dates[4] });
    expect(found[0].depth).toBeCloseTo(-0.25, 12);
    expect(found[1]).toMatchObject({ peakDate: dates[5], troughDate: dates[6], recoveryDate: null, daysToRecovery: null });
    expect(found[1].depth).toBeCloseTo(-0.1, 12);
  });

  it("R-05 retornos por mes y por año, con los meses incompletos marcados", () => {
    const dates = ["2023-12-29", "2024-01-15", "2024-01-31", "2024-02-14"];
    const [row] = calendarReturns(dates, [0.1, 0.1, -0.05]);
    expect(row.months[0]).toBeCloseTo(0.21, 12);
    expect(row.months[1]).toBeCloseTo(-0.05, 12);
    expect(row.months[2]).toBeNull();
    // El 29/12 fue la última rueda de diciembre: enero está entero. Febrero termina el 14.
    expect(row.partialMonths).toEqual([1]);
    expect(row.total).toBeCloseTo(1.21 * 0.95 - 1, 12);
    expect(row.isPartial).toBe(true);
  });

  it("R-06 umbrales de muestra: null con aviso, nunca NaN", () => {
    const at = (n: number, returns = FOUR[0].slice(0, n)) =>
      computePortfolioMetrics({ dates: weekdays("2020-01-01", n + 1), returns, riskFreeAnnual: 0.04, benchmark: FOUR[1].slice(0, n) });
    const short = at(59);
    expect([short.sharpe, short.sortino, short.omega, short.var95, short.calmar, short.relative!.beta]).toEqual([null, null, null, null, null, null]);
    expect(short.volatility).not.toBeNull();
    expect(short.warnings.join(" ")).toContain("hacen falta 60");
    expect(at(60).sharpe).not.toBeNull();

    const low = at(100);
    expect(low.sharpe).not.toBeNull();
    expect(low.lowSample).toBe(true);
    expect(low.calmar).toBeNull();
    expect(at(126).lowSample).toBe(false);

    expect(at(19).volatility).toBeNull();
    expect(at(15).cagr).toBeNull();
    const flat = at(300, new Array<number>(300).fill(0.0003));
    expect([flat.sharpe, flat.calmar, flat.skewness, flat.relative!.correlation]).toEqual([null, null, null, null]);
    expect(flat.maxDrawdown).toBe(0);
    for (const n of [1, 2, 19, 20, 59, 60, 100, 126]) expectNoBadNumbers(at(n), `n=${n}`);
    expectNoBadNumbers(flat);
    expectNoBadNumbers(at(300, new Array<number>(300).fill(0)));
  });

  it("R-07 Ledoit-Wolf es definida positiva con activos casi iguales", () => {
    const normal = gaussian(mulberry(11));
    const base = Array.from({ length: 300 }, () => 0.01 * normal());
    const rho = 0.9999;
    const twin = base.map((r) => rho * r + Math.sqrt(1 - rho * rho) * 0.01 * normal());
    const other = base.map((r) => 0.3 * r + 0.008 * normal());
    const lw = analyzeCovariance([A, B, C], [base, twin, other], "ledoit_wolf")!;
    expect(lw.correlation[0][1]).toBeLessThan(1);
    expect(analyzeCovariance([A, B, C], [base, twin, other], "sample")!.correlation[0][1]).toBeGreaterThan(0.999);
    expect(lw.shrinkage).toBeGreaterThanOrEqual(0);
    expect(lw.shrinkage).toBeLessThanOrEqual(1);
    expect(isPositiveDefinite(lw.matrix)).toBe(true);
    expect(isPositiveDefinite(analyzeCovariance([A, B], [base, twin], "ledoit_wolf")!.matrix)).toBe(true);
    // Dos series idénticas: ni la muestral ni la correlación constante alcanzan solas.
    const same = analyzeCovariance([A, B], [base, [...base]], "ledoit_wolf")!;
    expect(isPositiveDefinite(same.matrix)).toBe(true);
    expect(same.warnings.join(" ")).toContain("casi idénticos");
    expect(analyzeCovariance([A, B], [base, [...base]], "sample")!.isPositiveDefinite).toBe(false);
  });

  it("R-07 Ledoit-Wolf deja las varianzas y acerca las correlaciones a su promedio", () => {
    const returns = FOUR.map((r) => r.slice(0, 80));
    const sample = analyzeCovariance([A, B, C, D], returns, "sample")!;
    const lw = analyzeCovariance([A, B, C, D], returns, "ledoit_wolf")!;
    expect(lw.shrinkage).toBeGreaterThan(0);
    expect(lw.shrinkage).toBeLessThan(1);
    sample.volatilities.forEach((v, i) => expect(lw.volatilities[i]).toBeCloseTo(v, 12));
    expect(lw.averageCorrelation).toBeCloseTo(sample.averageCorrelation!, 12);
    const expected = lw.shrinkage * sample.averageCorrelation! + (1 - lw.shrinkage) * sample.correlation[0][1]!;
    expect(lw.correlation[0][1]).toBeCloseTo(expected, 12);
  });

  it("R-08 los aportes al riesgo suman el total y la diversificación es de 1 o más", () => {
    const { matrix, volatilities } = analyzeCovariance([A, B, C, D], FOUR, "ledoit_wolf")!;
    const sum = (a: number[]) => a.reduce((s, x) => s + x, 0);
    for (const weights of [[0.25, 0.25, 0.25, 0.25], [0.7, 0.1, 0.1, 0.1], [0, 0, 1, 0], [0.05, 0.15, 0.6, 0.2]]) {
      const risk = riskContribution([A, B, C, D], matrix, weights)!;
      expect(sum(risk.percent)).toBeCloseTo(1, 12);
      expect(sum(risk.contribution)).toBeCloseTo(risk.volatility, 12);
      expect(risk.volatility).toBeCloseTo(portfolioVolatility(matrix, weights), 12);
      expect(risk.diversificationRatio).toBeGreaterThanOrEqual(1 - 1e-12);
      expect(risk.effectiveNBetsWeights).toBeCloseTo(1 / sum(weights.map((w) => w * w)), 12);
    }
    const alone = riskContribution([A, B, C, D], matrix, [1, 0, 0, 0])!;
    expect(alone.volatility).toBeCloseTo(volatilities[0], 12);
    expect(alone.diversificationRatio).toBeCloseTo(1, 12);
    expect(alone.effectiveNBetsRisk).toBeCloseTo(1, 12);
    expect(riskContribution([A], [[0]], [1])).toBeNull();
  });

  it("R-09 mínima varianza de dos activos sin correlación: 80/20", () => {
    // Volatilidades de 10% y 20%: el peso es proporcional a la inversa de la varianza, 100 contra 25.
    const w = solveMeanVariance([[0.01, 0], [0, 0.04]], [0, 0], 1, { lower: [0, 0], upper: [1, 1], groups: [] });
    expect(w[0]).toBeCloseTo(0.8, 8);
    expect(w[1]).toBeCloseTo(0.2, 8);
  });

  it("R-10 la frontera no baja y el máximo Sharpe le gana a 500 carteras al azar", () => {
    const out = optimizePortfolios({ dataset: datasetOf(FOUR), constraints: constraints(), riskFreeAnnual: 0.02 });
    expect(out.feasible).toBe(true);
    expect(out.frontier).toHaveLength(28);
    out.frontier.slice(1).forEach((p, i) => {
      expect(p.volatility).toBeGreaterThanOrEqual(out.frontier[i].volatility - 1e-9);
      expect(p.expectedReturn).toBeGreaterThanOrEqual(out.frontier[i].expectedReturn - 1e-7);
    });
    const mu = out.expectedReturns.map((e) => e.value);
    expect(out.frontier.at(-1)!.expectedReturn).toBeCloseTo(Math.max(...mu), 6);
    const { max_sharpe: best, gmv } = out.portfolios;
    const cov = out.covariance!.matrix;
    const next = mulberry(99);
    for (let k = 0; k < 500; k++) {
      const draws = mu.map(() => -Math.log(1 - next()));
      const total = draws.reduce((s, x) => s + x, 0);
      const w = draws.map((x) => x / total);
      const vol = portfolioVolatility(cov, w);
      const ret = w.reduce((s, x, i) => s + x * mu[i], 0);
      expect((ret - 0.02) / vol).toBeLessThanOrEqual(best!.sharpe! + 1e-9);
      expect(vol).toBeGreaterThanOrEqual(gmv!.volatility - 1e-9);
      // Ninguna queda arriba a la izquierda de la frontera.
      const dominating = out.frontier.filter((p) => p.volatility <= vol + 1e-12);
      const reachable = out.frontier.find((p) => p.volatility >= vol);
      if (reachable && dominating.length > 0) expect(ret).toBeLessThanOrEqual(reachable.expectedReturn + 1e-7);
    }
    out.frontier.forEach((p) => expect(p.sharpe!).toBeLessThanOrEqual(best!.sharpe! + 1e-9));
  });

  it("R-10 si nada rinde más que la tasa sin riesgo no hay máximo Sharpe, y se avisa", () => {
    const out = optimizePortfolios({ dataset: datasetOf(FOUR), constraints: constraints(), riskFreeAnnual: 5 });
    expect(out.portfolios.max_sharpe).toBeNull();
    expect(out.portfolios.gmv).not.toBeNull();
    expect(out.warnings.join(" ")).toContain("tasa sin riesgo");
  });

  it("R-11 respeta mínimos, máximos y topes por grupo, y dice cuándo no hay solución", () => {
    const limits = constraints({
      minWeight: 0.05,
      maxWeight: 0.5,
      maxWeightByAsset: { [C]: 0.3 },
      groupCaps: [{ name: "Acciones", assetIds: [A, D], maxWeight: 0.4 }],
    });
    const out = optimizePortfolios({ dataset: datasetOf(FOUR), constraints: limits, riskFreeAnnual: 0.02 });
    expect(out.feasible).toBe(true);
    const all = [...out.frontier, ...Object.values(out.portfolios).map((p) => p!)];
    expect(all).toHaveLength(out.frontier.length + 4);
    for (const { weights: w } of all) {
      expect(w.reduce((s, x) => s + x, 0)).toBeCloseTo(1, 8);
      expect(Math.min(...w)).toBeGreaterThanOrEqual(0.05 - 1e-9);
      expect(Math.max(...w)).toBeLessThanOrEqual(0.5 + 1e-9);
      expect(w[2]).toBeLessThanOrEqual(0.3 + 1e-9);
      expect(w[0] + w[3]).toBeLessThanOrEqual(0.4 + 1e-9);
    }
    const reason = (over: Partial<OptimizationConstraints>) => {
      const r = optimizePortfolios({ dataset: datasetOf(FOUR), constraints: constraints(over), riskFreeAnnual: 0.02 });
      expect(r.feasible).toBe(false);
      expect(Object.values(r.portfolios).every((p) => p === null)).toBe(true);
      return r.infeasibleReason;
    };
    expect(reason({ maxWeight: 0.2 })).toContain("no alcanzan");
    expect(reason({ minWeight: 0.3 })).toContain("más de 100%");
    expect(reason({ maxWeight: 0.3, groupCaps: [{ name: "x", assetIds: [A, B, C], maxWeight: 0.5 }] })).toContain("topes por grupo");
    const overlapping = [
      { name: "x", assetIds: [A, B, C], maxWeight: 0.4 },
      { name: "y", assetIds: [B, C, D], maxWeight: 0.4 },
    ];
    expect(reason({ groupCaps: overlapping })).toContain("no son compatibles");
  });

  it("R-11 la proyección da el punto permitido más cercano, también con grupos que comparten activos", () => {
    const next = mulberry(5);
    const box = { lower: [0, 0.05, 0, 0], upper: [0.6, 0.6, 0.5, 0.5] };
    const sets = [
      { ...box, groups: [] },
      { ...box, groups: [{ members: [0, 1], cap: 0.5 }] },
      { ...box, groups: [{ members: [0, 1], cap: 0.5 }, { members: [1, 2], cap: 0.4 }] },
    ];
    for (const set of sets) {
      for (let k = 0; k < 40; k++) {
        const v = Array.from({ length: 4 }, () => 3 * next() - 1);
        const w = projectWeights(v, set);
        expect(isWithin(w, set)).toBe(true);
        // Condición de proyección: ningún otro punto permitido queda del lado de v.
        for (let q = 0; q < 20; q++) {
          const other = projectWeights(Array.from({ length: 4 }, () => 2 * next() - 0.5), set);
          expect(v.reduce((s, x, i) => s + (x - w[i]) * (other[i] - w[i]), 0)).toBeLessThanOrEqual(1e-6);
        }
      }
    }
  });

  it("R-12 ERC reparte el riesgo en partes iguales, y avisa si los topes no lo dejan", () => {
    const dataset = datasetOf(FOUR);
    const { erc } = optimizePortfolios({ dataset, constraints: constraints(), riskFreeAnnual: 0.02 }).portfolios;
    erc!.risk.percent.forEach((p) => expect(Math.abs(p - 0.25)).toBeLessThan(1e-4));
    expect(erc!.risk.effectiveNBetsRisk).toBeCloseTo(4, 4);
    expect(erc!.warnings).toEqual([]);
    const capped = optimizePortfolios({ dataset, constraints: constraints({ maxWeight: 0.3 }), riskFreeAnnual: 0.02 }).portfolios.erc!;
    expect(Math.max(...capped.weights)).toBeLessThanOrEqual(0.3 + 1e-9);
    expect(capped.warnings).toHaveLength(1);
  });

  it("R-13 HRP da un cuarto a cada activo de dos bloques parejos", () => {
    const normal = gaussian(mulberry(3));
    const [f, g] = [0, 1].map(() => Array.from({ length: 4000 }, normal));
    const own = (factor: number[]) => factor.map((x) => 0.01 * (Math.sqrt(0.9) * x + Math.sqrt(0.1) * normal()));
    // Intercalados, para que el agrupamiento tenga que encontrar los bloques.
    const out = optimizePortfolios({ dataset: datasetOf([own(f), own(g), own(f), own(g)]), constraints: constraints(), riskFreeAnnual: 0 });
    out.portfolios.hrp!.weights.forEach((w) => expect(Math.abs(w - 0.25)).toBeLessThan(0.02));
  });
});

describe("motor de Investigación: supuestos y límites", () => {
  it("el retorno esperado usa la TIR de los bonos o lo que cargó el usuario, y avisa lo que falta", () => {
    const bond: ResearchAssetId = "turbonos:bonds:AL30D";
    const on: ResearchAssetId = "turbonos:bonds:YMCXD";
    const dataset = datasetOf(FOUR.slice(0, 3), [A, bond, on]);
    const hybrid = optimizePortfolios({
      dataset,
      constraints: constraints({ expectedReturnMode: "hybrid_tir" }),
      riskFreeAnnual: 0.02,
      yieldByAsset: { [bond]: 0.09 },
    });
    expect(hybrid.expectedReturns.map((e) => e.source)).toEqual(["historical", "tir", "historical"]);
    expect(hybrid.expectedReturns[1].value).toBe(0.09);
    expect(hybrid.warnings.join(" ")).toContain("Sin TIR de hoy: YMCXD");
    const custom = optimizePortfolios({
      dataset,
      constraints: constraints({ expectedReturnMode: "custom" }),
      riskFreeAnnual: 0.02,
      customReturnByAsset: { [A]: 0.08, [bond]: 0.07, [on]: 0.06 },
    });
    expect(custom.expectedReturns.map((e) => e.value)).toEqual([0.08, 0.07, 0.06]);
  });

  it("los pesos que no suman 100% se llevan a 100%, y los imposibles no arman cartera", () => {
    expect(resolveWeights({ [A]: 30, [B]: 10 }, [A, B])).toEqual({ target: [0.75, 0.25], wasRescaled: true });
    expect(resolveWeights({ [A]: 0.6, [B]: 0.4 }, [A, B])!.wasRescaled).toBe(false);
    expect(resolveWeights({ [A]: 1, [C]: 1 }, [A, B])).toBeNull();
    expect(resolveWeights({ [A]: -0.5, [B]: 1.5 }, [A, B])).toBeNull();
    expect(resolveWeights({}, [A, B])).toBeNull();
  });

  it("un solo activo y un activo quieto no rompen el optimizador", () => {
    // FOUR[0] rinde ~1,89% compuesto anual (< 2%): con rf = 1% sí existe máximo Sharpe.
    const one = optimizePortfolios({ dataset: datasetOf([FOUR[0]]), constraints: constraints(), riskFreeAnnual: 0.01 });
    for (const p of Object.values(one.portfolios)) expect(p!.weights).toEqual([1]);
    expectNoBadNumbers(one);
    const flat = optimizePortfolios({ dataset: datasetOf([FOUR[0], FOUR[1].map(() => 0)]), constraints: constraints(), riskFreeAnnual: 0.02 });
    expect(flat.feasible).toBe(false);
    expect(flat.infeasibleReason).toContain("Sin variaciones");
    expectNoBadNumbers(flat);
  });

  it("no importa React ni Next, ni sale a la red, ni lee variables de entorno", () => {
    const dir = path.resolve(import.meta.dirname, "../research");
    for (const name of readdirSync(dir)) {
      const source = readFileSync(path.join(dir, name), "utf8");
      expect(source, name).not.toMatch(/from "(react|next)|\bfetch\(|process\.env/);
    }
  });
});

describe("backtest V2 (Etapa 1): bandas, aportes, TER, XIRR, atribución, cohortes y crisis", () => {
  it("soporta bandas de ±3% y ±10%", () => {
    const dates = weekdays("2024-03-04", 4);
    const flat = [100, 100, 100, 100];
    // Con 50/50: +14% lleva A a 53,27% (fuera de ±3%, dentro de ±5% y ±10%).
    const dataset = alignSeries([
      { id: A, dates, values: [100, 114, 114, 114] },
      { id: B, dates, values: flat },
    ]);
    const b3 = runBacktest(dataset, spec({ weights: { [A]: 0.5, [B]: 0.5 }, rebalance: "band_3pct" }), { riskFreeAnnual: 0 })!;
    const b5 = runBacktest(dataset, spec({ weights: { [A]: 0.5, [B]: 0.5 }, rebalance: "band_5pct" }), { riskFreeAnnual: 0 })!;
    const b10 = runBacktest(dataset, spec({ weights: { [A]: 0.5, [B]: 0.5 }, rebalance: "band_10pct" }), { riskFreeAnnual: 0 })!;
    expect(b3.rebalanceCount).toBe(1);
    expect(b3.finalWeights[A]).toBeCloseTo(0.5, 12);
    expect(b5.rebalanceCount).toBe(0);
    expect(b10.rebalanceCount).toBe(0);
  });

  it("cashflow_only dirige aportes al activo atrasado sin vender y avisa si no hay flujos", () => {
    const dataset = alignSeries([
      { id: A, dates: ["2024-01-30", "2024-01-31", "2024-02-01"], values: [100, 200, 200] },
      { id: B, dates: ["2024-01-30", "2024-01-31", "2024-02-01"], values: [100, 100, 100] },
    ]);
    const cf = runBacktest(
      dataset,
      spec({ weights: { [A]: 0.5, [B]: 0.5 }, rebalance: "cashflow_only", initialCapital: 1000, periodicContribution: 500, contributionFreq: "monthly", transactionCostBps: 100 }),
      { riskFreeAnnual: 0 }
    )!;
    // Al 31/1: A=1000, B=500 (V=1500). Con aporte +500 (V_post=2000), objetivo 1000/1000 -> todo el aporte va a B sin vender A.
    expect(cf.rebalanceCount).toBe(0);
    expect(cf.totalCostsPaid).toBe(0);
    expect(cf.finalWeights[A]).toBeCloseTo(0.5, 12);
    expect(cf.finalWeights[B]).toBeCloseTo(0.5, 12);
    expect(cf.points[1].twrIndex).toBeCloseTo(1.5, 12);

    const noFlow = runBacktest(dataset, spec({ weights: { [A]: 0.5, [B]: 0.5 }, rebalance: "cashflow_only" }), { riskFreeAnnual: 0 })!;
    expect(noFlow.warnings.join(" ")).toContain("no hay aportes ni retiros");
  });

  it("annualFeeBps (TER) descuenta a diario de forma compuesta", () => {
    const dates = weekdays("2024-01-01", 253);
    const dataset = alignSeries([
      { id: A, dates, values: dates.map(() => 100) },
      { id: B, dates, values: dates.map(() => 100) },
    ]);
    const res = runBacktest(dataset, spec({ initialCapital: 10_000, annualFeeBps: 100 }), { riskFreeAnnual: 0 })!;
    expect(res.points.at(-1)!.twrIndex).toBeCloseTo(0.99, 10);
    expect(res.totalAnnualFeesPaid).toBeCloseTo(100, 6);
    expect(res.finalValue).toBeCloseTo(9_900, 6);
  });

  it("atribución Carino suma exactamente el retorno bruto y la peor caída", () => {
    const dataset = datasetOf(FOUR.slice(0, 3), [A, B, C], "2020-01-01");
    const res = runBacktest(dataset, spec({ weights: { [A]: 0.5, [B]: 0.3, [C]: 0.2 }, rebalance: "quarterly", transactionCostBps: 0 }), {
      riskFreeAnnual: 0.03,
    })!;
    const sumRet = res.assetAttribution.reduce((s, r) => s + r.returnContribution, 0);
    expect(sumRet).toBeCloseTo(res.metrics.totalReturn!, 9);
    const sumDd = res.assetAttribution.reduce((s, r) => s + (r.worstDrawdownContribution ?? 0), 0);
    expect(sumDd).toBeCloseTo(res.metrics.maxDrawdown!, 9);
    expect(res.weightSeries).toHaveLength(3);
    expect(res.weightSeries[0]).toHaveLength(res.points.length);
    for (let t = 0; t < res.points.length; t++) {
      const totalW = res.weightSeries.reduce((s, col) => s + col[t], 0);
      expect(totalW).toBeCloseTo(1, 10);
    }
    expectNoBadNumbers(res);
  });

  it("calcula investorXirr con aportes periódicos y compareRebalanceRules incluye cashflow_only solo con flujos", () => {
    const dataset = datasetOf(FOUR.slice(0, 2), [A, B], "2020-01-01");
    const noFlowSpec = spec({ weights: { [A]: 0.6, [B]: 0.4 }, rebalance: "quarterly", transactionCostBps: 10 });
    const withFlowSpec = { ...noFlowSpec, periodicContribution: 500, contributionFreq: "monthly" as const };
    const resFlow = runBacktest(dataset, withFlowSpec, { riskFreeAnnual: 0.04 })!;
    expect(resFlow.investorXirr).not.toBeNull();
    expect(Number.isFinite(resFlow.investorXirr!)).toBe(true);

    const cmpNoFlow = compareRebalanceRules(dataset, noFlowSpec, { riskFreeAnnual: 0.04 });
    const cmpWithFlow = compareRebalanceRules(dataset, withFlowSpec, { riskFreeAnnual: 0.04 });
    expect(cmpNoFlow.map((r) => r.rebalance)).toEqual(["none", "annual", "quarterly", "monthly", "band_5pct"]);
    expect(cmpWithFlow.map((r) => r.rebalance)).toEqual(["none", "annual", "quarterly", "monthly", "band_5pct", "cashflow_only"]);
  });

  it("cohortes móviles y evaluación de crisis históricas", () => {
    const n = 760;
    const dates = weekdays("2020-01-01", n + 1);
    const daily = 0.0004;
    const returns = Array.from({ length: n }, () => daily);
    const cohorts = computeCohortAnalysis(dates, returns, [1, 3, 5]);
    expect(cohorts.map((c) => c.years)).toEqual([1, 3]);
    expect(cohorts[0].count).toBe(n - 252 + 1);
    expect(cohorts[0].positivePct).toBe(1);
    expect(cohorts[0].medianCagr).toBeGreaterThan(0.08);
    expect(cohorts[0].medianCagr).toBeLessThan(0.14);

    const crises = evaluateCrises(dates, returns, [
      { id: "ok", label: "Cubierta", from: dates[10], to: dates[40], note: "" },
      { id: "early", label: "Antes", from: "2019-01-01", to: dates[40], note: "" },
      { id: "short", label: "Corta", from: dates[10], to: dates[14], note: "" },
    ]);
    expect(crises[0].covered).toBe(true);
    expect(crises[0].totalReturn).toBeCloseTo((1 + daily) ** 30 - 1, 10);
    expect(crises[0].maxDrawdown).toBe(0);
    expect(crises[1].covered).toBe(false);
    expect(crises[2].covered).toBe(false);
  });
});

describe("estrategias dinámicas y Walk-Forward (Etapa 2)", () => {
  const baseCapital = {
    initialCapital: 10_000,
    periodicContribution: 0,
    contributionFreq: "none" as const,
    transactionCostBps: 10,
    annualFeeBps: 0,
  };

  it("solveSinglePortfolio coincide con optimizePortfolios y cae a GMV si ningún activo supera rf", () => {
    const dataset = datasetOf(FOUR, [A, B, C, D], "2020-01-01");
    const c = constraints({ minWeight: 0, maxWeight: 0.6 });
    const full = optimizePortfolios({ dataset, constraints: c, riskFreeAnnual: 0.02 });
    for (const kind of ["gmv", "erc", "hrp", "max_sharpe"] as const) {
      const single = solveSinglePortfolio({ dataset, constraints: c, riskFreeAnnual: 0.02 }, kind)!;
      expect(single.usedFallback).toBe(false);
      single.weights.forEach((w, i) => expect(Math.abs(w - full.portfolios[kind]!.weights[i]), `${kind}[${i}]`).toBeLessThan(1e-4));
    }

    const highRf = solveSinglePortfolio({ dataset, constraints: c, riskFreeAnnual: 5 }, "max_sharpe")!;
    expect(highRf.usedFallback).toBe(true);
    highRf.weights.forEach((w, i) => expect(Math.abs(w - full.portfolios.gmv!.weights[i])).toBeLessThan(1e-6));

    const noRf = solveSinglePortfolio({ dataset, constraints: c, riskFreeAnnual: null }, "max_sharpe")!;
    expect(noRf.usedFallback).toBe(true);
  });

  it("cumple causalidad estricta (cero look-ahead) en las 5 estrategias", () => {
    const base = datasetOf(FOUR.slice(0, 3).map((col) => col.slice(0, 500)), [A, B, C], "2020-01-01");
    const cutOffset = 120;
    const configs: StrategyConfig[] = [
      { ...DEFAULT_STRATEGY_CONFIG, kind: "walk_forward", optimizerKind: "hrp", trainDays: 100, rebalanceFreq: "monthly" },
      { ...DEFAULT_STRATEGY_CONFIG, kind: "momentum", momentumLookback: 60, momentumTopK: 1, absoluteFilter: true, rebalanceFreq: "monthly" },
      { ...DEFAULT_STRATEGY_CONFIG, kind: "trend_sma", smaDays: 60, rebalanceFreq: "monthly" },
      { ...DEFAULT_STRATEGY_CONFIG, kind: "inverse_vol", volWindowDays: 40, rebalanceFreq: "monthly" },
      { ...DEFAULT_STRATEGY_CONFIG, kind: "vol_target", volWindowDays: 40, targetVolAnnual: 0.1, rebalanceFreq: "monthly" },
    ];

    for (const cfg of configs) {
      const warmup = cfg.kind === "trend_sma" ? cfg.smaDays - 1 : cfg.kind === "walk_forward" ? cfg.trainDays : cfg.kind === "momentum" ? cfg.momentumLookback : cfg.volWindowDays;
      const mutIdx = warmup + cutOffset;
      const altered: AlignedDataset = {
        ...base,
        returns: base.returns.map((col, a) => col.map((r, j) => (j >= mutIdx ? (a === 0 ? -0.25 : 0.35) : r))),
      };
      const r1 = runStrategyBacktest({ dataset: base, config: cfg, capital: baseCapital, riskFreeAnnual: 0.03 })!;
      const r2 = runStrategyBacktest({ dataset: altered, config: cfg, capital: baseCapital, riskFreeAnnual: 0.03 })!;

      for (let i = 0; i <= cutOffset; i++) {
        expect(r2.points[i].twrIndex, `${cfg.kind} twr[${i}]`).toBeCloseTo(r1.points[i].twrIndex, 12);
        expect(r2.points[i].value, `${cfg.kind} val[${i}]`).toBeCloseTo(r1.points[i].value, 10);
        for (let a = 0; a < r1.assetIds.length; a++) {
          expect(r2.weightSeries[a][i], `${cfg.kind} w[${a}][${i}]`).toBeCloseTo(r1.weightSeries[a][i], 12);
        }
      }
      for (let i = 0; i < cutOffset; i++) {
        expect(r2.dailyReturns[i], `${cfg.kind} ret[${i}]`).toBeCloseTo(r1.dailyReturns[i], 12);
      }
    }
  });

  it("Momentum y Dual Momentum eligen ganadores, derivan a refugio y cobran costos", () => {
    const n = 220;
    const dates = weekdays("2023-01-02", n + 1);
    const buildRet = (fn: (t: number) => number) => Array.from({ length: n }, (_, t) => fn(t));
    // A sube fuerte al inicio y cae fuerte luego; B hace lo opuesto; C queda chato cerca de 0%.
    const retA = buildRet((t) => (t < 110 ? 0.005 : -0.01));
    const retB = buildRet((t) => (t < 110 ? -0.004 : -0.008));
    const retC = buildRet(() => 0.0005);
    const dataset: AlignedDataset = {
      assetIds: [A, B, C],
      dates,
      returns: [retA, retB, retC],
      effectiveStartDate: dates[0],
      effectiveEndDate: dates.at(-1)!,
      tradingDays: dates.length,
      limitingAssetId: null,
      droppedDaysByAsset: { [A]: 0, [B]: 0, [C]: 0 },
      warnings: [],
    };
    const cashDual = runStrategyBacktest({
      dataset: {
        ...dataset,
        assetIds: [A, B],
        returns: [retA, retB],
        droppedDaysByAsset: { [A]: 0, [B]: 0 },
      },
      config: { ...DEFAULT_STRATEGY_CONFIG, kind: "momentum", momentumLookback: 40, momentumTopK: 1, absoluteFilter: true, rebalanceFreq: "monthly", defensiveAssetId: CASH_ASSET_ID },
      capital: { ...baseCapital, transactionCostBps: 25 },
      riskFreeAnnual: 0.03,
    })!;
    expect(cashDual.assetIds).toContain(CASH_ASSET_ID);
    expect(cashDual.totalCostsPaid).toBeGreaterThan(0);
    expect(cashDual.avgDefensiveWeight!).toBeGreaterThan(0);
    expect(cashDual.finalWeights[CASH_ASSET_ID]).toBeCloseTo(1, 8);
    expectNoBadNumbers(cashDual);

    const defDual = runStrategyBacktest({
      dataset,
      config: { ...DEFAULT_STRATEGY_CONFIG, kind: "momentum", momentumLookback: 40, momentumTopK: 1, absoluteFilter: true, rebalanceFreq: "monthly", defensiveAssetId: C },
      capital: baseCapital,
      riskFreeAnnual: 0.03,
    })!;
    expect(defDual.assetIds).not.toContain(CASH_ASSET_ID);
    expect(defDual.finalWeights[C]).toBeCloseTo(1, 8);
  });

  it("Tendencia SMA funciona con un solo activo y pasa a efectivo bajo la media", () => {
    const n = 220;
    const dates = weekdays("2023-01-02", n + 1);
    const retA = Array.from({ length: n }, (_, t) => (t < 80 ? 0.006 : -0.008));
    const dataset: AlignedDataset = {
      assetIds: [A],
      dates,
      returns: [retA],
      effectiveStartDate: dates[0],
      effectiveEndDate: dates.at(-1)!,
      tradingDays: dates.length,
      limitingAssetId: null,
      droppedDaysByAsset: { [A]: 0 },
      warnings: [],
    };
    const res = runStrategyBacktest({
      dataset,
      config: { ...DEFAULT_STRATEGY_CONFIG, kind: "trend_sma", smaDays: 30, rebalanceFreq: "monthly", defensiveAssetId: CASH_ASSET_ID },
      capital: baseCapital,
      riskFreeAnnual: 0.03,
    })!;
    expect(res.assetIds).toEqual([A, CASH_ASSET_ID]);
    expect(res.avgDefensiveWeight!).toBeGreaterThan(0.2);
    expect(res.finalWeights[CASH_ASSET_ID]).toBeCloseTo(1, 8);
    expect(res.warnings.join(" ")).toContain("0%");
    expectNoBadNumbers(res);
  });

  it("Volatilidad inversa respeta tope y Control de volatilidad reduce exposición sin apalancarse", () => {
    const n = 260;
    const dates = weekdays("2022-01-03", n + 1);
    const lowVol = Array.from({ length: n }, (_, t) => (t % 2 === 0 ? 0.001 : -0.0008));
    const highVol = Array.from({ length: n }, (_, t) => (t % 2 === 0 ? 0.03 : -0.029));
    const dataset: AlignedDataset = {
      assetIds: [A, B],
      dates,
      returns: [lowVol, highVol],
      effectiveStartDate: dates[0],
      effectiveEndDate: dates.at(-1)!,
      tradingDays: dates.length,
      limitingAssetId: null,
      droppedDaysByAsset: { [A]: 0, [B]: 0 },
      warnings: [],
    };
    const inv = runStrategyBacktest({
      dataset,
      config: { ...DEFAULT_STRATEGY_CONFIG, kind: "inverse_vol", volWindowDays: 30, maxWeightCap: 0.75, rebalanceFreq: "monthly" },
      capital: baseCapital,
      riskFreeAnnual: 0.02,
    })!;
    expect(inv.finalWeights[A]).toBeGreaterThan(inv.finalWeights[B]);
    // En cada rebalanceo el peso objetivo respeta el tope; luego drifta entre cortes.
    for (const ev of inv.rebalanceHistory) {
      expect(ev.weights[A]).toBeLessThanOrEqual(0.75 + 1e-6);
    }

    const vt = runStrategyBacktest({
      dataset,
      config: { ...DEFAULT_STRATEGY_CONFIG, kind: "vol_target", volWindowDays: 30, targetVolAnnual: 0.08, baseWeightsMode: "equal", rebalanceFreq: "monthly", defensiveAssetId: CASH_ASSET_ID },
      capital: baseCapital,
      riskFreeAnnual: 0.02,
    })!;
    expect(vt.avgDefensiveWeight!).toBeGreaterThan(0.3);
    for (let t = 0; t < vt.points.length; t++) {
      const risky = vt.weightSeries[0][t] + vt.weightSeries[1][t];
      expect(risky).toBeLessThanOrEqual(1 + 1e-9);
    }
    expectNoBadNumbers(vt);
  });

  it("Walk-Forward rolling/expanding y buildStrategyComparison alinean OOS, In-Sample y Carino", () => {
    const dataset = datasetOf(FOUR.slice(0, 3), [A, B, C], "2020-01-01");
    const activeSpec = spec({ weights: { [A]: 0.5, [B]: 0.3, [C]: 0.2 }, rebalance: "quarterly", transactionCostBps: 0 });
    const cmp = buildStrategyComparison({
      dataset,
      config: { ...DEFAULT_STRATEGY_CONFIG, kind: "walk_forward", optimizerKind: "erc", trainDays: 252, windowType: "rolling", rebalanceFreq: "quarterly" },
      capital: { ...baseCapital, transactionCostBps: 0 },
      riskFreeAnnual: 0.03,
      portfolioWeights: activeSpec.weights,
      activeSpec,
      benchmarkReturns: FOUR[3],
    })!;
    expect(cmp.strategy.warmupDays).toBe(252);
    expect(cmp.strategy.startDate).toBe(dataset.dates[252]);
    expect(cmp.activeFixed?.points[0].date).toBe(cmp.strategy.startDate);
    expect(cmp.equalWeight?.points[0].date).toBe(cmp.strategy.startDate);
    expect(cmp.inSample?.points[0].date).toBe(cmp.strategy.startDate);
    expect(cmp.benchmark?.points[0].date).toBe(cmp.strategy.startDate);
    const sumRet = cmp.strategy.assetAttribution.reduce((s, r) => s + r.returnContribution, 0);
    expect(sumRet).toBeCloseTo(cmp.strategy.metrics.totalReturn!, 9);
    expectNoBadNumbers(cmp);

    const expanding = runStrategyBacktest({
      dataset,
      config: { ...DEFAULT_STRATEGY_CONFIG, kind: "walk_forward", optimizerKind: "max_sharpe", trainDays: 252, windowType: "expanding", rebalanceFreq: "annual" },
      capital: baseCapital,
      riskFreeAnnual: 5,
    })!;
    expect(expanding.fallbackCount).toBe(expanding.totalWindows);
    expect(expanding.warnings.join(" ")).toContain("respaldo");
  });

  it("retorna null si la historia no alcanza calentamiento + 20 ruedas OOS", () => {
    const short = datasetOf(FOUR.slice(0, 2).map((col) => col.slice(0, 80)), [A, B], "2024-01-01");
    expect(runStrategyBacktest({ dataset: short, config: { ...DEFAULT_STRATEGY_CONFIG, kind: "walk_forward", trainDays: 252 }, capital: baseCapital, riskFreeAnnual: 0.03 })).toBeNull();
  });
});

describe("Monte Carlo, estrés y sensibilidad (Etapa 3)", () => {
  it("runMonteCarlo es determinístico, monótono en percentiles y detecta agotamiento y metas", () => {
    const returns = FOUR[0].slice(0, 300);
    for (const method of ["block_bootstrap", "parametric"] as const) {
      const cfg = { ...DEFAULT_MONTE_CARLO_CONFIG, method, horizonYears: 5, simulations: 200, targetCapital: 12_000, seed: 42 };
      const r1 = runMonteCarlo({ dailyReturns: returns, initialCapital: 10_000, periodicContribution: 0, contributionFreq: "none", config: cfg })!;
      const r2 = runMonteCarlo({ dailyReturns: returns, initialCapital: 10_000, periodicContribution: 0, contributionFreq: "none", config: cfg })!;
      expect(r1.finalP50).toBe(r2.finalP50);
      expect(r1.path).toHaveLength(61);
      for (const pt of r1.path) {
        expect(pt.p5).toBeLessThanOrEqual(pt.p25 + 1e-9);
        expect(pt.p25).toBeLessThanOrEqual(pt.p50 + 1e-9);
        expect(pt.p50).toBeLessThanOrEqual(pt.p75 + 1e-9);
        expect(pt.p75).toBeLessThanOrEqual(pt.p95 + 1e-9);
      }
      expect(r1.maxDrawdownP95).toBeLessThanOrEqual(r1.maxDrawdownP50 + 1e-9);
      expect(r1.probGain + r1.probLoss).toBeCloseTo(1, 10);
      expect(r1.probTarget).not.toBeNull();
      expectNoBadNumbers(r1);
    }

    const draining = runMonteCarlo({
      dailyReturns: returns,
      initialCapital: 10_000,
      periodicContribution: -500,
      contributionFreq: "monthly",
      config: { ...DEFAULT_MONTE_CARLO_CONFIG, horizonYears: 5, simulations: 200, seed: 7 },
    })!;
    expect(draining.probDepletion).toBeGreaterThan(0);

    const lowTarget = runMonteCarlo({
      dailyReturns: returns,
      initialCapital: 10_000,
      periodicContribution: 0,
      contributionFreq: "none",
      config: { ...DEFAULT_MONTE_CARLO_CONFIG, horizonYears: 3, simulations: 100, targetCapital: 100 },
    })!;
    const highTarget = runMonteCarlo({
      dailyReturns: returns,
      initialCapital: 10_000,
      periodicContribution: 0,
      contributionFreq: "none",
      config: { ...DEFAULT_MONTE_CARLO_CONFIG, horizonYears: 3, simulations: 100, targetCapital: 1_000_000_000 },
    })!;
    expect(lowTarget.probTarget).toBeGreaterThan(highTarget.probTarget!);

    expect(
      runMonteCarlo({
        dailyReturns: returns.slice(0, 40),
        initialCapital: 10_000,
        periodicContribution: 0,
        contributionFreq: "none",
        config: DEFAULT_MONTE_CARLO_CONFIG,
      })
    ).toBeNull();
  });

  it("runCustomStressTest y runConditionalStressTest respetan aportes, pisos, betas y sin grupo", () => {
    const mapped = shocksForScenario([A, B, C], STRESS_SCENARIOS[0], (assetId) =>
      assetId === A ? "equity" : assetId === B ? "bonds" : null
    );
    expect(mapped.ungroupedIds).toEqual([C]);
    const custom = runCustomStressTest({
      label: "Crash",
      assetIds: [A, B, C],
      weights: [0.5, 0.3, 0.2],
      shocksByAsset: mapped.shocksByAsset,
      initialCapital: 10_000,
      ungroupedIds: mapped.ungroupedIds,
    });
    const sumContrib = custom.rows.reduce((s, r) => s + r.contribution, 0);
    expect(custom.portfolioReturn).toBeCloseTo(sumContrib, 12);
    expect(custom.warnings.join(" ")).toContain("sin grupo");
    expectNoBadNumbers(custom);

    // Dos series independientes: beta entre A y B cercana a 0; driver con beta === 1.
    const n = 500;
    const rng = gaussian(mulberry(99));
    const sA = Array.from({ length: n }, () => 0.01 * rng());
    const sB = Array.from({ length: n }, () => 0.01 * rng());
    const cov = analyzeCovariance([A, B], [sA, sB], "sample")!;
    const cond = runConditionalStressTest({
      covariance: cov,
      weights: [0.6, 0.4],
      driverIndex: 0,
      driverShock: -0.25,
      initialCapital: 10_000,
      driverLabel: "A",
    })!;
    expect(cond.rows[0].betaToDriver).toBe(1);
    expect(cond.rows[0].shock).toBeCloseTo(-0.25, 12);
    expect(Math.abs(cond.rows[1].betaToDriver!)).toBeLessThan(0.2);
    expect(cond.warnings.join(" ")).toContain("lineal");
    expectNoBadNumbers(cond);
  });

  it("runParameterSensitivity genera grillas válidas en las 5 estrategias", () => {
    const dataset = datasetOf(FOUR.slice(0, 3), [A, B, C], "2020-01-01");
    const baseCapital = {
      initialCapital: 10_000,
      periodicContribution: 0,
      contributionFreq: "none" as const,
      transactionCostBps: 10,
      annualFeeBps: 0,
    };
    const kinds: StrategyConfig["kind"][] = ["walk_forward", "momentum", "trend_sma", "inverse_vol", "vol_target"];
    for (const kind of kinds) {
      const grid = runParameterSensitivity({
        dataset,
        config: { ...DEFAULT_STRATEGY_CONFIG, kind, optimizerKind: "hrp", trainDays: 252, momentumLookback: 126, momentumTopK: 2, smaDays: 100, volWindowDays: 63, targetVolAnnual: 0.12, rebalanceFreq: "quarterly" },
        capital: baseCapital,
        riskFreeAnnual: 0.03,
      });
      expect(grid.cells).toHaveLength(grid.rows.length);
      expect(grid.cells[0]).toHaveLength(grid.cols.length);
      expect(grid.validCount).toBeGreaterThan(0);
      expect(grid.cells.flat().some((c) => c.isCurrent)).toBe(true);
      expectNoBadNumbers(grid);
    }
  });
});
