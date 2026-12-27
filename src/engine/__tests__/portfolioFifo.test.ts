import { describe, expect, it } from "vitest";
import { consumeFifo, readPurchases, trancheCost } from "@/engine/portfolio/fifo";
import { buildUnifiedBook } from "@/engine/portfolio/unifiedLedger";
import type { BookHolding } from "@/types/portfolio";
import type { InstrumentRef, PortfolioEvent } from "@/types/portfolioV2";

const GGAL: InstrumentRef = {
  instrumentId: "ACCION:GGAL",
  underlyingId: "ACCION:GGAL",
  assetKind: "stock",
  symbol: "GGAL",
  species: "ars",
  quoteCurrency: "ARS",
  paymentCurrency: "ARS",
  economicExposure: "ARS",
  catalogSource: "manual",
} as unknown as InstrumentRef;

let n = 0;
const event = (type: string, tradeDate: string, rest: object, mep: number | null = 1000): PortfolioEvent =>
  ({
    id: `e${String(++n).padStart(4, "0")}`,
    portfolioId: "p",
    accountId: "a",
    type,
    instrument: GGAL,
    tradeDate,
    settlementDate: tradeDate,
    settlementCurrency: "ARS",
    fxRefs: { mep, ccl: mep, a3500: null, source: "manual", asOf: tradeDate },
    fees: [],
    taxes: [],
    reversesEventId: null,
    createdAt: `${tradeDate}T12:00:00.000Z`,
    ...rest,
  }) as unknown as PortfolioEvent;
const trade = (type: "BUY" | "SELL", date: string, quantity: number, unitPrice: number, mep: number | null = 1000) =>
  event(type, date, { quantity, unitPrice, priceUnit: 1, grossAmount: quantity * unitPrice }, mep);
const lotOf = (events: PortfolioEvent[], accountId = "a") => buildUnifiedBook(events, "2026-12-23").lots.find((l) => l.accountId === accountId)!;

const BASE = () => [trade("BUY", "2026-01-05", 100, 10), trade("BUY", "2026-02-05", 100, 20), trade("SELL", "2026-03-05", 150, 30)];

describe("compras FIFO", () => {
  it("la venta sale de la compra más vieja, y el promedio no cambia", () => {
    const lot = lotOf(BASE());
    expect(lot.tranches).toEqual([{ date: "2026-02-05", quantity: 50, costNative: 1000, costArs: 1000, costUsdMep: 1 }]);
    // Vendió 100 que costaron 10 y 50 que costaron 20.
    expect(lot.fifoRealizedArs).toBeCloseTo(4500 - 2000, 9);
    expect(lot.realizedPnlArs).toBeCloseTo(4500 - 150 * 15, 9);
    expect(lot.avgCostNative).toBeCloseTo(15, 9);
  });

  it("entre lo realizado y lo abierto, los dos métodos suman lo mismo", () => {
    const lot = lotOf([...BASE(), trade("BUY", "2026-04-06", 80, 40), trade("SELL", "2026-05-05", 60, 35)]);
    expect(lot.fifoRealizedArs! - trancheCost(lot.tranches, "costArs")!).toBeCloseTo(lot.realizedPnlArs! - lot.openCostArs!, 6);
    expect(lot.fifoRealizedUsdMep! - trancheCost(lot.tranches, "costUsdMep")!).toBeCloseTo(lot.realizedPnlUsdMep! - lot.openCostUsdMep!, 9);
    expect(lot.tranches.reduce((s, t) => s + t.quantity, 0)).toBeCloseTo(lot.quantity, 9);
  });

  it("un split cambia la cantidad de cada compra y no su costo", () => {
    const lot = lotOf([trade("BUY", "2026-01-05", 100, 10), event("SPLIT", "2026-02-02", { factor: 0.5, effectiveDate: "2026-02-02" })]);
    expect(lot.tranches).toEqual([{ date: "2026-01-05", quantity: 200, costNative: 1000, costArs: 1000, costUsdMep: 1 }]);
  });

  it("una amortización baja el costo de todas las compras por igual", () => {
    const amort = event("AMORTIZATION", "2026-03-02", {
      recordDate: "2026-03-02",
      paymentDate: "2026-03-02",
      nominalHeld: 200,
      residualBeforePer100: 100,
      amortUnitsPer100: 25,
      grossAmount: 900,
    });
    const lot = lotOf([trade("BUY", "2026-01-05", 100, 10), trade("BUY", "2026-02-05", 100, 20), amort]);
    expect(lot.tranches.map((t) => t.costArs)).toEqual([750, 1500]);
    expect(lot.fifoRealizedArs).toBeCloseTo(900 - 750, 9);
    expect(lot.fifoRealizedArs).toBeCloseTo(lot.realizedPnlArs!, 9);
  });

  it("entre cuentas propias viajan la fecha y el costo de la compra más vieja", () => {
    const moved = { quantity: 100, counterpartyAccountId: "b" };
    const events = [
      trade("BUY", "2026-01-05", 100, 10),
      trade("BUY", "2026-02-05", 100, 20),
      event("TRANSFER_OUT", "2026-03-05", moved),
      event("TRANSFER_IN", "2026-03-05", { quantity: 100, accountId: "b", counterpartyAccountId: "a", carryCostArs: 1500, carryCostUsdMep: 1.5 }),
    ];
    expect(lotOf(events, "b").tranches).toMatchObject([{ date: "2026-01-05", quantity: 100, costArs: 1000 }]);
    expect(lotOf(events, "a").tranches).toMatchObject([{ date: "2026-02-05", quantity: 100, costArs: 2000 }]);
  });

  it("sin tipo de cambio o sin costo no inventa un resultado", () => {
    const lot = lotOf([trade("BUY", "2026-01-05", 10, 10, null), trade("SELL", "2026-02-05", 5, 12)]);
    expect(lot.fifoRealizedArs).toBeCloseTo(10, 9);
    expect(lot.fifoRealizedUsdMep).toBeNull();
    const old = lotOf([event("TRANSFER_IN", "2026-01-05", { quantity: 10, carryCostArs: null, carryCostUsdMep: null, snapshot: true }), trade("SELL", "2026-02-05", 5, 12)]);
    expect(old.tranches).toMatchObject([{ date: null, quantity: 5, costArs: null }]);
    expect(old.fifoRealizedArs).toBeNull();
  });

  it("reparte el valor de hoy entre las compras, y calla si las cantidades no cierran", () => {
    const { lots } = buildUnifiedBook([trade("BUY", "2026-01-05", 100, 10), trade("BUY", "2026-02-05", 300, 20)], "2026-12-23");
    const h = { key: "stock:GGAL", holdingClass: "stock", symbol: "GGAL", quantity: 400, price: 30, priceUnit: 1, valueArs: 12_000, valueUsd: 12 } as BookHolding;
    const reading = readPurchases(lots, h)!;
    expect(reading.open.map((o) => [o.unitCost, o.valueArs, o.pnlArs])).toEqual([[10, 3000, 2000], [20, 9000, 3000]]);
    expect(reading.hasSales).toBe(false);
    expect(readPurchases(lots, { ...h, quantity: 390 })).toBeNull();
    expect(readPurchases(lots, { ...h, price: null })!.open[0].pnlArs).toBeNull();
  });

  it("no saca más de lo que hay", () => {
    const list = [{ date: "2026-01-05", quantity: 5, costNative: 1, costArs: 1, costUsdMep: 1 }];
    expect(consumeFifo(list, 8)).toHaveLength(1);
    expect(list).toEqual([]);
  });
});
