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
    couponsPerYear: 2,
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
        futuresDate: "2026-12-18",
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

  it("computes post-shock USD MEP P&L properly in fx_jump_30 (0% for HD, -23.08% for pure ARS)", () => {
    const gd30 = makeVal({ ticker: "GD30", type: "HARD_DOLLAR", price: 70, md: 3.5, tea: 12 });
    const lecap = makeVal({ ticker: "S31M7", type: "FIXED", price: 100, md: 0.4, tea: 32 });

    const hdLedger = computePortfolioLedgerAnalytics({
      trades: [
        {
          id: "hd1",
          date: "2026-10-01",
          side: "BUY",
          ticker: "GD30",
          species: "mep",
          nominalVN: 10_000,
          pricePer100: 70,
          feePct: 0,
          fxMepAtTrade: 1500,
        },
      ],
      legacyPositions: [],
      valuations: [gd30],
      quotes: { GD30D: { ticker: "GD30D", bid: 70, ask: 70, last: 70, mid: 70 } },
      liveFx: FX,
      valuationDateISO: "2026-12-20",
    });
    const hdFx = computePortfolioRiskAnalysis({
      holdings: hdLedger.holdings,
      valuations: [gd30],
      liveFx: FX,
    }).stressScenarios.find((s) => s.id === "fx_jump_30")!;
    expect(hdFx.pnlPct).toBeCloseTo(30, 1);
    expect(hdFx.pnlUsd).toBeCloseTo(0, 1);

    const arsLedger = computePortfolioLedgerAnalytics({
      trades: [
        {
          id: "a1",
          date: "2026-10-01",
          side: "BUY",
          ticker: "S31M7",
          species: "ars",
          nominalVN: 1_500_000,
          pricePer100: 100,
          feePct: 0,
          fxMepAtTrade: 1500,
        },
      ],
      legacyPositions: [],
      valuations: [lecap],
      quotes: { S31M7: { ticker: "S31M7", bid: 100, ask: 100, last: 100, mid: 100 } },
      liveFx: FX,
      valuationDateISO: "2026-12-20",
    });
    const arsFx = computePortfolioRiskAnalysis({
      holdings: arsLedger.holdings,
      valuations: [lecap],
      liveFx: FX,
    }).stressScenarios.find((s) => s.id === "fx_jump_30")!;
    expect(arsFx.pnlArs).toBeCloseTo(0, 1);
    // $1,500,000 ARS = US$1,000 @1500 -> US$769.23 @1950 (-US$230.77)
    expect(arsFx.pnlUsd).toBeCloseTo(-1000 + 1000 / 1.3, 1);
  });

  it("handles HARD_DOLLAR held in ars species without shrinking DV01 1500x or polluting ARS TIR, and retains closed-lot coupons", () => {
    const gd30 = makeVal({
      ticker: "GD30",
      type: "HARD_DOLLAR",
      price: 70,
      md: 3,
      tea: 12,
      pastCouponDate: "2026-07-09",
    });
    const ledgerArs = computePortfolioLedgerAnalytics({
      trades: [
        {
          id: "t1",
          date: "2026-06-01",
          side: "BUY",
          ticker: "GD30",
          species: "ars",
          nominalVN: 10_000,
          pricePer100: 105_000,
          feePct: 0,
          fxMepAtTrade: 1500,
        },
      ],
      legacyPositions: [],
      valuations: [gd30],
      quotes: {}, // fuerza fallback a marketPrice USD * fxMep
      liveFx: FX,
      valuationDateISO: "2026-12-20",
    });
    expect(ledgerArs.holdings[0].marketValueArs).toBeCloseTo(10_500_000, 0);
    expect(ledgerArs.totalDv01Usd).toBeCloseTo((10_000 / 100) * gd30.dv01!, 4);
    expect(ledgerArs.weightedTirUsdPct).toBeCloseTo(12, 2);
    expect(ledgerArs.weightedTirArsPct).toBeNull();

    // Posición totalmente cerrada conserva cupones cobrados
    const closedLedger = computePortfolioLedgerAnalytics({
      trades: [
        {
          id: "c1",
          date: "2026-06-01",
          side: "BUY",
          ticker: "GD30",
          species: "mep",
          nominalVN: 10_000,
          pricePer100: 60,
          feePct: 0,
          fxMepAtTrade: 1500,
        },
        {
          id: "c2",
          date: "2026-09-01",
          side: "SELL",
          ticker: "GD30",
          species: "mep",
          nominalVN: 10_000,
          pricePer100: 65,
          feePct: 0,
          fxMepAtTrade: 1500,
        },
      ],
      legacyPositions: [],
      valuations: [gd30],
      quotes: { GD30D: { ticker: "GD30D", bid: 70, ask: 70, last: 70, mid: 70 } },
      liveFx: FX,
      valuationDateISO: "2026-12-20",
    });
    expect(closedLedger.holdings).toHaveLength(0);
    expect(closedLedger.collectedCouponsUsd).toBeCloseTo(200, 2);
    expect(closedLedger.realizedPnlUsd).toBeCloseTo(500, 2);
    expect(closedLedger.totalPnlUsd).toBeCloseTo(700, 2);
  });
  it("amortizations reduce lot cost (no phantom loss on sale) and past flows use FX near payment date", () => {
    const gd30 = makeVal({ ticker: "GD30", type: "HARD_DOLLAR", price: 52, md: 3, tea: 12 });
    gd30.bond.cashflows = [
      { date: "2026-07-09", usdInterest: 2, usdAmortization: 8, usdAmount: 10 },
      { date: "2030-07-09", usdInterest: 1, usdAmortization: 92, usdAmount: 93 },
    ] as typeof gd30.bond.cashflows;
    const ledger = computePortfolioLedgerAnalytics({
      trades: [
        { id: "a1", date: "2026-06-01", side: "BUY", ticker: "GD30", species: "mep", nominalVN: 10_000, pricePer100: 60, feePct: 0, fxMepAtTrade: 1200 },
        { id: "a2", date: "2026-09-01", side: "SELL", ticker: "GD30", species: "mep", nominalVN: 10_000, pricePer100: 52, feePct: 0, fxMepAtTrade: 1300 },
      ],
      legacyPositions: [],
      valuations: [gd30],
      quotes: { GD30D: { ticker: "GD30D", bid: 52, ask: 52, last: 52, mid: 52 } },
      liveFx: FX,
      valuationDateISO: "2026-12-20",
    });
    // Costo 6.000; amortiza 800 contra costo 480 (+320); venta 5.200 contra costo 5.520 (-320)
    expect(ledger.realizedPnlUsd).toBeCloseTo(0, 2);
    expect(ledger.collectedCouponsUsd).toBeCloseTo(200, 2);
    expect(ledger.collectedAmortUsd).toBeCloseTo(800, 2);
    expect(ledger.totalPnlUsd).toBeCloseTo(200, 2);
    // Pago del 9/7 convertido con el MEP de la operación más cercana (1.200), no el de hoy (1.500)
    expect(ledger.collectedCouponsArs).toBeCloseTo(200 * 1200, 0);
  });

  it("returns null USD stress and hedge values when live MEP is missing instead of falling back to 1500", () => {
    const lecap = makeVal({ ticker: "S31M7", type: "FIXED", price: 100, md: 0.4, tea: 32 });
    const noMep: LiveFxSnapshot = { ...FX, mep: null, ccl: null };
    const ledger = computePortfolioLedgerAnalytics({
      trades: [
        {
          id: "a1",
          date: "2026-10-01",
          side: "BUY",
          ticker: "S31M7",
          species: "ars",
          nominalVN: 1_500_000,
          pricePer100: 100,
          feePct: 0,
          fxMepAtTrade: 1500,
        },
      ],
      legacyPositions: [],
      valuations: [lecap],
      quotes: { S31M7: { ticker: "S31M7", bid: 100, ask: 100, last: 100, mid: 100 } },
      liveFx: noMep,
      valuationDateISO: "2026-12-20",
    });
    const risk = computePortfolioRiskAnalysis({
      holdings: ledger.holdings,
      valuations: [lecap],
      liveFx: noMep,
    });
    expect(risk.stressScenarios.every((s) => s.pnlUsd === null)).toBe(true);
    expect(risk.hedges.fxExposureUsd).toBeNull();
    expect(risk.hedges.arsExposureUsdEq).toBeNull();
    expect(risk.hedges.recommendedDlrContracts).toBeNull();
  });
});
