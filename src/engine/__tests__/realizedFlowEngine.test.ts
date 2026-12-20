import { describe, expect, it } from "vitest";
import { computePortfolioLedgerAnalytics } from "@/engine/portfolioEngine";
import { resolveRealizedCashflow } from "@/engine/realizedFlowEngine";
import { diffDays30_360, tamarTnaToOfficialTem } from "@/engine/dcfEngine";
import { adjustFollowingBusinessDay, subArgBusinessDays } from "@/lib/calendarAR";
import type { BondCatalogItem, BondValuation, LiveFxSnapshot } from "@/types/turbonos";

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

const CER_BOND: BondCatalogItem = {
  ticker: "TX28",
  name: "BONCER 2.25% 09/11/2028",
  type: "CER",
  currency: "ARS",
  maturityDate: "2028-11-09",
  cerBase: 22.5439,
  cerLagBusinessDays: 10,
  priceUnit: 100,
  cashflows: [
    { date: "2027-05-10", realInterest: 0.45, realAmortization: 10, realAmount: 10.45 },
    { date: "2027-11-09", realInterest: 0.3375, realAmortization: 10, realAmount: 10.3375 },
    { date: "2028-05-09", realInterest: 0.225, realAmortization: 10, realAmount: 10.225 },
    { date: "2028-11-09", realInterest: 0.1125, realAmortization: 10, realAmount: 10.1125 },
  ],
};

const cerFix = (d: string) => subArgBusinessDays(adjustFollowingBusinessDay(d), 10);

describe("resolveRealizedCashflow", () => {
  it("liquida CER con el índice publicado en la fecha de fijación (lag 10 hábiles)", () => {
    const fix = cerFix("2027-05-10");
    const res = resolveRealizedCashflow(CER_BOND, CER_BOND.cashflows[0], {
      cerByDate: { [fix]: 901.75 },
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const ratio = 901.75 / 22.5439;
    expect(res.flow.currency).toBe("ARS");
    expect(res.flow.amortPer100).toBeCloseTo(10 * ratio, 6);
    expect(res.flow.couponPer100).toBeCloseTo(0.45 * ratio, 6);
  });

  it("no inventa montos si falta el CER publicado", () => {
    const res = resolveRealizedCashflow(CER_BOND, CER_BOND.cashflows[0], { cerByDate: {} });
    expect(res.ok).toBe(false);
  });

  it("liquida Dólar Linked con el A3500 hábil previo a la fijación", () => {
    const dl: BondCatalogItem = {
      ticker: "D15E7",
      name: "LELINK",
      type: "DOLLAR_LINKED",
      currency: "USD_LINKED_ARS",
      maturityDate: "2027-01-15",
      priceUnit: 100,
      cashflows: [{ date: "2027-01-15", usdAmount: 100 }],
    };
    const fix = subArgBusinessDays(adjustFollowingBusinessDay("2027-01-15"), 3);
    const res = resolveRealizedCashflow(dl, dl.cashflows[0], { fxA3500ByDate: { [fix]: 1650 } });
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.flow.totalPer100).toBeCloseTo(165_000, 4);
    // Dato demasiado viejo (> 5 días corridos) -> pendiente
    const stale = resolveRealizedCashflow(dl, dl.cashflows[0], {
      fxA3500ByDate: { "2026-12-20": 1600 },
    });
    expect(stale.ok).toBe(false);
  });

  it("liquida TAMAR con el promedio histórico del catálogo + serie BCRA observada", () => {
    const bond: BondCatalogItem = {
      ticker: "TMF27",
      name: "TAMAR",
      type: "TAMAR",
      currency: "ARS",
      issueDate: "2026-02-13",
      maturityDate: "2027-02-26",
      spreadTNA: 0.065,
      tamarLagBusinessDays: 10,
      historicalTamarAvgTNA: 30,
      historicalTamarObsDays: 200,
      historicalTamarAsOf: "2026-12-17",
      priceUnit: 100,
      cashflows: [{ date: "2027-02-26", amortization: 100, isVariableCoupon: true }],
    };
    const end = subArgBusinessDays(adjustFollowingBusinessDay("2027-02-26"), 10);
    const tamarHistory = [];
    for (let d = new Date("2026-12-01T12:00:00Z"); d.toISOString().slice(0, 10) <= end; d.setUTCDate(d.getUTCDate() + 1)) {
      const iso = d.toISOString().slice(0, 10);
      if (d.getUTCDay() !== 0 && d.getUTCDay() !== 6) tamarHistory.push({ date: iso, value: 20 });
    }
    const res = resolveRealizedCashflow(bond, bond.cashflows[0], { tamarHistory });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const newObs = tamarHistory.filter((p) => p.date > "2026-12-17" && p.date <= end).length;
    const avg = (30 * 200 + 20 * newObs) / (200 + newObs);
    const factor = Math.pow(1 + tamarTnaToOfficialTem(avg, 6.5), diffDays30_360("2026-02-13", "2027-02-26") / 30);
    expect(res.flow.totalPer100).toBeCloseTo(100 * factor, 6);
    expect(res.flow.amortPer100).toBe(100);

    // Serie que no llega al fin del período -> pendiente
    const short = resolveRealizedCashflow(bond, bond.cashflows[0], {
      tamarHistory: tamarHistory.filter((p) => p.date <= "2027-01-10"),
    });
    expect(short.ok).toBe(false);
  });
});

describe("Cartera con bonos indexados", () => {
  const val = {
    bond: CER_BOND,
    quoteTicker: "TX28",
    marketPrice: 3600,
    presentValue: 3600,
    modifiedDuration: 0.9,
    dv01: 0.3,
    impliedTEA: 8,
    realTIR: 8,
    projectedFlows: [],
  } as unknown as BondValuation;

  const trades = [
    { id: "b1", date: "2027-03-01", side: "BUY" as const, ticker: "TX28", species: "ars" as const, nominalVN: 100_000, pricePer100: 4000, feePct: 0, fxMepAtTrade: 1600 },
  ];

  it("cobra cupón y amortización CER y baja el costo por la fracción amortizada del residual (10/40)", () => {
    const fix = cerFix("2027-05-10");
    const ledger = computePortfolioLedgerAnalytics({
      trades,
      legacyPositions: [],
      valuations: [val],
      quotes: { TX28: { ticker: "TX28", bid: 3600, ask: 3600, last: 3600, mid: 3600 } },
      liveFx: FX,
      valuationDateISO: "2027-06-01",
      indexHistory: { cerByDate: { [fix]: 900 } },
    });
    const ratio = 900 / 22.5439;
    const scale = 100_000 / 100;
    expect(ledger.pendingIndexCashflows).toHaveLength(0);
    expect(ledger.collectedCouponsArs).toBeCloseTo(0.45 * ratio * scale, 2);
    expect(ledger.collectedAmortArs).toBeCloseTo(10 * ratio * scale, 2);
    // Costo 4.000.000; amortiza 10 de 40 residuales -> 25% del costo
    expect(ledger.openCostArs).toBeCloseTo(3_000_000, 2);
    expect(ledger.realizedPnlArs).toBeCloseTo(10 * ratio * scale - 1_000_000, 2);
    expect(ledger.totalPnlArs).toBeCloseTo(
      ledger.unrealizedPnlArs + ledger.realizedPnlArs + ledger.collectedCouponsArs,
      6
    );
  });

  it("deja el pago como pendiente (sin tocar costo ni P&L) si falta el CER", () => {
    const ledger = computePortfolioLedgerAnalytics({
      trades,
      legacyPositions: [],
      valuations: [val],
      quotes: { TX28: { ticker: "TX28", bid: 3600, ask: 3600, last: 3600, mid: 3600 } },
      liveFx: FX,
      valuationDateISO: "2027-06-01",
      indexHistory: {},
    });
    expect(ledger.collectedCashflows).toHaveLength(0);
    expect(ledger.pendingIndexCashflows).toHaveLength(1);
    expect(ledger.pendingIndexCashflows[0]).toMatchObject({ ticker: "TX28", date: "2027-05-10" });
    expect(ledger.openCostArs).toBeCloseTo(4_000_000, 2);
    expect(ledger.realizedPnlArs).toBe(0);
  });

  it("cierra el lote al vencimiento total (LECAP) sin duplicar capital en la valuación", () => {
    const lecap = {
      bond: {
        ticker: "S15E7",
        name: "LECAP",
        type: "FIXED",
        currency: "ARS",
        maturityDate: "2027-01-15",
        priceUnit: 100,
        cashflows: [{ date: "2027-01-15", amortization: 110, amount: 110 }],
      },
      quoteTicker: "S15E7",
      marketPrice: 110,
      presentValue: 0,
      modifiedDuration: 0,
      dv01: 0,
      impliedTEA: null,
      projectedFlows: [],
    } as unknown as BondValuation;
    const ledger = computePortfolioLedgerAnalytics({
      trades: [
        { id: "l1", date: "2026-12-01", side: "BUY", ticker: "S15E7", species: "ars", nominalVN: 1_000_000, pricePer100: 100, feePct: 0, fxMepAtTrade: 1500 },
      ],
      legacyPositions: [],
      valuations: [lecap],
      // Cotización vieja que sigue apareciendo en el feed
      quotes: { S15E7: { ticker: "S15E7", bid: 110, ask: 110, last: 110, mid: 110 } },
      liveFx: FX,
      valuationDateISO: "2027-02-01",
    });
    expect(ledger.holdings).toHaveLength(0);
    expect(ledger.realizedPnlArs).toBeCloseTo(100_000, 2);
    expect(ledger.totalPnlArs).toBeCloseTo(100_000, 2);
  });
});
