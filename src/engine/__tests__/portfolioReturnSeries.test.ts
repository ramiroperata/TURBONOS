import { describe, expect, it } from "vitest";
import { buildPortfolioBook } from "@/engine/portfolio/book";
import { cashLinesOf, deriveSystemEvents, knownTotalArs, valuePortfolio } from "@/engine/portfolio/portfolioState";
import { computePortfolioReturns, type CashMode } from "@/engine/portfolio/returnSeries";
import { buildReturnPanel } from "@/engine/portfolio/returnPanel";
import { riskAdjusted } from "@/engine/portfolio/riskFree";
import { buildUnifiedBook } from "@/engine/portfolio/unifiedLedger";
import { computePortfolioLedgerAnalytics } from "@/engine/portfolioEngine";
import { isArgTradingDay } from "@/lib/calendarAR";
import { instantsFrom, makeAssetInstrument, projectLegacy } from "@/lib/portfolio/eventAdapters";
import type { PortfolioHistoryResponse } from "@/types/portfolio";
import { newUuidV7, type BaseCurrency, type EventEnvelope, type PortfolioEvent } from "@/types/portfolioV2";
import type { LiveFxSnapshot } from "@/types/turbonos";

const DATES = Array.from({ length: 90 }, (_, i) => new Date(Date.UTC(2026, 6, 1 + i)).toISOString().slice(0, 10)).filter(isArgTradingDay);
const LAST = DATES.at(-1)!;
/** Una acción que sube 0,5% por rueda y un dólar que sube 0,2%. */
const ggal = DATES.map((_, i) => 1000 * 1.005 ** i);
const mep = DATES.map((_, i) => 1400 * 1.002 ** i);

const history: PortfolioHistoryResponse = {
  updatedAt: `${LAST}T21:00:00.000Z`,
  dates: DATES,
  prices: { "stocks:GGAL": ggal },
  currency: { "stocks:GGAL": "ARS" },
  payments: {},
  adjustments: [],
  lastTrades: {},
  missing: [],
  fx: { mep, ccl: mep.map((v) => v * 1.03), official: mep },
  cer: DATES.map((_, i) => 100 * 1.001 ** i),
  rates: { plazoFijo: DATES.map(() => 25), tamar: DATES.map(() => 30) },
};
const panel = buildReturnPanel(history);

const instant = instantsFrom(new Date("2026-07-01T12:00:00.000Z"));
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
    fxRefs: { mep: mep[DATES.indexOf(date)] ?? null, ccl: null, a3500: null, source: "user", asOf: date },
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
const GGAL = makeAssetInstrument("stock", "GGAL", "ARS");
const deposit = (i: number, amount: number, cashCurrency: "ARS" | "USD_MEP" = "ARS") => ev(DATES[i], { type: "DEPOSIT", cashCurrency, amount });
const trade = (type: "BUY" | "SELL", i: number, quantity: number) =>
  ev(DATES[i], { type, instrument: GGAL, quantity, unitPrice: ggal[i], priceUnit: 1, grossAmount: quantity * ggal[i] });

function run(events: PortfolioEvent[], base: BaseCurrency, mode: CashMode = "full", ipc?: Array<[string, number]>) {
  const liveFx = { mep: mep.at(-1)!, ccl: mep.at(-1)! * 1.03 } as LiveFxSnapshot;
  const legacy = projectLegacy(events);
  const ledger = computePortfolioLedgerAnalytics({ trades: legacy.trades, legacyPositions: legacy.positions, valuations: [], quotes: {}, liveFx, valuationDateISO: LAST });
  const unified = buildUnifiedBook([...events, ...deriveSystemEvents({ events, collected: [], adjustments: [], todayISO: LAST })], LAST);
  const book = buildPortfolioBook({
    ledger,
    trades: legacy.trades,
    valuations: [],
    quotes: {},
    assets: legacy.assets,
    assetQuotes: { GGAL: { symbol: "GGAL", assetClass: "stock", currency: "ARS", last: ggal.at(-1)!, bid: null, ask: null, pctChange: null, volume: 1 } },
    funds: {},
    cashLines: mode === "full" ? cashLinesOf(unified.cash) : [],
    liveFx,
    officialFx: null,
    dateISO: LAST,
  });
  return { returns: computePortfolioReturns({ book, unified, panel, catalog: [], base, mode, ipc }), snapshot: valuePortfolio(unified, book, panel), book };
}

const growth = (series: number[], from: number) => series.at(-1)! / series[from] - 1;

describe("Retorno de la cartera con su caja", () => {
  it("un depósito nuevo no cambia el retorno por tiempo, y la caja quieta lo diluye", () => {
    const all = run([deposit(5, 1000 * ggal[5]), trade("BUY", 5, 1000)], "ARS").returns;
    expect(all.problem).toBeNull();
    expect(all.twr!.cumulativeReturn).toBeCloseTo(growth(ggal, 5), 10);

    const half = run([deposit(5, 2000 * ggal[5]), trade("BUY", 5, 1000)], "ARS").returns;
    expect(half.twr!.cumulativeReturn).toBeCloseTo(growth(ggal, 5) / 2, 10);

    const later = run([deposit(5, 1000 * ggal[5]), trade("BUY", 5, 1000), deposit(20, 500 * ggal[20]), trade("BUY", 20, 500)], "ARS").returns;
    // El segundo aporte compra al cierre: ese día rinde solo lo que ya estaba.
    expect(later.twr!.days.find((d) => d.date === DATES[21])!.dailyReturn).toBeCloseTo(0.005, 10);
    expect(later.twr!.annualizedReturn).toBeNull();
  });

  it("Precio, Renta, FX e Interacción suman exacto el TWR en las cuatro bases diarias", () => {
    const events = [
      deposit(3, 3_000_000),
      deposit(3, 1000, "USD_MEP"),
      trade("BUY", 4, 1000),
      ev(DATES[10], { type: "DIVIDEND", instrument: GGAL, grossAmount: 50_000, sharesHeld: 1000, exDate: DATES[10], paymentDate: DATES[10] }),
      ev(DATES[12], { type: "FEE", amount: 1500, description: "Custodia" }),
      ev(DATES[15], { type: "WITHDRAWAL", cashCurrency: "ARS", amount: 200_000 }),
      trade("SELL", 20, 300),
    ];
    for (const base of ["ARS", "MEP", "CCL", "REAL_CER"] as const) {
      const { returns, snapshot, book } = run(events, base);
      const { twr, split } = returns;
      expect(split!.total).toBeCloseTo(twr!.cumulativeReturn!, 10);
      expect(split!.price + split!.income + split!.fx + split!.interaction).toBeCloseTo(split!.total, 10);
      expect(split!.income).toBeGreaterThan(0);
      expect(snapshot.quality.reconciliationDiff).toBeLessThan(0.01);
      expect(book.totalArs).toBeCloseTo(snapshot.nav!, 2);
    }
    const inPesos = run(events, "ARS").returns;
    expect(inPesos.split!.fx).toBeGreaterThan(0);
    const real = run(events, "REAL_CER").returns;
    const inflation = 1.001 ** (DATES.length - 1 - 3);
    expect(1 + real.twr!.cumulativeReturn!).toBeCloseTo((1 + inPesos.twr!.cumulativeReturn!) / inflation, 8);
  });

  it("sin depósitos no inventa uno: con caja no hay retorno y sin caja sí", () => {
    const events = [trade("BUY", 5, 1000), trade("SELL", 30, 400)];
    const full = run(events, "ARS");
    expect(full.returns.problem).toBe("cash_negative");
    expect(full.returns.twr).toBeNull();
    expect(full.snapshot.quality.negativeCashAccounts).toHaveLength(1);

    const invested = run(events, "ARS", "invested_only");
    expect(invested.returns.problem).toBeNull();
    expect(invested.returns.twr!.cumulativeReturn).toBeCloseTo(growth(ggal, 5), 10);
    expect(invested.book.totalArs).toBeCloseTo(600 * ggal.at(-1)!, 4);
  });

  it("la TIR de los aportes usa los depósitos, no las compras, y respeta las ventanas cortas", () => {
    const long = run([deposit(5, 1000 * ggal[5]), trade("BUY", 5, 1000)], "ARS").returns.xirr!;
    const days = (Date.parse(LAST) - Date.parse(DATES[5])) / 86_400_000;
    expect(long.status).toBe("ok");
    expect(long.rate).toBeCloseTo((1 + growth(ggal, 5)) ** (365 / days) - 1, 5);
    const from = DATES.length - 8;
    expect(run([deposit(from, 1000 * ggal[from]), trade("BUY", from, 1000)], "ARS").returns.xirr!.status).toBe("too_short");
  });

  it("una caución devenga todos los días y no se mide como aporte", () => {
    const open = ev(DATES[6], { type: "CAUCION_OPEN", caucionId: "c", principal: 1_000_000, tnaPct: 36.5, termDays: 30, maturityDate: DATES[28], expectedGrossInterest: 30_000 });
    const { returns, snapshot, book } = run([deposit(5, 1_000_000 + 1000 * ggal[5]), trade("BUY", 5, 1000), open], "ARS");
    const day = returns.twr!.days.find((d) => d.date === DATES[7])!;
    expect(day.externalFlow).toBe(0);
    expect(returns.split!.income).toBeGreaterThan(0);
    expect(book.holdings.some((h) => h.cashKind === "caucion")).toBe(true);
    expect(snapshot.quality.reconciliationDiff).toBeLessThan(0.01);
  });

  it("en IPC mide solo meses enteros publicados", () => {
    const events = [deposit(2, 1000 * ggal[2]), trade("BUY", 2, 1000)];
    expect(run(events, "REAL_IPC").returns.real!.value).toBeNull();
    const { real } = run(events, "REAL_IPC", "full", [["2026-07-31", 2], ["2026-08-31", 3]]).returns;
    const [july, august] = ["2026-07", "2026-08"].map((m) => DATES.findLastIndex((d) => d.startsWith(m)));
    expect(real!.from).toBe(DATES[july]);
    expect(real!.to).toBe(DATES[august]);
    expect(real!.value).toBeCloseTo(ggal[august] / ggal[july] / 1.03 - 1, 10);
  });

  it("la caja negativa achica el total, pero no agranda el peso de los activos", () => {
    const { book, snapshot } = run([trade("BUY", 5, 1000)], "ARS");
    expect(book.totalArs).toBeLessThan(book.ownedArs);
    expect(book.holdings.find((h) => h.symbol === "GGAL")!.weightPct).toBeCloseTo(100, 10);
    expect(book.holdings.find((h) => h.holdingClass === "cash")!.weightPct).toBe(0);
    expect(knownTotalArs(snapshot, book)).toBe(book.totalArs);
  });

  it("sin el precio de ningún activo no hay total, aunque la caja se sepa", () => {
    const { book, snapshot } = run([deposit(5, 2000 * ggal[5]), trade("BUY", 5, 1000)], "ARS");
    const unpriced = { ...book, holdings: book.holdings.map((h) => (h.holdingClass === "cash" ? h : { ...h, price: null, valueArs: 0 })) };
    expect(knownTotalArs(snapshot, unpriced)).toBeNull();
    expect(knownTotalArs({ ...snapshot, nav: null }, book)).toBeNull();
  });

  it("cada base usa su tasa sin riesgo, y sin esa tasa no hay ratios", () => {
    const { daily } = run([deposit(5, 1000 * ggal[5]), trade("BUY", 5, 1000)], "ARS").returns;
    const ust = { dates: DATES, rates: DATES.map((_, i) => (i % 2 === 0 ? 0.03 : 0.05)) };
    expect(riskAdjusted("ARS", daily, panel, null).riskFree).toBe("TAMAR de cada rueda");
    expect(riskAdjusted("MEP", daily, panel, ust).riskFree).toMatch(/^Tesoro de EE\.UU\. a 3 meses de cada rueda, (3,9|4,0)\d% en promedio$/);
    // Sin la tasa de las últimas ruedas no se estira la anterior.
    expect(riskAdjusted("MEP", daily, panel, { dates: DATES.slice(0, 7), rates: DATES.slice(0, 7).map(() => 0.04) }).metrics).toBeNull();
    expect(riskAdjusted("REAL_CER", daily, panel, null).riskFree).toBe("0% real");
    expect(riskAdjusted("CCL", daily, panel, null).metrics).toBeNull();
    const withoutTamar = buildReturnPanel({ ...history, rates: { ...history.rates, tamar: DATES.map(() => null) } });
    expect(riskAdjusted("ARS", daily, withoutTamar, null).metrics).toBeNull();
    // Menos de 60 ruedas: no alcanzan para un ratio.
    expect(daily.length).toBeLessThan(60);
    expect(riskAdjusted("REAL_CER", daily, panel, null).metrics!.sampleStatus).toBe("insufficient");
  });
});
