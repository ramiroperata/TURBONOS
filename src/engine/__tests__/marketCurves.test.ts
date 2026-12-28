import { describe, expect, it } from "vitest";
import { buildFuturesCurve } from "@/engine/futures/curve";
import remDefaultsJson from "@/data/rem_defaults.json";
import rofexDefaultsJson from "@/data/rofex_defaults.json";
import {
  buildDiscountTermStructure,
  deriveMarketImpliedMacroCurves,
} from "@/engine/curveEngine";
import {
  countGlobalDifferences,
  createGlobalFromRem,
  diffCalendarDays,
  diffDays30_360,
  getSettlementDateTPlus1,
} from "@/engine/dcfEngine";
import { adjustFollowingBusinessDay } from "@/lib/calendarAR";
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
const FUTURES = buildFuturesCurve({
  futures: rofexDefaultsJson.futures as RofexFutureQuote[],
  spot: rofexDefaultsJson.spotA3500.value,
  priceDateISO: rofexDefaultsJson.spotA3500.date,
});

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
      futures: FUTURES,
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
      futures: FUTURES,
      valuationDateISO: VAL_DATE,
      priceMode: "mid",
      devalSource: "dl",
    });
    const rofexRes = deriveMarketImpliedMacroCurves({
      catalog: SAMPLE_CATALOG,
      quotes: makeSampleQuotes(),
      rem: REM,
      futures: FUTURES,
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
      futures: null,
      valuationDateISO: VAL_DATE,
    });

    expect(res.meta.hasLiveMarketData).toBe(false);
    expect(res.meta.inflationSourceUsed).toBe("rem");
    expect(res.meta.tamarSourceUsed).toBe("rem");
    expect(res.meta.devalSourceUsed).toBe("rem");
    expect(res.monthly).toEqual(REM.monthly);
    expect(res.longTerm).toEqual(REM.longTerm);
  });

  it("keeps implied inflation and deval continuous across the August LECAP-TAMAR splice", () => {
    const settle = getSettlementDateTPlus1(VAL_DATE);
    const cerRatio = REM.cerCurrent / 400;
    const fx = REM.fxA3500Current;

    const catalog: BondCatalogItem[] = [
      // Solo LECAP/BONCAP cero cupón hasta fin de agosto 2027 (~253d)
      {
        ticker: "S29E7",
        name: "LECAP Ene 27",
        type: "FIXED",
        currency: "ARS",
        maturityDate: "2027-01-29",
        priceUnit: 100,
        cashflows: [{ date: "2027-01-29", amount: 112 }],
      },
      {
        ticker: "T31Y7",
        name: "BONCAP May 27",
        type: "FIXED",
        currency: "ARS",
        maturityDate: "2027-05-31",
        priceUnit: 100,
        cashflows: [{ date: "2027-05-31", amount: 140 }],
      },
      {
        ticker: "S31G7",
        name: "LECAP Ago 27",
        type: "FIXED",
        currency: "ARS",
        maturityDate: "2027-08-31",
        priceUnit: 100,
        cashflows: [{ date: "2027-08-31", amount: 150 }],
      },
      // CER extendiéndose más allá de agosto 2027 (~8% real)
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
      {
        ticker: "TZX28",
        name: "BONCER Jun 28",
        type: "CER",
        currency: "ARS",
        maturityDate: "2028-06-30",
        priceUnit: 100,
        cerBase: 400,
        cerLagBusinessDays: 10,
        cashflows: [{ date: "2028-06-30", realAmount: 100 }],
      },
      // DL extendiéndose más allá de agosto 2027 (~8% USD)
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
      {
        ticker: "D30J8",
        name: "LELINK Jun 28",
        type: "DOLLAR_LINKED",
        currency: "USD_LINKED_ARS",
        maturityDate: "2028-06-30",
        priceUnit: 100,
        cashflows: [{ date: "2028-06-30", usdAmount: 100 }],
      },
      // TAMAR cayendo hacia ~18% TNA en el tramo largo (muy por debajo de LECAP 30% TEA)
      {
        ticker: "TMF27",
        name: "TAMAR Feb 27",
        type: "TAMAR",
        currency: "ARS",
        issueDate: "2026-08-26",
        maturityDate: "2027-02-26",
        tamarLagBusinessDays: 10,
        spreadTNA: 0.01,
        historicalTamarAvgTNA: 25.8,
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
        spreadTNA: 0.01,
        historicalTamarAvgTNA: 25.8,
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
        spreadTNA: 0.01,
        historicalTamarAvgTNA: 25.8,
        historicalTamarObsDays: 70,
        priceUnit: 100,
        cashflows: [{ date: "2028-02-25", isVariableCoupon: true }],
      },
    ];

    const quoteAtTea = (ticker: string, amt: number, matDate: string, teaPct: number): MarketQuote => {
      const days = diffCalendarDays(settle, adjustFollowingBusinessDay(matDate));
      const px = amt / Math.pow(1 + teaPct / 100, days / 365);
      return { ticker, bid: px, ask: px, last: px, mid: px, volume: 1_000_000 };
    };

    const tamarQuote = (bond: BondCatalogItem, avgFutureTnaPct: number, discountTeaPct = 30): MarketQuote => {
      const matPay = adjustFollowingBusinessDay(bond.maturityDate);
      const daysToMat = diffCalendarDays(settle, matPay);
      const days30_360 = diffDays30_360(bond.issueDate!, bond.maturityDate);
      const totalAnnualPct = avgFutureTnaPct + (bond.spreadTNA ?? 0) * 100;
      const k = 365 / 32;
      const tem = Math.pow(1 + totalAnnualPct / 100 / k, k / 12) - 1;
      const finalAmt = 100 * Math.pow(1 + tem, days30_360 / 30);
      const px = finalAmt / Math.pow(1 + discountTeaPct / 100, daysToMat / 365);
      return { ticker: bond.ticker, bid: px, ask: px, last: px, mid: px, volume: 1_000_000 };
    };

    const quotes: Record<string, MarketQuote> = {
      // LECAP/BONCAP plana al 30% TEA hasta Ago 27
      S29E7: quoteAtTea("S29E7", 112, "2027-01-29", 30),
      T31Y7: quoteAtTea("T31Y7", 140, "2027-05-31", 30),
      S31G7: quoteAtTea("S31G7", 150, "2027-08-31", 30),
      // CER ~8% real
      TZXM7: quoteAtTea("TZXM7", 100 * cerRatio, "2027-03-31", 8),
      TZX27: quoteAtTea("TZX27", 100 * cerRatio, "2027-06-30", 8),
      TZXM8: quoteAtTea("TZXM8", 100 * cerRatio, "2028-03-31", 8),
      TZX28: quoteAtTea("TZX28", 100 * cerRatio, "2028-06-30", 8),
      // DL ~8% USD
      D31M7: quoteAtTea("D31M7", 100 * fx, "2027-03-31", 8),
      D30S7: quoteAtTea("D30S7", 100 * fx, "2027-09-30", 8),
      D30J8: quoteAtTea("D30J8", 100 * fx, "2028-06-30", 8),
      // TAMAR cayendo de ~24% a ~18% TNA
      TMF27: tamarQuote(catalog[10], 24.5, 30),
      TML27: tamarQuote(catalog[11], 21.5, 30),
      TMF28: tamarQuote(catalog[12], 18.0, 30),
    };

    const res = deriveMarketImpliedMacroCurves({
      catalog,
      quotes,
      rem: REM,
      valuationDateISO: VAL_DATE,
      priceMode: "mid",
      devalSource: "dl",
    });

    expect(res.meta.inflationSourceUsed).toBe("cer_vs_fixed");
    expect(res.meta.tamarSourceUsed).toBe("tamar_bonds");
    expect(res.meta.devalSourceUsed).toBe("dl");

    const aug = res.monthly[8];
    const sep = res.monthly[9];
    const jul = res.monthly[7];
    expect(aug.month).toBe("2027-08");
    expect(sep.month).toBe("2027-09");

    // Sin escalón abrupto al cruzar el último vencimiento de LECAP/BONCAP
    expect(Math.abs(aug.inflationMonthlyPct - sep.inflationMonthlyPct)).toBeLessThan(0.6);
    expect(Math.abs(jul.inflationMonthlyPct - aug.inflationMonthlyPct)).toBeLessThan(0.6);
    expect(Math.abs(aug.devalMonthlyPct - sep.devalMonthlyPct)).toBeLessThan(0.6);
    expect(res.longTerm.inflationMonthlyPct).toBeGreaterThan(0.5);
    expect(res.longTerm.devalMonthlyPct).toBeGreaterThan(0);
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
