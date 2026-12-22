import { describe, expect, it } from "vitest";
import bondsCatalogData from "@/data/bonds_catalog.json";
import remDefaultsData from "@/data/rem_defaults.json";
import {
  applyLiveMacroAnchor,
  createGlobalFromRem,
  diffDays30_360,
  iterateCerPeriods,
  tamarTnaToOfficialTem,
  teaToTem,
  valuateBond,
  valuateCatalog,
} from "@/engine/dcfEngine";
import { subArgBusinessDays } from "@/lib/calendarAR";
import {
  diffGlobalScenarioToOverrides,
  parseGlobalScenario,
} from "@/lib/storage";
import type {
  BondCatalogItem,
  BondsCatalogFile,
  MacroApiResponse,
  MarketQuote,
  RemDefaults,
} from "@/types/turbonos";

const catalog = (bondsCatalogData as BondsCatalogFile).bonds;
const baseRem = remDefaultsData as RemDefaults;

function getBond(ticker: string): BondCatalogItem {
  const bond = catalog.find((b) => b.ticker === ticker);
  if (!bond) {
    throw new Error(`Bond ${ticker} not found in catalog`);
  }
  return bond;
}

function makeQuote(ticker: string, price: number): MarketQuote {
  return {
    ticker,
    bid: price,
    ask: price,
    last: price,
    mid: price,
    bidSize: 10000,
    askSize: 10000,
    volume: 1_000_000,
  };
}

describe("dcfEngine — IAMC / BYMA benchmarks", () => {
  it("calibrates AL30D at US$52.30 (val 2026-12-18, T+1 2026-12-21) to ~14.54% TEA", () => {
    const al30 = getBond("AL30");
    const global = createGlobalFromRem(baseRem);
    const val = valuateBond({
      bond: al30,
      rem: baseRem,
      globalScenario: global,
      quote: makeQuote("AL30D", 52.3),
      priceMode: "mid",
      valuationDateISO: "2026-12-18",
    });

    expect(val.settlementDate).toBe("2026-12-21");
    expect(val.displayCurrency).toBe("USD");
    expect(val.quoteTicker).toBe("AL30D");
    expect(val.projectedFlows[0]?.paymentDate).toBe("2027-01-11");
    expect(val.impliedTEA).not.toBeNull();
    expect(val.impliedTEA!).toBeGreaterThanOrEqual(14.48);
    expect(val.impliedTEA!).toBeLessThanOrEqual(14.58);
  });

  it("calibrates BOPREAL Serie 1 and Serie 4 TIRs against market benchmarks", () => {
    const global = createGlobalFromRem(baseRem);
    const cases: Array<[string, string, number, number, number]> = [
      ["BPOA7", "BPA7D", 103.9, -0.3, -0.18],
      ["BPOB7", "BPB7D", 104.75, -1.65, -1.5],
      ["BPOA8", "BPA8D", 88.41, 10.42, 10.58],
      ["BPOB8", "BPB8D", 85.72, 12.3, 12.48],
    ];

    for (const [ticker, mepTicker, price, minTea, maxTea] of cases) {
      const bond = getBond(ticker);
      const val = valuateBond({
        bond,
        rem: baseRem,
        globalScenario: global,
        quote: makeQuote(mepTicker, price),
        priceMode: "mid",
        valuationDateISO: "2026-12-18",
      });
      expect(val.displayCurrency).toBe("USD");
      expect(val.quoteTicker).toBe(mepTicker);
      expect(val.impliedTEA).not.toBeNull();
      expect(val.impliedTEA!).toBeGreaterThanOrEqual(minTea);
      expect(val.impliedTEA!).toBeLessThanOrEqual(maxTea);
    }
  });
});

describe("dcfEngine — CER lag 45d and forward cerByDate", () => {
  const macroWithCerCurve: MacroApiResponse = {
    cer: { value: 891.1316, date: "2026-12-18" },
    tamarTNA: { value: 25.375, date: "2026-12-17" },
    fxA3500: { value: 1622.943, date: "2026-12-18" },
    cerByDate: {
      "2026-12-14": 889.3,
      "2026-12-15": 889.75,
      "2026-12-16": 890.2,
      "2026-12-17": 890.65,
      "2026-12-18": 891.1316,
      "2027-01-15": 903.1963,
    },
    cerLastPublishedDate: "2027-01-15",
    updatedAt: "2026-12-18T18:00:00Z",
    source: "bcra",
  };

  it("uses exact published CER for X29E7 without double-counting inflation", () => {
    const anchoredRem = applyLiveMacroAnchor(baseRem, macroWithCerCurve, "2026-12-18");
    const global = createGlobalFromRem(anchoredRem);
    const x29e7 = getBond("X29E7");

    const val = valuateBond({
      bond: x29e7,
      rem: anchoredRem,
      globalScenario: global,
      quote: makeQuote("X29E7", 107.9),
      priceMode: "mid",
      valuationDateISO: "2026-12-18",
    });

    const expectedNominal = 100 * (903.1963 / 815.4345);
    expect(val.projectedFlows[0]?.nominalAmount).toBeCloseTo(expectedNominal, 4);
  });

  it("uses historical mid-December CER from cerByDate for DICP 2026-12-31 coupon", () => {
    const anchoredRem = applyLiveMacroAnchor(baseRem, macroWithCerCurve, "2026-12-18");
    const global = createGlobalFromRem(anchoredRem);
    const dicp = getBond("DICP");

    const val = valuateBond({
      bond: dicp,
      rem: anchoredRem,
      globalScenario: global,
      quote: makeQuote("DICP", 49680),
      priceMode: "mid",
      valuationDateISO: "2026-12-18",
    });

    const firstFlow = val.projectedFlows[0];
    expect(firstFlow.date).toBe("2026-12-31");
    expect(firstFlow.paymentDate).toBe("2027-01-04");
    const fixDate = subArgBusinessDays("2027-01-04", 10);
    const expectedCer = macroWithCerCurve.cerByDate![fixDate];
    expect(expectedCer).toBeDefined();
    expect(expectedCer).toBeLessThan(903.1963);
    expect(firstFlow.nominalAmount).toBeCloseTo(
      9.1261 * (expectedCer / dicp.cerBase!),
      3
    );
  });

  it("maps official 15-to-15 CER periods to IPC(t-1) accurately", () => {
    const segs = iterateCerPeriods("2027-01-15", "2027-03-16");
    expect(segs).toEqual([
      { ipcMonth: "2026-12", days: 31, periodDays: 31 },
      { ipcMonth: "2027-01", days: 28, periodDays: 28 },
      { ipcMonth: "2027-02", days: 1, periodDays: 31 },
    ]);

    const anchoredRem = applyLiveMacroAnchor(baseRem, macroWithCerCurve, "2026-12-18");
    const baseGlobal = createGlobalFromRem(anchoredRem);
    const tzx = getBond("TZXM7");

    const baseVal = valuateBond({
      bond: tzx,
      rem: anchoredRem,
      globalScenario: baseGlobal,
      quote: null,
      priceMode: "ask",
      valuationDateISO: "2026-12-18",
    });

    // Cambiar IPC de 2026-12 SI afecta TZXM7 (su fijación cae en 2027-03-15 -> cubre tramos dic-26 y ene-27)
    const modDec = createGlobalFromRem(anchoredRem);
    modDec.monthly = modDec.monthly.map((m) =>
      m.month === "2026-12" ? { ...m, inflationMonthlyPct: 5.0 } : m
    );
    const decVal = valuateBond({
      bond: tzx,
      rem: anchoredRem,
      globalScenario: modDec,
      quote: null,
      priceMode: "ask",
      valuationDateISO: "2026-12-18",
    });
    expect(decVal.projectedFlows[0].nominalAmount).toBeGreaterThan(
      baseVal.projectedFlows[0].nominalAmount
    );

    // Cambiar IPC de 2027-02 NO afecta TZXM7 porque su fijación es antes del 15/03/2027 (o exactamente 15/03 -> solo dic-26 y ene-27)
    const modFeb = createGlobalFromRem(anchoredRem);
    modFeb.monthly = modFeb.monthly.map((m) =>
      m.month === "2027-02" ? { ...m, inflationMonthlyPct: 10.0 } : m
    );
    const febVal = valuateBond({
      bond: tzx,
      rem: anchoredRem,
      globalScenario: modFeb,
      quote: null,
      priceMode: "ask",
      valuationDateISO: "2026-12-18",
    });
    expect(febVal.projectedFlows[0].nominalAmount).toBeCloseTo(
      baseVal.projectedFlows[0].nominalAmount,
      6
    );
  });
});

describe("dcfEngine — TAMAR, Duales, and dynamic history", () => {
  it("verifies official TAMAR TEM formula and 30E/360 count", () => {
    expect(diffDays30_360("2026-11-30", "2027-05-10")).toBe(160);
    const tem = tamarTnaToOfficialTem(24.0, 4.0);
    expect(tem).toBeGreaterThan(0.022);
    expect(tem).toBeLessThan(0.026);
  });

  it("prices M10Y7 with corrected +4.00% spread around ~113.66 at flat 25.4% TAMAR", () => {
    const m10y7 = getBond("M10Y7");
    expect(m10y7.spreadTNA).toBe(0.04);

    const flatGlobal = createGlobalFromRem(baseRem);
    flatGlobal.monthly = flatGlobal.monthly.map((m) => ({ ...m, tamarTNA: 25.4 }));
    flatGlobal.longTerm = { ...flatGlobal.longTerm, tamarTNA: 25.4 };

    const val = valuateBond({
      bond: m10y7,
      rem: baseRem,
      globalScenario: flatGlobal,
      quote: makeQuote("M10Y7", 102.05),
      priceMode: "mid",
      valuationDateISO: "2026-12-18",
    });

    expect(val.projectedFlows[0].nominalAmount).toBeCloseTo(113.66, 0);
  });

  it("uses live tamarHistory dynamically instead of frozen static average", () => {
    const m10y7 = getBond("M10Y7");
    const highHistory = [
      { date: "2026-11-12", value: 40 },
      { date: "2026-11-13", value: 40 },
      { date: "2026-11-16", value: 40 },
      { date: "2026-12-17", value: 40 },
    ];
    const macro: MacroApiResponse = {
      cer: { value: 891.1316, date: "2026-12-18" },
      tamarTNA: { value: 40, date: "2026-12-17" },
      fxA3500: { value: 1622.943, date: "2026-12-18" },
      tamarHistory: highHistory,
      updatedAt: "2026-12-18T18:00:00Z",
      source: "bcra",
    };

    const anchored = applyLiveMacroAnchor(baseRem, macro, "2026-12-18");
    const global = createGlobalFromRem(anchored);
    const valLive = valuateBond({
      bond: m10y7,
      rem: anchored,
      globalScenario: global,
      quote: null,
      priceMode: "ask",
      valuationDateISO: "2026-12-18",
    });
    const valStatic = valuateBond({
      bond: m10y7,
      rem: baseRem,
      globalScenario: createGlobalFromRem(baseRem),
      quote: null,
      priceMode: "ask",
      valuationDateISO: "2026-12-18",
    });

    expect(valLive.projectedFlows[0].nominalAmount).toBeGreaterThan(
      valStatic.projectedFlows[0].nominalAmount
    );
  });

  it("valuates all newly added TAMAR and Dual bonds cleanly", () => {
    const global = createGlobalFromRem(baseRem);
    for (const tk of ["TMF27", "M30A7", "TML27", "TMF28", "TMG28", "TXMD9", "TXMJ0"]) {
      const val = valuateBond({
        bond: getBond(tk),
        rem: baseRem,
        globalScenario: global,
        quote: null,
        priceMode: "ask",
        valuationDateISO: "2026-12-18",
      });
      expect(val.presentValue).toBeGreaterThan(0);
      expect(Number.isFinite(val.presentValue)).toBe(true);
    }
  });
});

describe("storage delta persistence", () => {
  it("preserves user inflation override while refreshing live spot CER, A3500, and TAMAR", () => {
    const day1Rem = applyLiveMacroAnchor(
      baseRem,
      {
        cer: { value: 891.1316, date: "2026-12-18" },
        tamarTNA: { value: 25.375, date: "2026-12-17" },
        fxA3500: { value: 1622.943, date: "2026-12-18" },
        updatedAt: "2026-12-18T12:00:00Z",
        source: "bcra",
      },
      "2026-12-18"
    );

    const edited = createGlobalFromRem(day1Rem);
    edited.monthly = edited.monthly.map((m) =>
      m.month === "2027-01" ? { ...m, inflationMonthlyPct: 3.4 } : m
    );

    const delta = diffGlobalScenarioToOverrides(edited, day1Rem);
    expect(delta).toEqual({
      monthly: { "2027-01": { inflationMonthlyPct: 3.4 } },
    });

    const day2Rem = applyLiveMacroAnchor(
      baseRem,
      {
        cer: { value: 912.5, date: "2026-12-22" },
        tamarTNA: { value: 24.1, date: "2026-12-21" },
        fxA3500: { value: 1650.0, date: "2026-12-22" },
        updatedAt: "2026-12-22T12:00:00Z",
        source: "bcra",
      },
      "2026-12-22"
    );

    const restored = parseGlobalScenario(JSON.stringify(delta), day2Rem);
    expect(restored.cerCurrent).toBe(912.5);
    expect(restored.fxA3500Current).toBe(1650.0);
    expect(restored.monthly[0].tamarTNA).toBe(24.1);
    expect(restored.monthly.find((m) => m.month === "2027-01")?.inflationMonthlyPct).toBe(
      3.4
    );
  });
});

describe("catalog integrity and quote sanity guard", () => {
  it("contains 74 unique bonds and evaluates all without NaN or Infinity", () => {
    expect(catalog.length).toBe(74);
    const tickers = new Set(catalog.map((b) => b.ticker));
    expect(tickers.size).toBe(74);

    const valuations = valuateCatalog({
      catalog,
      rem: baseRem,
      globalScenario: createGlobalFromRem(baseRem),
      overridesByTicker: {},
      quotes: {},
      priceMode: "ask",
      valuationDateISO: "2026-12-18",
    });

    expect(valuations.length).toBe(74);
    for (const v of valuations) {
      expect(Number.isFinite(v.presentValue)).toBe(true);
      expect(v.presentValue).toBeGreaterThan(0);
    }
  });

  it("flags anomalous quote scales and blocks false long/short signals", () => {
    const al30 = getBond("AL30");
    const val = valuateBond({
      bond: al30,
      rem: baseRem,
      globalScenario: createGlobalFromRem(baseRem),
      quote: makeQuote("AL30D", 5230), // 100x wrong scale
      priceMode: "ask",
      valuationDateISO: "2026-12-18",
    });

    expect(val.isAnomalousQuote).toBe(true);
    expect(val.isExecutableArbitrage).toBe(false);
    expect(val.isExecutableShort).toBe(false);
  });
});

describe("dcfEngine — Phase 2 risk metrics, CER real TIR, rate shocks & CCL basis", () => {
  it("matches AL30D IAMC/Bloomberg technical metrics at US$52.30 (val 2026-12-18)", () => {
    const al30 = getBond("AL30");
    const val = valuateBond({
      bond: al30,
      rem: baseRem,
      globalScenario: createGlobalFromRem(baseRem),
      quote: makeQuote("AL30D", 52.3),
      priceMode: "mid",
      valuationDateISO: "2026-12-18",
    });

    expect(val.accruedInterest).not.toBeNull();
    expect(Math.abs(val.accruedInterest! - 0.2152)).toBeLessThanOrEqual(0.002);
    expect(val.parityPct).not.toBeNull();
    expect(Math.abs(val.parityPct! - 81.44)).toBeLessThanOrEqual(0.15);
    expect(val.macaulayDuration).not.toBeNull();
    expect(Math.abs(val.macaulayDuration! - 1.62)).toBeLessThanOrEqual(0.03);
    expect(val.modifiedDuration).not.toBeNull();
    expect(Math.abs(val.modifiedDuration! - 1.41)).toBeLessThanOrEqual(0.03);
    expect(val.dv01).not.toBeNull();
    expect(Math.abs(val.dv01! - 0.0074)).toBeLessThanOrEqual(0.0003);
    expect(val.impliedTirSA).not.toBeNull();
    expect(Math.abs(val.impliedTirSA! - 14.05)).toBeLessThanOrEqual(0.05);
  });

  it("calibrates CER real TIR and Modified Duration for X29E7, TZX27, and TX28", () => {
    const macroCer: MacroApiResponse = {
      cer: { value: 891.1316, date: "2026-12-18" },
      tamarTNA: { value: 25.375, date: "2026-12-17" },
      fxA3500: { value: 1622.943, date: "2026-12-18" },
      cerByDate: {
        "2026-12-03": 882.1364,
        "2026-12-18": 891.1316,
        "2027-01-15": 903.1963,
      },
      cerLastPublishedDate: "2027-01-15",
      updatedAt: "2026-12-18T18:00:00Z",
      source: "bcra",
    };
    const anchoredRem = applyLiveMacroAnchor(baseRem, macroCer, "2026-12-18");
    const global = createGlobalFromRem(anchoredRem);

    const cases: Array<[string, number, number, number]> = [
      ["X29E7", 107.9, 2.45, 0.1],
      ["TZX27", 426.95, 6.02, 0.49],
      ["TX28", 1433.0, 11.0, 0.99],
    ];

    for (const [ticker, price, expectedRealTir, expectedMd] of cases) {
      const val = valuateBond({
        bond: getBond(ticker),
        rem: anchoredRem,
        globalScenario: global,
        quote: makeQuote(ticker, price),
        priceMode: "mid",
        valuationDateISO: "2026-12-18",
      });
      expect(val.realTIR).not.toBeNull();
      expect(Math.abs(val.realTIR! - expectedRealTir)).toBeLessThanOrEqual(0.1);
      expect(val.modifiedDuration).not.toBeNull();
      expect(Math.abs(val.modifiedDuration! - expectedMd)).toBeLessThanOrEqual(0.05);
    }
  });

  it("verifies teaToTem conversion and positive convexity in rateShocks", () => {
    expect(teaToTem((Math.pow(1.03, 12) - 1) * 100)).toBeCloseTo(3.0, 6);
    // Cortes de la licitación del 11/12/2026: S16A7 y S31G7, TEM y TIREA publicadas por Economía.
    expect(teaToTem(32.3)).toBeCloseTo(2.36, 2);
    expect(teaToTem(36.07)).toBeCloseTo(2.6, 2);

    const al35 = getBond("AL35");
    const val = valuateBond({
      bond: al35,
      rem: baseRem,
      globalScenario: createGlobalFromRem(baseRem),
      quote: makeQuote("AL35D", 50.0),
      priceMode: "mid",
      valuationDateISO: "2026-12-18",
    });

    expect(val.rateShocks).toBeDefined();
    expect(val.rateShocks!.minus100).toBeGreaterThan(val.rateShocks!.minus50);
    expect(val.rateShocks!.minus50).toBeGreaterThan(0);
    expect(val.rateShocks!.plus50).toBeLessThan(0);
    expect(val.rateShocks!.plus100).toBeLessThan(val.rateShocks!.plus50);
    // Positive convexity: gain on -100 bps exceeds loss on +100 bps
    expect(Math.abs(val.rateShocks!.minus100)).toBeGreaterThan(
      Math.abs(val.rateShocks!.plus100)
    );
  });

  it("switches quoteTicker to CCL tickers when usdPriceBasis is ccl", () => {
    const al30 = getBond("AL30");
    const bpoa7 = getBond("BPOA7");
    const global = createGlobalFromRem(baseRem);

    const al30Ccl = valuateBond({
      bond: al30,
      rem: baseRem,
      globalScenario: global,
      quote: makeQuote("AL30C", 50.1),
      priceMode: "mid",
      valuationDateISO: "2026-12-18",
      usdPriceBasis: "ccl",
    });
    expect(al30Ccl.quoteTicker).toBe("AL30C");
    expect(al30Ccl.marketPrice).toBe(50.1);

    const bpoa7Ccl = valuateBond({
      bond: bpoa7,
      rem: baseRem,
      globalScenario: global,
      quote: makeQuote("BPA7C", 99.5),
      priceMode: "mid",
      valuationDateISO: "2026-12-18",
      usdPriceBasis: "ccl",
    });
    expect(bpoa7Ccl.quoteTicker).toBe("BPA7C");
    expect(bpoa7Ccl.marketPrice).toBe(99.5);
  });

  it("computes consistent mid, ask, and bid edges simultaneously under priceMode mid", () => {
    const al30 = getBond("AL30");
    const global = createGlobalFromRem(baseRem);
    const quote = {
      ticker: "AL30C",
      bid: 49.5,
      ask: 50.5,
      last: 50.0,
      mid: 50.0,
      volume: 1_000_000,
    };

    const val = valuateBond({
      bond: al30,
      rem: baseRem,
      globalScenario: global,
      quote,
      priceMode: "mid",
      valuationDateISO: "2026-12-18",
      usdPriceBasis: "ccl",
    });

    expect(val.marketPrice).toBe(50.0);
    expect(val.upsidePct).toBeCloseTo((val.presentValue / 50.0 - 1) * 100, 6);
    expect(val.longEdgePct).toBeCloseTo((val.presentValue / 50.5 - 1) * 100, 6);
    expect(val.shortEdgePct).toBeCloseTo(((49.5 - val.presentValue) / 49.5) * 100, 6);
    expect(val.impliedTeaAsk).not.toBeNull();
    expect(val.impliedTeaBid).not.toBeNull();
    expect(val.impliedTeaBid!).toBeGreaterThan(val.impliedTeaAsk!);
  });
});
