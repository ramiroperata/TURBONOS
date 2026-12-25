import { describe, expect, it } from "vitest";
import catalogFile from "@/data/bonds_catalog.json";
import type { BondCatalogItem, BondValuation, MarketQuote } from "@/types/turbonos";
import {
  COST_PROFILES,
  isTreasuryLetter,
  matchCostProfile,
  oneWayCostBps,
  simulateBondSwitch,
} from "../executionEngine";
import { computeCanjeArbitrage } from "../marketSignalsEngine";
import { computeNetYield, rankByNetYield } from "../taxEngine";

const catalog = catalogFile.bonds as BondCatalogItem[];
const byTicker = (tk: string) => catalog.find((b) => b.ticker === tk)!;
const base = { shortBorrowTnaPct: 0, shortHorizonDays: 30 };

describe("perfiles de costo", () => {
  it("suma IVA sobre la comisión y baja derechos en letras", () => {
    const minorista = { ...COST_PROFILES.minorista, ...base };
    expect(oneWayCostBps(minorista)).toBeCloseTo(30 * 1.21 + 1, 6);
    const lecap = catalog.find((b) => b.subType === "LECAP")!;
    expect(isTreasuryLetter(lecap)).toBe(true);
    expect(oneWayCostBps(minorista, lecap)).toBeCloseTo(30 * 1.21 + 0.1, 6);
    expect(isTreasuryLetter(byTicker("AL30"))).toBe(false);
    // round-trip minorista dentro del 0,5%–1,2% de mercado
    expect((oneWayCostBps(minorista) * 2) / 100).toBeGreaterThan(0.5);
    expect((oneWayCostBps(minorista) * 2) / 100).toBeLessThan(1.2);
    expect(matchCostProfile(minorista)).toBe("minorista");
    expect(matchCostProfile({ brokerFeeBps: 7, bymaFeeBps: 1, ...base })).toBeNull();
    // compatibilidad: sin ivaOnBroker no se suma IVA
    expect(oneWayCostBps({ brokerFeeBps: 10, bymaFeeBps: 1, ...base })).toBe(11);
  });
});

describe("arbitraje de canje", () => {
  const q = (t: string, bid: number, ask: number, extra: Partial<MarketQuote> = {}): MarketQuote => ({
    ticker: t, bid, ask, last: (bid + ask) / 2, mid: (bid + ask) / 2, volume: 1000, ...extra,
  });
  it("reproduce el ejemplo AL30C 49,80 → AL30D 52,30 (+5,02% bruto)", () => {
    const res = computeCanjeArbitrage({
      quotes: { AL30C: q("AL30C", 49.7, 49.8), AL30D: q("AL30D", 52.3, 52.4) },
      catalog,
      costPerLegPct: 0,
    });
    expect(res.rows).toHaveLength(1);
    expect(res.bestCToD!.cToDNetPct).toBeCloseTo((52.3 / 49.8 - 1) * 100, 6);
    expect(res.bestCToD!.dToCNetPct).toBeLessThan(0);
    const net = computeCanjeArbitrage({
      quotes: { AL30C: q("AL30C", 49.7, 49.8), AL30D: q("AL30D", 52.3, 52.4) },
      catalog,
      costPerLegPct: 0.25,
      transferCostPct: 0.1,
    });
    expect(net.bestCToD!.cToDNetPct).toBeLessThan(res.bestCToD!.cToDNetPct);
  });
  it("ignora cotizaciones derivadas", () => {
    const res = computeCanjeArbitrage({
      quotes: { AL35C: q("AL35C", 60, 60.1, { isDerived: true }), AL35D: q("AL35D", 63, 63.1) },
      catalog,
      costPerLegPct: 0,
    });
    expect(res.rows).toHaveLength(0);
  });
});

describe("TIR neta de impuestos", () => {
  const ph = { kind: "PH" as const, bienesPersonalesPct: 0.75, gananciasPct: 35 };
  it("persona humana: títulos exentos, ON USD paga BP, caución paga ambos", () => {
    expect(computeNetYield(12, "titulo_publico", ph).netYieldPct).toBe(12);
    expect(computeNetYield(7, "on_usd", ph).netYieldPct).toBeCloseTo(6.25, 6);
    expect(computeNetYield(7, "on_ars", ph).netYieldPct).toBe(7);
    expect(computeNetYield(30, "caucion", ph).netYieldPct).toBeCloseTo(30 * 0.65 - 0.75, 6);
  });
  it("empresa: todo gravado en Ganancias", () => {
    const pj = { kind: "PJ" as const, bienesPersonalesPct: 0, gananciasPct: 35 };
    expect(computeNetYield(10, "titulo_publico", pj).netYieldPct).toBeCloseTo(6.5, 6);
  });
  it("el ranking puede invertirse por impuestos", () => {
    const rows = rankByNetYield(
      [
        { ticker: "ON", label: "ON", currency: "USD", category: "on_usd", grossYieldPct: 8 },
        { ticker: "BOP", label: "BOPREAL", currency: "USD", category: "titulo_publico", grossYieldPct: 7.8 },
      ],
      ph
    );
    expect(rows[0].ticker).toBe("BOP");
  });
});

describe("computeYieldAtPrice via simulateBondSwitch (CER MD inversion)", () => {
  it("uses Δy = -(ΔP/P)/MD without multiplying by (1 + realTIR)", () => {
    const makeCerVal = (ticker: string, bid: number, ask: number, mid: number, realTIR: number, md: number): BondValuation => ({
      bond: {
        ticker,
        name: ticker,
        type: "CER",
        currency: "ARS",
        maturityDate: "2030-06-30",
        priceUnit: 100,
        cashflows: [],
      },
      quoteTicker: ticker,
      displayCurrency: "ARS",
      settlementDate: "2026-12-21",
      source: "REM",
      effectiveDiscountRateTNA: 30,
      effectiveDiscountRateTEA: 35,
      marketPrice: mid,
      marketPriceField: "mid",
      quote: { ticker, bid, ask, last: mid, mid, volume: 1000 },
      presentValue: mid,
      diffARS: 0,
      upsidePct: 0,
      bidAskSpreadPct: ((ask - bid) / mid) * 100,
      netEdgeARS: 0,
      longEdge: 0,
      longEdgePct: 0,
      shortEdge: null,
      shortEdgePct: null,
      isExecutableArbitrage: false,
      isExecutableShort: false,
      totalNominalFlow: mid * 2,
      daysToMaturity: 1200,
      impliedTEA: 35,
      impliedTeaAsk: 35,
      impliedTeaBid: 35,
      macaulayDuration: md * (1 + realTIR / 100),
      modifiedDuration: md,
      convexity: 10,
      dv01: 0.04,
      impliedTEM: null,
      impliedTNA: null,
      impliedTirSA: null,
      realTIR,
      usdOfficialTIR: null,
      accruedInterest: 0,
      technicalValue: 100,
      cleanPrice: mid,
      parityPct: 100,
      currentYieldPct: 2,
    couponsPerYear: 2,
      edgeBps: 0,
      edgePerDuration: 0,
      bidDepthMoney: null,
      askDepthMoney: null,
      tradedVolumeMoney: 10_000_000,
      projectedFlows: [],
      relevantMonths: [],
    });

    // Sell at -2% below mid with MD=2 and realTIR=20%: Δy = -(-0.02 / 2) * 100 = +1.00 pp (NOT +1.20 pp)
    const sell = makeCerVal("CER1", 98, 100, 100, 20, 2);
    const buy = makeCerVal("CER2", 100, 102, 100, 20, 2);
    const res = simulateBondSwitch({
      sellVal: sell,
      buyVal: buy,
      nominalSellVN: 100_000,
      costs: { brokerFeeBps: 0, bymaFeeBps: 0, shortBorrowTnaPct: 0, shortHorizonDays: 30 },
      liveFx: { mep: 1500, ccl: 1550, canjePct: 3.3, brechaMepPct: 20, brechaCclPct: 24, mepPctChange: 0, cclPctChange: 0, sourceTicker: "AL30" },
      sizingMode: "cash_neutral",
    });
    expect(res).not.toBeNull();
    // Sell @98 (+1.0 pp -> 21%), Buy @102 (-1.0 pp -> 19%) => gross pickup = -200 bps (NOT -240 bps)
    expect(res!.yieldPickupGrossBps).toBeCloseTo(-200, 4);
  });
});
