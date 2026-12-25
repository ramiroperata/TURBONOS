import { describe, expect, it } from "vitest";
import { computeImpliedDefaultAnalysis } from "@/engine/defaultProbabilityEngine";
import type { BondValuation, UstCurvePoint } from "@/types/turbonos";

const UST: UstCurvePoint[] = [
  { years: 0.5, label: "6M", yieldPct: 4.5 },
  { years: 1, label: "1Y", yieldPct: 4.4 },
  { years: 2, label: "2Y", yieldPct: 4.2 },
  { years: 5, label: "5Y", yieldPct: 4.1 },
  { years: 10, label: "10Y", yieldPct: 4.3 },
  { years: 30, label: "30Y", yieldPct: 4.6 },
];

function makeSov(params: {
  ticker: string;
  law: "NY" | "ARG";
  price: number;
  years: number;
  couponPct: number;
}): BondValuation {
  const flows = [];
  const n = Math.round(params.years * 2);
  for (let i = 1; i <= n; i++) {
    const isLast = i === n;
    const principal = isLast ? 100 : 0;
    const coupon = params.couponPct / 2;
    flows.push({
      date: `203${Math.min(9, i)}-07-09`,
      label: `F${i}`,
      daysFromSettlement: Math.round((i / 2) * 365),
      nominalPrincipal: principal,
      nominalCoupon: coupon,
      nominalAmount: principal + coupon,
      projectionDetail: "",
      discountFactor: 1,
      presentValue: 0,
    });
  }
  return {
    bond: {
      ticker: params.ticker,
      name: params.ticker,
      type: "HARD_DOLLAR",
      currency: "USD",
      law: params.law,
      maturityDate: "2035-07-09",
      priceUnit: 100,
      residualPct: 100,
      cashflows: [],
    },
    quoteTicker: params.ticker,
    displayCurrency: "USD",
    settlementDate: "2026-12-21",
    source: "REM",
    effectiveDiscountRateTNA: 10,
    effectiveDiscountRateTEA: 10,
    marketPrice: params.price,
    marketPriceField: "mid",
    quote: null,
    presentValue: params.price,
    diffARS: 0,
    upsidePct: 0,
    bidAskSpreadPct: 0.2,
    netEdgeARS: 0,
    longEdge: 0,
    longEdgePct: 0,
    shortEdge: null,
    shortEdgePct: null,
    isExecutableArbitrage: false,
    isExecutableShort: false,
    totalNominalFlow: 100 + params.couponPct * params.years,
    daysToMaturity: Math.round(params.years * 365),
    impliedTEA: 12,
    impliedTeaAsk: 12,
    impliedTeaBid: 12,
    macaulayDuration: params.years * 0.85,
    modifiedDuration: params.years * 0.8,
    convexity: 10,
    dv01: 0.05,
    impliedTEM: null,
    impliedTNA: null,
    impliedTirSA: null,
    realTIR: null,
    usdOfficialTIR: null,
    accruedInterest: 0,
    technicalValue: 100,
    cleanPrice: params.price,
    parityPct: params.price,
    currentYieldPct: params.couponPct,
    couponsPerYear: 2,
    edgeBps: 0,
    edgePerDuration: 0,
    bidDepthMoney: null,
    askDepthMoney: null,
    tradedVolumeMoney: 1_000_000,
    projectedFlows: flows,
    relevantMonths: [],
  };
}

describe("defaultProbabilityEngine", () => {
  it("computes higher hazard rate and cumulative PD for cheaper (wider) sovereign bonds", () => {
    const nyRich = makeSov({ ticker: "GD35", law: "NY", price: 72, years: 5, couponPct: 5 });
    const argCheap = makeSov({ ticker: "AL35", law: "ARG", price: 62, years: 5, couponPct: 5 });

    const res = computeImpliedDefaultAnalysis({
      valuations: [nyRich, argCheap],
      ustCurve: UST,
      recoveryPct: 35,
    });

    const rNy = res.rows.find((r) => r.ticker === "GD35")!;
    const rArg = res.rows.find((r) => r.ticker === "AL35")!;

    expect(rNy.annualHazardPct).toBeGreaterThan(0);
    expect(rArg.annualHazardPct).toBeGreaterThan(rNy.annualHazardPct);
    expect(rArg.pd5yPct).toBeGreaterThan(rNy.pd5yPct);
    expect(rNy.pd5yPct).toBeGreaterThan(rNy.pd3yPct);
    expect(rNy.pd3yPct).toBeGreaterThan(rNy.pd1yPct);
    expect(res.termStructure).toHaveLength(6);
    // At median NY hazard, GD35 implied recovery recovers ~35%
    expect(rNy.impliedRecoveryPct).toBeCloseTo(35, 0);
  });

  it("produces higher implied hazard rate when assumed recovery R is higher", () => {
    const bond = makeSov({ ticker: "GD35", law: "NY", price: 65, years: 5, couponPct: 4 });
    const lowR = computeImpliedDefaultAnalysis({
      valuations: [bond],
      ustCurve: UST,
      recoveryPct: 25,
    });
    const highR = computeImpliedDefaultAnalysis({
      valuations: [bond],
      ustCurve: UST,
      recoveryPct: 45,
    });
    expect(highR.rows[0].annualHazardPct).toBeGreaterThan(lowR.rows[0].annualHazardPct);
  });

  it("uses dynamic residual from projectedFlows over stale residualPct and excludes infeasible prices below recovery", () => {
    const amortized = makeSov({ ticker: "AL30", law: "ARG", price: 48, years: 3, couponPct: 1 });
    // Simular residual estático obsoleto (64) cuando el flujo futuro ya solo amortiza 56
    amortized.bond.residualPct = 64;
    const lastFlow = amortized.projectedFlows[amortized.projectedFlows.length - 1];
    lastFlow.nominalPrincipal = 56;
    lastFlow.nominalAmount = 56 + lastFlow.nominalCoupon;

    const res = computeImpliedDefaultAnalysis({
      valuations: [amortized],
      ustCurve: UST,
      recoveryPct: 35,
    });
    expect(res.rows).toHaveLength(1);
    expect(res.rows[0].residualPct).toBeCloseTo(56, 2);

    // Precio (40) por debajo del valor de recupero inmediato (100 * 0.60 = 60): infeasible -> null / excluido
    const infeasible = makeSov({ ticker: "GD35", law: "NY", price: 40, years: 5, couponPct: 5 });
    const infRes = computeImpliedDefaultAnalysis({
      valuations: [infeasible],
      ustCurve: UST,
      recoveryPct: 60,
    });
    expect(infRes.rows).toHaveLength(0);
    expect(infRes.summary.nyHazardPct).toBeNull();
  });
});
