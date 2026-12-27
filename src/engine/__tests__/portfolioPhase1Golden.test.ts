import { describe, expect, it } from "vitest";
import { buildBatchReversalEvents, buildReversalEvents, planAppendEvents, resolveSettlementDate } from "@/engine/portfolio/events";
import {
  computeDailyTwr,
  computeRealReturn,
  computeRiskAdjustedMetrics,
  decomposeReturnWithInteraction,
} from "@/engine/portfolio/twr";
import { buildUnifiedBook, evaluateUnifiedPortfolio } from "@/engine/portfolio/unifiedLedger";
import { computeXirr } from "@/engine/portfolio/xirr";
import {
  newUuidV7,
  type BuyEvent,
  type CashCurrency,
  type EventEnvelope,
  type FxSnapshotRef,
  type InstrumentRef,
  type PortfolioEvent,
  type SellEvent,
} from "@/types/portfolioV2";

const P_ID = "01940000-0000-7000-8000-000000000001";
const A_ID = "01940000-0000-7000-8000-000000000002";

const FX_1400_1470: FxSnapshotRef = {
  mep: 1400,
  ccl: 1470,
  a3500: 1200,
  source: "al30_close",
  asOf: "2026-06-01",
};

const FX_MISSING: FxSnapshotRef = {
  mep: null,
  ccl: null,
  a3500: null,
  source: "legacy_missing",
  asOf: "2026-06-01",
};

const AL30_ARS: InstrumentRef = {
  instrumentId: "BONO:AL30",
  underlyingId: "BONO:AL30",
  assetKind: "bond",
  symbol: "AL30",
  species: "ars",
  quoteCurrency: "ARS",
  paymentCurrency: "USD_MEP",
  economicExposure: "USD_HD",
  catalogSource: "bonds_catalog",
};

const AL30_CCL: InstrumentRef = {
  instrumentId: "BONO:AL30C",
  underlyingId: "BONO:AL30",
  assetKind: "bond",
  symbol: "AL30C",
  species: "ccl",
  quoteCurrency: "USD_CCL",
  paymentCurrency: "USD_CCL",
  economicExposure: "USD_HD",
  catalogSource: "bonds_catalog",
};

const GD30_MEP: InstrumentRef = {
  instrumentId: "BONO:GD30D",
  underlyingId: "BONO:GD30",
  assetKind: "bond",
  symbol: "GD30D",
  species: "mep",
  quoteCurrency: "USD_MEP",
  paymentCurrency: "USD_MEP",
  economicExposure: "USD_HD",
  catalogSource: "bonds_catalog",
};

const AAPL_CEDEAR: InstrumentRef = {
  instrumentId: "CEDEAR:AAPL",
  underlyingId: "CEDEAR:AAPL",
  assetKind: "cedear",
  symbol: "AAPL",
  species: "ars",
  quoteCurrency: "ARS",
  paymentCurrency: "USD_CCL",
  economicExposure: "USD_EQUITY",
  catalogSource: "equity_catalog",
};

const SIN_PRECIO: InstrumentRef = {
  instrumentId: "ON:ILIQ1",
  underlyingId: "ON:ILIQ1",
  assetKind: "on",
  symbol: "ILIQ1",
  species: "mep",
  quoteCurrency: "USD_MEP",
  paymentCurrency: "USD_MEP",
  economicExposure: "USD_HD",
  catalogSource: "corporate_catalog",
};

let seq = 1;
function env(
  tradeDate: string,
  settlementCurrency: CashCurrency,
  overrides: Partial<EventEnvelope> = {}
): EventEnvelope {
  const n = seq++;
  return {
    id: overrides.id ?? `01940000-0000-7000-8000-${String(n).padStart(12, "0")}`,
    portfolioId: P_ID,
    accountId: A_ID,
    tradeDate,
    settlementDate: overrides.settlementDate ?? tradeDate,
    settlementTerm: overrides.settlementTerm ?? "CI",
    settlementCurrency,
    fxRefs: overrides.fxRefs ?? FX_1400_1470,
    fees: overrides.fees ?? [],
    taxes: overrides.taxes ?? [],
    source: overrides.source ?? "manual",
    importBatchId: overrides.importBatchId ?? null,
    sourceRowHash: overrides.sourceRowHash ?? null,
    reversesEventId: overrides.reversesEventId ?? null,
    note: overrides.note,
    createdAt: overrides.createdAt ?? `${tradeDate}T15:00:${String(n % 60).padStart(2, "0")}.000Z`,
  };
}

describe("Suite golden de Cartera v2 (Fase 1, G-01 a G-18)", () => {
  it("genera UUID v7 válidos y ordenables en el tiempo", () => {
    const a = newUuidV7(new Date("2026-01-01T00:00:00.000Z"));
    const b = newUuidV7(new Date("2026-01-01T00:00:01.000Z"));
    const re = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
    expect(a).toMatch(re);
    expect(b).toMatch(re);
    expect(b.localeCompare(a)).toBeGreaterThan(0);
  });

  it("G-01: rotación activa 10x reinvirtiendo +2% neto cada ciclo", () => {
    const events: PortfolioEvent[] = [
      { ...env("2026-01-02", "ARS"), type: "DEPOSIT", cashCurrency: "ARS", amount: 1_000_000 },
    ];
    let capital = 1_000_000;
    const twrPoints = [{ date: "2026-01-02", nav: 1_000_000, externalFlow: 1_000_000 }];

    for (let i = 0; i < 10; i++) {
      const buyDay = `2026-01-${String(5 + i * 2).padStart(2, "0")}`;
      const sellDay = `2026-01-${String(6 + i * 2).padStart(2, "0")}`;
      const qty = capital;
      const buyPrice = 100;
      const sellPrice = 102;
      events.push({
        ...env(buyDay, "ARS"),
        type: "BUY",
        instrument: AL30_ARS,
        quantity: qty,
        unitPrice: buyPrice,
        priceUnit: 100,
        grossAmount: (qty / 100) * buyPrice,
      });
      capital = capital * 1.02;
      events.push({
        ...env(sellDay, "ARS"),
        type: "SELL",
        instrument: AL30_ARS,
        quantity: qty,
        unitPrice: sellPrice,
        priceUnit: 100,
        grossAmount: (qty / 100) * sellPrice,
      });
      twrPoints.push({ date: sellDay, nav: capital, externalFlow: 0 });
    }

    const book = buildUnifiedBook(events, "2026-01-31");
    const arsCash = book.cash.balances.find((b) => b.currency === "ARS")!;
    expect(Math.abs(arsCash.available - 1_218_994.42)).toBeLessThan(0.01);

    const twr = computeDailyTwr(twrPoints);
    expect(Math.abs(twr.cumulativeReturn! - (Math.pow(1.02, 10) - 1))).toBeLessThan(1e-4);
    expect(twr.annualizedReturn).toBeNull();

    const snap = evaluateUnifiedPortfolio(book, {
      asOfISO: "2026-01-31",
      reportCurrency: "ARS",
      pricesByInstrumentId: {},
      liveFx: { mep: 1400, ccl: 1470 },
    });
    expect(snap.nav).toBeCloseTo(1_218_994.42, 2);
    expect(snap.quality.reconciliationDiff).toBeLessThan(0.01);
  });

  it("G-02: aporte grande antes de caída (TWR +80% vs XIRR < 0%)", () => {
    const twr = computeDailyTwr([
      { date: "2025-01-01", nav: 100, externalFlow: 100 },
      { date: "2025-06-29", nav: 200, externalFlow: 0 },
      { date: "2025-06-30", nav: 1100, externalFlow: 900, timing: "SOD" },
      { date: "2026-01-01", nav: 990, externalFlow: 0 },
    ]);
    expect(Math.abs(twr.cumulativeReturn! - 0.8)).toBeLessThan(1e-4);

    const xirr = computeXirr([
      { date: "2025-01-01", amount: -100 },
      { date: "2025-06-30", amount: -900 },
      { date: "2026-01-01", amount: 990 },
    ]);
    expect(xirr.status).toBe("ok");
    expect(xirr.rate!).toBeLessThan(0);

    // Verificar f(r) = 0 exacto sobre ACT/365.
    const r = xirr.rate!;
    const npv =
      -100 +
      -900 / Math.pow(1 + r, 180 / 365) +
      990 / Math.pow(1 + r, 365 / 365);
    expect(Math.abs(npv)).toBeLessThan(1e-4);
  });

  it("G-03: compra y valuación en especie CCL con triple moneda", () => {
    const events: PortfolioEvent[] = [
      { ...env("2026-06-01", "ARS"), type: "DEPOSIT", cashCurrency: "ARS", amount: 8_820_000 },
      {
        ...env("2026-06-01", "USD_CCL"),
        type: "FX_CONVERSION",
        fromCurrency: "ARS",
        fromAmount: 8_820_000,
        toCurrency: "USD_CCL",
        toAmount: 6_000,
        impliedRate: 1470,
      },
      {
        ...env("2026-06-01", "USD_CCL", { fxRefs: FX_1400_1470 }),
        type: "BUY",
        instrument: AL30_CCL,
        quantity: 10_000,
        unitPrice: 60,
        priceUnit: 100,
        grossAmount: 6_000,
      },
    ];
    const book = buildUnifiedBook(events, "2026-06-01");
    const lot = book.lots[0];
    expect(lot.avgCostNative).toBeCloseTo(60, 4);
    expect(lot.openCostArs).toBeCloseTo(8_820_000, 2);
    expect(lot.openCostUsdMep).toBeCloseTo(6_300, 2);

    const prices = {
      "BONO:AL30C": {
        price: 60,
        priceUnit: 100 as const,
        currency: "USD_CCL" as const,
        marketStatus: "close" as const,
        priceDate: "2026-06-01",
        source: "data912",
      },
    };
    const snapArsFlat = evaluateUnifiedPortfolio(book, {
      asOfISO: "2026-06-01",
      reportCurrency: "ARS",
      pricesByInstrumentId: prices,
      liveFx: { mep: 1400, ccl: 1470 },
    });
    const snapMepFlat = evaluateUnifiedPortfolio(book, {
      asOfISO: "2026-06-01",
      reportCurrency: "MEP",
      pricesByInstrumentId: prices,
      liveFx: { mep: 1400, ccl: 1470 },
    });
    expect(Math.abs(snapArsFlat.positions[0].unrealizedPnl!)).toBeLessThan(0.01);
    expect(Math.abs(snapMepFlat.positions[0].unrealizedPnl!)).toBeLessThan(0.01);
    expect(snapArsFlat.quality.reconciliationDiff).toBeLessThan(0.01);

    // Baja CCL de 1.470 a 1.400 manteniendo AL30C = 60 y MEP = 1.400.
    const snapArsDrop = evaluateUnifiedPortfolio(book, {
      asOfISO: "2026-06-01",
      reportCurrency: "ARS",
      pricesByInstrumentId: prices,
      liveFx: { mep: 1400, ccl: 1400 },
    });
    const snapMepDrop = evaluateUnifiedPortfolio(book, {
      asOfISO: "2026-06-01",
      reportCurrency: "MEP",
      pricesByInstrumentId: prices,
      liveFx: { mep: 1400, ccl: 1400 },
    });
    expect(Math.abs(snapArsDrop.positions[0].unrealizedPnl! - -420_000)).toBeLessThan(0.01);
    expect(Math.abs(snapMepDrop.positions[0].unrealizedPnl! - -300)).toBeLessThan(0.01);
  });

  it("G-04: operación sin FX histórico mantiene costo USD en null (cero fallback 1500)", () => {
    const buyEv: BuyEvent = {
      ...env("2026-06-01", "ARS", { fxRefs: FX_MISSING }),
      type: "BUY",
      instrument: AL30_ARS,
      quantity: 100_000,
      unitPrice: 100,
      priceUnit: 100,
      grossAmount: 100_000,
    };
    const book = buildUnifiedBook([buyEv], "2026-06-01");
    expect(book.lots[0].openCostArs).toBeCloseTo(100_000, 2);
    expect(book.lots[0].openCostUsdMep).toBeNull();
    expect(book.lots[0].openCostUsdCcl).toBeNull();
    expect(book.missingFxEventIds).toContain(buyEv.id);

    const snapMep = evaluateUnifiedPortfolio(book, {
      asOfISO: "2026-06-01",
      reportCurrency: "MEP",
      pricesByInstrumentId: {
        "BONO:AL30": {
          price: 100,
          currency: "ARS",
          marketStatus: "close",
          priceDate: "2026-06-01",
          source: "data912",
        },
      },
      liveFx: { mep: 1400, ccl: 1470 },
    });
    expect(snapMep.positions[0].costBasis).toBeNull();
    expect(snapMep.positions[0].unrealizedPnl).toBeNull();
    expect(snapMep.quality.missingFxEventIds).toContain(buyEv.id);
  });

  it("G-05: bono sin precio con DCF distinto no altera el NAV", () => {
    const events: PortfolioEvent[] = [
      { ...env("2026-06-01", "USD_MEP"), type: "DEPOSIT", cashCurrency: "USD_MEP", amount: 10_000 },
      {
        ...env("2026-06-01", "USD_MEP"),
        type: "BUY",
        instrument: SIN_PRECIO,
        quantity: 10_000,
        unitPrice: 80,
        priceUnit: 100,
        grossAmount: 8_000,
      },
    ];
    const book = buildUnifiedBook(events, "2026-06-02");
    const snap80 = evaluateUnifiedPortfolio(book, {
      asOfISO: "2026-06-02",
      reportCurrency: "MEP",
      pricesByInstrumentId: {
        "ON:ILIQ1": {
          price: null,
          marketStatus: "missing",
          priceDate: null,
          source: "none",
          theoreticalPrice: 80,
          theoreticalSource: "dcf",
        },
      },
      liveFx: { mep: 1400, ccl: 1470 },
    });
    const snap120 = evaluateUnifiedPortfolio(book, {
      asOfISO: "2026-06-02",
      reportCurrency: "MEP",
      pricesByInstrumentId: {
        "ON:ILIQ1": {
          price: null,
          marketStatus: "missing",
          priceDate: null,
          source: "none",
          theoreticalPrice: 120,
          theoreticalSource: "dcf",
        },
      },
      liveFx: { mep: 1400, ccl: 1470 },
    });
    expect(snap80.nav).toBeCloseTo(2_000, 2);
    expect(snap120.nav).toBeCloseTo(2_000, 2);
    expect(snap80.positions[0].marketValue.value).toBeNull();
    expect(snap80.positions[0].theoreticalValue?.isTheoretical).toBe(true);
    expect(snap80.positions[0].theoreticalValue?.value).toBeCloseTo(8_000, 2);
    expect(snap120.positions[0].theoreticalValue?.value).toBeCloseTo(12_000, 2);
    expect(snap80.quality.missingPriceIds).toContain("ON:ILIQ1");
    expect(snap80.quality.reconciliationDiff).toBeLessThan(0.01);
  });

  it("G-06: liquidación 24H cruza TRADING_ONLY_DAYS (24/12) y feriado (25/12)", () => {
    const settlementDate = resolveSettlementDate("2026-12-23", "24H");
    expect(settlementDate).toBe("2026-12-28");

    const events: PortfolioEvent[] = [
      { ...env("2026-12-22", "ARS"), type: "DEPOSIT", cashCurrency: "ARS", amount: 1_000_000 },
      {
        ...env("2026-12-23", "ARS", { settlementTerm: "24H", settlementDate }),
        type: "BUY",
        instrument: AL30_ARS,
        quantity: 600_000,
        unitPrice: 100,
        priceUnit: 100,
        grossAmount: 600_000,
      },
    ];

    const bookDec24 = buildUnifiedBook(events, "2026-12-24");
    const ars24 = bookDec24.cash.balances.find((b) => b.currency === "ARS")!;
    expect(ars24.available).toBeCloseTo(1_000_000, 2);
    expect(ars24.pendingT1).toBeCloseTo(-600_000, 2);
    expect(ars24.netTotal).toBeCloseTo(400_000, 2);

    const snap24 = evaluateUnifiedPortfolio(bookDec24, {
      asOfISO: "2026-12-24",
      reportCurrency: "ARS",
      pricesByInstrumentId: {
        "BONO:AL30": {
          price: 100,
          currency: "ARS",
          marketStatus: "close",
          priceDate: "2026-12-24",
          source: "data912",
        },
      },
      liveFx: { mep: 1400, ccl: 1470 },
    });
    expect(snap24.nav).toBeCloseTo(1_000_000, 2);
    expect(snap24.quality.reconciliationDiff).toBeLessThan(0.01);

    const bookDec28 = buildUnifiedBook(events, "2026-12-28");
    const ars28 = bookDec28.cash.balances.find((b) => b.currency === "ARS")!;
    expect(ars28.available).toBeCloseTo(400_000, 2);
    expect(ars28.pendingT1).toBe(0);
  });

  it("G-07: amortización parcial 8% + cupón 2% + venta posterior", () => {
    const events: PortfolioEvent[] = [
      { ...env("2026-01-05", "USD_MEP"), type: "DEPOSIT", cashCurrency: "USD_MEP", amount: 6_000 },
      {
        ...env("2026-01-05", "USD_MEP"),
        type: "BUY",
        instrument: GD30_MEP,
        quantity: 10_000,
        unitPrice: 60,
        priceUnit: 100,
        grossAmount: 6_000,
      },
      {
        ...env("2026-07-09", "USD_MEP"),
        type: "AMORTIZATION",
        instrument: GD30_MEP,
        nominalHeld: 10_000,
        grossAmount: 800,
        amortUnitsPer100: 8,
        residualBeforePer100: 100,
        recordDate: "2026-07-07",
        paymentDate: "2026-07-09",
      },
      {
        ...env("2026-07-09", "USD_MEP"),
        type: "COUPON",
        instrument: GD30_MEP,
        nominalHeld: 10_000,
        grossAmount: 200,
        recordDate: "2026-07-07",
        paymentDate: "2026-07-09",
      },
      {
        ...env("2026-07-15", "USD_MEP"),
        type: "SELL",
        instrument: GD30_MEP,
        quantity: 10_000,
        unitPrice: 52,
        priceUnit: 100,
        grossAmount: 5_200,
      },
    ];

    const bookMid = buildUnifiedBook(events, "2026-07-10");
    expect(bookMid.lots[0].openCostNative).toBeCloseTo(5_520, 2);
    expect(bookMid.lots[0].realizedPnlNative).toBeCloseTo(320, 2);
    expect(bookMid.lots[0].couponsNative).toBeCloseTo(200, 2);

    const bookEnd = buildUnifiedBook(events, "2026-07-20");
    const lot = bookEnd.lots[0];
    expect(lot.quantity).toBe(0);
    expect(Math.abs(lot.realizedPnlNative)).toBeLessThan(0.01);
    expect(lot.couponsNative).toBeCloseTo(200, 2);
    expect(lot.realizedPnlNative + lot.couponsNative).toBeCloseTo(200, 2);
    expect(bookEnd.cash.balances.find((b) => b.currency === "USD_MEP")!.available).toBeCloseTo(6_200, 2);
  });

  it("G-08: cupón ex-cupón pendiente suma una sola vez y pasa a caja sin salto TWR", () => {
    const events: PortfolioEvent[] = [
      { ...env("2026-01-05", "USD_MEP"), type: "DEPOSIT", cashCurrency: "USD_MEP", amount: 6_000 },
      {
        ...env("2026-01-05", "USD_MEP"),
        type: "BUY",
        instrument: GD30_MEP,
        quantity: 10_000,
        unitPrice: 60,
        priceUnit: 100,
        grossAmount: 6_000,
      },
      {
        ...env("2026-07-07", "USD_MEP"),
        type: "COUPON",
        instrument: GD30_MEP,
        nominalHeld: 10_000,
        grossAmount: 200,
        recordDate: "2026-07-07",
        paymentDate: "2026-07-10",
      },
    ];
    const exPrice = {
      "BONO:GD30D": {
        price: 58,
        priceUnit: 100 as const,
        currency: "USD_MEP" as const,
        marketStatus: "close" as const,
        priceDate: "2026-07-08",
        source: "data912",
      },
    };
    const bookEx = buildUnifiedBook(events, "2026-07-08");
    expect(bookEx.cash.receivables).toHaveLength(1);
    expect(bookEx.cash.receivables[0].netAmount).toBeCloseTo(200, 2);
    expect(bookEx.cash.balances.find((b) => b.currency === "USD_MEP")?.available ?? 0).toBe(0);

    const snapEx = evaluateUnifiedPortfolio(bookEx, {
      asOfISO: "2026-07-08",
      reportCurrency: "MEP",
      pricesByInstrumentId: exPrice,
      liveFx: { mep: 1400, ccl: 1470 },
    });
    expect(snapEx.receivablesTotal).toBeCloseTo(200, 2);
    expect(snapEx.nav).toBeCloseTo(6_000, 2);
    expect(snapEx.quality.reconciliationDiff).toBeLessThan(0.01);

    // El 10/07/2026 tiene rueda pero no liquida (TRADING_ONLY_DAYS): Following corre el pago al 13/07/2026.
    const bookHoliday = buildUnifiedBook(events, "2026-07-10");
    expect(bookHoliday.cash.receivables).toHaveLength(1);
    expect(bookHoliday.cash.receivables[0].paymentDate).toBe("2026-07-13");
    expect(bookHoliday.cash.balances.find((b) => b.currency === "USD_MEP")?.available ?? 0).toBe(0);

    const bookPay = buildUnifiedBook(events, "2026-07-13");
    expect(bookPay.cash.receivables).toHaveLength(0);
    expect(bookPay.cash.balances.find((b) => b.currency === "USD_MEP")!.available).toBeCloseTo(200, 2);

    const snapPay = evaluateUnifiedPortfolio(bookPay, {
      asOfISO: "2026-07-13",
      reportCurrency: "MEP",
      pricesByInstrumentId: exPrice,
      liveFx: { mep: 1400, ccl: 1470 },
    });
    expect(snapPay.nav).toBeCloseTo(6_000, 2);

    const twr = computeDailyTwr([
      { date: "2026-07-08", nav: snapEx.nav!, externalFlow: 0 },
      { date: "2026-07-13", nav: snapPay.nav!, externalFlow: 0 },
    ]);
    expect(Math.abs(twr.days[1].dailyReturn)).toBeLessThan(1e-9);
  });

  it("G-09: caución colocadora a 7 días devenga linealmente y madura sin flujo externo", () => {
    const events: PortfolioEvent[] = [
      { ...env("2026-06-01", "ARS"), type: "DEPOSIT", cashCurrency: "ARS", amount: 1_000_000 },
      {
        ...env("2026-06-01", "ARS"),
        type: "CAUCION_OPEN",
        caucionId: "CAUC-1",
        principal: 1_000_000,
        tnaPct: 36.5,
        termDays: 7,
        maturityDate: "2026-06-08",
        expectedGrossInterest: 7_000,
      },
      {
        ...env("2026-06-08", "ARS"),
        type: "CAUCION_MATURE",
        caucionId: "CAUC-1",
        principal: 1_000_000,
        grossInterest: 7_000,
        realizedDate: "2026-06-08",
      },
    ];

    const bookDay3 = buildUnifiedBook(events, "2026-06-04");
    const arsDay3 = bookDay3.cash.balances.find((b) => b.currency === "ARS")!;
    expect(arsDay3.lockedCaucion).toBeCloseTo(1_000_000, 2);
    expect(bookDay3.cash.openCauciones[0].accruedInterest).toBeCloseTo(3_000, 2);

    const snapDay3 = evaluateUnifiedPortfolio(bookDay3, {
      asOfISO: "2026-06-04",
      reportCurrency: "ARS",
      pricesByInstrumentId: {},
      liveFx: { mep: 1400, ccl: 1470 },
    });
    expect(snapDay3.nav).toBeCloseTo(1_003_000, 2);
    expect(snapDay3.quality.reconciliationDiff).toBeLessThan(0.01);

    const bookDay7 = buildUnifiedBook(events, "2026-06-08");
    const arsDay7 = bookDay7.cash.balances.find((b) => b.currency === "ARS")!;
    expect(arsDay7.available).toBeCloseTo(1_007_000, 2);
    expect(arsDay7.lockedCaucion).toBe(0);
    expect(bookDay7.cash.openCauciones).toHaveLength(0);

    const twr = computeDailyTwr([
      { date: "2026-06-01", nav: 1_000_000, externalFlow: 1_000_000 },
      { date: "2026-06-04", nav: 1_003_000, externalFlow: 0 },
      { date: "2026-06-08", nav: 1_007_000, externalFlow: 0 },
    ]);
    expect(Math.abs(twr.cumulativeReturn! - 0.007)).toBeLessThan(1e-4);
  });

  it("G-10: split 2:1 (factor 0.5) + dividendo en CEDEAR", () => {
    const events: PortfolioEvent[] = [
      { ...env("2026-02-02", "ARS"), type: "DEPOSIT", cashCurrency: "ARS", amount: 2_000_000 },
      {
        ...env("2026-02-02", "ARS"),
        type: "BUY",
        instrument: AAPL_CEDEAR,
        quantity: 100,
        unitPrice: 20_000,
        priceUnit: 1,
        grossAmount: 2_000_000,
      },
      {
        ...env("2026-03-02", "ARS"),
        type: "SPLIT",
        instrument: AAPL_CEDEAR,
        factor: 0.5,
        effectiveDate: "2026-03-02",
      },
      {
        ...env("2026-03-10", "ARS"),
        type: "DIVIDEND",
        instrument: AAPL_CEDEAR,
        grossAmount: 20_000,
        sharesHeld: 200,
        exDate: "2026-03-08",
        paymentDate: "2026-03-10",
      },
    ];
    const book = buildUnifiedBook(events, "2026-03-12");
    const lot = book.lots[0];
    expect(lot.quantity).toBeCloseTo(200, 6);
    expect(lot.avgCostNative).toBeCloseTo(10_000, 2);

    const snap = evaluateUnifiedPortfolio(book, {
      asOfISO: "2026-03-12",
      reportCurrency: "ARS",
      pricesByInstrumentId: {
        "CEDEAR:AAPL": {
          price: 10_500,
          priceUnit: 1,
          currency: "ARS",
          marketStatus: "close",
          priceDate: "2026-03-12",
          source: "data912",
        },
      },
      liveFx: { mep: 1400, ccl: 1470 },
    });
    expect(snap.positions[0].marketValue.value).toBeCloseTo(2_100_000, 2);
    expect(snap.cashTotal).toBeCloseTo(20_000, 2);
    const totalPnl = snap.nav! - 2_000_000;
    expect(totalPnl).toBeCloseTo(120_000, 2);
    expect(totalPnl / 2_000_000).toBeCloseTo(0.06, 5);
    expect(snap.quality.reconciliationDiff).toBeLessThan(0.01);
  });

  it("G-11: descomposición Precio / Renta / FX con término cruzado aislado", () => {
    const d = decomposeReturnWithInteraction(0.1, 0, 0.3);
    expect(d.price).toBeCloseTo(0.1, 8);
    expect(d.income).toBeCloseTo(0, 8);
    expect(d.fx).toBeCloseTo(0.3, 8);
    expect(d.interaction).toBeCloseTo(0.03, 8);
    expect(d.total).toBeCloseTo(0.43, 8);
    expect(d.price + d.income + d.fx + d.interaction).toBeCloseTo(d.total, 12);
  });

  it("G-12: retorno real distingue REAL_CER y REAL_IPC sin mezclar ni interpolar", () => {
    const cer = computeRealReturn({
      nominalReturn: 0.04,
      deflatorStart: 100,
      deflatorEnd: 105,
      basis: "REAL_CER",
    });
    const ipc = computeRealReturn({
      nominalReturn: 0.04,
      deflatorStart: 100,
      deflatorEnd: 103,
      basis: "REAL_IPC",
    });
    const ipcPending = computeRealReturn({
      nominalReturn: 0.04,
      deflatorStart: 100,
      deflatorEnd: null,
      basis: "REAL_IPC",
    });

    expect(Math.abs(cer.value! - -0.0095238)).toBeLessThan(1e-4);
    expect(Math.abs(ipc.value! - 0.0097087)).toBeLessThan(1e-4);
    expect(cer.label).toContain("CER");
    expect(ipc.label).toContain("IPC");
    expect(ipcPending.value).toBeNull();
    expect(ipcPending.warning).not.toBeNull();
  });

  it("G-13: XIRR con múltiples cambios de signo y ventana < 30 días", () => {
    const multi = computeXirr([
      { date: "2025-01-01", amount: -100 },
      { date: "2026-01-01", amount: 230 },
      { date: "2027-01-01", amount: -132 },
    ]);
    expect(multi.status).toBe("ok");
    expect(multi.hasMultipleSignChanges).toBe(true);
    expect(multi.signChanges).toBe(2);
    expect(multi.warning).not.toBeNull();
    expect(Math.abs(multi.rate! - 0.1)).toBeLessThan(1e-4);

    const short = computeXirr([
      { date: "2026-06-01", amount: -100 },
      { date: "2026-06-13", amount: 110 },
    ]);
    expect(short.status).toBe("too_short");
    expect(short.rate).toBeNull();
  });

  it("G-14: Sharpe / Sortino / Calmar respetan umbrales muestrales y evitan NaN/Infinity", () => {
    const sample45 = Array.from({ length: 45 }, (_, i) => (i % 2 === 0 ? 0.01 : -0.005));
    const r45 = computeRiskAdjustedMetrics(sample45, 0.0002);
    expect(r45.sampleStatus).toBe("insufficient");
    expect(r45.sharpe).toBeNull();
    expect(r45.sortino).toBeNull();
    expect(r45.calmar).toBeNull();

    const sample100 = Array.from({ length: 100 }, (_, i) => (i % 2 === 0 ? 0.01 : -0.004));
    const r100 = computeRiskAdjustedMetrics(sample100, 0.0002);
    expect(r100.sampleStatus).toBe("low");
    expect(r100.lowSample).toBe(true);
    expect(r100.sharpe).not.toBeNull();
    expect(r100.sortino).not.toBeNull();
    expect(r100.calmar).toBeNull();

    const flat252 = Array.from({ length: 252 }, () => 0.0005);
    const rFlat = computeRiskAdjustedMetrics(flat252, 0.0005);
    expect(rFlat.sampleStatus).toBe("ok");
    expect(rFlat.sharpe).toBeNull();
    expect(rFlat.sortino).toBeNull();
    expect(rFlat.calmar).toBeNull();
    expect(Number.isNaN(rFlat.maxDrawdown ?? 0)).toBe(false);
  });

  it("G-15: reversión contable anula BUY y preserva ambos eventos en auditLog", () => {
    const dep: PortfolioEvent = { ...env("2026-05-01", "ARS"), type: "DEPOSIT", cashCurrency: "ARS", amount: 500_000 };
    const buy: BuyEvent = {
      ...env("2026-05-02", "ARS"),
      type: "BUY",
      instrument: AL30_ARS,
      quantity: 10_000,
      unitPrice: 100,
      priceUnit: 100,
      grossAmount: 10_000,
    };
    const [rev] = buildReversalEvents([buy], "2026-05-03T12:00:00.000Z", "Carga duplicada");
    const book = buildUnifiedBook([dep, buy, rev], "2026-05-10");
    expect(book.lots).toHaveLength(0);
    expect(book.cash.balances.find((b) => b.currency === "ARS")!.available).toBeCloseTo(500_000, 2);
    expect(book.reversedIds).toContain(buy.id);
    expect(book.auditLog.map((e) => e.id)).toEqual(expect.arrayContaining([dep.id, buy.id, rev.id]));
  });

  it("G-16: idempotencia y reversión completa de ImportBatch de 50 filas", () => {
    const batchId = "BATCH-50";
    const baseDeposit: PortfolioEvent = {
      ...env("2026-04-01", "ARS"),
      type: "DEPOSIT",
      cashCurrency: "ARS",
      amount: 10_000_000,
    };
    const importedRows: PortfolioEvent[] = Array.from({ length: 50 }, (_, i) => ({
      ...env(`2026-04-${String(2 + (i % 20)).padStart(2, "0")}`, "ARS", {
        source: "import",
        importBatchId: batchId,
        sourceRowHash: `row-hash-${i}`,
      }),
      type: "BUY",
      instrument: AL30_ARS,
      quantity: 100,
      unitPrice: 100,
      priceUnit: 100,
      grossAmount: 100,
    }));

    const firstPass = planAppendEvents([baseDeposit], importedRows);
    expect(firstPass.toWrite).toHaveLength(50);
    expect(firstPass.skippedDuplicates).toBe(0);

    const storedAfterFirst = [baseDeposit, ...firstPass.toWrite];
    // Reimportar las mismas 50 filas con IDs nuevos pero igual sourceRowHash.
    const reimported = importedRows.map((ev, idx) => ({
      ...ev,
      id: `01940000-0000-7000-8999-${String(idx).padStart(12, "0")}`,
    }));
    const secondPass = planAppendEvents(storedAfterFirst, reimported);
    expect(secondPass.toWrite).toHaveLength(0);
    expect(secondPass.skippedDuplicates).toBe(50);

    const reversals = buildBatchReversalEvents(storedAfterFirst, batchId, "2026-04-28T18:00:00.000Z");
    expect(reversals).toHaveLength(50);
    const revPlan = planAppendEvents(storedAfterFirst, reversals);
    expect(revPlan.toWrite).toHaveLength(50);

    const bookReverted = buildUnifiedBook([...storedAfterFirst, ...revPlan.toWrite], "2026-04-30");
    expect(bookReverted.lots).toHaveLength(0);
    expect(bookReverted.cash.balances.find((b) => b.currency === "ARS")!.available).toBeCloseTo(10_000_000, 2);
  });

  it("G-17: caja negativa honesta sin crear depósitos fantasma", () => {
    const buy: BuyEvent = {
      ...env("2026-06-01", "ARS"),
      type: "BUY",
      instrument: AL30_ARS,
      quantity: 500_000,
      unitPrice: 100,
      priceUnit: 100,
      grossAmount: 500_000,
    };
    const book = buildUnifiedBook([buy], "2026-06-01");
    expect(book.cash.balances.find((b) => b.currency === "ARS")!.available).toBeCloseTo(-500_000, 2);
    expect(book.cash.negativeCashAccounts).toHaveLength(1);
    expect(book.cash.negativeCashAccounts[0]).toMatchObject({
      accountId: A_ID,
      currency: "ARS",
      balance: -500_000,
    });
    expect(book.auditLog.some((e) => e.type === "DEPOSIT")).toBe(false);
  });

  it("G-18: venta en corto accidental no genera efectivo ni ganancia fantasma", () => {
    const events: PortfolioEvent[] = [
      { ...env("2026-06-01", "ARS"), type: "DEPOSIT", cashCurrency: "ARS", amount: 10_000 },
      {
        ...env("2026-06-01", "ARS"),
        type: "BUY",
        instrument: AAPL_CEDEAR,
        quantity: 100,
        unitPrice: 100,
        priceUnit: 1,
        grossAmount: 10_000,
      },
      {
        ...env("2026-06-02", "ARS"),
        type: "SELL",
        instrument: AAPL_CEDEAR,
        quantity: 150,
        unitPrice: 120,
        priceUnit: 1,
        grossAmount: 18_000,
      } satisfies SellEvent,
    ];
    const book = buildUnifiedBook(events, "2026-06-03");
    expect(book.oversold).toHaveLength(1);
    expect(book.oversold[0].excessQty).toBeCloseTo(50, 6);
    expect(book.lots[0].quantity).toBe(0);
    // Solo las 100 unidades efectivamente tenidas realizan ganancia: 100 * (120 - 100) = 2.000.
    expect(book.lots[0].realizedPnlNative).toBeCloseTo(2_000, 2);
    expect(book.cash.balances.find((b) => b.currency === "ARS")!.available).toBeCloseTo(12_000, 2);
  });
});
