import { describe, expect, it } from "vitest";
import { buildPortfolioBook } from "@/engine/portfolio/book";
import { cashLinesOf, deriveSystemEvents, valuePortfolio } from "@/engine/portfolio/portfolioState";
import { buildReturnPanel } from "@/engine/portfolio/returnPanel";
import { computePortfolioReturns } from "@/engine/portfolio/returnSeries";
import { resolveSplits, withoutPendingSplits } from "@/engine/portfolio/splits";
import { buildUnifiedBook } from "@/engine/portfolio/unifiedLedger";
import { computePortfolioLedgerAnalytics } from "@/engine/portfolioEngine";
import { isArgTradingDay } from "@/lib/calendarAR";
import { instantsFrom, legacyToEvents, makeAssetInstrument, planLegacyChange, projectLegacy } from "@/lib/portfolio/eventAdapters";
import { compareMigration } from "@/lib/portfolio/migrationReview";
import type { AssetPosition, AssetQuote, FeedKey, PortfolioHistoryResponse, PriceAdjustment } from "@/types/portfolio";
import { newUuidV7, type EventEnvelope, type PortfolioEvent } from "@/types/portfolioV2";
import type { LiveFxSnapshot } from "@/types/turbonos";

const MEP = 1500;
const sessions = (from: string, to: string) => {
  const out: string[] = [];
  for (let t = Date.parse(`${from}T12:00:00Z`); t <= Date.parse(`${to}T12:00:00Z`); t += 86_400_000) out.push(new Date(t).toISOString().slice(0, 10));
  return out.filter(isArgTradingDay);
};

function historyOf(key: FeedKey, dates: string[], prices: number[], adjustments: PriceAdjustment[] = []): PortfolioHistoryResponse {
  const flat = (v: number) => dates.map(() => v);
  return {
    updatedAt: `${dates.at(-1)}T21:00:00.000Z`,
    dates,
    prices: { [key]: prices },
    currency: { [key]: "ARS" },
    payments: {},
    adjustments,
    lastTrades: {},
    missing: [],
    fx: { mep: flat(MEP), ccl: flat(MEP), official: flat(MEP) },
    cer: flat(100),
    rates: { plazoFijo: flat(25), tamar: flat(30) },
  };
}

const instant = instantsFrom(new Date("2026-01-01T12:00:00.000Z"));
type Draft<T> = T extends PortfolioEvent ? Omit<T, keyof EventEnvelope> & Partial<EventEnvelope> : never;
function ev(date: string, draft: Draft<PortfolioEvent>): PortfolioEvent {
  const now = instant();
  return {
    id: newUuidV7(now),
    portfolioId: "p",
    accountId: "a",
    tradeDate: date,
    settlementDate: date,
    settlementTerm: "CI",
    settlementCurrency: "ARS",
    fxRefs: { mep: MEP, ccl: MEP, a3500: null, source: "user", asOf: date },
    fees: [],
    taxes: [],
    source: "manual",
    importBatchId: null,
    sourceRowHash: null,
    reversesEventId: null,
    createdAt: now.toISOString(),
    ...draft,
  } as PortfolioEvent;
}
const funded = (kind: "stock" | "cedear", symbol: string, date: string, quantity: number, unitPrice: number) => [
  ev(date, { type: "DEPOSIT", cashCurrency: "ARS", amount: quantity * unitPrice }),
  ev(date, { type: "BUY", instrument: makeAssetInstrument(kind, symbol, "ARS"), quantity, unitPrice, priceUnit: 1, grossAmount: quantity * unitPrice }),
];
const quote = (assetClass: AssetQuote["assetClass"], symbol: string, last: number, extra: Partial<AssetQuote> = {}): Record<string, AssetQuote> => ({
  [symbol]: { symbol, assetClass, currency: "ARS", last, bid: null, ask: null, pctChange: null, volume: 100, ...extra },
});

/** El mismo camino que `usePortfolioBook`. */
function run(events: PortfolioEvent[], history: PortfolioHistoryResponse | null, quotes: Record<string, AssetQuote>, dateISO: string) {
  const liveFx = { mep: MEP, ccl: MEP } as LiveFxSnapshot;
  const { adjustments, panel, quotes: fixed } = resolveSplits({
    known: history?.adjustments ?? [],
    events,
    panel: history && buildReturnPanel(history),
    quotes,
    dateISO,
  });
  const { trades, positions, assets } = projectLegacy(events);
  const ledger = computePortfolioLedgerAnalytics({ trades, legacyPositions: positions, valuations: [], quotes: {}, liveFx, valuationDateISO: dateISO });
  const derived = deriveSystemEvents({ events, collected: [], adjustments, todayISO: dateISO });
  const unified = buildUnifiedBook([...withoutPendingSplits(events, adjustments), ...derived], dateISO);
  const book = buildPortfolioBook({
    ledger,
    trades,
    valuations: [],
    quotes: {},
    assets,
    assetQuotes: fixed,
    funds: {},
    adjustments,
    cashLines: cashLinesOf(unified.cash),
    liveFx,
    officialFx: null,
    dateISO,
  });
  const holding = book.holdings.find((h) => h.holdingClass !== "cash")!;
  return { book, holding, adjustments, unified, panel, snapshot: valuePortfolio(unified, book, panel) };
}

describe("un split del catálogo", () => {
  // Booking: 25 por 1, primera rueda el 6/4/2026.
  const KEY: FeedKey = "cedears:BKNG";
  const before = sessions("2026-03-02", "2026-04-05");
  const events = funded("cedear", "BKNG", "2026-03-02", 100, 100_000);
  const old = historyOf(KEY, before, before.map(() => 100_000));

  it("vale el mismo día en que rige, con la historia de ayer", () => {
    const { holding, snapshot, panel } = run(events, old, quote("cedear", "BKNG", 4_040, { pctChange: -95.96 }), "2026-04-06");
    expect(holding.quantity).toBeCloseTo(2_500, 6);
    expect(holding.valueArs).toBeCloseTo(10_100_000, 2);
    expect(holding.pnlArs).toBeCloseTo(100_000, 2);
    // La variación del día es la del papel, no la del split.
    expect(holding.dayPnlArs!).toBeCloseTo(100_000, 0);
    expect(Math.abs(snapshot.quality.reconciliationDiff)).toBeLessThan(0.01);
    expect(panel!.history.prices[KEY]!.at(-1)).toBeCloseTo(4_000, 6);
  });

  it("no se adelanta: el día anterior, o si el papel todavía no operó con el precio nuevo", () => {
    expect(run(events, old, quote("cedear", "BKNG", 100_000), "2026-04-03").holding.valueArs).toBe(10_000_000);
    const untraded = run(events, old, quote("cedear", "BKNG", 100_000, { volume: 0 }), "2026-04-06");
    expect(untraded.holding.valueArs).toBe(10_000_000);
    expect(untraded.unified.oversold).toEqual([]);
  });

  it("vale aunque no haya llegado la historia", () => {
    expect(run(events, null, quote("cedear", "BKNG", 4_000), "2026-12-18").holding.valueArs).toBeCloseTo(10_000_000, 2);
  });

  it("no se cuenta dos veces cuando la historia ya lo trae", () => {
    const dates = sessions("2026-03-02", "2026-04-10");
    const history = historyOf(KEY, dates, dates.map(() => 4_000), [{ key: KEY, date: "2026-04-06", factor: 0.04 }]);
    const r = run(events, history, quote("cedear", "BKNG", 4_000), "2026-04-10");
    expect(r.holding.quantity).toBeCloseTo(2_500, 6);
    expect(r.panel!.history.prices[KEY]![0]).toBe(4_000);
  });

  it("corrige la cantidad aunque la fuente ya traiga los precios viejos corregidos", () => {
    // Apple pasó de 10 a 20 CEDEARs por acción el 24/1/2024 y Data912 no muestra el salto.
    const dates = sessions("2024-01-02", "2024-02-02");
    const r = run(funded("cedear", "AAPL", "2024-01-02", 100, 24_000), historyOf("cedears:AAPL", dates, dates.map(() => 12_000)), quote("cedear", "AAPL", 12_000), "2024-02-02");
    expect(r.holding.quantity).toBeCloseTo(200, 6);
    expect(r.holding.pnlArs).toBeCloseTo(0, 2);
    expect(r.panel!.history.prices["cedears:AAPL"]![0]).toBe(12_000);
  });
});

describe("un split cargado a mano", () => {
  const DATES = sessions("2026-07-01", "2026-09-28");
  const KEY: FeedKey = "stocks:GGAL";
  const real = DATES.map((_, i) => 1_000 * 1.0005 ** i);
  const events = (date: string) => [
    ...funded("stock", "GGAL", DATES[0], 100, 1_000),
    ev(date, { type: "SPLIT", instrument: makeAssetInstrument("stock", "GGAL", "ARS"), factor: 1 / 3, effectiveDate: date }),
  ];
  const twrOf = (date: string, prices: number[]) => {
    const r = run(events(date), historyOf(KEY, DATES, prices), quote("stock", "GGAL", prices.at(-1)!), DATES.at(-1)!);
    const returns = computePortfolioReturns({ book: r.book, unified: r.unified, panel: r.panel!, catalog: [], base: "ARS", mode: "full", ipc: undefined });
    return { twr: returns.twr!.cumulativeReturn, value: r.holding.valueArs };
  };
  const expected = real.at(-1)! / 1_000 - 1;

  it.each([
    ["con el salto en los precios", DATES[30], real.map((p, i) => (i >= 30 ? p / 3 : p))],
    ["con la fecha corrida dos ruedas", DATES[28], real.map((p, i) => (i >= 30 ? p / 3 : p))],
    ["con los precios ya corregidos", DATES[30], real.map((p) => p / 3)],
  ])("no inventa rendimiento %s", (_, date, prices) => {
    const { twr, value } = twrOf(date, prices);
    expect(value).toBeCloseTo(300 * prices.at(-1)!, 4);
    if (date === DATES[30]) expect(twr).toBeCloseTo(expected, 6);
  });

  it("con fecha futura no toca nada todavía", () => {
    const r = run(events("2026-10-15"), historyOf(KEY, DATES, real), quote("stock", "GGAL", 1_000), DATES.at(-1)!);
    expect(r.holding.quantity).toBe(100);
    expect(Math.abs(r.snapshot.quality.reconciliationDiff)).toBeLessThan(0.01);
  });
});

describe("una tenencia sin fecha de compra", () => {
  const ctx = (todayISO: string) => ({ portfolioId: "p", accountId: "a", todayISO, nextInstant: instantsFrom(new Date(`${todayISO}T12:00:00.000Z`)) }) as unknown as Parameters<typeof legacyToEvents>[1];
  const position: AssetPosition = { id: "x", assetClass: "cedear", symbol: "BKNG", currency: "ARS", quantity: 100, avgCost: 100_000, source: "manual" };
  const listsOf = (p: AssetPosition) => ({ positions: [], trades: [], assets: { positions: [p], trades: [], incomes: [] } });
  const loaded = legacyToEvents(listsOf(position), ctx("2026-03-02")).events;

  it("cambia de cantidad con un split posterior a la carga", () => {
    const { holding, snapshot } = run(loaded, null, quote("cedear", "BKNG", 4_000), "2026-12-18");
    expect(holding.quantity).toBeCloseTo(2_500, 6);
    expect(holding.pnlArs).toBeCloseTo(0, 2);
    expect(Math.abs(snapshot.quality.reconciliationDiff)).toBeLessThan(0.01);
    // Cargada después, ya está en unidades nuevas.
    const later = legacyToEvents(listsOf(position), ctx("2026-06-01")).events;
    expect(run(later, null, quote("cedear", "BKNG", 4_000), "2026-12-18").holding.quantity).toBe(100);
  });

  it("corregirle el costo no le cambia la fecha a la cantidad", () => {
    const [saved] = projectLegacy(loaded).assets.positions;
    expect(saved.asOfISO).toBe("2026-03-02");
    const edited = [...loaded, ...planLegacyChange(loaded, listsOf({ ...saved, avgCost: 90_000 }), ctx("2026-12-18"))];
    expect(run(edited, null, quote("cedear", "BKNG", 4_000), "2026-12-18").holding.quantity).toBeCloseTo(2_500, 6);
  });

  it("la revisión de la migración compara lo mismo y lo valúa en unidades de hoy", () => {
    const migrated = loaded.map((e) => ({ ...e, source: "migration_v1" as const }));
    const [row] = compareMigration(listsOf(position), migrated, [{ key: "cedears:BKNG", date: "2026-04-06", factor: 0.04 }]);
    expect(row).toMatchObject({ before: 100, after: 100, matches: true });
    expect(row.after * row.unitsToday * 4_000).toBeCloseTo(10_000_000, 2);
  });
});
