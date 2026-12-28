import { describe, expect, it } from "vitest";
import { buildPortfolioBook } from "@/engine/portfolio/book";
import { isCaucionDue } from "@/engine/portfolio/cashLedger";
import { cashLinesOf, valuePortfolio } from "@/engine/portfolio/portfolioState";
import { buildUnifiedBook } from "@/engine/portfolio/unifiedLedger";
import { computePortfolioLedgerAnalytics } from "@/engine/portfolioEngine";
import type { PortfolioEvent } from "@/types/portfolioV2";
import type { LiveFxSnapshot } from "@/types/turbonos";

const liveFx = { mep: 1_500, ccl: 1_550 } as LiveFxSnapshot;
const ev = (id: string, tradeDate: string, body: object) =>
  ({
    id,
    portfolioId: "p",
    accountId: "a",
    tradeDate,
    settlementDate: tradeDate,
    settlementTerm: "CI",
    settlementCurrency: "ARS",
    fxRefs: { mep: 1_500, ccl: 1_550, a3500: null, source: "user", asOf: tradeDate },
    fees: [],
    taxes: [],
    source: "manual",
    importBatchId: null,
    sourceRowHash: null,
    reversesEventId: null,
    createdAt: `${tradeDate}T12:00:00.000Z`,
    ...body,
  }) as unknown as PortfolioEvent;
const open = (caucionId: string, termDays: number, maturityDate: string) =>
  ev(caucionId, "2026-12-22", { type: "CAUCION_OPEN", caucionId, principal: 400_000, tnaPct: 36.5, termDays, maturityDate, expectedGrossInterest: 400 * termDays });

function run(events: PortfolioEvent[], dateISO: string) {
  const unified = buildUnifiedBook(events, dateISO);
  const ledger = computePortfolioLedgerAnalytics({ trades: [], legacyPositions: [], valuations: [], quotes: {}, liveFx, valuationDateISO: dateISO });
  const book = buildPortfolioBook({
    ledger,
    trades: [],
    valuations: [],
    quotes: {},
    assets: { positions: [], trades: [], incomes: [] },
    assetQuotes: {},
    funds: {},
    cashLines: cashLinesOf(unified.cash),
    liveFx,
    officialFx: null,
    dateISO,
  });
  return { unified, book, diff: valuePortfolio(unified, book, null).quality.reconciliationDiff };
}
const deposit = ev("d", "2026-12-01", { type: "DEPOSIT", cashCurrency: "ARS", amount: 1_000_000 });

describe("cauciones", () => {
  it("no son efectivo, y cada vencimiento tiene su renglón", () => {
    const { book, diff } = run([deposit, open("corta", 1, "2026-12-23"), open("larga", 30, "2027-01-21")], "2026-12-22");
    expect(book.cashArs).toBe(200_000);
    expect(book.totalArs).toBe(1_000_000);
    expect(book.holdings.filter((h) => h.cashKind === "caucion").map((h) => [h.key, h.availableISO, h.valueArs])).toEqual([
      ["cash:caucion:ARS:2026-12-23", "2026-12-23", 400_000],
      ["cash:caucion:ARS:2027-01-21", "2027-01-21", 400_000],
    ]);
    expect(diff).toBeLessThan(0.01);
  });

  it("avisa desde el día del vencimiento hasta que se registra el cobro", () => {
    const caucion = open("c", 11, "2027-01-04");
    const due = (dateISO: string, more: PortfolioEvent[] = []) => run([deposit, caucion, ...more], dateISO).unified.cash.openCauciones.map((c) => isCaucionDue(c, dateISO));
    expect(due("2027-01-02")).toEqual([false]);
    expect(due("2027-01-04")).toEqual([true]);
    expect(due("2027-01-05")).toEqual([true]);
    const matured = ev("m", "2027-01-04", { type: "CAUCION_MATURE", caucionId: "c", principal: 400_000, grossInterest: 4_400, realizedDate: "2027-01-04" });
    expect(due("2027-01-05", [matured])).toEqual([]);
    expect(run([deposit, caucion, matured], "2027-01-05").book.cashArs).toBe(1_004_400);
  });
});
