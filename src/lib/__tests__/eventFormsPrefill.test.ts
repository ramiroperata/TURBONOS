import { describe, expect, it } from "vitest";
import { prefillFromEvent } from "@/lib/portfolio/eventForms";
import type { EventEnvelope, InstrumentRef, PortfolioEvent } from "@/types/portfolioV2";
import type { BondCatalogItem } from "@/types/turbonos";

const BASE_ENV: EventEnvelope = {
  id: "ev-1",
  portfolioId: "pf-1",
  accountId: "acc-1",
  tradeDate: "2026-10-15",
  settlementDate: "2026-10-16",
  settlementTerm: "24H",
  settlementCurrency: "USD_MEP",
  fxRefs: { mep: 1200, ccl: 1250, a3500: null, source: "live", asOf: "2026-10-15" },
  fees: [],
  taxes: [],
  source: "manual",
  importBatchId: null,
  sourceRowHash: null,
  reversesEventId: null,
  userProvided: true,
  createdAt: "2026-10-15T15:00:00Z",
};

const BOND_REF: InstrumentRef = {
  instrumentId: "BONO:AL30",
  underlyingId: "BONO:AL30",
  assetKind: "bond",
  symbol: "AL30",
  species: "mep",
  quoteCurrency: "USD_MEP",
  paymentCurrency: "USD_EXT",
  economicExposure: "USD_HD",
  catalogSource: "bonds_catalog",
};

const STOCK_REF: InstrumentRef = {
  instrumentId: "EQ:GGAL",
  underlyingId: "EQ:GGAL",
  assetKind: "stock",
  symbol: "GGAL",
  species: null,
  quoteCurrency: "ARS",
  paymentCurrency: "ARS",
  economicExposure: "ARS_EQUITY",
  catalogSource: "equity_catalog",
};

const CEDEAR_REF: InstrumentRef = {
  instrumentId: "CEDEAR:AAPL",
  underlyingId: "CEDEAR:AAPL",
  assetKind: "cedear",
  symbol: "AAPL",
  species: null,
  quoteCurrency: "ARS",
  paymentCurrency: "ARS",
  economicExposure: "USD_EQUITY",
  catalogSource: "equity_catalog",
};

const CATALOG = new Map<string, BondCatalogItem>([["AL30", { ticker: "AL30" } as BondCatalogItem]]);

describe("prefillFromEvent", () => {
  it("prefills BUY/SELL for catalog bonds with feePct and FX refs", () => {
    const ev: PortfolioEvent = {
      ...BASE_ENV,
      type: "BUY",
      instrument: BOND_REF,
      quantity: 1000,
      unitPrice: 65,
      priceUnit: 100,
      grossAmount: 650,
      fees: [{ kind: "broker", amount: 3.25, currency: "USD_MEP" }],
    };
    expect(prefillFromEvent(ev, CATALOG)).toEqual({
      target: "trade",
      draft: {
        assetClass: "bond",
        side: "BUY",
        date: "2026-10-15",
        term: "24H",
        ticker: "AL30",
        species: "mep",
        symbol: "",
        currency: "USD",
        quantity: 1000,
        price: 65,
        feePct: 0.5,
        fxMep: 1200,
        fxCcl: 1250,
      },
    });
  });

  it("prefills non-bond BUY/SELL and DIVIDEND into TradeForm", () => {
    const sell: PortfolioEvent = {
      ...BASE_ENV,
      settlementCurrency: "ARS",
      settlementTerm: "CI",
      type: "SELL",
      instrument: STOCK_REF,
      quantity: 20,
      unitPrice: 5000,
      priceUnit: 1,
      grossAmount: 100000,
    };
    expect(prefillFromEvent(sell, CATALOG)).toMatchObject({
      target: "trade",
      draft: { assetClass: "stock", side: "SELL", symbol: "GGAL", currency: "ARS", quantity: 20, price: 5000 },
    });

    const div: PortfolioEvent = {
      ...BASE_ENV,
      settlementCurrency: "USD_MEP",
      type: "DIVIDEND",
      instrument: CEDEAR_REF,
      grossAmount: 42.5,
      sharesHeld: 10,
      exDate: "2026-10-10",
      paymentDate: "2026-10-15",
    };
    expect(prefillFromEvent(div, CATALOG)).toMatchObject({
      target: "trade",
      draft: { assetClass: "cedear", side: "INCOME", symbol: "AAPL", currency: "USD", amount: 42.5, fxMep: 1200 },
    });
  });

  it("prefills DEPOSIT, TAX, FX_CONVERSION, CAUCION_OPEN, TRANSFER_IN/OUT, SPLIT, and ADJUST", () => {
    const deposit: PortfolioEvent = { ...BASE_ENV, settlementCurrency: "ARS", type: "DEPOSIT", cashCurrency: "ARS", amount: 50000, note: "Sueldo" };
    expect(prefillFromEvent(deposit, CATALOG)).toMatchObject({
      target: "event",
      draft: { kind: "DEPOSIT", currency: "ARS", numbers: { amount: 50000 }, description: "Sueldo" },
    });

    const tax: PortfolioEvent = { ...BASE_ENV, settlementCurrency: "ARS", type: "TAX", amount: 1500, taxKind: "sellos", description: "Sellos boleto" };
    expect(prefillFromEvent(tax, CATALOG)).toMatchObject({
      target: "event",
      draft: { kind: "TAX", taxKind: "sellos", numbers: { amount: 1500 }, description: "Sellos boleto" },
    });

    const fx: PortfolioEvent = {
      ...BASE_ENV,
      type: "FX_CONVERSION",
      fromCurrency: "ARS",
      fromAmount: 120000,
      toCurrency: "USD_MEP",
      toAmount: 100,
      impliedRate: 1200,
    };
    expect(prefillFromEvent(fx, CATALOG)).toMatchObject({
      target: "event",
      draft: { kind: "FX_CONVERSION", currency: "ARS", toCurrency: "USD_MEP", numbers: { amount: 120000, toAmount: 100 } },
    });

    const caucion: PortfolioEvent = {
      ...BASE_ENV,
      settlementCurrency: "ARS",
      type: "CAUCION_OPEN",
      caucionId: "c1",
      principal: 100000,
      tnaPct: 35,
      termDays: 7,
      maturityDate: "2026-10-22",
      expectedGrossInterest: 671.23,
    };
    expect(prefillFromEvent(caucion, CATALOG)).toMatchObject({
      target: "event",
      draft: { kind: "CAUCION_OPEN", currency: "ARS", numbers: { amount: 100000, tnaPct: 35, termDays: 7 } },
    });

    const tIn: PortfolioEvent = {
      ...BASE_ENV,
      type: "TRANSFER_IN",
      instrument: BOND_REF,
      quantity: 500,
      carryCostArs: null,
      carryCostUsdMep: 300,
      carryCostNative: 300,
    };
    expect(prefillFromEvent(tIn, CATALOG)).toMatchObject({
      target: "event",
      draft: { kind: "TRANSFER_IN", newClass: "bond", ticker: "AL30", species: "mep", numbers: { quantity: 500, cost: 300 } },
    });

    const tOut: PortfolioEvent = { ...BASE_ENV, type: "TRANSFER_OUT", instrument: STOCK_REF, quantity: 10, counterpartyAccountId: "acc-2" };
    expect(prefillFromEvent(tOut, CATALOG)).toMatchObject({
      target: "event",
      draft: { kind: "TRANSFER_OUT", heldId: "EQ:GGAL", toAccountId: "acc-2", numbers: { quantity: 10 } },
    });

    const split: PortfolioEvent = { ...BASE_ENV, type: "SPLIT", instrument: CEDEAR_REF, factor: 0.25, effectiveDate: "2026-10-15" };
    expect(prefillFromEvent(split, CATALOG)).toMatchObject({
      target: "event",
      draft: { kind: "SPLIT", heldId: "CEDEAR:AAPL", numbers: { ratio: 4 } },
    });

    const adj: PortfolioEvent = {
      ...BASE_ENV,
      settlementCurrency: "ARS",
      type: "ADJUST",
      instrument: null,
      cashCurrency: "ARS",
      quantityDelta: null,
      amountDelta: -250,
      reason: "Redondeo broker",
    };
    expect(prefillFromEvent(adj, CATALOG)).toMatchObject({
      target: "event",
      draft: { kind: "ADJUST", isAdjustingCash: true, currency: "ARS", numbers: { delta: -250 }, description: "Redondeo broker" },
    });
  });

  it("returns null for snapshots, system flows, reversals, coupons, amortizations, caucion maturity, and covered snapshots", () => {
    const snap: PortfolioEvent = { ...BASE_ENV, settlementCurrency: "ARS", type: "DEPOSIT", cashCurrency: "ARS", amount: 100, snapshot: true };
    const sys: PortfolioEvent = { ...BASE_ENV, source: "system_flow", type: "COUPON", instrument: BOND_REF, grossAmount: 10, nominalHeld: 1000, recordDate: "2026-10-14", paymentDate: "2026-10-15" };
    const rev: PortfolioEvent = { ...BASE_ENV, reversesEventId: "ev-0", settlementCurrency: "ARS", type: "WITHDRAWAL", cashCurrency: "ARS", amount: 100 };
    const amort: PortfolioEvent = {
      ...BASE_ENV,
      type: "AMORTIZATION",
      instrument: BOND_REF,
      grossAmount: 100,
      nominalHeld: 1000,
      amortUnitsPer100: 10,
      residualBeforePer100: 100,
      recordDate: "2026-10-14",
      paymentDate: "2026-10-15",
    };
    const mat: PortfolioEvent = { ...BASE_ENV, settlementCurrency: "ARS", type: "CAUCION_MATURE", caucionId: "c1", principal: 1000, grossInterest: 10, realizedDate: "2026-10-15" };
    const covered: PortfolioEvent = {
      ...BASE_ENV,
      settlementCurrency: "ARS",
      type: "ADJUST",
      instrument: STOCK_REF,
      cashCurrency: null,
      quantityDelta: null,
      amountDelta: null,
      reason: "Cubierto",
      coveredSnapshot: { quantity: 10 },
    };
    const incomeAdj: PortfolioEvent = {
      ...BASE_ENV,
      settlementCurrency: "ARS",
      type: "ADJUST",
      instrument: null,
      cashCurrency: "ARS",
      quantityDelta: null,
      amountDelta: 50,
      reason: "Interés",
      income: { kind: "INTEREST", assetClass: "cash", symbol: "ARS" },
    };
    for (const ev of [snap, sys, rev, amort, mat, covered, incomeAdj]) {
      expect(prefillFromEvent(ev, CATALOG)).toBeNull();
    }
  });
});
