import { describe, expect, it } from "vitest";
import bondsCatalogData from "@/data/bonds_catalog.json";
import outstandingUsdData from "@/data/outstanding_usd.json";
import remDefaultsData from "@/data/rem_defaults.json";
import {
  createGlobalFromRem,
  valuateBond,
  valuateCatalog,
} from "@/engine/dcfEngine";
import {
  computeEmbeddedPutAnalysis,
  normalCdf,
  priceDualOptionMargrabe,
} from "@/engine/optionsEngine";
import {
  computeNetExecutionMetrics,
  simulateBondSwitch,
} from "@/engine/executionEngine";
import { computeMaturitiesAnalytics } from "@/engine/maturityEngine";
import { computeVolumeAnalytics } from "@/engine/volumeEngine";
import { DEFAULT_EXECUTION_COSTS } from "@/lib/storage";
import type {
  BondCatalogItem,
  BondsCatalogFile,
  LiveFxSnapshot,
  MarketQuote,
  RemDefaults,
} from "@/types/turbonos";

const catalog = (bondsCatalogData as BondsCatalogFile).bonds;
const baseRem = remDefaultsData as RemDefaults;
const globalScenario = createGlobalFromRem(baseRem);
const VAL_DATE = "2026-12-18";

function getBond(ticker: string): BondCatalogItem {
  const b = catalog.find((x) => x.ticker === ticker);
  if (!b) throw new Error(`Bond ${ticker} not found`);
  return b;
}

function makeQuote(
  ticker: string,
  bid: number,
  ask: number,
  bidSize = 100_000,
  askSize = 100_000,
  volume = 1_000_000
): MarketQuote {
  const mid = (bid + ask) / 2;
  return {
    ticker,
    bid,
    ask,
    last: mid,
    mid,
    bidSize,
    askSize,
    volume,
    operationsCount: 10,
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

describe("optionsEngine — Margrabe Dual Option", () => {
  it("normalCdf matches standard normal checkpoints", () => {
    expect(normalCdf(0)).toBeCloseTo(0.5, 6);
    expect(normalCdf(1.96)).toBeCloseTo(0.975, 3);
    expect(normalCdf(-1.96)).toBeCloseTo(0.025, 3);
  });

  it("prices TXMJ8 and TMVE8 with positive time value and valid deltas", () => {
    for (const ticker of ["TXMJ8", "TMVE8"]) {
      const bond = getBond(ticker);
      const val = valuateBond({
        bond,
        rem: baseRem,
        globalScenario,
        quote: makeQuote(ticker, 100, 101),
        priceMode: "mid",
        valuationDateISO: VAL_DATE,
      });

      const pricing = priceDualOptionMargrabe(val);
      expect(pricing).not.toBeNull();
      expect(pricing!.timeValuePV).toBeGreaterThan(0);
      expect(pricing!.totalOptionPV).toBeGreaterThan(pricing!.intrinsicPV);
      expect(pricing!.deltaLegA).toBeGreaterThanOrEqual(0);
      expect(pricing!.deltaLegA).toBeLessThanOrEqual(1);
      expect(pricing!.deltaLegB).toBeGreaterThanOrEqual(0);
      expect(pricing!.deltaLegB).toBeLessThanOrEqual(1);
      expect(pricing!.probLegAWins).toBeGreaterThanOrEqual(0);
      expect(pricing!.probLegAWins).toBeLessThanOrEqual(1);
    }
  });

  it("responds monotonically to volatility and correlation, and collapses to intrinsic at zero vol", () => {
    const val = valuateBond({
      bond: getBond("TXMJ8"),
      rem: baseRem,
      globalScenario,
      quote: makeQuote("TXMJ8", 100, 101),
      priceMode: "mid",
      valuationDateISO: VAL_DATE,
    });

    const lowVol = priceDualOptionMargrabe(val, { volCerPct: 8, volTamarPct: 6 })!;
    const highVol = priceDualOptionMargrabe(val, { volCerPct: 24, volTamarPct: 16 })!;
    expect(highVol.timeValuePV).toBeGreaterThan(lowVol.timeValuePV);

    const lowCorr = priceDualOptionMargrabe(val, { corrCerTamar: 0.1 })!;
    const highCorr = priceDualOptionMargrabe(val, { corrCerTamar: 0.9 })!;
    expect(highCorr.timeValuePV).toBeLessThan(lowCorr.timeValuePV);

    const zeroVol = priceDualOptionMargrabe(val, { volCerPct: 0, volTamarPct: 0 })!;
    expect(zeroVol.timeValuePV).toBe(0);
    expect(zeroVol.totalOptionPV).toBeCloseTo(zeroVol.intrinsicPV, 6);
  });
});

describe("optionsEngine — Embedded PUT (TY30P & BPOA8)", () => {
  it("computes TY30P ITM put at 85 and OTM put at 130", () => {
    const bond = getBond("TY30P");
    const val85 = valuateBond({
      bond,
      rem: baseRem,
      globalScenario,
      quote: makeQuote("TY30P", 85, 85),
      priceMode: "mid",
      valuationDateISO: VAL_DATE,
    });
    const put85 = computeEmbeddedPutAnalysis(val85)!;
    expect(put85.ytpPct).not.toBeNull();
    expect(put85.ytmPct).not.toBeNull();
    expect(put85.ytpPct!).toBeGreaterThan(put85.ytmPct!);
    // PUT del tenedor: puede asegurarse el mayor de YTM/YTP
    expect(put85.ytwPct).toBeCloseTo(Math.max(put85.ytmPct!, put85.ytpPct!), 6);
    expect(put85.mdToPut!).toBeLessThan(put85.mdToMaturity!);

    const val130 = valuateBond({
      bond,
      rem: baseRem,
      globalScenario,
      quote: makeQuote("TY30P", 130, 130),
      priceMode: "mid",
      valuationDateISO: VAL_DATE,
    });
    const put130 = computeEmbeddedPutAnalysis(val130)!;
    expect(put130.ytpPct!).toBeLessThan(put130.ytmPct!);
    // El ejercicio lo decide la curva forward, no el precio al que se compró
    expect(put130.isPutInTheMoney).toBe(put85.isPutInTheMoney);
    // El VP incluye la opción y nunca vale menos que el bono sin ella
    expect(val85.embeddedOptionKind).toBe("holder_put");
    expect(val85.embeddedOptionValuePV!).toBeGreaterThan(0);
    expect(val85.presentValue).toBeCloseTo(val85.straightPresentValue! + val85.embeddedOptionValuePV!, 8);
  });

  it("TY30P: con tasas forward altas se ejerce el PUT y con tasas bajas se mantiene", () => {
    const bond = getBond("TY30P");
    const run = (discountRateTNA: number) => {
      const val = valuateBond({
        bond,
        rem: baseRem,
        globalScenario: { ...globalScenario, discountRateTNA, discountCurveMode: "flat" },
        quote: makeQuote("TY30P", 100, 100),
        priceMode: "mid",
        valuationDateISO: VAL_DATE,
      });
      return { val, put: computeEmbeddedPutAnalysis(val)! };
    };
    const high = run(60);
    const low = run(15);
    expect(high.put.isPutInTheMoney).toBe(true);
    expect(high.put.recommendedExercise).toBe("PUT");
    expect(low.put.isPutInTheMoney).toBe(false);
    // Con tasas altas la opción vale más (protege contra la caída del precio forward)
    expect(high.val.embeddedOptionValuePV!).toBeGreaterThan(low.val.embeddedOptionValuePV!);
  });

  it("computes BPOA8 put at 88.41 adjusting non-business date 2028-04-30", () => {
    const bond = getBond("BPOA8");
    const val = valuateBond({
      bond,
      rem: baseRem,
      globalScenario,
      quote: makeQuote("BPOA8", 88.41, 88.41),
      priceMode: "mid",
      valuationDateISO: VAL_DATE,
      usdPriceBasis: "mep",
    });
    const put = computeEmbeddedPutAnalysis(val)!;
    expect(put.putDate).toBe("2028-04-30");
    expect(put.putPaymentDate > "2028-04-30").toBe(true);
    expect(put.ytpPct!).toBeGreaterThan(put.ytmPct!);
  });
});

describe("executionEngine — BYMA Costs & Switch Simulator", () => {
  it("penalizes net edges monotonically with brokerFeeBps and separates rotate vs short borrow", () => {
    const val = valuateBond({
      bond: getBond("AL30"),
      rem: baseRem,
      globalScenario,
      quote: makeQuote("AL30D", 65, 65.5),
      priceMode: "ask",
      valuationDateISO: VAL_DATE,
      usdPriceBasis: "mep",
    });

    const lowFee = computeNetExecutionMetrics(val, {
      ...DEFAULT_EXECUTION_COSTS,
      brokerFeeBps: 2,
      shortBorrowTnaPct: 12,
      shortHorizonDays: 30,
    });
    const highFee = computeNetExecutionMetrics(val, {
      ...DEFAULT_EXECUTION_COSTS,
      brokerFeeBps: 25,
      shortBorrowTnaPct: 12,
      shortHorizonDays: 30,
    });

    expect(highFee.netLongEdgePct!).toBeLessThan(lowFee.netLongEdgePct!);
    expect(highFee.netRotateEdgePct!).toBeLessThan(lowFee.netRotateEdgePct!);
    expect(highFee.netShortWithBorrowPct!).toBeLessThan(
      lowFee.netShortWithBorrowPct!
    );
    expect(lowFee.netRotateEdgePct!).toBeGreaterThan(lowFee.netShortWithBorrowPct!);
  });

  it("simulates cash-neutral switch, enforces top-of-book limit, and supports ARS->USD cross-currency", () => {
    const al30 = valuateBond({
      bond: getBond("AL30"),
      rem: baseRem,
      globalScenario,
      quote: makeQuote("AL30D", 65, 65.5, 50_000, 80_000),
      priceMode: "mid",
      valuationDateISO: VAL_DATE,
      usdPriceBasis: "mep",
    });
    const gd30 = valuateBond({
      bond: getBond("GD30"),
      rem: baseRem,
      globalScenario,
      quote: makeQuote("GD30D", 67, 67.5, 90_000, 40_000),
      priceMode: "mid",
      valuationDateISO: VAL_DATE,
      usdPriceBasis: "mep",
    });

    const sim = simulateBondSwitch({
      sellVal: al30,
      buyVal: gd30,
      nominalSellVN: 100_000,
      costs: DEFAULT_EXECUTION_COSTS,
      liveFx: sampleFx,
      sizingMode: "cash_neutral",
    })!;

    expect(Math.abs(sim.cashDeltaInBuyCurrency)).toBeLessThan(1e-4);
    expect(sim.limitingLeg).toBe("buy_ask");
    expect(sim.maxExecutableSellVN!).toBeCloseTo(40_000 / sim.switchRatio, 4);
    expect(sim.exceedsTopOfBook).toBe(true);

    const lecap = valuateBond({
      bond: getBond("TZX27"),
      rem: baseRem,
      globalScenario,
      quote: makeQuote("TZX27", 150, 151, 200_000, 200_000),
      priceMode: "mid",
      valuationDateISO: VAL_DATE,
    });
    const cross = simulateBondSwitch({
      sellVal: lecap,
      buyVal: gd30,
      nominalSellVN: 100_000,
      costs: DEFAULT_EXECUTION_COSTS,
      liveFx: sampleFx,
      sizingMode: "cash_neutral",
    })!;

    expect(cross.fxConversionUsed).toBe(sampleFx.mep);
    expect(Math.abs(cross.cashDeltaInBuyCurrency)).toBeLessThan(1e-4);
    expect(cross.nominalBuyVN).toBeGreaterThan(0);
  });
});

describe("maturityEngine & volumeEngine", () => {
  it("filters maturities profile by law and extends to 2046", () => {
    const valuations = valuateCatalog({
      catalog,
      rem: baseRem,
      globalScenario,
      overridesByTicker: {},
      quotes: {},
      priceMode: "mid",
      valuationDateISO: VAL_DATE,
      usdPriceBasis: "mep",
    });

    const all = computeMaturitiesAnalytics({
      catalog,
      valuations,
      outstandingVnoUsdM: outstandingUsdData.vnoUsdM,
      valuationDateISO: VAL_DATE,
      lawFilter: "ALL",
    });
    const arg = computeMaturitiesAnalytics({
      catalog,
      valuations,
      outstandingVnoUsdM: outstandingUsdData.vnoUsdM,
      valuationDateISO: VAL_DATE,
      lawFilter: "ARG",
    });
    const ny = computeMaturitiesAnalytics({
      catalog,
      valuations,
      outstandingVnoUsdM: outstandingUsdData.vnoUsdM,
      valuationDateISO: VAL_DATE,
      lawFilter: "NY",
    });
    const bopreal = computeMaturitiesAnalytics({
      catalog,
      valuations,
      outstandingVnoUsdM: outstandingUsdData.vnoUsdM,
      valuationDateISO: VAL_DATE,
      lawFilter: "BOPREAL",
    });

    expect(all.totalCapitalUsdM).toBeGreaterThan(0);
    expect(all.totalInterestUsdM).toBeGreaterThan(0);
    expect(all.lastPaymentDate?.startsWith("2046")).toBe(true);
    expect(arg.totalCapitalUsdM + ny.totalCapitalUsdM + bopreal.totalCapitalUsdM).toBeCloseTo(
      all.totalCapitalUsdM,
      1
    );
  });

  it("isolates AL30 (ARS+D+C) from Bonares (sin AL30) in volume breakdown", () => {
    const quotes: Record<string, MarketQuote> = {
      AL30: makeQuote("AL30", 97_500, 97_500, 1, 1, 1_000_000), // 975 M ARS
      AL30D: makeQuote("AL30D", 65, 65, 1, 1, 2_000_000), // 1.3M USD * 1500 = 1950 M ARS
      AL30C: makeQuote("AL30C", 63, 63, 1, 1, 1_000_000), // 0.63M USD * 1560 = 982.8 M ARS
      AL35: makeQuote("AL35", 90_000, 90_000, 1, 1, 1_000_000), // 900 M ARS
      GD30D: makeQuote("GD30D", 67, 67, 1, 1, 1_000_000), // 0.67M USD * 1500 = 1005 M ARS
    };

    const vol = computeVolumeAnalytics({
      catalog,
      quotes,
      liveFx: sampleFx,
    });

    expect(vol.al30Breakdown.arsM).toBeCloseTo(975, 2);
    expect(vol.al30Breakdown.mepM).toBeCloseTo(1950, 2);
    expect(vol.al30Breakdown.cclM).toBeCloseTo(982.8, 2);
    expect(vol.al30TotalArsM).toBeCloseTo(975 + 1950 + 982.8, 2);

    const bonares = vol.families.find((f) => f.key === "BONARES")!;
    expect(bonares.volumeArsM).toBeCloseTo(900, 2);
    const globales = vol.families.find((f) => f.key === "GLOBALES")!;
    expect(globales.volumeArsM).toBeCloseTo(1005, 2);
    expect(vol.totalExAl30ArsM).toBeCloseTo(1905, 2);
    expect(vol.grandTotalArsM).toBeCloseTo(1905 + vol.al30TotalArsM, 2);
  });
});
