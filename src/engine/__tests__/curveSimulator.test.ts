import { describe, expect, it } from "vitest";
import type {
  BondType,
  BondValuation,
  CrossCurveAnalytics,
  CurveFitResult,
} from "@/types/turbonos";
import {
  buildFamilyCurveInsights,
  buildFamilyCurveRows,
  buildSimulatedCurveLine,
  getCurveFamilyMeta,
  isCurveFamilyKey,
  matchesCurveFamily,
  repriceBondAtNativeYield,
  simulateCurve,
} from "@/engine/curveSimulator";

const EMPTY_FIT: CurveFitResult = {
  points: [],
  predict: () => null,
  spreadBpsByTicker: {},
};

function makeAnalytics(
  overrides: Partial<CrossCurveAnalytics> = {}
): CrossCurveAnalytics {
  return {
    metricsByTicker: {},
    fixedTemCurve: EMPTY_FIT,
    fixedTeaCurve: EMPTY_FIT,
    cerRealCurve: EMPTY_FIT,
    sovereignArgCurve: EMPTY_FIT,
    sovereignNyCurve: EMPTY_FIT,
    boprealCurve: EMPTY_FIT,
    tamarCurve: EMPTY_FIT,
    dualCurve: EMPTY_FIT,
    dlCurve: EMPTY_FIT,
    lecapForwards: {
      orderedTickers: [],
      consecutiveForwardByTicker: {},
      matrix: {},
    },
    cerConsecutiveForwards: {},
    sovereignStats: {
      medianTirPct: null,
      medianDuration: null,
      medianParityPct: null,
      totalVolumeARS: 0,
      shortLegTirPct: null,
      longLegTirPct: null,
      medianLegislationSpreadBps: null,
    },
    headlinesByFamily: {
      SOBERANOS: "",
      BOPREAL: "",
      PROVINCIALES: "",
      CORPORATES: "",
      FIXED: "",
      TAMAR: "",
      DUAL: "",
      CER: "",
      DL: "",
    },
    ...overrides,
  };
}

function makeValuation(params: {
  ticker: string;
  quoteTicker?: string;
  type: BondType;
  law?: "NY" | "ARG";
  currency?: "ARS" | "USD";
  daysToMaturity: number;
  modifiedDuration?: number;
  price: number;
  impliedTEA?: number | null;
  impliedTEM?: number | null;
  realTIR?: number | null;
  usdOfficialTIR?: number | null;
  nominalFlows?: Array<{ days: number; amount: number }>;
}): BondValuation {
  const flows = params.nominalFlows ?? [
    {
      days: params.daysToMaturity,
      amount:
        params.price *
        Math.pow(
          1 + (params.impliedTEA ?? 10) / 100,
          params.daysToMaturity / 365
        ),
    },
  ];
  const displayCurrency = params.currency ?? "ARS";

  return {
    bond: {
      ticker: params.ticker,
      name: `Test ${params.ticker}`,
      type: params.type,
      currency: displayCurrency,
      law: params.law,
      maturityDate: "2028-01-01",
      priceUnit: 100,
      cashflows: [],
    },
    quoteTicker: params.quoteTicker ?? params.ticker,
    displayCurrency,
    settlementDate: "2026-12-21",
    source: "REM",
    effectiveDiscountRateTNA: 30,
    effectiveDiscountRateTEA: 34,
    marketPrice: params.price,
    marketPriceField: "mid",
    quote: null,
    presentValue: params.price * 1.02,
    diffARS: params.price * 0.02,
    upsidePct: 2,
    bidAskSpreadPct: 0.2,
    netEdgeARS: params.price * 0.01,
    longEdge: params.price * 0.01,
    longEdgePct: 1,
    shortEdge: null,
    shortEdgePct: null,
    isExecutableArbitrage: true,
    isExecutableShort: false,
    totalNominalFlow: flows.reduce((a, f) => a + f.amount, 0),
    daysToMaturity: params.daysToMaturity,
    impliedTEA: params.impliedTEA ?? null,
    impliedTeaAsk: params.impliedTEA ?? null,
    impliedTeaBid: params.impliedTEA ?? null,
    macaulayDuration: (params.modifiedDuration ?? params.daysToMaturity / 365) * 1.1,
    modifiedDuration: params.modifiedDuration ?? params.daysToMaturity / 365,
    convexity: 10,
    dv01: 0.1,
    impliedTEM: params.impliedTEM ?? null,
    impliedTNA: null,
    impliedTirSA: null,
    realTIR: params.realTIR ?? null,
    usdOfficialTIR: params.usdOfficialTIR ?? null,
    accruedInterest: 0,
    technicalValue: 100,
    cleanPrice: params.price,
    parityPct: 80,
    currentYieldPct: 5,
    couponsPerYear: 2,
    edgeBps: 50,
    edgePerDuration: 10,
    bidDepthMoney: null,
    askDepthMoney: null,
    tradedVolumeMoney: 1_000_000,
    projectedFlows: flows.map((f, idx) => ({
      date: `2027-0${(idx % 9) + 1}-01`,
      label: `Flujo ${idx + 1}`,
      daysFromSettlement: f.days,
      nominalPrincipal: f.amount,
      nominalCoupon: 0,
      nominalAmount: f.amount,
      projectionDetail: "",
      discountFactor: 1,
      presentValue: f.amount,
    })),
    relevantMonths: [],
  };
}

describe("curveSimulator", () => {
  it("matchesCurveFamily maps all 7 families including dual subtypes", () => {
    const types: Array<[BondType, string]> = [
      ["HARD_DOLLAR", "SOBERANOS"],
      ["BOPREAL", "BOPREAL"],
      ["FIXED", "FIXED"],
      ["CER", "CER"],
      ["TAMAR", "TAMAR"],
      ["DUAL_CER_TAMAR", "DUAL"],
      ["DUAL_TAMAR_DL", "DUAL"],
      ["DOLLAR_LINKED", "DL"],
    ];

    for (const [type, expected] of types) {
      expect(isCurveFamilyKey(expected)).toBe(true);
      const v = makeValuation({
        ticker: "T1",
        type,
        daysToMaturity: 180,
        price: 100,
        impliedTEA: 10,
      });
      expect(matchesCurveFamily(v, expected as Parameters<typeof matchesCurveFamily>[1])).toBe(true);
      expect(matchesCurveFamily(v, expected === "CER" ? "FIXED" : "CER")).toBe(false);
    }

    expect(isCurveFamilyKey("PROVINCIALES")).toBe(false);
    expect(isCurveFamilyKey("CORPORATES")).toBe(false);
  });

  it("returns ~0% price change when parallel shock is 0 bps across families", () => {
    const analytics = makeAnalytics();
    const hd = makeValuation({
      ticker: "GD30",
      type: "HARD_DOLLAR",
      law: "NY",
      currency: "USD",
      daysToMaturity: 1100,
      modifiedDuration: 2.3,
      price: 68,
      impliedTEA: 12.5,
    });
    const fixedTem = (Math.pow(1 + 0.35, 30 / 365) - 1) * 100;
    const fixed = makeValuation({
      ticker: "S31M7",
      type: "FIXED",
      daysToMaturity: 120,
      price: 105,
      impliedTEA: 35,
      impliedTEM: fixedTem,
    });
    const cer = makeValuation({
      ticker: "TZX27",
      type: "CER",
      daysToMaturity: 365,
      price: 120,
      impliedTEA: 36,
      realTIR: 9.5,
    });
    const dl = makeValuation({
      ticker: "TZV27",
      type: "DOLLAR_LINKED",
      daysToMaturity: 365,
      price: 1400,
      impliedTEA: 30,
      usdOfficialTIR: 6.0,
    });
    const tamar = makeValuation({
      ticker: "TTM27",
      type: "TAMAR",
      daysToMaturity: 365,
      price: 102,
      impliedTEA: 32,
    });

    const cases = [
      { v: hd, fam: "SOBERANOS" as const, metric: "tem" as const },
      { v: fixed, fam: "FIXED" as const, metric: "tem" as const },
      { v: fixed, fam: "FIXED" as const, metric: "tea" as const },
      { v: cer, fam: "CER" as const, metric: "tem" as const },
      { v: dl, fam: "DL" as const, metric: "tem" as const },
      { v: tamar, fam: "TAMAR" as const, metric: "tem" as const },
    ];

    for (const c of cases) {
      const rows = buildFamilyCurveRows([c.v], analytics, c.fam, c.metric);
      const sim = simulateCurve(rows, c.fam, "parallel", 0, c.metric);
      expect(sim.isActive).toBe(false);
      expect(sim.items[0].priceChangePct).toBeCloseTo(0, 4);
    }
  });

  it("prices lower yields higher, with longer duration gaining strictly more", () => {
    const analytics = makeAnalytics();
    const shortHd = makeValuation({
      ticker: "AL29",
      type: "HARD_DOLLAR",
      law: "ARG",
      currency: "USD",
      daysToMaturity: 730,
      modifiedDuration: 1.6,
      price: 70,
      impliedTEA: 13,
    });
    const longHd = makeValuation({
      ticker: "AL35",
      type: "HARD_DOLLAR",
      law: "ARG",
      currency: "USD",
      daysToMaturity: 2920,
      modifiedDuration: 5.5,
      price: 62,
      impliedTEA: 13,
    });

    const rows = buildFamilyCurveRows([shortHd, longHd], analytics, "SOBERANOS");
    const drop = simulateCurve(rows, "SOBERANOS", "parallel", -200);
    expect(drop.isActive).toBe(true);
    const shortGain = drop.items.find((i) => i.row.ticker === "AL29")!.priceChangePct!;
    const longGain = drop.items.find((i) => i.row.ticker === "AL35")!.priceChangePct!;
    expect(shortGain).toBeGreaterThan(0);
    expect(longGain).toBeGreaterThan(shortGain);
    expect(drop.bestWinner?.row.ticker).toBe("AL35");

    const hike = simulateCurve(rows, "SOBERANOS", "parallel", 200);
    expect(hike.items[0].priceChangePct!).toBeLessThan(0);
    expect(hike.items[1].priceChangePct!).toBeLessThan(hike.items[0].priceChangePct!);
  });

  it("supports FIXED TEM and TEA repricing cleanly", () => {
    const analytics = makeAnalytics();
    const baseTea = 40;
    const baseTem = (Math.pow(1 + baseTea / 100, 30 / 365) - 1) * 100;
    const lecap = makeValuation({
      ticker: "S31M7",
      type: "FIXED",
      daysToMaturity: 365,
      price: 100,
      impliedTEA: baseTea,
      impliedTEM: baseTem,
    });

    const rowsTem = buildFamilyCurveRows([lecap], analytics, "FIXED", "tem");
    const simTem = simulateCurve(rowsTem, "FIXED", "parallel", -50, "tem"); // -0.5 pp TEM
    expect(simTem.items[0].priceChangePct!).toBeGreaterThan(5);

    const rowsTea = buildFamilyCurveRows([lecap], analytics, "FIXED", "tea");
    const simTea = simulateCurve(rowsTea, "FIXED", "parallel", -500, "tea");
    expect(simTea.items[0].priceChangePct!).toBeGreaterThan(3);
  });

  it("applies exact Fisher scaling for CER and DL rate shocks", () => {
    // 1-year bullet: dropping realTIR by 200 bps scales price by (1 + real0) / (1 + real1)
    const cer = makeValuation({
      ticker: "TZX27",
      type: "CER",
      daysToMaturity: 365,
      price: 100,
      impliedTEA: 35,
      realTIR: 10,
    });
    const newCerPx = repriceBondAtNativeYield(cer, "CER", 8);
    expect(newCerPx).not.toBeNull();
    expect(newCerPx!).toBeCloseTo(100 * (1.1 / 1.08), 4);

    // DL 1-year bullet: dropping usdOfficialTIR from 6% to 4%
    const dl = makeValuation({
      ticker: "TZV27",
      type: "DOLLAR_LINKED",
      daysToMaturity: 365,
      price: 1500,
      impliedTEA: 30,
      usdOfficialTIR: 6,
    });
    const newDlPx = repriceBondAtNativeYield(dl, "DL", 4);
    expect(newDlPx).not.toBeNull();
    expect(newDlPx!).toBeCloseTo(1500 * (1.06 / 1.04), 4);
  });

  it("handles target yield mode and simulated curve lines", () => {
    const analytics = makeAnalytics();
    const b1 = makeValuation({
      ticker: "GD29",
      type: "HARD_DOLLAR",
      law: "NY",
      currency: "USD",
      daysToMaturity: 730,
      modifiedDuration: 1.5,
      price: 75,
      impliedTEA: 11,
    });
    const b2 = makeValuation({
      ticker: "GD35",
      type: "HARD_DOLLAR",
      law: "NY",
      currency: "USD",
      daysToMaturity: 2920,
      modifiedDuration: 5.0,
      price: 60,
      impliedTEA: 13.5,
    });
    const rows = buildFamilyCurveRows([b1, b2], analytics, "SOBERANOS");
    const targetSim = simulateCurve(rows, "SOBERANOS", "target", 10);
    expect(targetSim.isActive).toBe(true);
    expect(targetSim.items.every((it) => it.simulatedYieldPct === 10)).toBe(true);
    expect(targetSim.bestWinner?.row.ticker).toBe("GD35");

    const flatLine = buildSimulatedCurveLine([], "target", 10, rows);
    expect(flatLine).toEqual([
      { x: 1.5, y: 10 },
      { x: 5, y: 10 },
    ]);

    const shifted = buildSimulatedCurveLine(
      [
        { x: 1.5, y: 11 },
        { x: 5, y: 13.5 },
      ],
      "parallel",
      -200
    );
    expect(shifted).toEqual([
      { x: 1.5, y: 9 },
      { x: 5, y: 11.5 },
    ]);
  });

  it("exposes MEP/CCL yield labels in getCurveFamilyMeta for USD curves only", () => {
    for (const family of ["SOBERANOS", "BOPREAL"] as const) {
      const base = getCurveFamilyMeta(family);
      expect(base.yieldLabel).toBe("TIR USD (TEA)");
      expect(base.yieldShortLabel).toBe("TIR USD");

      const mep = getCurveFamilyMeta(family, "tem", "mep");
      expect(mep.yieldLabel).toBe("TIR USD MEP (TEA)");
      expect(mep.yieldShortLabel).toBe("TIR MEP");

      const ccl = getCurveFamilyMeta(family, "tem", "ccl");
      expect(ccl.yieldLabel).toBe("TIR USD CCL (TEA)");
      expect(ccl.yieldShortLabel).toBe("TIR CCL");
    }

    const fixedTem = getCurveFamilyMeta("FIXED", "tem");
    expect(getCurveFamilyMeta("FIXED", "tem", "mep")).toEqual(fixedTem);
    expect(getCurveFamilyMeta("FIXED", "tem", "ccl")).toEqual(fixedTem);
  });

  it("mentions TIR MEP / TIR CCL in BOPREAL curve insights", () => {
    const analytics = makeAnalytics();
    const bop = makeValuation({
      ticker: "BPOA7",
      quoteTicker: "BPA7D",
      type: "BOPREAL",
      law: "ARG",
      currency: "USD",
      daysToMaturity: 500,
      modifiedDuration: 1.2,
      price: 98,
      impliedTEA: 8.5,
    });
    const rows = buildFamilyCurveRows([bop], analytics, "BOPREAL");

    const mepInsights = buildFamilyCurveInsights("BOPREAL", rows, analytics, "tem", "mep");
    expect(mepInsights.some((it) => it.title.includes("TIR MEP"))).toBe(true);

    const cclInsights = buildFamilyCurveInsights("BOPREAL", rows, analytics, "tem", "ccl");
    expect(cclInsights.some((it) => it.title.includes("TIR CCL"))).toBe(true);
  });

  it("keeps canonical ticker separate from quoteTicker when switching MEP vs CCL", () => {
    const analytics = makeAnalytics();
    const al30Mep = makeValuation({
      ticker: "AL30",
      quoteTicker: "AL30D",
      type: "HARD_DOLLAR",
      law: "ARG",
      currency: "USD",
      daysToMaturity: 1200,
      modifiedDuration: 2.2,
      price: 65,
      impliedTEA: 12.1,
    });
    const al30Ccl = makeValuation({
      ticker: "AL30",
      quoteTicker: "AL30C",
      type: "HARD_DOLLAR",
      law: "ARG",
      currency: "USD",
      daysToMaturity: 1200,
      modifiedDuration: 2.2,
      price: 63,
      impliedTEA: 13.4,
    });

    const rowsMep = buildFamilyCurveRows([al30Mep], analytics, "SOBERANOS");
    expect(rowsMep[0].ticker).toBe("AL30");
    expect(rowsMep[0].quoteTicker).toBe("AL30D");

    const rowsCcl = buildFamilyCurveRows([al30Ccl], analytics, "SOBERANOS");
    expect(rowsCcl[0].ticker).toBe("AL30");
    expect(rowsCcl[0].quoteTicker).toBe("AL30C");
  });
});
