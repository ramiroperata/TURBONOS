import { describe, expect, it } from "vitest";
import { buildPortfolioBook, isTotalKnown } from "@/engine/portfolio/book";
import { evaluatePortfolioHealth } from "@/engine/portfolio/health";
import { cashLinesOf, knownTotalArs, valuePortfolio } from "@/engine/portfolio/portfolioState";
import { buildUnifiedBook } from "@/engine/portfolio/unifiedLedger";
import { computePortfolioLedgerAnalytics } from "@/engine/portfolioEngine";
import { instantsFrom, makeAssetInstrument, projectLegacy } from "@/lib/portfolio/eventAdapters";
import type { AssetQuote } from "@/types/portfolio";
import { newUuidV7, type PortfolioEvent } from "@/types/portfolioV2";
import type { LiveFxSnapshot } from "@/types/turbonos";

const TODAY = "2026-12-23";
const instant = instantsFrom(new Date("2026-06-01T12:00:00.000Z"));
function ev(body: object): PortfolioEvent {
  const now = instant();
  return {
    id: newUuidV7(now),
    portfolioId: "p",
    accountId: "a",
    tradeDate: "2026-06-01",
    settlementDate: "2026-06-01",
    settlementTerm: "CI",
    settlementCurrency: "ARS",
    fxRefs: { mep: 1_000, ccl: 1_050, a3500: null, source: "user", asOf: "2026-06-01" },
    fees: [],
    taxes: [],
    source: "manual",
    importBatchId: null,
    sourceRowHash: null,
    reversesEventId: null,
    createdAt: now.toISOString(),
    ...body,
  } as unknown as PortfolioEvent;
}
const buy = (assetClass: "stock" | "cedear", symbol: string, quantity: number, unitPrice: number, currency: "ARS" | "USD" = "ARS") =>
  ev({ type: "BUY", instrument: makeAssetInstrument(assetClass, symbol, currency), quantity, unitPrice, priceUnit: 1, grossAmount: quantity * unitPrice, settlementCurrency: currency === "USD" ? "USD_MEP" : "ARS" });
const deposit = (amount: number, cashCurrency: "ARS" | "USD_MEP" | "USD_CCL" = "ARS") => ev({ type: "DEPOSIT", cashCurrency, amount, settlementCurrency: cashCurrency });

function run(events: PortfolioEvent[], { mep = 1_500, ccl = 1_550, prices = {} }: { mep?: number | null; ccl?: number | null; prices?: Record<string, number> }) {
  const liveFx = { mep, ccl } as LiveFxSnapshot;
  const { trades, positions, assets } = projectLegacy(events);
  const ledger = computePortfolioLedgerAnalytics({ trades, legacyPositions: positions, valuations: [], quotes: {}, liveFx, valuationDateISO: TODAY });
  const unified = buildUnifiedBook(events, TODAY);
  const assetQuotes = Object.fromEntries(
    Object.entries(prices).map(([symbol, last]): [string, AssetQuote] => [symbol, { symbol, assetClass: symbol === "GGAL" ? "stock" : "cedear", currency: symbol.endsWith("D") ? "USD" : "ARS", last, bid: null, ask: null, pctChange: null, volume: 1 }])
  );
  const book = buildPortfolioBook({ ledger, trades, valuations: [], quotes: {}, assets, assetQuotes, funds: {}, cashLines: cashLinesOf(unified.cash), liveFx, officialFx: null, dateISO: TODAY });
  const snapshot = valuePortfolio(unified, book, null);
  return { book, snapshot, total: knownTotalArs(snapshot, book) };
}

// 100 GGAL a $1.000 y un CEDEAR de US$1.000 comprado con el MEP a $1.000.
const GGAL = buy("stock", "GGAL", 100, 1_000);
const AAPL = buy("cedear", "AAPL", 100, 10, "USD");

describe("cuando falta un dólar o un precio", () => {
  it("con todo, el total y el rendimiento son de la cartera entera", () => {
    const { book, total } = run([deposit(100_000), deposit(1_000, "USD_MEP"), GGAL, AAPL], { prices: { GGAL: 1_200, AAPL: 18_000 } });
    expect(total).toBeCloseTo(120_000 + 1_800_000, 6);
    expect(book.returnArsPct).toBeCloseTo(((20_000 + 800_000) / 1_100_000) * 100, 6);
  });

  it("sin MEP no hay total, y lo que no se midió no baja el rendimiento", () => {
    const { book, total } = run([deposit(100_000), deposit(1_000, "USD_MEP"), GGAL, AAPL], { mep: null, prices: { GGAL: 1_200, AAPL: 18_000 } });
    expect(isTotalKnown(book)).toBe(false);
    expect(total).toBeNull();
    // Antes: 20.000 sobre 1.100.000.
    expect(book.investedArs).toBe(100_000);
    expect(book.returnArsPct).toBeCloseTo(20, 6);
  });

  it("sin CCL, el efectivo en cable deja el total sin dato", () => {
    const events = [deposit(100_000), GGAL, deposit(10, "USD_CCL")];
    expect(run(events, { ccl: null, prices: { GGAL: 1_200 } }).total).toBeNull();
    expect(run(events, { prices: { GGAL: 1_200 } }).total).toBeCloseTo(120_000 + 15_500, 6);
  });

  it("sin ningún precio no hay total; con alguno, sí", () => {
    const events = [deposit(1_100_000), GGAL, buy("cedear", "BKNG", 10, 100_000)];
    expect(run(events, {}).total).toBeNull();
    expect(run(events, { prices: { GGAL: 1_200 } }).total).toBe(120_000);
  });
});

describe("la cobertura de precios", () => {
  const summary = (snapshot: ReturnType<typeof run>["snapshot"]) => evaluatePortfolioHealth({ quality: snapshot.quality }).indicators.find((i) => i.id === "live_price_coverage")!;

  it("cuenta lo que no tiene precio a su costo", () => {
    const { snapshot } = run([deposit(1_100_000), GGAL, buy("cedear", "BKNG", 10, 100_000)], { prices: { GGAL: 1_200 } });
    // 120.000 con precio y 1.000.000 sin él. Antes: 100%.
    expect(snapshot.quality.coveragePct).toBeCloseTo((120_000 / 1_120_000) * 100, 6);
    expect(summary(snapshot)).toMatchObject({ severity: "error", summary: "1 activo(s) sin precio de mercado. Contándolos a su costo, el 10,7% de la cartera tiene precio." });
  });

  it("si tampoco se sabe el costo, no inventa un porcentaje", () => {
    const gift = ev({ type: "TRANSFER_IN", instrument: makeAssetInstrument("cedear", "BKNG", "ARS"), quantity: 10, carryCostArs: null, carryCostUsdMep: null });
    const { snapshot } = run([deposit(100_000), GGAL, gift], { prices: { GGAL: 1_200 } });
    expect(snapshot.quality.coveragePct).toBeNull();
    expect(summary(snapshot)).toMatchObject({ severity: "error", summary: "1 activo(s) sin precio de mercado. No se puede medir cuánto pesan." });
  });

  it("con todos los precios es 100%", () => {
    expect(run([deposit(100_000), GGAL], { prices: { GGAL: 1_200 } }).snapshot.quality.coveragePct).toBe(100);
  });
});
