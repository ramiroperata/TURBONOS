import { describe, expect, it } from "vitest";
import { buildPortfolioBook } from "@/engine/portfolio/book";
import { trancheCost } from "@/engine/portfolio/fifo";
import { cashLinesOf, valuePortfolio } from "@/engine/portfolio/portfolioState";
import { buildUnifiedBook } from "@/engine/portfolio/unifiedLedger";
import { computePortfolioLedgerAnalytics } from "@/engine/portfolioEngine";
import { instantsFrom, makeAssetInstrument, projectLegacy } from "@/lib/portfolio/eventAdapters";
import { newUuidV7, type EventEnvelope, type PortfolioEvent } from "@/types/portfolioV2";
import type { LiveFxSnapshot } from "@/types/turbonos";

const TODAY = "2026-12-23";
const MEP = 1500;
const GGAL = makeAssetInstrument("stock", "GGAL", "ARS");
const instant = instantsFrom(new Date("2026-01-01T12:00:00.000Z"));
type Draft<T> = T extends PortfolioEvent ? Omit<T, keyof EventEnvelope> & Partial<EventEnvelope> : never;
function ev(accountId: string, date: string, draft: Draft<PortfolioEvent>): PortfolioEvent {
  const now = instant();
  return {
    id: newUuidV7(now),
    portfolioId: "p",
    accountId,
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
const trade = (type: "BUY" | "SELL", accountId: string, date: string, quantity: number, unitPrice: number) =>
  ev(accountId, date, { type, instrument: GGAL, quantity, unitPrice, priceUnit: 1, grossAmount: quantity * unitPrice });
const deposit = (accountId: string, amount: number) => ev(accountId, "2026-02-02", { type: "DEPOSIT", cashCurrency: "ARS", amount });

/** Los dos libros, con GGAL a $1.200. */
function run(events: PortfolioEvent[]) {
  const liveFx = { mep: MEP, ccl: MEP } as LiveFxSnapshot;
  const { trades, positions, assets } = projectLegacy(events);
  const ledger = computePortfolioLedgerAnalytics({ trades, legacyPositions: positions, valuations: [], quotes: {}, liveFx, valuationDateISO: TODAY });
  const unified = buildUnifiedBook(events, TODAY);
  const book = buildPortfolioBook({
    ledger,
    trades,
    valuations: [],
    quotes: {},
    assets,
    assetQuotes: { GGAL: { symbol: "GGAL", assetClass: "stock", currency: "ARS", last: 1_200, bid: null, ask: null, pctChange: null, volume: 1 } },
    funds: {},
    cashLines: cashLinesOf(unified.cash),
    liveFx,
    officialFx: null,
    dateISO: TODAY,
  });
  return { unified, book, snapshot: valuePortfolio(unified, book, null) };
}

describe("una salida cargada en la cuenta equivocada", () => {
  const bought = () => [deposit("b", 100_000), trade("BUY", "b", "2026-02-02", 100, 1_000)];

  it("descuenta la venta de la cuenta que lo tenía, y los dos libros cierran", () => {
    const sale = trade("SELL", "a", "2026-03-05", 50, 1_200);
    const { unified, book, snapshot } = run([...bought(), sale]);
    // 50 acciones a $1.200 más los $60.000 de la venta.
    expect(book.totalArs).toBeCloseTo(120_000, 6);
    expect(snapshot.quality.reconciliationDiff).toBeCloseTo(0, 6);
    expect(unified.lots.find((l) => l.accountId === "b")).toMatchObject({ quantity: 50, openCostArs: 50_000 });
    expect(unified.lots.find((l) => l.accountId === "a")).toMatchObject({ quantity: 0, realizedPnlArs: 10_000, fifoRealizedArs: 10_000 });
    expect(unified.oversold).toEqual([]);
    expect(unified.wrongAccount).toEqual([
      { eventId: sale.id, accountId: "a", heldInAccountIds: ["b"], symbol: "GGAL", date: "2026-03-05", quantity: 50 },
    ]);
  });

  it("si tampoco alcanza entre todas, lo que sobra sigue siendo una sobreventa", () => {
    const { unified, book, snapshot } = run([...bought(), trade("SELL", "a", "2026-03-05", 150, 1_200)]);
    expect(unified.wrongAccount[0].quantity).toBe(100);
    expect(unified.oversold[0].excessQty).toBeCloseTo(50, 9);
    expect(book.ledger.oversoldTrades[0].excessVN).toBeCloseTo(50, 9);
    expect(book.totalArs).toBeCloseTo(120_000, 6);
    expect(snapshot.quality.reconciliationDiff).toBeCloseTo(0, 6);
  });

  it("promedio y FIFO siguen sumando lo mismo con costos distintos en cada cuenta", () => {
    const { unified } = run([...bought(), deposit("a", 40_000), trade("BUY", "a", "2026-02-10", 20, 2_000), trade("SELL", "a", "2026-03-05", 50, 1_200)]);
    const sum = (pick: (l: (typeof unified.lots)[number]) => number) => unified.lots.reduce((s, l) => s + pick(l), 0);
    expect(sum((l) => l.quantity)).toBeCloseTo(70, 9);
    expect(sum((l) => l.realizedPnlArs! - l.openCostArs!)).toBeCloseTo(sum((l) => l.fifoRealizedArs! - trancheCost(l.tranches, "costArs")!), 6);
  });

  it("vale igual para una transferencia afuera y para un ajuste", () => {
    const out = ev("a", "2026-03-05", { type: "TRANSFER_OUT", instrument: GGAL, quantity: 30 } as Draft<PortfolioEvent>);
    const adjust = ev("a", "2026-03-06", { type: "ADJUST", instrument: GGAL, cashCurrency: null, quantityDelta: -20, amountDelta: null, reason: "Conteo" });
    const { unified, book, snapshot } = run([...bought(), out, adjust]);
    expect(book.totalArs).toBeCloseTo(60_000, 6);
    expect(snapshot.quality.reconciliationDiff).toBeCloseTo(0, 6);
    expect(unified.wrongAccount.map((w) => w.quantity)).toEqual([30, 20]);
  });

  it("no avisa cuando cada cuenta vende lo suyo ni en una transferencia entre propias", () => {
    const transfer = [
      ev("b", "2026-03-04", { type: "TRANSFER_OUT", instrument: GGAL, quantity: 50, counterpartyAccountId: "a" } as Draft<PortfolioEvent>),
      ev("a", "2026-03-04", { type: "TRANSFER_IN", instrument: GGAL, quantity: 50, carryCostArs: 50_000, carryCostUsdMep: 50_000 / MEP, carryCostNative: 50_000, counterpartyAccountId: "b" } as Draft<PortfolioEvent>),
    ];
    const { unified, snapshot } = run([...bought(), ...transfer, trade("SELL", "a", "2026-03-05", 50, 1_200)]);
    expect(unified.wrongAccount).toEqual([]);
    expect(snapshot.quality.reconciliationDiff).toBeCloseTo(0, 6);
  });
});
