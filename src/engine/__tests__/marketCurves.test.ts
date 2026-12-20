import { describe, expect, it } from "vitest";
import remDefaultsJson from "@/data/rem_defaults.json";
import rofexDefaultsJson from "@/data/rofex_defaults.json";
import {
  buildDiscountTermStructure,
  deriveMarketImpliedMacroCurves,
} from "@/engine/curveEngine";
import { countGlobalDifferences, createGlobalFromRem } from "@/engine/dcfEngine";
import {
  DEFAULT_APP_DISCOUNT_MODE,
  diffGlobalScenarioToOverrides,
  parseGlobalScenario,
} from "@/lib/storage";
import type {
  BondCatalogItem,
  MarketQuote,
  RemDefaults,
  RofexFutureQuote,
} from "@/types/turbonos";

const VAL_DATE = "2026-12-19";
const REM = remDefaultsJson as RemDefaults;
const ROFEX_FUTURES = rofexDefaultsJson.futures as RofexFutureQuote[];

const SAMPLE_CATALOG: BondCatalogItem[] = [
  // FIXED (LECAP/BONCAP)
  {
    ticker: "S29E7",
    name: "LECAP Ene 27",
    type: "FIXED",
    currency: "ARS",
    maturityDate: "2027-01-29",
    priceUnit: 100,
    cashflows: [{ date: "2027-01-29", amount: 111.68 }],
  },
  {
    ticker: "T31Y7",
    name: "BONCAP May 27",
    type: "FIXED",
    currency: "ARS",
    maturityDate: "2027-05-31",
    priceUnit: 100,
    cashflows: [{ date: "2027-05-31", amount: 151.56 }],
  },
  {
    ticker: "T30N7",
    name: "BONCAP Nov 27",
    type: "FIXED",
    currency: "ARS",
    maturityDate: "2027-11-30",
    priceUnit: 100,
    cashflows: [{ date: "2027-11-30", amount: 170.0 }],
  },
  // CER zero-coupon
  {
    ticker: "TZXM7",
    name: "BONCER Mar 27",
    type: "CER",
    currency: "ARS",
    maturityDate: "2027-03-31",
    priceUnit: 100,
    cerBase: 400,
    cerLagBusinessDays: 10,
    cashflows: [{ date: "2027-03-31", realAmount: 100 }],
  },
  {
    ticker: "TZX27",
    name: "BONCER Jun 27",
    type: "CER",
    currency: "ARS",
    maturityDate: "2027-06-30",
    priceUnit: 100,
    cerBase: 400,
    cerLagBusinessDays: 10,
    cashflows: [{ date: "2027-06-30", realAmount: 100 }],
  },
  {
    ticker: "TZXM8",
    name: "BONCER Mar 28",
    type: "CER",
    currency: "ARS",
    maturityDate: "2028-03-31",
    priceUnit: 100,
    cerBase: 400,
    cerLagBusinessDays: 10,
    cashflows: [{ date: "2028-03-31", realAmount: 100 }],
  },
  // DOLLAR_LINKED
  {
    ticker: "D31M7",
    name: "LELINK Mar 27",
    type: "DOLLAR_LINKED",
    currency: "USD_LINKED_ARS",
    maturityDate: "2027-03-31",
    priceUnit: 100,
    cashflows: [{ date: "2027-03-31", usdAmount: 100 }],
  },
  {
    ticker: "D30S7",
    name: "LELINK Sep 27",
    type: "DOLLAR_LINKED",
    currency: "USD_LINKED_ARS",
    maturityDate: "2027-09-30",
    priceUnit: 100,
    cashflows: [{ date: "2027-09-30", usdAmount: 100 }],
  },
  // TAMAR bullets
  {
    ticker: "TMF27",
    name: "TAMAR Feb 27",
    type: "TAMAR",
    currency: "ARS",
    issueDate: "2026-08-26",
    maturityDate: "2027-02-26",
    tamarLagBusinessDays: 10,
    spreadTNA: 0.04,
    historicalTamarAvgTNA: 28,
    historicalTamarObsDays: 70,
    priceUnit: 100,
    cashflows: [{ date: "2027-02-26", isVariableCoupon: true }],
  },
  {
    ticker: "TML27",
    name: "TAMAR Jul 27",
    type: "TAMAR",
    currency: "ARS",
    issueDate: "2026-08-26",
    maturityDate: "2027-07-30",
    tamarLagBusinessDays: 10,
    spreadTNA: 0.05,
    historicalTamarAvgTNA: 28,
    historicalTamarObsDays: 70,
    priceUnit: 100,
    cashflows: [{ date: "2027-07-30", isVariableCoupon: true }],
  },
  {
    ticker: "TMF28",
    name: "TAMAR Feb 28",
    type: "TAMAR",
    currency: "ARS",
    issueDate: "2026-08-26",
    maturityDate: "2028-02-25",
    tamarLagBusinessDays: 10,
    spreadTNA: 0.06,
    historicalTamarAvgTNA: 28,
    historicalTamarObsDays: 70,
    priceUnit: 100,
    cashflows: [{ date: "2028-02-25", isVariableCoupon: true }],
  },
];

function makeSampleQuotes(): Record<string, MarketQuote> {
  // Using REM cerCurrent and fxA3500Current scale
  const cerRatio = REM.cerCurrent / 400;
  const fx = REM.fxA3500Current;
  return {
    // ~30% TEA fixed curve
    S29E7: { ticker: "S29E7", bid: 108.5, ask: 108.7, last: 108.6, mid: 108.6, volume: 1000 },
    T31Y7: { ticker: "T31Y7", bid: 135.2, ask: 135.6, last: 135.4, mid: 135.4, volume: 2000 },
    T30N7: { ticker: "T30N7", bid: 136.0, ask: 136.5, last: 136.2, mid: 136.2, volume: 1500 },
    // ~8% real yield CER
    TZXM7: { ticker: "TZXM7", bid: cerRatio * 97.7, ask: cerRatio * 98.0, last: cerRatio * 97.85, mid: cerRatio * 97.85, volume: 1200 },
    TZX27: { ticker: "TZX27", bid: cerRatio * 95.8, ask: cerRatio * 96.1, last: cerRatio * 95.95, mid: cerRatio * 95.95, volume: 1500 },
    TZXM8: { ticker: "TZXM8", bid: cerRatio * 90.5, ask: cerRatio * 90.9, last: cerRatio * 90.7, mid: cerRatio * 90.7, volume: 1800 },
    // DL priced per 100 VN in ARS (normalized automatically)
    D31M7: { ticker: "D31M7", bid: fx * 98.0, ask: fx * 98.4, last: fx * 98.2, mid: fx * 98.2, volume: 800 },
    D30S7: { ticker: "D30S7", bid: fx * 94.5, ask: fx * 95.0, last: fx * 94.75, mid: fx * 94.75, volume: 900 },
    // TAMAR bonds
    TMF27: { ticker: "TMF27", bid: 109.5, ask: 110.0, last: 109.75, mid: 109.75, volume: 900 },
    TML27: { ticker: "TML27", bid: 111.5, ask: 112.0, last: 111.75, mid: 111.75, volume: 1100 },
    TMF28: { ticker: "TMF28", bid: 113.0, ask: 113.8, last: 113.4, mid: 113.4, volume: 1000 },
  };
}

describe("deriveMarketImpliedMacroCurves", () => {
  it("derives all 12 months plus longTerm from CER, FIXED, DL and TAMAR quotes", () => {
    const res = deriveMarketImpliedMacroCurves({
      catalog: SAMPLE_CATALOG,
      quotes: makeSampleQuotes(),
      rem: REM,
      rofexFutures: ROFEX_FUTURES,
      spotA3500: REM.fxA3500Current,
      valuationDateISO: VAL_DATE,
      priceMode: "mid",
      devalSource: "dl",
    });

    expect(res.meta.hasLiveMarketData).toBe(true);
    expect(res.meta.inflationSourceUsed).toBe("cer_vs_fixed");
    expect(res.meta.tamarSourceUsed).toBe("tamar_bonds");
    expect(res.meta.devalSourceUsed).toBe("dl");
    expect(res.monthly).toHaveLength(12);

    for (const pt of res.monthly) {
      expect(Number.isFinite(pt.inflationMonthlyPct)).toBe(true);
      expect(Number.isFinite(pt.tamarTNA)).toBe(true);
      expect(Number.isFinite(pt.devalMonthlyPct)).toBe(true);
      expect(pt.inflationMonthlyPct).toBeGreaterThanOrEqual(-1);
      expect(pt.inflationMonthlyPct).toBeLessThanOrEqual(15);
      expect(pt.tamarTNA).toBeGreaterThanOrEqual(5);
      expect(pt.tamarTNA).toBeLessThanOrEqual(120);
      expect(pt.devalMonthlyPct).toBeGreaterThanOrEqual(-2);
      expect(pt.devalMonthlyPct).toBeLessThanOrEqual(20);
    }
    expect(Number.isFinite(res.longTerm.inflationMonthlyPct)).toBe(true);
    expect(Number.isFinite(res.longTerm.tamarTNA)).toBe(true);
    expect(Number.isFinite(res.longTerm.devalMonthlyPct)).toBe(true);
  });

  it("increases implied monthly inflation when CER bond prices rise", () => {
    const baseQuotes = makeSampleQuotes();
    const richerCerQuotes = makeSampleQuotes();
    for (const tk of ["TZXM7", "TZX27", "TZXM8"]) {
      const q = richerCerQuotes[tk];
      richerCerQuotes[tk] = {
        ...q,
        bid: (q.bid ?? 0) * 1.03,
        ask: (q.ask ?? 0) * 1.03,
        last: (q.last ?? 0) * 1.03,
        mid: (q.mid ?? 0) * 1.03,
      };
    }

    const baseRes = deriveMarketImpliedMacroCurves({
      catalog: SAMPLE_CATALOG,
      quotes: baseQuotes,
      rem: REM,
      valuationDateISO: VAL_DATE,
      priceMode: "mid",
    });
    const richerRes = deriveMarketImpliedMacroCurves({
      catalog: SAMPLE_CATALOG,
      quotes: richerCerQuotes,
      rem: REM,
      valuationDateISO: VAL_DATE,
      priceMode: "mid",
    });

    const avgBase =
      baseRes.monthly.reduce((s, m) => s + m.inflationMonthlyPct, 0) / 12;
    const avgRicher =
      richerRes.monthly.reduce((s, m) => s + m.inflationMonthlyPct, 0) / 12;
    expect(avgRicher).toBeGreaterThan(avgBase);
  });

  it("switches devalMonthlyPct between DL bonds and ROFEX futures", () => {
    const dlRes = deriveMarketImpliedMacroCurves({
      catalog: SAMPLE_CATALOG,
      quotes: makeSampleQuotes(),
      rem: REM,
      rofexFutures: ROFEX_FUTURES,
      spotA3500: REM.fxA3500Current,
      valuationDateISO: VAL_DATE,
      priceMode: "mid",
      devalSource: "dl",
    });
    const rofexRes = deriveMarketImpliedMacroCurves({
      catalog: SAMPLE_CATALOG,
      quotes: makeSampleQuotes(),
      rem: REM,
      rofexFutures: ROFEX_FUTURES,
      spotA3500: REM.fxA3500Current,
      valuationDateISO: VAL_DATE,
      priceMode: "mid",
      devalSource: "rofex",
    });

    expect(dlRes.meta.devalSourceUsed).toBe("dl");
    expect(rofexRes.meta.devalSourceUsed).toBe("rofex");
    const hasDiff = dlRes.monthly.some(
      (pt, i) =>
        Math.abs(pt.devalMonthlyPct - rofexRes.monthly[i].devalMonthlyPct) > 0.05
    );
    expect(hasDiff).toBe(true);
  });

  it("falls back safely to REM when quotes and rofex are empty", () => {
    const res = deriveMarketImpliedMacroCurves({
      catalog: SAMPLE_CATALOG,
      quotes: {},
      rem: REM,
      rofexFutures: [],
      valuationDateISO: VAL_DATE,
    });

    expect(res.meta.hasLiveMarketData).toBe(false);
    expect(res.meta.inflationSourceUsed).toBe("rem");
    expect(res.meta.tamarSourceUsed).toBe("rem");
    expect(res.meta.devalSourceUsed).toBe("rem");
    expect(res.monthly).toEqual(REM.monthly);
    expect(res.longTerm).toEqual(REM.longTerm);
  });
});

describe("storage default market_curve mode", () => {
  it("defaults to market_curve with zero diffs when no override is stored", () => {
    const parsed = parseGlobalScenario(null, REM, DEFAULT_APP_DISCOUNT_MODE);
    expect(parsed.discountCurveMode).toBe("market_curve");
    expect(parsed.marketDevalSource).toBe("dl");
    expect(countGlobalDifferences(parsed, REM, DEFAULT_APP_DISCOUNT_MODE)).toBe(0);
    expect(
      diffGlobalScenarioToOverrides(parsed, REM, DEFAULT_APP_DISCOUNT_MODE)
    ).toBeUndefined();
  });

  it("persists flat mode when explicitly switched away from market_curve default", () => {
    const flatScenario = {
      ...createGlobalFromRem(REM),
      discountCurveMode: "flat" as const,
    };
    const delta = diffGlobalScenarioToOverrides(
      flatScenario,
      REM,
      DEFAULT_APP_DISCOUNT_MODE
    );
    expect(delta?.discountCurveMode).toBe("flat");

    const reparsed = parseGlobalScenario(
      JSON.stringify(delta),
      REM,
      DEFAULT_APP_DISCOUNT_MODE
    );
    expect(reparsed.discountCurveMode).toBe("flat");
    expect(
      countGlobalDifferences(reparsed, REM, DEFAULT_APP_DISCOUNT_MODE)
    ).toBe(1);
  });
});

describe("buildDiscountTermStructure long-end TAMAR splice", () => {
  it("compounds annual effective forward rate with ACT/365 instead of monthly exponent", () => {
    const scenario = createGlobalFromRem(REM);
    const ts = buildDiscountTermStructure({
      catalog: SAMPLE_CATALOG,
      quotes: makeSampleQuotes(),
      rem: REM,
      scenario,
      valuationDateISO: VAL_DATE,
      overrideMode: "market_curve",
    });

    // 2029-12-21 is ~2 years beyond T30N7 (maxLecapDays ~344d).
    // With ACT/365, spotTeaPct must stay in realistic range (~15-60%), not >1000%.
    const longEnd = ts.getArsDiscountFactor(1095, "2029-12-21");
    expect(longEnd.discountFactor).toBeGreaterThan(0.2);
    expect(longEnd.discountFactor).toBeLessThan(0.8);
    expect(longEnd.spotTeaPct).toBeGreaterThan(10);
    expect(longEnd.spotTeaPct).toBeLessThan(65);
  });
});
