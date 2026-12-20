import { describe, expect, it } from "vitest";
import { computePortfolioLedgerAnalytics } from "@/engine/portfolioEngine";
import { computePortfolioRiskAnalysis } from "@/engine/portfolioRiskEngine";
import type { BondValuation, LiveFxSnapshot, PortfolioTrade } from "@/types/turbonos";

const FX: LiveFxSnapshot = {
  mep: 1500,
  ccl: 1550,
  canjePct: 3.33,
  brechaMepPct: 20,
  brechaCclPct: 24,
  mepPctChange: 0,
  cclPctChange: 0,
  sourceTicker: "AL30",
};

function makeVal(params: {
  ticker: string;
  type: "HARD_DOLLAR" | "FIXED" | "CER";
  price: number;
  md: number;
  tea: number;
  realTIR?: number;
  pastCouponDate?: string;
}): BondValuation {
  const isUsd = params.type === "HARD_DOLLAR";
  const cashflows = params.pastCouponDate
    ? [{ date: params.pastCouponDate, usdInterest: isUsd ? 2 : undefined, interest: !isUsd ? 2 : undefined, usdAmount: isUsd ? 2 : undefined, amount: !isUsd ? 2 : undefined }]
    : [];
  return {
    bond: {
      ticker: params.ticker,
      name: params.ticker,
      type: params.type,
      currency: isUsd ? "USD" : "ARS",
      law: isUsd ? "NY" : undefined,
      maturityDate: "2030-07-09",
      priceUnit: 100,
      cashflows,
    },
    quoteTicker: isUsd ? `${params.ticker}D` : params.ticker,
    displayCurrency: isUsd ? "USD" : "ARS",
    settlementDate: "2026-12-21",
    source: "REM",
    effectiveDiscountRateTNA: params.tea,
    effectiveDiscountRateTEA: params.tea,
    marketPrice: params.price,
    marketPriceField: "mid",
    quote: {
      ticker: isUsd ? `${params.ticker}D` : params.ticker,
      bid: params.price - 0.1,
      ask: params.price + 0.1,
      last: params.price,
      mid: params.price,
    },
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
    totalNominalFlow: params.price * 1.2,
    daysToMaturity: Math.round(params.md * 365),
    impliedTEA: params.tea,
    impliedTeaAsk: params.tea,
    impliedTeaBid: params.tea,
    macaulayDuration: params.md * 1.05,
    modifiedDuration: params.md,
    convexity: 10,
    dv01: (params.price * params.md) / 10_000,
    impliedTEM: params.type === "FIXED" ? 2.5 : null,
    impliedTNA: null,
    impliedTirSA: null,
    realTIR: params.realTIR ?? null,
    usdOfficialTIR: null,
    accruedInterest: 0,
    technicalValue: 100,
    cleanPrice: params.price,
    parityPct: 70,
    currentYieldPct: 5,
    edgeBps: 0,
    edgePerDuration: 0,
    bidDepthMoney: null,
    askDepthMoney: null,
    tradedVolumeMoney: 10_000_000,
    projectedFlows: [
      {
        date: "2029-07-09",
        label: "Bullet",
        daysFromSettlement: Math.round(params.md * 365),
        nominalPrincipal: params.price * Math.pow(1 + params.tea / 100, params.md),
        nominalCoupon: 0,
        nominalAmount: params.price * Math.pow(1 + params.tea / 100, params.md),
        projectionDetail: "",
        discountFactor: 1,
        presentValue: params.price,
      },
    ],
    relevantMonths: [],
  };
}

describe("portfolioLedgerAndRisk", () => {
  it("tracks historical FX cost basis, realized P&L on partial sell, and collected coupons", () => {
    const gd30 = makeVal({
      ticker: "GD30",
      type: "HARD_DOLLAR",
      price: 70,
      md: 2.5,
      tea: 12,
      pastCouponDate: "2026-07-09",
    });

    const trades: PortfolioTrade[] = [
      {
        id: "t1",
        date: "2026-06-01",
        side: "BUY",
        ticker: "GD30",
        species: "mep",
        nominalVN: 10_000,
        pricePer100: 60,
        feePct: 0,
        fxMepAtTrade: 1200,
      },
      {
        id: "t2",
        date: "2026-09-01",
        side: "SELL",
        ticker: "GD30",
        species: "mep",
        nominalVN: 4_000,
        pricePer100: 65,
        feePct: 0,
        fxMepAtTrade: 1400,
      },
    ];

    const ledger = computePortfolioLedgerAnalytics({
      trades,
      legacyPositions: [],
      valuations: [gd30],
      quotes: { GD30D: { ticker: "GD30D", bid: 70, ask: 70, last: 70, mid: 70 } },
      liveFx: FX,
      valuationDateISO: "2026-12-20",
    });

    // Open VN: 6,000 @ $60 cost ($3,600 USD), market value @ $70 ($4,200 USD) -> +$600 unrealized
    expect(ledger.holdings[0].position.nominalVN).toBe(6000);
    expect(ledger.unrealizedPnlUsd).toBeCloseTo(600, 1);
    // Realized: sold 4,000 @ $65 vs $60 cost -> +$200 USD
    expect(ledger.realizedPnlUsd).toBeCloseTo(200, 1);
    // Coupon collected on 2026-07-09 while holding 10,000 VN: 100 * 2 = $200 USD
    expect(ledger.collectedCouponsUsd).toBeCloseTo(200, 1);
    // Total USD P&L = 600 + 200 + 200 = +1,000 USD
    expect(ledger.totalPnlUsd).toBeCloseTo(1000, 1);
  });

  it("computes DV01 buckets, factor exposure, 5 stress scenarios, and DLR FX hedge", () => {
    const gd30 = makeVal({ ticker: "GD30", type: "HARD_DOLLAR", price: 70, md: 3.5, tea: 12 });
    const lecap = makeVal({ ticker: "S31M7", type: "FIXED", price: 110, md: 0.4, tea: 32 });

    const ledger = computePortfolioLedgerAnalytics({
      trades: [
        {
          id: "t1",
          date: "2026-10-01",
          side: "BUY",
          ticker: "GD30",
          species: "mep",
          nominalVN: 10_000,
          pricePer100: 70,
          feePct: 0,
          fxMepAtTrade: 1500,
        },
        {
          id: "t2",
          date: "2026-10-01",
          side: "BUY",
          ticker: "S31M7",
          species: "ars",
          nominalVN: 2_000_000,
          pricePer100: 110,
          feePct: 0,
          fxMepAtTrade: 1500,
        },
      ],
      legacyPositions: [],
      valuations: [gd30, lecap],
      quotes: {
        GD30D: { ticker: "GD30D", bid: 70, ask: 70, last: 70, mid: 70 },
        S31M7: { ticker: "S31M7", bid: 110, ask: 110, last: 110, mid: 110 },
      },
      liveFx: FX,
      valuationDateISO: "2026-12-20",
    });

    const risk = computePortfolioRiskAnalysis({
      holdings: ledger.holdings,
      valuations: [gd30, lecap],
      liveFx: FX,
      rofexData: {
        source: "test",
        updatedAt: "2026-12-20T00:00:00Z",
        spotA3500: { value: 1450, date: "2026-12-20" },
        futures: [
          { symbol: "DLR/ENE27", maturityDate: "2027-01-29", bid: 1500, ask: 1505, last: 1502, settlement: 1502 },
        ],
      },
    });

    expect(risk.dv01Buckets).toHaveLength(4);
    expect(risk.dv01Buckets.find((b) => b.bucket === "0-2")!.valueArs).toBeGreaterThan(0);
    expect(risk.dv01Buckets.find((b) => b.bucket === "2-5")!.valueArs).toBeGreaterThan(0);
    expect(risk.stressScenarios).toHaveLength(5);
    const embiPlus = risk.stressScenarios.find((s) => s.id === "embi_plus_300")!;
    const embiMinus = risk.stressScenarios.find((s) => s.id === "embi_minus_200")!;
    expect(embiPlus.pnlArs).toBeLessThan(0);
    expect(embiMinus.pnlArs).toBeGreaterThan(0);
    // ARS exposure = 2,200,000 ARS / (1505 * 1000) ≈ 1 contract
    expect(risk.hedges.recommendedDlrContracts).toBeGreaterThanOrEqual(1);
  });
});
