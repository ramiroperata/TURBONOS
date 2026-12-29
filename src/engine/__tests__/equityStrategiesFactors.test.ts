import { describe, expect, it } from "vitest";
import type { ScreenerRow } from "@/engine/equity/screener";
import {
  buildFactorMatrix,
  computeFactorMomentum,
  percentileRanks,
} from "@/engine/equity/strategiesFactors";
import type { EquityModel } from "@/types/equityData";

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

function makeScreener(
  symbol: string,
  vals: { pe: number | null; evEbitda: number | null; fcfYield: number | null; pb: number | null; roic: number | null; roe: number | null; nd: number | null; revGrowth: number | null }
): ScreenerRow {
  const mv = (value: number | null) => ({ value, why: null });
  return {
    key: `stocks:${symbol}`,
    base: "USD",
    structure: null,
    paper: {
      key: `stocks:${symbol}` as ScreenerRow["paper"]["key"],
      list: "stocks",
      symbol,
      name: symbol,
      sector: "Energía",
      isLeader: true,
      isEtf: false,
      last: 100,
      priceDate: "2026-12-28",
      source: "data912",
      bid: 99,
      ask: 101,
      spreadPct: 2,
      returns: {} as ScreenerRow["paper"]["returns"],
      turnoverArs: 1_000_000,
      turnoverUsd: 1000,
      normalUsd: 500_000,
      volumeRatio: 1,
      operations: 100,
      isThin: false,
      implied: null,
    },
    metrics: {
      marketCap: mv(1000),
      normalUsd: mv(500_000),
      pe: mv(vals.pe),
      evEbitda: mv(vals.evEbitda),
      pb: mv(vals.pb),
      fcfYield: mv(vals.fcfYield),
      dividendYield: mv(2),
      roe: mv(vals.roe),
      roic: mv(vals.roic),
      revenueGrowth: mv(vals.revGrowth),
      netDebtToEbitda: mv(vals.nd),
    },
  };
}

describe("strategiesFactors", () => {
  it("calcula Momentum 12-1 (saltando el último mes), FIP y volatilidad a la baja", () => {
    const dates = weekdayDates("2025-01-02", 252);
    // Sube suavemente 0.25% casi todos los días, y cae los últimos 15 días (el 12-1 ignora esa reversión)
    const smooth = dates.map((date, i) => ({
      date,
      value: i < 231 ? 100 * 1.0025 ** i : 100 * 1.0025 ** 230 * 0.99 ** (i - 230),
    }));
    const stats = computeFactorMomentum(smooth);
    expect(stats.mom12_1Pct!).toBeGreaterThan(70);
    expect(stats.momVolAdj!).toBeGreaterThan(1);
    // Tendencia casi 100% de ruedas positivas → FIP cercano a -1 (muy suave)
    expect(stats.fip!).toBeLessThan(-0.9);
    expect(stats.downsideVolPct!).toBeGreaterThan(0);
    expect(stats.maxDrawdown12mPct!).toBeLessThan(0);
  });

  it("percentileRanks respeta orden directo, invertido y empates", () => {
    expect(percentileRanks([10, 30, 20, null], true)).toEqual([0, 100, 50, null]);
    expect(percentileRanks([10, 30, 20, null], false)).toEqual([100, 0, 50, null]);
    expect(percentileRanks([10, 10, 30], true)).toEqual([25, 25, 100]);
  });

  it("construye matriz factorial separando bancos de no financieras y calcula Reverse DCF gap", () => {
    const dates = weekdayDates("2025-01-02", 252);
    const up = dates.map((date, i) => ({ date, value: 100 * 1.002 ** i }));
    const down = dates.map((date, i) => ({ date, value: 100 * 0.999 ** i }));

    const rows = [
      makeScreener("CHEAP", { pe: 6, evEbitda: 4, fcfYield: 14, pb: 1.2, roic: 22, roe: 25, nd: 0.5, revGrowth: 15 }),
      makeScreener("EXPENSIVE", { pe: 30, evEbitda: 18, fcfYield: 2.5, pb: 5, roic: 6, roe: 8, nd: 4.5, revGrowth: 4 }),
      makeScreener("BANK", { pe: 8, evEbitda: null, fcfYield: null, pb: 1.5, roic: null, roe: 18, nd: null, revGrowth: 10 }),
    ];
    const models = new Map<string, EquityModel>([
      ["stocks:CHEAP", "no_financiera"],
      ["stocks:EXPENSIVE", "no_financiera"],
      ["stocks:BANK", "banco"],
    ]);
    const series = new Map([
      ["stocks:CHEAP", up],
      ["stocks:EXPENSIVE", down],
      ["stocks:BANK", up],
    ]);

    const nonFin = buildFactorMatrix({
      screenerRows: rows,
      modelByKey: models,
      seriesByKey: series,
      universe: "ar_non_fin",
      dcfTerms: { discountPct: 14, terminalPct: 3, years: 10 },
    });

    // BANK no se mezcla en ar_non_fin
    expect(nonFin.map((r) => r.symbol)).toEqual(["CHEAP", "EXPENSIVE"]);
    const cheap = nonFin[0];
    const exp = nonFin[1];
    expect(cheap.valuePctile).toBe(100);
    expect(cheap.qualityPctile).toBe(100);
    expect(cheap.momentumPctile).toBe(100);
    expect(exp.valuePctile).toBe(0);
    // CHEAP con FCF Yield 14% a tasa 14% descuenta crecimiento muy bajo o negativo (< crecimiento real 15%)
    expect(cheap.impliedFcfGrowthPct).not.toBeNull();
    expect(cheap.expectationsGapPp!).toBeLessThan(0);
    // EXPENSIVE con FCF Yield 2.5% a tasa 14% exige crecimiento mucho mayor que 4%
    expect(exp.impliedFcfGrowthPct!).toBeGreaterThan(15);
    expect(exp.expectationsGapPp!).toBeGreaterThan(10);

    const banks = buildFactorMatrix({
      screenerRows: rows,
      modelByKey: models,
      seriesByKey: series,
      universe: "ar_banks",
      dcfTerms: { discountPct: 14, terminalPct: 3, years: 10 },
    });
    expect(banks.map((r) => r.symbol)).toEqual(["BANK"]);
    expect(banks[0].impliedFcfGrowthPct).toBeNull();
  });
});
