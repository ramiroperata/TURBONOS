import { describe, expect, it } from "vitest";
import { canUseLog, distancePct, logTicks, measuredLevels, movingAverage, rebase, referencePoints } from "@/engine/equity/chartSeries";
import { embiSensitivity, MIN_WEEKS, pathRisk, riskWarning, THIN_WARNING, weeklyBeta, weeklyChanges, type LevelPoint } from "@/engine/equity/riskProfile";
import { buildReturnPanel } from "@/engine/portfolio/returnPanel";
import { beta, covariance, stdev } from "@/engine/portfolio/stats";
import { annualVolatility, drawdownCurve, topDrawdowns } from "@/engine/research/stats";
import { marketBasket, referenceOptions, toggleReference } from "@/lib/equity/references";
import { parseReferenceKeys, referenceLevels } from "@/lib/equity/referenceFeed";
import type { PortfolioHistoryResponse } from "@/types/portfolio";

const DAY_MS = 86_400_000;
const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** Azar repetible: el mismo test da siempre lo mismo. */
function randomFrom(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 1_664_525 + 1_013_904_223) % 4_294_967_296;
    return state / 4_294_967_296 - 0.5;
  };
}

const chain = (dates: readonly string[], returns: readonly number[], start = 100): LevelPoint[] => {
  let value = start;
  return dates.map((date, i) => ({ date, value: i === 0 ? start : (value *= 1 + returns[i - 1]) }));
};

/** Lunes a viernes desde el lunes 6/1/2025. */
const weekdays = (weeks: number) => Array.from({ length: weeks * 5 }, (_, i) => iso(Date.parse("2025-01-06T12:00:00Z") + (Math.floor(i / 5) * 7 + (i % 5)) * DAY_MS));
/** Un dato por semana, los viernes. */
const fridays = (weeks: number) => Array.from({ length: weeks }, (_, i) => iso(Date.parse("2025-01-10T12:00:00Z") + i * 7 * DAY_MS));

describe("F-05: riesgo con los motores que ya existen", () => {
  const dates = weekdays(60);
  const next = randomFrom(7);
  const own = dates.slice(1).map(() => next() * 0.06);
  const points = chain(dates, own);
  const levels = points.map((p) => p.value!);
  const returns = levels.slice(1).map((v, i) => v / levels[i] - 1);

  it("volatilidad y peor caída son las de Investigación, bit a bit", () => {
    const risk = pathRisk(points);
    expect(risk.volatility).toBe(annualVolatility(returns));
    expect(risk.volatility).toBe(stdev(returns)! * Math.sqrt(252));
    expect(risk.maxDrawdown).toEqual(topDrawdowns(dates, returns)[0]);
    expect(risk.maxDrawdown!.depth).toBe(Math.min(...drawdownCurve(returns)));
    expect(risk).toMatchObject({ sessions: returns.length, startISO: dates[0], endISO: dates.at(-1) });
  });

  it("la beta es la de Cartera sobre los cambios semanales, bit a bit", () => {
    const other = chain(dates, dates.slice(1).map(() => next() * 0.04));
    const weeks = weeklyChanges(points, other);
    const { beta: slope } = weeklyBeta(points, other);
    expect(slope).toBe(beta(weeks.asset, weeks.reference));
    expect(slope).toBe(covariance(weeks.asset, weeks.reference)! / stdev(weeks.reference)! ** 2);
    expect(weeklyBeta(points, points).beta).toBeCloseTo(1, 12);
  });

  it("un retorno que junta varias ruedas no entra en la volatilidad, y sí en la caída", () => {
    const holed = points.map((p, i) => (i >= 100 && i < 120 ? { ...p, value: null } : p));
    const risk = pathRisk(holed);
    const daily = returns.filter((_, i) => i < 99 || i >= 120);
    expect(risk.volatilitySessions).toBe(daily.length);
    expect(risk.volatility).toBe(annualVolatility(daily));
    expect(risk.sessions).toBe(daily.length + 1);
  });

  it("con menos de 20 ruedas no hay volatilidad, y sin caídas no se inventa una", () => {
    const rising = chain(dates.slice(0, 15), Array(14).fill(0.01));
    expect(pathRisk(rising)).toMatchObject({ volatility: null, maxDrawdown: null, sessions: 14 });
    expect(pathRisk([])).toMatchObject({ volatility: null, maxDrawdown: null, sessions: 0, startISO: null });
  });
});

describe("cambios semanales", () => {
  it("van de último dato a último dato de cada semana, y la semana sin cerrar no entra", () => {
    // La última fecha es el miércoles 22/1/2025: a esa semana le quedan ruedas.
    const points = weekdays(3).slice(0, 13).map((date, i) => ({ date, value: 100 + i }));
    const weeks = weeklyChanges(points, points);
    expect(weeks).toMatchObject({ startISO: "2025-01-10", endISO: "2025-01-17" });
    expect(weeks.asset).toHaveLength(1);
    expect(weeks.asset[0]).toBeCloseTo(109 / 104 - 1, 12);
  });

  it("si el viernes es feriado, la semana cierra el jueves", () => {
    // El 18/4/2025 fue Viernes Santo.
    const points = ["2025-04-11", "2025-04-16", "2025-04-17"].map((date, i) => ({ date, value: 100 + i * 10 }));
    expect(weeklyChanges(points, points)).toMatchObject({ startISO: "2025-04-11", endISO: "2025-04-17" });
  });

  it("un salto de más de una semana no cuenta como semanal", () => {
    const points = ["2025-01-10", "2025-01-24", "2025-01-31"].map((date, i) => ({ date, value: 100 * 2 ** i }));
    expect(weeklyChanges(points, points).asset).toEqual([1]);
  });
});

describe("F-06: sensibilidad al riesgo país", () => {
  const WEEKS = 80;
  const dates = fridays(WEEKS + 1);
  const next = randomFrom(21);
  const x = Array.from({ length: WEEKS }, () => next() * 0.2);
  const noise = Array.from({ length: WEEKS }, () => next() * 0.03);
  const y = x.map((v, i) => 0.002 - 0.42 * v + noise[i]);
  const embi = chain(dates, x, 800);
  const stock = chain(dates, y, 50);

  it("recupera pendiente, error estándar y R² de la cuenta hecha a mano", () => {
    const n = WEEKS;
    const [mx, my] = [x, y].map((v) => v.reduce((s, z) => s + z, 0) / n);
    const sxx = x.reduce((s, v) => s + (v - mx) ** 2, 0);
    const slope = x.reduce((s, v, i) => s + (v - mx) * (y[i] - my), 0) / sxx;
    const residuals = y.map((v, i) => v - my - slope * (x[i] - mx));
    const hc1 = Math.sqrt((n / (n - 2)) * x.reduce((s, v, i) => s + (v - mx) ** 2 * residuals[i] ** 2, 0)) / sxx;
    const r2 = 1 - residuals.reduce((s, r) => s + r * r, 0) / y.reduce((s, v) => s + (v - my) ** 2, 0);
    const fit = embiSensitivity(stock, embi);
    expect(fit.weeksCount).toBe(n);
    expect(Math.abs(fit.elasticity! - slope * 10)).toBeLessThan(1e-4);
    expect(Math.abs(fit.stdError! - hc1 * 10)).toBeLessThan(1e-4);
    expect(Math.abs(fit.rSquared! - r2)).toBeLessThan(1e-4);
    // La pendiente con que se armó la serie, -4,2% por cada +10%, queda a menos de tres errores.
    expect(Math.abs(fit.elasticity! + 4.2)).toBeLessThan(3 * fit.stdError!);
  });

  it("sin ruido recupera la elasticidad exacta", () => {
    const exact = embiSensitivity(chain(dates, x.map((v) => -0.3 * v)), embi);
    expect(exact.elasticity).toBeCloseTo(-3, 8);
    expect(exact.stdError).toBeCloseTo(0, 8);
    expect(exact.rSquared).toBeCloseTo(1, 8);
  });

  it(`con menos de ${MIN_WEEKS} semanas no hay número`, () => {
    const short = embiSensitivity(stock.slice(0, MIN_WEEKS), embi);
    expect(short).toMatchObject({ elasticity: null, stdError: null, rSquared: null, weeksCount: MIN_WEEKS - 1 });
    expect(embiSensitivity(stock.slice(0, MIN_WEEKS + 1), embi).elasticity).not.toBeNull();
    expect(weeklyBeta(stock.slice(0, MIN_WEEKS), embi)).toMatchObject({ beta: null, rSquared: null, weeksCount: MIN_WEEKS - 1 });
  });

  it("si opera poco, avisa", () => {
    expect(riskWarning(true)).toBe(THIN_WARNING);
    expect(THIN_WARNING).toContain("falsamente bajas");
    expect(riskWarning(false)).toBeNull();
  });
});

describe("F-07: el gráfico", () => {
  it("base 100 exacta en la primera fecha común, sin las ruedas que le faltan a alguna", () => {
    const a = [["2026-01-05", 50], ["2026-01-06", 55], ["2026-01-07", null], ["2026-01-08", 60]] as const;
    const b = [["2026-01-06", 200], ["2026-01-07", 210], ["2026-01-08", 180]] as const;
    const of = (rows: ReadonlyArray<readonly [string, number | null]>) => rows.map(([date, value]) => ({ date, value }));
    const { dates, levels } = rebase([of(a), of(b)]);
    expect(dates).toEqual(["2026-01-06", "2026-01-08"]);
    expect(levels.map((l) => l[0])).toEqual([100, 100]);
    expect(levels[0][1]).toBeCloseTo((60 / 55) * 100, 10);
    expect(levels[1][1]).toBeCloseTo(90, 10);
    expect(rebase([of(a), []]).dates).toEqual([]);
  });

  it("la escala logarítmica no se ofrece con un cero o un negativo", () => {
    expect(canUseLog([1, 20, 300])).toBe(true);
    expect(canUseLog([1, 0, 300])).toBe(false);
    expect(canUseLog([1, -2])).toBe(false);
    expect(canUseLog([])).toBe(false);
    expect(logTicks(0, 100)).toEqual([]);
    expect(logTicks(90, 12_000)).toEqual([100, 300, 1000, 3000, 10_000]);
    for (const [low, high] of [[95, 180], [0.02, 0.5], [3, 4000]]) {
      const ticks = logTicks(low, high);
      expect(ticks.every((t) => t >= low && t <= high)).toBe(true);
      expect(ticks).toEqual([...ticks].sort((x, y) => x - y));
    }
  });

  it.each([50, 200])("la media de %i es el promedio simple de los últimos cierres", (sessions) => {
    const next = randomFrom(3);
    const values: Array<number | null> = Array.from({ length: 260 }, (_, i) => (i % 17 === 5 ? null : 100 + next() * 20));
    const averages = movingAverage(values, sessions);
    values.forEach((v, i) => {
      const window = values.slice(0, i + 1).filter((x) => x !== null).slice(-sessions);
      if (v === null || window.length < sessions) expect(averages[i]).toBeNull();
      else expect(averages[i]).toBeCloseTo(window.reduce((s, x) => s + x, 0) / sessions, 10);
    });
    expect(averages.at(-1)).not.toBeNull();
  });

  it("distancia a la media, en %", () => {
    expect(distancePct(110, 100)).toBeCloseTo(10, 12);
    expect(distancePct(null, 100)).toBeNull();
    expect(distancePct(110, null)).toBeNull();
  });
});

describe("referencias", () => {
  const history = (prices: PortfolioHistoryResponse["prices"]): PortfolioHistoryResponse => {
    const dates = ["2026-12-21", "2026-12-22", "2026-12-23"];
    return {
      updatedAt: "",
      dates,
      prices,
      currency: Object.fromEntries(Object.keys(prices).map((k) => [k, "ARS"])),
      payments: {},
      adjustments: [],
      lastTrades: {},
      missing: [],
      fx: { mep: [1000, 1000, 1100], ccl: [1000, 1250, 1250], official: [null, null, null] },
      cer: [1, 1, 1],
      rates: { plazoFijo: [null, null, null], tamar: [null, null, null] },
    };
  };

  it("un papel va con su precio, y una canasta es un índice de partes iguales", () => {
    const panel = buildReturnPanel(history({ "stocks:GGAL": [100, 110, 110], "stocks:BMA": [200, 200, 220] }));
    expect(referenceLevels(panel, ["stocks:GGAL"])).toEqual([100, 110, 110]);
    const basket = referenceLevels(panel, ["stocks:GGAL", "stocks:BMA"]);
    expect(basket[0]).toBe(100);
    expect(basket[1]).toBeCloseTo(105, 10);
    expect(basket[2]).toBeCloseTo(105 * 1.05, 10);
  });

  it("en otra moneda usa el dólar del panel del papel", () => {
    const panel = buildReturnPanel(history({}));
    const inCcl = referencePoints(panel, { dates: ["2026-12-21", "2026-12-23"], values: [5000, 5000] }, "CCL");
    expect(inCcl.map((p) => p.price)).toEqual([5, null, 4]);
  });

  it("una rueda sin el dólar de ese día no se mide con el anterior", () => {
    const panel = buildReturnPanel({ ...history({}), fx: { mep: [1000, 1000, 1100], ccl: [1000, null, 1250], official: [null, null, null] } });
    const points = referencePoints(panel, { dates: panel.dates, values: [5000, 5000, 5000] }, "CCL");
    expect(points.map((p) => p.price)).toEqual([5, 5, 4]);
    expect(measuredLevels(panel, points, "CCL").map((p) => p.value)).toEqual([5, null, 4]);
    const pesos = referencePoints(panel, { dates: panel.dates, values: [5000, 5000, 5000] }, "ARS");
    expect(measuredLevels(panel, pesos, "ARS").map((p) => p.value)).toEqual([5000, 5000, 5000]);
  });

  it("el papel no entra en la canasta contra la que se mide", () => {
    expect(marketBasket("GGAL").keys).not.toContain("stocks:GGAL");
    expect(marketBasket("GGAL").keys).toHaveLength(4);
    expect(marketBasket("ALUA").keys).toHaveLength(5);
  });

  it("ofrece mercado, SPY y empresas del mismo sector, sin el propio papel", () => {
    const ids = referenceOptions("stocks", "BMA", "2026-12-23").map((o) => o.id);
    expect(ids.slice(0, 2)).toEqual(["acciones-ar", "SPY"]);
    expect(ids).toContain("GGAL");
    expect(ids).not.toContain("BMA");
    expect(referenceOptions("cedears", "SPY", "2026-12-23").map((o) => o.id)).not.toContain("SPY");
  });

  it("dibuja hasta tres, y hasta dos del sector", () => {
    const options = referenceOptions("stocks", "BMA", "2026-12-23");
    const [p1, p2, p3] = options.filter((o) => o.isPeer).map((o) => o.id);
    expect(toggleReference([p1, p2], p3, options)).toEqual([p2, p3]);
    expect(toggleReference(["acciones-ar", "SPY", p1], p2, options)).toEqual(["SPY", p1, p2]);
    expect(toggleReference(["SPY", p1], "SPY", options)).toEqual([p1]);
  });

  it("solo acepta papeles del catálogo", () => {
    expect(parseReferenceKeys("stocks:GGAL,cedears:SPY")).toEqual(["stocks:GGAL", "cedears:SPY"]);
    for (const bad of ["", "stocks:NOEXISTE", "bonds:AL30", "stocks:constructor", "GGAL", "stocks:GGAL,stocks:BMA,stocks:YPFD,stocks:PAMP,stocks:TGSU2,stocks:ALUA"]) {
      expect(parseReferenceKeys(bad)).toBeNull();
    }
  });
});
