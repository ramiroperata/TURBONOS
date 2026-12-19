import { describe, expect, it } from "vitest";
import bondsCatalogData from "@/data/bonds_catalog.json";
import remDefaultsData from "@/data/rem_defaults.json";
import {
  computeCrossCurveAnalytics,
  computeLecapForwardMatrix,
  computeLiveFxSnapshot,
  fitYieldCurve,
} from "@/engine/analyticsEngine";
import {
  createGlobalFromRem,
  valuateBond,
  valuateCatalog,
} from "@/engine/dcfEngine";
import type {
  BondCatalogItem,
  BondsCatalogFile,
  MarketQuote,
  RemDefaults,
} from "@/types/turbonos";

const catalog = (bondsCatalogData as BondsCatalogFile).bonds;
const baseRem = remDefaultsData as RemDefaults;

function makeQuote(
  ticker: string,
  price: number,
  overrides: Partial<MarketQuote> = {}
): MarketQuote {
  return {
    ticker,
    bid: price,
    ask: price,
    last: price,
    mid: price,
    bidSize: 10000,
    askSize: 10000,
    volume: 1_000_000,
    ...overrides,
  };
}

function getBond(ticker: string): BondCatalogItem {
  const bond = catalog.find((b) => b.ticker === ticker);
  if (!bond) {
    throw new Error(`Bond ${ticker} not found in catalog`);
  }
  return bond;
}

describe("analyticsEngine — live FX snapshot", () => {
  it("computes MEP, CCL, canje, and brechas from AL30 / AL30D / AL30C", () => {
    const quotes: Record<string, MarketQuote> = {
      AL30: makeQuote("AL30", 78450, { pctChange: 1.5 }),
      AL30D: makeQuote("AL30D", 52.3, { pctChange: 0.5 }),
      AL30C: makeQuote("AL30C", 50.0, { pctChange: -0.2 }),
    };

    const fx = computeLiveFxSnapshot(quotes, 1200);
    expect(fx.sourceTicker).toBe("AL30");
    expect(fx.mep).toBeCloseTo(1500, 4);
    expect(fx.ccl).toBeCloseTo(1569, 4);
    expect(fx.canjePct).toBeCloseTo((1569 / 1500 - 1) * 100, 4);
    expect(fx.brechaMepPct).toBeCloseTo(25, 4);
    expect(fx.brechaCclPct).toBeCloseTo((1569 / 1200 - 1) * 100, 4);
    expect(fx.mepPctChange).toBeCloseTo(((1.015 / 1.005) - 1) * 100, 4);
    expect(fx.cclPctChange).toBeCloseTo(((1.015 / 0.998) - 1) * 100, 4);
  });

  it("falls back to GD30 when AL30 triplet is unavailable", () => {
    const quotes: Record<string, MarketQuote> = {
      GD30: makeQuote("GD30", 81000),
      GD30D: makeQuote("GD30D", 54.0),
      GD30C: makeQuote("GD30C", 52.0),
    };

    const fx = computeLiveFxSnapshot(quotes, 1250);
    expect(fx.sourceTicker).toBe("GD30");
    expect(fx.mep).toBeCloseTo(1500, 4);
    expect(fx.ccl).toBeCloseTo(81000 / 52, 4);
  });
});

describe("analyticsEngine — fitYieldCurve", () => {
  it("fits a smooth curve and computes spreadBpsByTicker", () => {
    const samples = [
      { ticker: "B1", x: 0.25, y: 10.0, weight: 100 },
      { ticker: "B2", x: 0.5, y: 11.2, weight: 100 },
      { ticker: "B3", x: 1.0, y: 12.5, weight: 100 },
      { ticker: "B4", x: 2.0, y: 13.5, weight: 100 },
      { ticker: "B5", x: 4.0, y: 14.0, weight: 100 },
    ];

    const fit = fitYieldCurve(samples);
    expect(fit.points.length).toBeGreaterThanOrEqual(5);
    const pred1 = fit.predict(1.0);
    expect(pred1).not.toBeNull();
    expect(pred1!).toBeGreaterThan(11.8);
    expect(pred1!).toBeLessThan(13.2);
    expect(Object.keys(fit.spreadBpsByTicker)).toHaveLength(5);
    for (const s of samples) {
      expect(Math.abs(fit.spreadBpsByTicker[s.ticker])).toBeLessThan(120);
    }
  });
});

describe("analyticsEngine — LECAP forward matrix", () => {
  it("orders LECAPs by maturity, computes consecutive forwards, and flags kink/anomaly", () => {
    const global = createGlobalFromRem(baseRem);
    // Use realistic subset with an intentional kink between S16F7 and S26F7
    const lecapTickers = ["S16F7", "S26F7", "S30A7", "T31Y7"].filter((tk) =>
      catalog.some((b) => b.ticker === tk)
    );
    expect(lecapTickers.length).toBeGreaterThanOrEqual(2);

    const quotes: Record<string, MarketQuote> = {};
    for (const tk of lecapTickers) {
      const b = getBond(tk);
      const val = valuateBond({
        bond: b,
        rem: baseRem,
        globalScenario: global,
        quote: null,
        priceMode: "mid",
        valuationDateISO: "2026-12-18",
      });
      // Push S16F7 slightly cheaper (higher yield) vs S26F7 to induce an extreme forward between them
      const px =
        tk === "S16F7"
          ? val.presentValue * 0.992
          : tk === "S26F7"
            ? val.presentValue * 1.005
            : val.presentValue;
      quotes[tk] = makeQuote(tk, px);
    }

    const valuations = lecapTickers.map((tk) =>
      valuateBond({
        bond: getBond(tk),
        rem: baseRem,
        globalScenario: global,
        quote: quotes[tk],
        priceMode: "mid",
        valuationDateISO: "2026-12-18",
      })
    );

    const matrix = computeLecapForwardMatrix(valuations);
    expect(matrix.orderedTickers).toEqual(lecapTickers);
    for (let i = 0; i < lecapTickers.length; i++) {
      for (let j = i + 1; j < lecapTickers.length; j++) {
        const cell = matrix.matrix[lecapTickers[i]]?.[lecapTickers[j]];
        expect(cell).toBeDefined();
        expect(cell!.daysDiff).toBeGreaterThan(0);
        expect(Number.isFinite(cell!.forwardTemPct)).toBe(true);
      }
    }

    // Consecutive forward for second bond should be populated
    const second = lecapTickers[1];
    expect(matrix.consecutiveForwardByTicker[second]).not.toBeNull();
    // If both S16F7 and S26F7 exist, verify the kink produces an elevated forward rate
    if (lecapTickers[0] === "S16F7" && lecapTickers[1] === "S26F7") {
      expect(matrix.consecutiveForwardByTicker["S26F7"]!).not.toBeCloseTo(2.0, 0);
    }
  });
});

describe("analyticsEngine — cross-curve breakevens, Dual switch & AL/GD spread", () => {
  it("computes consistent Dual switch condition, breakevens, and sovereign legislation spread", () => {
    const global = createGlobalFromRem(baseRem);

    // Seed quotes for every bond using its DCF PV (plus mild perturbations for AL vs GD spread)
    const quotes: Record<string, MarketQuote> = {};
    for (const b of catalog) {
      const baseVal = valuateBond({
        bond: b,
        rem: baseRem,
        globalScenario: global,
        quote: null,
        priceMode: "mid",
        valuationDateISO: "2026-12-18",
      });
      const qt = baseVal.quoteTicker;
      // Make Argentine-law sovereigns slightly cheaper than NY-law equivalents so median AL/GD spread is positive
      const factor = ["AL29", "AL30", "AL35", "AE38", "AL41"].includes(b.ticker)
        ? 0.96
        : 1.0;
      quotes[qt] = makeQuote(qt, baseVal.presentValue * factor, {
        volume: 500_000,
        pctChange: b.ticker === "AL30" ? -1.2 : 0.8,
      });
    }
    // Add AL30 ARS / AL30C for FX snapshot
    quotes["AL30"] = makeQuote("AL30", 78450);
    quotes["AL30C"] = makeQuote("AL30C", 50.0);

    const valuations = valuateCatalog({
      catalog,
      rem: baseRem,
      globalScenario: global,
      overridesByTicker: {},
      quotes,
      priceMode: "mid",
      valuationDateISO: "2026-12-18",
    });

    const analytics = computeCrossCurveAnalytics(
      valuations,
      baseRem,
      global,
      "2026-12-18",
      quotes
    );

    // Legislation spread AL30 vs GD30 should be positive (AL30D trades wider yield than GD30D)
    const al30Metrics = analytics.metricsByTicker["AL30"];
    expect(al30Metrics?.legislationSpreadBps).not.toBeNull();
    expect(al30Metrics!.legislationSpreadBps!).toBeGreaterThan(50);
    expect(analytics.sovereignStats.medianLegislationSpreadBps).not.toBeNull();
    expect(analytics.sovereignStats.medianLegislationSpreadBps!).toBeGreaterThan(0);

    // CER breakeven populated vs fixed curve for comparable maturity (TZX27), and not extrapolated blindly to long tenors
    const tzx27Metrics = analytics.metricsByTicker["TZX27"];
    expect(tzx27Metrics?.breakevenPct).not.toBeNull();
    expect(tzx27Metrics!.breakevenPct!).toBeGreaterThan(-5);
    expect(tzx27Metrics!.breakevenPct!).toBeLessThan(15);

    // Check Dual switch condition back-substitution consistency
    const dualVal = valuations.find(
      (v) =>
        v.bond.type === "DUAL_CER_TAMAR" &&
        analytics.metricsByTicker[v.bond.ticker]?.dualSwitchThresholdPct !== null &&
        analytics.metricsByTicker[v.bond.ticker]?.dualSwitchThresholdPct !== undefined
    );
    expect(dualVal).toBeDefined();
    const dualMetrics = analytics.metricsByTicker[dualVal!.bond.ticker];
    expect(dualMetrics.dualSwitchCondition).toBeTruthy();

    const threshold = dualMetrics.dualSwitchThresholdPct!;
    const testScenario = createGlobalFromRem(baseRem);
    testScenario.monthly = testScenario.monthly.map((m) => ({
      ...m,
      inflationMonthlyPct: threshold,
    }));
    testScenario.longTerm = {
      ...testScenario.longTerm,
      inflationMonthlyPct: threshold,
    };
    const atThreshold = valuateBond({
      bond: dualVal!.bond,
      rem: baseRem,
      globalScenario: testScenario,
      quote: quotes[dualVal!.quoteTicker] ?? null,
      priceMode: "mid",
      valuationDateISO: "2026-12-18",
    });
    expect(atThreshold.dualPayoff).toBeDefined();
    expect(atThreshold.dualPayoff!.advantagePct).toBeLessThan(1.5);

    // All family headlines populated
    for (const family of [
      "SOBERANOS",
      "BOPREAL",
      "PROVINCIALES",
      "FIXED",
      "TAMAR",
      "DUAL",
      "CER",
      "DL",
    ] as const) {
      expect(analytics.headlinesByFamily[family].length).toBeGreaterThan(10);
    }
  });
});
