import { describe, expect, it } from "vitest";
import { ASSET_COLOR } from "@/engine/assetColors";
import type { RiskContribution, RiskSample } from "@/engine/portfolio/risk";
import { buildRiskScatter, categoryOfHolding, summarizeSelection } from "@/engine/portfolio/riskScatter";
import type { BookHolding } from "@/types/portfolio";
import type { BondCatalogItem } from "@/types/turbonos";

function datesOf(count: number): string[] {
  const out: string[] = [];
  for (let i = 0; i < count; i++) {
    out.push(new Date(Date.UTC(2025, 0, 2) + i * 86_400_000).toISOString().slice(0, 10));
  }
  return out;
}

function makeHolding(key: string, symbol: string, holdingClass: BookHolding["holdingClass"], weightPct: number): BookHolding {
  return {
    key,
    holdingClass,
    symbol,
    name: symbol,
    familyLabel: symbol,
    species: holdingClass === "bond" ? "mep" : null,
    currency: "ARS",
    quantity: 100,
    priceUnit: 1,
    price: 100,
    priceSource: "live",
    priceDate: "2025-12-31",
    dayChangePct: 0,
    dayPnlArs: 0,
    dayPnlUsd: 0,
    valueArs: weightPct * 100,
    valueUsd: weightPct,
    weightPct,
    avgCost: null,
    costArs: null,
    costUsd: null,
    pnlArs: null,
    pnlArsPct: null,
    pnlUsd: null,
    pnlUsdPct: null,
    firstBuyDate: null,
    modifiedDuration: null,
    dv01Usd: null,
    maturityDate: null,
    yieldPct: null,
    yieldLabel: null,
    tradedArs: null,
    feedKey: null,
    fromTrades: false,
    positionId: null,
  };
}

describe("riskScatter", () => {
  it("asigna colores ASSET_COLOR coherentes con cada tipo de bono del catálogo", () => {
    const map = new Map<string, Pick<BondCatalogItem, "type" | "law">>([
      ["S31E7", { type: "FIXED", law: "ARG" }],
      ["TZX27", { type: "CER", law: "ARG" }],
      ["GD35D", { type: "HARD_DOLLAR", law: "NY" }],
      ["AL30D", { type: "HARD_DOLLAR", law: "ARG" }],
      ["BPOC7", { type: "BOPREAL", law: "ARG" }],
    ]);
    expect(categoryOfHolding({ holdingClass: "bond", symbol: "S31E7" }, map).color).toBe(ASSET_COLOR.fija);
    expect(categoryOfHolding({ holdingClass: "bond", symbol: "TZX27" }, map).color).toBe(ASSET_COLOR.cer);
    expect(categoryOfHolding({ holdingClass: "bond", symbol: "GD35D" }, map).color).toBe(ASSET_COLOR.leyNy);
    expect(categoryOfHolding({ holdingClass: "bond", symbol: "AL30D" }, map).color).toBe(ASSET_COLOR.leyArg);
    expect(categoryOfHolding({ holdingClass: "bond", symbol: "BPOC7" }, map).color).toBe(ASSET_COLOR.bopreal);
  });

  it("clasifica los cuatro cuadrantes respecto a la cartera y resume la selección", () => {
    const allDates = datesOf(121);
    const baseDate = allDates[0];
    const dates = allDates.slice(1);
    // Retornos diseñados para que cada activo caiga en un cuadrante distinto relativo a la cartera:
    const eff = dates.map((_, i) => 0.002 + (i % 2 === 0 ? 0.002 : -0.002));
    const agg = dates.map((_, i) => 0.003 + (i % 2 === 0 ? 0.025 : -0.025));
    const def = dates.map((_, i) => 0.0002 + (i % 2 === 0 ? 0.001 : -0.001));
    const drag = dates.map((_, i) => -0.0015 + (i % 2 === 0 ? 0.022 : -0.022));
    const weights = [0.25, 0.25, 0.25, 0.25];
    const assets = [
      { holding: makeHolding("b:TZX", "TZX27", "bond", 25), weight: weights[0], returns: eff, raw: eff },
      { holding: makeHolding("s:GGAL", "GGAL", "stock", 25), weight: weights[1], returns: agg, raw: agg },
      { holding: makeHolding("b:LEC", "S31E7", "bond", 25), weight: weights[2], returns: def, raw: def },
      { holding: makeHolding("c:KO", "KO", "cedear", 25), weight: weights[3], returns: drag, raw: drag },
    ];
    const portfolio = dates.map((_, i) => assets.reduce((s, a) => s + a.weight * a.returns[i], 0));
    const sample: RiskSample = {
      currency: "ARS",
      dates,
      baseDate,
      assets,
      excluded: [],
      portfolio,
      coveragePct: 100,
      coveredArs: 10_000,
      shortenedBy: null,
      offset: 1,
    };
    const contributions: RiskContribution[] = assets.map((a, idx) => ({
      key: a.holding.key,
      symbol: a.holding.symbol,
      name: a.holding.name,
      weightPct: 25,
      volPct: 10 + idx * 5,
      volSharePct: idx === 1 ? 45 : idx === 3 ? 40 : 7.5,
      tailSharePct: 25,
    }));

    const data = buildRiskScatter({
      sample,
      contributions,
      betasByKey: new Map([["s:GGAL", 1.2]]),
      portfolioBeta: 0.9,
      benchmarkReturns: dates.map((_, i) => 0.001 + (i % 2 === 0 ? 0.008 : -0.008)),
      benchmarkLabel: "MERVAL",
      catalog: [
        { ticker: "TZX27", type: "CER", law: "ARG" },
        { ticker: "S31E7", type: "FIXED", law: "ARG" },
      ],
    });

    expect(data.portfolio).not.toBeNull();
    expect(data.benchmark?.symbol).toBe("MERVAL");
    expect(data.points).toHaveLength(4);
    expect(data.portfolio?.equityList).toBeNull();
    expect(data.benchmark?.equityList).toBeNull();
    expect(data.points.find((p) => p.symbol === "TZX27")?.quadrant).toBe("efficient");
    expect(data.points.find((p) => p.symbol === "TZX27")?.equityList).toBeNull();
    expect(data.points.find((p) => p.symbol === "GGAL")?.quadrant).toBe("aggressive");
    expect(data.points.find((p) => p.symbol === "GGAL")?.equityList).toBe("stocks");
    expect(data.points.find((p) => p.symbol === "S31E7")?.quadrant).toBe("defensive");
    expect(data.points.find((p) => p.symbol === "KO")?.quadrant).toBe("drag");
    expect(data.points.find((p) => p.symbol === "KO")?.equityList).toBe("cedears");

    const sum = summarizeSelection(data.points.filter((p) => p.quadrant === "efficient" || p.quadrant === "defensive"));
    expect(sum.count).toBe(2);
    expect(sum.totalWeightPct).toBeCloseTo(50, 6);
    expect(sum.totalVolSharePct).toBeCloseTo(15, 6);
    expect(sum.weightedReturnPct).not.toBeNull();
  });

  it("omite activos si la ventana tiene menos de 30 días corridos", () => {
    const allDates = datesOf(15);
    const r = allDates.slice(1).map(() => 0.001);
    const sample: RiskSample = {
      currency: "MEP",
      dates: allDates.slice(1),
      baseDate: allDates[0],
      assets: [{ holding: makeHolding("s:GGAL", "GGAL", "stock", 100), weight: 1, returns: r, raw: r }],
      excluded: [],
      portfolio: r,
      coveragePct: 100,
      coveredArs: 1000,
      shortenedBy: null,
      offset: 1,
    };
    const data = buildRiskScatter({
      sample,
      contributions: [],
      betasByKey: new Map(),
      portfolioBeta: null,
      catalog: [],
    });
    expect(data.portfolio).toBeNull();
    expect(data.points).toHaveLength(0);
    expect(data.omittedSymbols).toEqual(["GGAL"]);
  });
});
