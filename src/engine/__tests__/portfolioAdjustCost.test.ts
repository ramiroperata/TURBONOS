import { describe, expect, it } from "vitest";
import bondsCatalogData from "@/data/bonds_catalog.json";
import remDefaultsData from "@/data/rem_defaults.json";
import { createGlobalFromRem, valuateBond } from "@/engine/dcfEngine";
import { buildPortfolioBook } from "@/engine/portfolio/book";
import { trancheCost } from "@/engine/portfolio/fifo";
import { cashLinesOf, valuePortfolio } from "@/engine/portfolio/portfolioState";
import { buildUnifiedBook } from "@/engine/portfolio/unifiedLedger";
import { computePortfolioLedgerAnalytics } from "@/engine/portfolioEngine";
import { instantsFrom, makeAssetInstrument, makeBondInstrument, projectLegacy } from "@/lib/portfolio/eventAdapters";
import { newUuidV7, type EventEnvelope, type InstrumentRef, type PortfolioEvent } from "@/types/portfolioV2";
import type { BondsCatalogFile, LiveFxSnapshot, MarketQuote, RemDefaults } from "@/types/turbonos";

const TODAY = "2026-12-23";
const MEP = 1500;
const rem = remDefaultsData as RemDefaults;
const TX28_ITEM = (bondsCatalogData as BondsCatalogFile).bonds.find((b) => b.ticker === "TX28")!;
const GGAL = makeAssetInstrument("stock", "GGAL", "ARS");
const TX28 = makeBondInstrument("TX28", "ars", new Map([["TX28", TX28_ITEM]]));
const quote: MarketQuote = {
  ticker: "TX28", bid: 1_500, ask: 1_500, last: 1_500, mid: 1_500, bidSize: 1, askSize: 1, volume: 1, pctChange: 0, operationsCount: 1,
};
const tx28 = valuateBond({
  bond: TX28_ITEM, rem, globalScenario: createGlobalFromRem(rem), quote, priceMode: "mid", valuationDateISO: TODAY, usdPriceBasis: "mep",
});

const instant = instantsFrom(new Date("2026-01-01T12:00:00.000Z"));
type Draft<T> = T extends PortfolioEvent ? Omit<T, keyof EventEnvelope> & Partial<EventEnvelope> : never;
function ev(date: string, draft: Draft<PortfolioEvent>): PortfolioEvent {
  const now = instant();
  return {
    id: newUuidV7(now), portfolioId: "p", accountId: "a", tradeDate: date, settlementDate: date, settlementTerm: "CI", settlementCurrency: "ARS",
    fxRefs: { mep: MEP, ccl: MEP, a3500: null, source: "user", asOf: date }, fees: [], taxes: [], source: "manual", importBatchId: null,
    sourceRowHash: null, reversesEventId: null, createdAt: now.toISOString(), ...draft,
  } as PortfolioEvent;
}

/** Los dos libros con el activo a su precio de hoy: GGAL a $1.500, TX28 a $1.500 cada 100. */
function run(instrument: InstrumentRef, steps: Array<["BUY" | "SELL" | "ADJUST", number, number?]>) {
  const priceUnit = instrument === GGAL ? 1 : 100;
  const events = steps.map(([type, quantity, unitPrice = 0], i) => {
    const date = `2026-12-${String(i + 14).padStart(2, "0")}`;
    return type === "ADJUST"
      ? ev(date, { type, instrument, cashCurrency: null, quantityDelta: quantity, amountDelta: null, reason: "Conciliación" })
      : ev(date, { type, instrument, quantity, unitPrice, priceUnit, grossAmount: (quantity * unitPrice) / priceUnit });
  });
  const liveFx = { mep: MEP, ccl: MEP } as LiveFxSnapshot;
  const { trades, positions, assets } = projectLegacy(events);
  const quotes = { TX28: quote };
  const unified = buildUnifiedBook(events, TODAY);
  const book = buildPortfolioBook({
    ledger: computePortfolioLedgerAnalytics({ trades, legacyPositions: positions, valuations: [tx28], quotes, liveFx, valuationDateISO: TODAY }),
    trades,
    valuations: [tx28],
    quotes,
    assets,
    assetQuotes: { GGAL: { symbol: "GGAL", assetClass: "stock", currency: "ARS", last: 1_500, bid: null, ask: null, pctChange: null, volume: 1 } },
    funds: {},
    cashLines: cashLinesOf(unified.cash),
    liveFx,
    officialFx: null,
    dateISO: TODAY,
  });
  return { book, lot: unified.lots[0], holding: book.holdings.find((h) => h.symbol === instrument.symbol), diff: valuePortfolio(unified, book, null).quality.reconciliationDiff };
}

describe.each([
  ["una acción", GGAL, 200],
  ["un bono", TX28, 20_000],
])("ajustar la cantidad de %s mantiene el costo por unidad", (_, instrument, bought) => {
  const buy: ["BUY", number, number] = ["BUY", bought, 1_500];

  it("hacia abajo: las que quedan conservan su costo y el resultado sigue en cero", () => {
    const { book, holding, lot, diff } = run(instrument, [buy, ["ADJUST", -bought / 2]]);
    expect(holding!.costArs).toBeCloseTo(150_000, 6);
    expect(holding!.costUsd).toBeCloseTo(100, 6);
    expect(holding!.avgCost).toBeCloseTo(1_500, 6);
    expect(book.investedArs).toBeCloseTo(150_000, 6);
    expect(book.totalPnlArs).toBeCloseTo(0, 6);
    expect(lot.openCostArs).toBeCloseTo(150_000, 6);
    expect(trancheCost(lot.tranches, "costArs")).toBeCloseTo(150_000, 6);
    expect(diff).toBeCloseTo(0, 6);
  });

  it("hacia arriba: las que se suman entran al costo promedio y no son una ganancia", () => {
    const { book, holding, lot } = run(instrument, [buy, ["ADJUST", bought / 2]]);
    expect(holding!.costArs).toBeCloseTo(450_000, 6);
    expect(book.investedArs).toBeCloseTo(450_000, 6);
    expect(book.totalPnlArs).toBeCloseTo(0, 6);
    expect(lot.openCostArs).toBeCloseTo(450_000, 6);
  });

  it("a cero: no queda tenencia, ni costo, ni resultado", () => {
    const { book, holding, lot } = run(instrument, [buy, ["ADJUST", -bought]]);
    expect(holding).toBeUndefined();
    expect([book.investedArs, book.totalPnlArs]).toEqual([0, 0]);
    expect(lot).toMatchObject({ quantity: 0, openCostArs: 0, realizedPnlArs: 0 });
  });

  it("equivocarse y volver atrás deja todo como estaba", () => {
    const { book, holding } = run(instrument, [buy, ["ADJUST", -bought / 4], ["ADJUST", bought / 4]]);
    expect(holding!.costArs).toBeCloseTo(300_000, 6);
    expect(book.investedArs).toBeCloseTo(300_000, 6);
  });

  it("la venta posterior se mide contra el mismo costo, en los dos libros y con los dos métodos", () => {
    const { book, lot } = run(instrument, [buy, ["ADJUST", -bought / 2], ["SELL", bought / 4, 1_800]]);
    expect(book.realizedArs).toBeCloseTo(15_000, 6);
    expect(lot.realizedPnlArs).toBeCloseTo(15_000, 6);
    expect(lot.fifoRealizedArs).toBeCloseTo(15_000, 6);
  });

  it("si no había nada, entran sin costo conocido y no se cuentan como ganancia", () => {
    const { book, holding, lot } = run(instrument, [["ADJUST", bought]]);
    expect(holding!.valueArs).toBeCloseTo(300_000, 6);
    expect([holding!.costArs, holding!.pnlArs]).toEqual([null, null]);
    expect(book.totalPnlArs).toBe(0);
    expect(book.withoutCost).toEqual([instrument.symbol]);
    expect(lot.openCostArs).toBeNull();
  });
});
