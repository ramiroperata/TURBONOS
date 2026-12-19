import { describe, expect, it } from "vitest";
import bondsCatalogData from "@/data/bonds_catalog.json";
import corporateBondsCatalogData from "@/data/corporate_bonds_catalog.json";
import historyAnchorsData from "@/data/history_anchors.json";
import remDefaultsData from "@/data/rem_defaults.json";
import treasuryAuctionsData from "@/data/treasury_auctions.json";
import { computeAuctionAnalytics } from "@/engine/auctionEngine";
import {
  createGlobalFromRem,
  valuateBond,
  valuateCatalog,
} from "@/engine/dcfEngine";
import {
  computeCorporateBondsRows,
  computeRofexSyntheticComparison,
  computeSovereignUstSpreads,
  interpolateUstYield,
} from "@/engine/ecosystemEngine";
import {
  buildHistoryPayload,
  computeHistoricalBondStats,
  sliceSeriesByRange,
} from "@/engine/historyEngine";
import { computePortfolioAnalytics } from "@/engine/portfolioEngine";
import { buildPortfolioCsv, buildValuationsCsv } from "@/lib/exportCsv";
import {
  buildData912FallbackBook,
  formatPrimarySymbol,
  generatePyRofexBridgeSnippet,
  normalizePrimaryRestBook,
} from "@/lib/primaryConnector";
import type {
  BondCatalogItem,
  BondsCatalogFile,
  CorporateBondItem,
  DailyMarketSnapshot,
  HistoricalPoint,
  LiveFxSnapshot,
  MarketQuote,
  RemDefaults,
  TreasuryAuction,
  UstCurvePoint,
} from "@/types/turbonos";

const catalog = (bondsCatalogData as BondsCatalogFile).bonds;
const corpCatalog = (
  corporateBondsCatalogData as { bonds: CorporateBondItem[] }
).bonds;
const auctions = (treasuryAuctionsData as { auctions: TreasuryAuction[] }).auctions;
const ustCurve = (historyAnchorsData as { ustCurve: UstCurvePoint[] }).ustCurve;
const baseRem = remDefaultsData as RemDefaults;
const globalScenario = createGlobalFromRem(baseRem);
const VAL_DATE = "2026-12-18";

function getBond(ticker: string): BondCatalogItem {
  const b = catalog.find((x) => x.ticker === ticker);
  if (!b) throw new Error(`Bond ${ticker} not found`);
  return b;
}

function makeQuote(ticker: string, price: number, volume = 1_000_000): MarketQuote {
  return {
    ticker,
    bid: price,
    ask: price,
    last: price,
    mid: price,
    bidSize: 50_000,
    askSize: 50_000,
    volume,
    pctChange: 0.5,
    operationsCount: 12,
  };
}

const sampleFx: LiveFxSnapshot = {
  mep: 1500,
  ccl: 1560,
  canjePct: 4.0,
  brechaMepPct: (1500 / baseRem.fxA3500Current - 1) * 100,
  brechaCclPct: (1560 / baseRem.fxA3500Current - 1) * 100,
  mepPctChange: null,
  cclPctChange: null,
  sourceTicker: "AL30",
};

describe("historyEngine", () => {
  it("computes accurate 1Y percentile, empirical VaR 95%, relative volume, and slices ranges", () => {
    const series: HistoricalPoint[] = Array.from({ length: 100 }, (_, i) => ({
      date: `2026-01-${String((i % 28) + 1).padStart(2, "0")}`,
      // First 5 transitions drop -5% (i=0..5), rest stay flat at 100
      price: i < 6 ? 100 * Math.pow(0.95, i) : 100,
      yieldPct: i + 1, // 1..100
      spreadVsCurveBps: 0,
      volumeArsM: 1000,
    }));

    const stats = computeHistoricalBondStats({
      ticker: "AL30",
      series,
      currentYield: 91,
      currentVolumeArsM: 2500,
      ggalVar95DailyPct: -4.2,
      source: "kv_cron",
    });

    expect(stats.percentile1Y).toBeCloseTo(90, 2);
    expect(stats.minYield1Y).toBe(1);
    expect(stats.maxYield1Y).toBe(100);
    expect(stats.var95DailyPct!).toBeCloseTo(-5.0, 1);
    expect(stats.avgVolume20dArsM).toBe(1000);
    expect(stats.relativeVolume20d).toBe(2.5);
    expect(stats.sparkline).toHaveLength(20);

    expect(sliceSeriesByRange(series, "1M")).toHaveLength(21);
    expect(sliceSeriesByRange(series, "3M")).toHaveLength(63);
    expect(sliceSeriesByRange(series, "1A")).toHaveLength(100);
  });

  it("overlays real KV snapshots over seeded reference baseline by date", () => {
    const val = valuateBond({
      bond: getBond("AL30"),
      rem: baseRem,
      globalScenario,
      quote: makeQuote("AL30D", 65),
      priceMode: "mid",
      valuationDateISO: VAL_DATE,
      usdPriceBasis: "mep",
    });

    const snap: DailyMarketSnapshot = {
      date: VAL_DATE,
      capturedAt: new Date().toISOString(),
      mep: 1500,
      ccl: 1560,
      embiBps: 780,
      caucion1dTna: 22.5,
      ggalPctChange: 1.2,
      familyVolumesArsM: { FIXED: 300_000 },
      bonds: {
        AL30: { price: 77.77, yieldPct: 12.34, spreadVsCurveBps: 42, volumeArsM: 99999 },
      },
    };

    const res = buildHistoryPayload({
      snapshots: [snap],
      backend: "kv_cron",
      valuations: [val],
      valuationDateISO: VAL_DATE,
      tickers: ["AL30"],
      range: "1M",
    });

    expect(res.backend).toBe("kv_cron");
    expect(res.snapshotDays).toBe(1);
    const al30Series = res.seriesByTicker["AL30"];
    const lastPt = al30Series[al30Series.length - 1];
    expect(lastPt.date).toBe(VAL_DATE);
    expect(lastPt.price).toBe(77.77);
    expect(lastPt.yieldPct).toBe(12.34);
    expect(lastPt.spreadVsCurveBps).toBe(42);
  });
});

describe("auctionEngine", () => {
  it("computes rollover %, bid-to-cover, 100% mix sum, and vsMarketBps", () => {
    const latest = auctions[0];
    const quotes: Record<string, MarketQuote> = {
      TZXY7: makeQuote("TZXY7", 110),
      TZXO7: makeQuote("TZXO7", 120),
    };
    const vals = valuateCatalog({
      catalog,
      rem: baseRem,
      globalScenario,
      overridesByTicker: {},
      quotes,
      priceMode: "mid",
      valuationDateISO: VAL_DATE,
      usdPriceBasis: "mep",
    });

    const analytics = computeAuctionAnalytics(latest, vals);
    expect(analytics.rolloverPct).toBeCloseTo(
      (latest.awardedBillionsArs / latest.maturingBillionsArs) * 100,
      2
    );
    expect(analytics.bidToCover).toBeCloseTo(
      latest.offeredBillionsArs / latest.awardedBillionsArs,
      2
    );
    const mixSum = analytics.mixByFamily.reduce((s, m) => s + m.sharePct, 0);
    expect(mixSum).toBeCloseTo(100, 0);

    const cerGroup = analytics.groupedInstruments.find((g) => g.family === "CER")!;
    const tzxy7 = cerGroup.rows.find((r) => r.ticker === "TZXY7")!;
    if (tzxy7.secondaryRatePct !== null) {
      expect(tzxy7.vsMarketBps).toBeCloseTo(
        (tzxy7.cutoffRatePct - tzxy7.secondaryRatePct) * 100,
        2
      );
    }
    expect(analytics.headline).toContain("renovó el");
  });
});

describe("ecosystemEngine — UST, ONs & ROFEX", () => {
  it("interpolates UST curve linearly and computes sovereign/ON spreads", () => {
    expect(interpolateUstYield(ustCurve, 1)).toBeCloseTo(4.12, 4);
    expect(interpolateUstYield(ustCurve, 2.5)).toBeCloseTo(4.175, 3);
    expect(interpolateUstYield(ustCurve, 50)).toBeCloseTo(4.74, 4);

    const al30 = valuateBond({
      bond: getBond("AL30"),
      rem: baseRem,
      globalScenario,
      quote: makeQuote("AL30D", 65),
      priceMode: "mid",
      valuationDateISO: VAL_DATE,
      usdPriceBasis: "mep",
    });
    const spreads = computeSovereignUstSpreads([al30], ustCurve, "tea");
    expect(spreads["AL30"].spreadOverUstBps).toBeCloseTo(
      (al30.impliedTEA! - spreads["AL30"].ustYieldPct) * 100,
      -1
    );

    const corpRows = computeCorporateBondsRows({
      catalog: corpCatalog.slice(0, 3),
      corpQuotes: { YMCHD: makeQuote("YMCHD", 102) },
      ustCurve,
      usdPriceBasis: "mep",
      usdYieldConvention: "tea",
      valuationDateISO: VAL_DATE,
    });
    const ymcho = corpRows.find((r) => r.item.ticker === "YMCHO")!;
    expect(ymcho.impliedTirTeaPct).toBeGreaterThan(5);
    expect(ymcho.spreadOverUstBps).not.toBeNull();
  });

  it("computes exact synthetic USD yield and ROFEX vs DL arbitrage bps", () => {
    const fixedVal = valuateBond({
      bond: getBond("S16A7"),
      rem: baseRem,
      globalScenario,
      quote: makeQuote("S16A7", 101.2),
      priceMode: "mid",
      valuationDateISO: VAL_DATE,
    });
    const dlVal = valuateBond({
      bond: getBond("D31M7"),
      rem: baseRem,
      globalScenario,
      quote: makeQuote("D31M7", 160_000),
      priceMode: "mid",
      valuationDateISO: VAL_DATE,
    });

    const spot = 1600;
    const rows = computeRofexSyntheticComparison({
      contracts: [
        { symbol: "DLR/ABR27", label: "Abr 27", expiryDate: "2027-04-30", price: 1760 },
      ],
      spotA3500: spot,
      valuations: [fixedVal, dlVal],
      valuationDateISO: VAL_DATE,
    });

    expect(rows).toHaveLength(1);
    const r = rows[0];
    expect(r.directDevalPct).toBeCloseTo(10, 4);
    expect(r.matchedArsTicker).toBe("S16A7");
    expect(r.matchedDlTicker).toBe("D31M7");
    const expectedSynth =
      ((1 + fixedVal.impliedTEA! / 100) / (1 + r.impliedTeaPct / 100) - 1) * 100;
    expect(r.syntheticUsdTirPct).toBeCloseTo(expectedSynth, 3);
    expect(r.arbitrageBps).toBe(
      Math.round((r.syntheticUsdTirPct! - dlVal.usdOfficialTIR!) * 100)
    );
  });
});

describe("portfolioEngine, exportCsv & primaryConnector", () => {
  it("values ARS+USD portfolio, scales cashflows by VN/100, and exports BOM CSV", () => {
    const al30 = valuateBond({
      bond: getBond("AL30"),
      rem: baseRem,
      globalScenario,
      quote: makeQuote("AL30D", 65),
      priceMode: "mid",
      valuationDateISO: VAL_DATE,
      usdPriceBasis: "mep",
    });
    const lecap = valuateBond({
      bond: getBond("S16A7"),
      rem: baseRem,
      globalScenario,
      quote: makeQuote("S16A7", 102),
      priceMode: "mid",
      valuationDateISO: VAL_DATE,
    });
    const quotes = {
      AL30D: makeQuote("AL30D", 65),
      S16A7: makeQuote("S16A7", 102),
    };

    const pf = computePortfolioAnalytics({
      positions: [
        { id: "1", ticker: "AL30", species: "mep", nominalVN: 10_000, avgCostPrice: 60 },
        { id: "2", ticker: "S16A7", species: "ars", nominalVN: 100_000, avgCostPrice: 100 },
      ],
      valuations: [al30, lecap],
      quotes,
      liveFx: sampleFx,
      valuationDateISO: VAL_DATE,
    });

    // AL30: 100 * 65 USD * 1500 = 9,750,000 ARS; S16A7: 1000 * 102 = 102,000 ARS
    expect(pf.totalValueArs).toBeCloseTo(9_750_000 + 102_000, 0);
    expect(pf.totalValueUsd).toBeCloseTo(pf.totalValueArs / 1500, 1);
    expect(pf.totalPnlArs!).toBeGreaterThan(0);
    expect(pf.weightedModDuration!).toBeGreaterThan(0);
    expect(pf.totalDv01Ars).toBeGreaterThan(0);
    expect(pf.upcomingCashflows.length).toBeGreaterThan(0);

    const al30FirstFlow = al30.projectedFlows[0];
    const matchingPfCf = pf.upcomingCashflows.find(
      (c) => c.ticker === "AL30" && c.date === (al30FirstFlow.paymentDate ?? al30FirstFlow.date)
    )!;
    expect(matchingPfCf.totalAmount).toBeCloseTo(al30FirstFlow.nominalAmount * 100, 2);

    const valCsv = buildValuationsCsv([al30, lecap]);
    expect(valCsv.startsWith("\uFEFFTicker,")).toBe(true);
    const pfCsv = buildPortfolioCsv(pf);
    expect(pfCsv.startsWith("\uFEFFTicker,")).toBe(true);
    expect(pfCsv).toContain("AL30");
  });

  it("formats Primary symbols, normalizes 5-level book, builds L1 fallback, and generates pyRofex snippet", () => {
    expect(formatPrimarySymbol("al30d", "24hs")).toBe("MERV - XMEV - AL30D - 24hs");
    expect(formatPrimarySymbol("GD30", "CI")).toBe("MERV - XMEV - GD30 - CI");

    const book = normalizePrimaryRestBook("AL30D", "24hs", {
      marketData: {
        LA: { price: 65.1 },
        BI: [
          { price: 65.0, size: 10000 },
          { price: 64.9, size: 20000 },
          { price: 64.8, size: 30000 },
          { price: 64.7, size: 40000 },
          { price: 64.6, size: 50000 },
          { price: 64.5, size: 60000 },
        ],
        OF: [{ price: 65.2, size: 15000 }],
      },
    });
    expect(book.source).toBe("primary_live");
    expect(book.bids).toHaveLength(5);
    expect(book.asks).toHaveLength(1);

    const fb = buildData912FallbackBook("AL30D", "CI", makeQuote("AL30D", 65));
    expect(fb.source).toBe("data912_l1");
    expect(fb.bids).toHaveLength(1);

    const snippet = generatePyRofexBridgeSnippet(["AL30D"], "24hs");
    expect(snippet).toContain("pyRofex");
    expect(snippet).toContain("MERV - XMEV - AL30D - 24hs");
  });
});
