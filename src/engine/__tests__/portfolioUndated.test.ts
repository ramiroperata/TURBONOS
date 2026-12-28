import { describe, expect, it } from "vitest";
import bondsCatalogData from "@/data/bonds_catalog.json";
import remDefaultsData from "@/data/rem_defaults.json";
import { createGlobalFromRem, valuateCatalog } from "@/engine/dcfEngine";
import { buildPortfolioBook, isPositionOf } from "@/engine/portfolio/book";
import { cashLinesOf, deriveSystemEvents, valuePortfolio } from "@/engine/portfolio/portfolioState";
import { buildRadarEvents } from "@/engine/portfolio/radar";
import { buildUnifiedBook } from "@/engine/portfolio/unifiedLedger";
import { computePortfolioCashflowCalendar } from "@/engine/portfolioCashflowEngine";
import { computePortfolioLedgerAnalytics } from "@/engine/portfolioEngine";
import { instantsFrom, legacyToEvents, planLegacyChange, projectLegacy, type AdapterContext } from "@/lib/portfolio/eventAdapters";
import type { PortfolioEvent } from "@/types/portfolioV2";
import type { BondCatalogItem, LiveFxSnapshot, MarketQuote, PortfolioPosition, RemDefaults } from "@/types/turbonos";

const REM = remDefaultsData as unknown as RemDefaults;
const CATALOG = bondsCatalogData.bonds as unknown as BondCatalogItem[];
const [MEP, CCL] = [1_500, 1_560];
const LOADED = "2026-12-21";

const ctx = (todayISO: string, accountId = "a"): AdapterContext =>
  ({ portfolioId: "p", accountId, todayISO, catalog: new Map(CATALOG.map((b) => [b.ticker, b])), source: "manual", batchId: null, nextInstant: instantsFrom(new Date(`${todayISO}T12:00:00.000Z`)) });
const lists = (positions: PortfolioPosition[]) => ({ positions, trades: [], assets: { positions: [], trades: [], incomes: [] } });
const undated = (ticker: string, species: PortfolioPosition["species"], nominalVN: number, avgCostPrice: number, accountId = "a") =>
  legacyToEvents(lists([{ id: `${ticker}-${accountId}`, ticker, species, nominalVN, avgCostPrice }]), ctx(LOADED, accountId)).events;
const dated = (ticker: string, species: PortfolioPosition["species"], nominalVN: number, pricePer100: number) =>
  legacyToEvents({ ...lists([]), trades: [{ id: "t", date: LOADED, side: "BUY", ticker, species, nominalVN, pricePer100, feePct: 0, fxMepAtTrade: MEP, fxCclAtTrade: CCL }] }, ctx(LOADED)).events;

function run(events: PortfolioEvent[], dateISO: string, prices: Record<string, number>) {
  const quotes = Object.fromEntries(Object.entries(prices).map(([ticker, p]): [string, MarketQuote] => [ticker, { ticker, bid: p, ask: p, last: p, mid: p, volume: 1_000 }]));
  const { trades, positions, assets } = projectLegacy(events);
  const held = new Set([...trades, ...positions].map((t) => t.ticker));
  const catalog = CATALOG.filter((b) => held.has(b.ticker));
  const valuations = valuateCatalog({
    catalog,
    rem: REM,
    globalScenario: createGlobalFromRem(REM),
    overridesByTicker: {},
    quotes,
    priceMode: "mid",
    valuationDateISO: dateISO,
    usdPriceBasis: "mep",
  });
  const liveFx = { mep: MEP, ccl: CCL } as LiveFxSnapshot;
  const ledger = computePortfolioLedgerAnalytics({ trades, legacyPositions: positions, valuations, quotes, liveFx, valuationDateISO: dateISO });
  const derived = deriveSystemEvents({ events, collected: ledger.collectedCashflows, adjustments: [], todayISO: dateISO });
  const unified = buildUnifiedBook([...events, ...derived], dateISO);
  const book = buildPortfolioBook({ ledger, trades, valuations, quotes, assets, assetQuotes: {}, funds: {}, cashLines: cashLinesOf(unified.cash), liveFx, officialFx: null, dateISO });
  const radar = buildRadarEvents({ book, catalog, events: [], actionsOf: () => [], todayISO: dateISO, days: 30 });
  const calendar = computePortfolioCashflowCalendar({ trades, legacyPositions: positions, valuations, todayDate: dateISO });
  return { book, ledger, unified, radar, calendar, diff: valuePortfolio(unified, book, null).quality.reconciliationDiff };
}

describe("una tenencia sin fecha de compra", () => {
  it("cobra el cupón de AL30 desde el día en que se cargó", () => {
    // Registro el 8/1/2027, pago el 11/1.
    const prices = { AL30D: 52 };
    for (const events of [undated("AL30", "mep", 1_000, 60), dated("AL30", "mep", 1_000, 60)]) {
      const r = run(events, "2027-01-08", prices);
      const [pending] = r.ledger.collectedCashflows;
      expect(pending).toMatchObject({ paymentDate: "2027-01-11", pendingPayment: true, nominalHeld: 1_000 });
      expect(r.unified.cash.receivables.reduce((s, x) => s + x.netAmount, 0)).toBeCloseTo(pending.totalAmount, 9);
      // Lo que vale el bono más lo que falta cobrar.
      const paidForInCash = events[0].type === "BUY" ? 600 * MEP : 0;
      expect(r.book.totalArs + paidForInCash).toBeCloseTo((520 + pending.totalAmount) * MEP, 4);
      expect(r.diff).toBeLessThan(0.01);
    }
  });

  it("no cobra lo que se registró antes de cargarla", () => {
    const events = legacyToEvents(lists([{ id: "x", ticker: "AL30", species: "mep", nominalVN: 1_000 }]), ctx("2027-01-12")).events;
    expect(run(events, "2027-01-20", { AL30D: 52 }).ledger.collectedCashflows).toEqual([]);
  });

  it("una letra vence: queda la plata y no la tenencia", () => {
    const r = run(undated("S29E7", "ars", 1_000_000, 108), "2027-02-01", {});
    expect(r.book.holdings.filter((h) => h.holdingClass !== "cash")).toEqual([]);
    expect(r.book.totalArs).toBeCloseTo(1_116_800, 0);
    expect(r.diff).toBeLessThan(0.01);
  });

  it("corregir el costo no cambia desde cuándo cobra", () => {
    const events = undated("AL30", "mep", 1_000, 60);
    const [saved] = projectLegacy(events).positions;
    expect(saved.asOfISO).toBe(LOADED);
    const edited = [...events, ...planLegacyChange(events, lists([{ ...saved, avgCostPrice: 55 }]), ctx("2027-01-20"))];
    expect(run(edited, "2027-01-20", { AL30D: 52 }).ledger.collectedCashflows).toHaveLength(1);
  });

  it("en dos cuentas suma las dos", () => {
    const r = run([...undated("AL30", "mep", 1_000, 60), ...undated("AL30", "mep", 500, 50, "b")], "2026-12-23", { AL30D: 60 });
    const [holding] = r.book.holdings;
    expect(holding.quantity).toBe(1_500);
    expect(holding.costUsd).toBeCloseTo(850, 6);
    const events = [...undated("AL30", "mep", 1_000, 60), ...undated("AL30", "mep", 500, 50, "b"), ...undated("AL30", "ccl", 10, 50)];
    expect(projectLegacy(events).positions.filter((p) => isPositionOf(holding, p)).map((p) => p.nominalVN).sort((x, y) => x - y)).toEqual([500, 1_000]);
    expect(r.diff).toBeLessThan(0.01);
  });
});

describe("costo en una sola de las dos cuentas", () => {
  it("no compara el valor de todo con el costo de una parte", () => {
    const [bare] = legacyToEvents(lists([{ id: "b", ticker: "AL30", species: "mep", nominalVN: 500 }]), ctx(LOADED, "b")).events;
    const [holding] = run([...undated("AL30", "mep", 1_000, 60), bare], "2026-12-23", { AL30D: 60 }).book.holdings;
    expect(holding.quantity).toBe(1_500);
    expect(holding.pnlUsd).toBeNull();
  });
});

describe("entre el registro y el pago", () => {
  it.each([
    ["el día del registro", "2027-01-08"],
    ["el fin de semana", "2027-01-10"],
  ])("Resumen, Radar y Cobros muestran el mismo pago: %s", (_, dateISO) => {
    for (const events of [undated("AL30", "mep", 1_000, 60), dated("AL30", "mep", 1_000, 60)]) {
      const r = run(events, dateISO, { AL30D: 52 });
      const [next] = r.ledger.upcomingCashflows;
      expect(next.date).toBe("2027-01-11");
      expect(next.totalAmount).toBeCloseTo(r.calendar.events[0].totalAmount, 9);
      expect(r.calendar.events[0].paymentDate).toBe("2027-01-11");
      expect(r.radar.filter((e) => e.kind === "payment").map((e) => [e.date, e.amount?.value])).toEqual([["2027-01-11", next.totalAmount]]);
    }
  });

  it("vendido después del registro, el pago sigue siendo de quien lo tenía", () => {
    const events = [
      ...dated("AL30", "mep", 1_000, 60),
      ...legacyToEvents({ ...lists([]), trades: [{ id: "v", date: "2027-01-08", side: "SELL", ticker: "AL30", species: "mep", nominalVN: 1_000, pricePer100: 52, feePct: 0, fxMepAtTrade: MEP, fxCclAtTrade: CCL, settlementTerm: "24H" }] }, ctx("2027-01-08")).events,
    ];
    const r = run(events, "2027-01-10", { AL30D: 52 });
    expect(r.ledger.upcomingCashflows).toHaveLength(1);
    expect(r.ledger.upcomingCashflows[0]).toMatchObject({ date: "2027-01-11" });
  });
});
