import { describe, expect, it } from "vitest";
import { computePortfolioMetrics } from "@/engine/research/stats";
import { rollingSeries } from "@/engine/research/backtest";
import { averageRate, dailyRate, dailyRiskFree, rateAt } from "@/engine/riskFreeHistory";
import { dayNumToIso, isoToDayNum } from "@/lib/calendarAR";

const day = (i: number) => dayNumToIso(isoToDayNum("2020-01-01") + i);

describe("tasa sin riesgo de cada fecha", () => {
  const history = { dates: ["2020-01-02", "2020-01-03", "2020-01-06"], rates: [0.01, 0.02, 0.03] };

  it("toma la última publicada, sin mirar la siguiente ni estirar un hueco de más de una semana", () => {
    expect(rateAt(history, "2020-01-01")).toBeNull();
    expect(rateAt(history, "2020-01-05")).toBe(0.02);
    expect(rateAt(history, "2020-01-13")).toBe(0.03);
    expect(rateAt(history, "2020-01-14")).toBeNull();
  });

  it("cada retorno lleva la tasa de la rueda anterior", () => {
    expect(dailyRiskFree(history, ["2020-01-02", "2020-01-03", "2020-01-06"])).toEqual([dailyRate(0.01), dailyRate(0.02)]);
    expect(averageRate(history, ["2020-01-02", "2020-01-03", "2020-01-06"])).toBeCloseTo(0.015, 12);
  });

  const n = 600;
  const dates = Array.from({ length: n + 1 }, (_, i) => day(i));
  const returns = Array.from({ length: n }, (_, i) => 0.0004 + 0.01 * Math.sin(i * 1.7));
  const benchmark = returns.map((r, i) => r / 2 + 0.002 * Math.cos(i));

  it("con la misma tasa todos los días da lo mismo que con una sola", () => {
    const flat = { dates, rates: dates.map(() => 0.04) };
    const a = computePortfolioMetrics({ dates, returns, riskFree: flat, benchmark });
    const b = computePortfolioMetrics({ dates, returns, riskFree: 0.04, benchmark });
    expect(a).toEqual(b);
    expect(rollingSeries(dates, returns, flat, null)).toEqual(rollingSeries(dates, returns, 0.04, null));
  });

  it("con la tasa en cero la primera mitad, el Sharpe sube contra usar la de hoy en todo el período", () => {
    const real = { dates, rates: dates.map((_, i) => (i < n / 2 ? 0 : 0.04)) };
    const own = computePortfolioMetrics({ dates, returns, riskFree: real }).sharpe!;
    const today = computePortfolioMetrics({ dates, returns, riskFree: 0.04 }).sharpe!;
    const vol = computePortfolioMetrics({ dates, returns, riskFree: 0 }).volatility!;
    // La diferencia es la de las tasas promedio (4% contra 2%) sobre la volatilidad.
    expect(own - today).toBeCloseTo((dailyRate(0.04) * 252) / 2 / vol, 2);
  });

  it("si falta la tasa de una parte no hay ratios del total, y sí de las ventanas que la tienen", () => {
    const late = { dates: dates.slice(300), rates: dates.slice(300).map(() => 0.04) };
    const m = computePortfolioMetrics({ dates, returns, riskFree: late, benchmark });
    expect([m.sharpe, m.sortino, m.omega, m.relative]).toEqual([null, null, null, null]);
    expect(m.volatility).not.toBeNull();
    const rolling = rollingSeries(dates, returns, late, null);
    expect(rolling[0].sharpe1Y).toBeNull();
    expect(rolling.at(-1)!.sharpe1Y).not.toBeNull();
  });
});
