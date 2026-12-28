import { describe, expect, it } from "vitest";
import { buildPortfolioBook, dayPctOf, type BookInput } from "@/engine/portfolio/book";
import { computePortfolioLedgerAnalytics } from "@/engine/portfolioEngine";
import type { AssetTrade } from "@/types/portfolio";
import type { LiveFxSnapshot } from "@/types/turbonos";

const DAY = "2026-12-18";
const liveFx: LiveFxSnapshot = {
  mep: 1500, ccl: 1560, canjePct: 4, brechaMepPct: null, brechaCclPct: null, mepPctChange: 0, cclPctChange: 0, sourceTicker: "AL30",
};
const trade = (id: string, side: "BUY" | "SELL", quantity: number, price: number, over: Partial<AssetTrade> = {}): AssetTrade => ({
  id, side, quantity, price, date: DAY, assetClass: "stock", symbol: "GGAL", currency: "ARS", source: "manual", feeAmount: 0, fxMepAtTrade: 1500, ...over,
});
const before = trade("viejo", "BUY", 100, 900, { date: "2026-12-01" });

/** GGAL cierra a $1.100, 10% arriba de los $1.000 del cierre anterior. */
function book(trades: AssetTrade[], over: Partial<BookInput> = {}) {
  return buildPortfolioBook({
    ledger: computePortfolioLedgerAnalytics({ trades: [], legacyPositions: [], valuations: [], quotes: {}, liveFx, valuationDateISO: DAY }),
    trades: [],
    valuations: [],
    quotes: {},
    assets: { positions: [], incomes: [], trades },
    assetQuotes: { GGAL: { symbol: "GGAL", assetClass: "stock", currency: "ARS", last: 1_100, bid: null, ask: null, pctChange: 10, volume: 1_000 } },
    funds: {},
    cashLines: [],
    liveFx,
    officialFx: null,
    dateISO: DAY,
    ...over,
  });
}

describe("resultado del día con operaciones de esa rueda", () => {
  it("lo comprado hoy se mide contra lo que se pagó, no contra el cierre anterior", () => {
    const b = book([trade("hoy", "BUY", 100, 1_100)]);
    expect(b.dayPnlArs).toBeCloseTo(0, 6);
    expect(b.dayPnlUsd).toBeCloseTo(0, 6);
    expect(b.dayPct).toBeCloseTo(0, 9);
    // La variación del papel se sigue mostrando.
    expect(b.holdings[0].dayChangePct).toBe(10);
  });

  it("los gastos de la compra cuentan, igual que en el resultado total", () => {
    const b = book([trade("hoy", "BUY", 100, 1_050, { feeAmount: 500 })]);
    expect(b.dayPnlArs).toBeCloseTo(4_500, 6);
    expect(b.dayPnlArs).toBeCloseTo(b.totalPnlArs, 6);
  });

  it("separa lo que ya estaba de lo comprado y lo vendido el mismo día", () => {
    // 100 de antes ganan $10.000; 50 compradas a $1.050 ganan $2.500; 30 vendidas a $1.080 dejan de ganar $600.
    const b = book([before, trade("c", "BUY", 50, 1_050), trade("v", "SELL", 30, 1_080)]);
    expect(b.dayPnlArs).toBeCloseTo(11_900, 6);
    expect(b.dayPnlUsd).toBeCloseTo(11_900 / 1500, 6);
    expect(b.dayPct).toBeCloseTo((11_900 / 152_500) * 100, 6);
  });

  it("vender casi todo no infla el porcentaje, con la caja o sin ella", () => {
    const trades = [before, trade("v", "SELL", 99, 1_100)];
    expect(book(trades).dayPct).toBeCloseTo(10, 6);
    const cash = { key: "cash:ARS", kind: "balance" as const, symbol: "ARS", name: "Pesos", currency: "ARS" as const, amount: 108_900 };
    const withCash = book(trades, { cashLines: [cash] });
    expect(withCash.dayPnlArs).toBeCloseTo(10_000, 6);
    expect(withCash.dayPct).toBeCloseTo(10, 6);
    expect(dayPctOf(withCash.holdings.filter((h) => h.holdingClass !== "cash"), "ARS")).toBeCloseTo(10, 6);
  });

  it("nombra lo vendido entero, que ya no está en la cuenta", () => {
    expect(book([before, trade("v", "SELL", 100, 1_100)]).daySoldOut).toEqual(["GGAL"]);
    expect(book([before, trade("v", "SELL", 100, 1_100, { date: "2026-12-17" })]).daySoldOut).toEqual([]);
  });

  it("lo operado después de la rueda de los precios no cambia el resultado de esa rueda", () => {
    expect(book([before, trade("c", "BUY", 50, 1_050, { date: "2026-12-21" })]).dayPnlArs).toBeCloseTo(10_000, 6);
  });

  it("una transferencia no gana ni pierde ese día, y un ajuste hacia abajo no inventa variación", () => {
    expect(book([before, trade("t", "BUY", 50, 0, { inKind: "unknownCost" })]).dayPnlArs).toBeCloseTo(10_000, 6);
    expect(book([before, trade("a", "SELL", 40, 0, { inKind: "adjust" })]).dayPnlArs).toBeCloseTo(6_000, 6);
  });

  it("sin el dólar de la operación, el resultado del día en dólares queda sin dato", () => {
    const b = book([before, trade("c", "BUY", 50, 1_050, { fxMepAtTrade: null })]);
    expect(b.holdings[0].dayPnlUsd).toBeNull();
    expect(b.dayPnlArs).toBeCloseTo(12_500, 6);
  });
});
