import { describe, expect, it } from "vitest";
import bondsData from "@/data/bonds_catalog.json";
import { assessImpact } from "@/engine/calendar/impact";
import { score } from "@/engine/calendar/profiles";
import { tagHoldings } from "@/engine/portfolio/allocation";
import { buildRadarEvents, evaluateRules, RULE_LIMITS, type RadarInput, type RuleId, type RulesInput } from "@/engine/portfolio/radar";
import { buildReturnPanel } from "@/engine/portfolio/returnPanel";
import { allocationReference } from "@/lib/portfolio/allocationReference";
import { companyOf } from "@/lib/portfolio/assetInfo";
import type { CalendarEvent, InstrumentTag } from "@/types/calendar";
import type { BookHolding, FeedKey, HoldingClass, PortfolioBook, PortfolioHistoryResponse } from "@/types/portfolio";
import type { BondCatalogItem, PortfolioCashflowItem } from "@/types/turbonos";

const TODAY = "2026-12-27";
const SESSION = "2026-12-23";
const catalog = bondsData.bonds as unknown as BondCatalogItem[];

const holding = (holdingClass: HoldingClass, symbol: string, valueArs: number, extra: Partial<BookHolding> = {}) =>
  ({
    key: `${holdingClass}:${symbol}`,
    holdingClass,
    symbol,
    name: symbol,
    familyLabel: holdingClass,
    species: holdingClass === "bond" || holdingClass === "on" ? "ARS" : null,
    currency: "ARS",
    price: 1,
    quantity: 1,
    valueArs,
    weightPct: 0,
    dayChangePct: null,
    tradedArs: null,
    feedKey: null,
    maturityDate: null,
    ...extra,
  }) as BookHolding;

function bookOf(holdings: BookHolding[], cashflows: PortfolioCashflowItem[] = [], mep: number | null = 1000) {
  const total = holdings.reduce((s, h) => s + h.valueArs, 0);
  return {
    holdings: holdings.map((h) => ({ ...h, weightPct: total > 0 ? (h.valueArs / total) * 100 : 0 })),
    ledger: { upcomingCashflows: cashflows },
    fx: { mep, ccl: mep, official: mep },
    dateISO: SESSION,
  } as unknown as PortfolioBook;
}

const cashflow = (date: string, ticker: string, totalAmount: number, currency: "ARS" | "USD" = "USD"): PortfolioCashflowItem => ({
  date,
  ticker,
  currency,
  couponAmount: totalAmount,
  principalAmount: 0,
  totalAmount,
});

const calendarEvent = (id: string, date: string, instruments: InstrumentTag[], extra: Partial<CalendarEvent> = {}): CalendarEvent => ({
  id,
  title: id,
  description: "",
  category: "MACRO",
  subcategory: "Inflación",
  org: "INDEC",
  date,
  time: "16:00",
  instruments,
  markets: [],
  operational: null,
  relevance: "Mueve el ajuste.",
  impact: assessImpact(score(0, 3, 2, 3, 3), instruments),
  confirmation: "CONFIRMADO",
  source: { name: "INDEC", url: "https://www.indec.gob.ar" },
  checkedAt: TODAY,
  history: [],
  ...extra,
});

const radar = (book: PortfolioBook, extra: Partial<RadarInput> = {}) =>
  buildRadarEvents({ book, catalog, events: [], actionsOf: () => [], todayISO: TODAY, days: 30, ...extra });

describe("radar: lo que viene", () => {
  it("muestra los cobros propios dentro del plazo, con su monto y cuánto pesa el bono", () => {
    const book = bookOf(
      [holding("bond", "AL30", 60), holding("bond", "GD35", 40)],
      [cashflow("2027-01-11", "AL30", 500), cashflow(TODAY, "GD35", 100), cashflow("2027-07-12", "GD35", 100)]
    );
    const [only, ...rest] = radar(book);
    expect(rest).toEqual([]);
    expect(only).toMatchObject({ kind: "payment", title: "Paga AL30", amount: { value: 500, currency: "USD" }, weightPct: 60 });
    expect(radar(book, { days: 365 })).toHaveLength(2);
  });

  it("distingue el vencimiento de un cupón", () => {
    const bond = catalog.find((b) => b.type === "FIXED" && b.maturityDate > TODAY)!;
    const events = radar(bookOf([holding("bond", bond.ticker, 1)], [cashflow(bond.maturityDate, bond.ticker, 9, "ARS")]), { days: 4000 });
    expect(events.find((e) => e.kind === "maturity")).toMatchObject({ title: `Vence ${bond.ticker}`, date: bond.maturityDate });
  });

  it("avisa el put de un bono que se tiene", () => {
    const bond = catalog.find((b) => b.embeddedPut && b.embeddedPut.date > TODAY)!;
    expect(radar(bookOf([holding("bond", bond.ticker, 1)]), { days: 4000 }).map((e) => e.kind)).toContain("put");
    expect(radar(bookOf([holding("bond", "AL30", 1)]), { days: 4000 }).map((e) => e.kind)).not.toContain("put");
  });

  it("del calendario deja lo que toca a la cartera y puede moverla", () => {
    const cer = catalog.find((b) => b.type === "CER")!.ticker;
    const book = bookOf([holding("bond", cer, 30), holding("stock", "GGAL", 70)]);
    const low = assessImpact(score(0, 1, 0, 0, 0), ["CER"]);
    const events = radar(book, {
      events: [
        calendarEvent("ipc", "2027-01-14", ["CER"]),
        calendarEvent("menor", "2027-01-14", ["CER"], { impact: low }),
        calendarEvent("ajeno", "2027-01-14", ["BOPREAL"]),
        calendarEvent("cancelado", "2027-01-14", ["CER"], { confirmation: "CANCELADO" }),
        calendarEvent("pago", "2027-01-14", ["CER"], { category: "PAGOS" }),
        calendarEvent("balances", "2027-01-12", ["Acciones"], { category: "CORPORATIVO", subcategory: "Balances", impact: low, confirmation: "ESTIMADO" }),
      ],
    });
    expect(events.map((e) => e.id)).toEqual(["balances", "ipc"]);
    expect(events[0]).toMatchObject({ symbols: ["GGAL"], weightPct: 70, isTentative: true });
    expect(events[1]).toMatchObject({ symbols: [cer], weightPct: 30, isTentative: false });
  });

  it("avisa un split ya anunciado y no uno pasado", () => {
    const key = "stocks:GGAL" as FeedKey;
    const book = bookOf([holding("stock", "GGAL", 1, { feedKey: key })]);
    const source = { name: "CNV", url: "https://www.cnv.gov.ar" };
    const events = radar(book, {
      actionsOf: () => [
        { key, date: "2026-08-03", kind: "split", factor: 0.1, source },
        { key, date: "2027-01-05", kind: "split", factor: 0.5, source },
      ],
    });
    expect(events.map((e) => [e.kind, e.date])).toEqual([["corporateAction", "2027-01-05"]]);
  });
});

/** Una serie que sube y baja 1% por rueda, y termina en `SESSION`. */
function panelOf(key: string, sessions: number) {
  const dates = Array.from({ length: sessions }, (_, i) => new Date(Date.parse(SESSION) - (sessions - 1 - i) * 86_400_000).toISOString().slice(0, 10));
  const prices = dates.map((_, i) => (i % 2 === 0 ? 100 : 101));
  const nulls = dates.map(() => null);
  return buildReturnPanel({
    dates,
    prices: { [key]: prices },
    payments: {},
    lastTrades: {},
    fx: { mep: nulls, ccl: nulls, official: nulls },
    cer: nulls,
    missing: [],
  } as unknown as PortfolioHistoryResponse);
}

const rules = (book: PortfolioBook, extra: Partial<RulesInput> = {}) => {
  const list = evaluateRules({ book, rows: tagHoldings(book.holdings, allocationReference(catalog, SESSION)), panel: null, companyOf, pendingOf: () => null, todayISO: TODAY, ...extra });
  return (id: RuleId) => list.find((r) => r.id === id)!;
};

describe("radar: reglas", () => {
  it("suma el grupo económico entre clases y no cuenta al Tesoro como empresa", () => {
    const rule = rules(bookOf([holding("bond", "AL30", 70), holding("stock", "YPFD", 15), holding("stock", "METR", 15)]))("group");
    expect(rule.hits).toHaveLength(1);
    expect(rule.hits[0].value).toBeCloseTo(30, 9);
  });

  it("el umbral es estricto: justo en el límite no se cumple", () => {
    const at = RULE_LIMITS.positionPct;
    const book = bookOf([holding("stock", "GGAL", at), holding("stock", "YPFD", at + 1), holding("cash", "ARS", 100 - 2 * at - 1)]);
    expect(rules(book)("position").hits.map((h) => h.label)).toEqual(["YPFD"]);
  });

  it("los cobros en dólares van al MEP, y sin MEP no se revisan", () => {
    const flows = [cashflow("2027-01-11", "AL30", 0.02)];
    expect(rules(bookOf([holding("bond", "AL30", 100)], flows))("payments").hits[0].value).toBeCloseTo(20, 9);
    const noFx = rules(bookOf([holding("bond", "AL30", 100)], flows, null))("payments");
    expect(noFx.hits).toEqual([]);
    expect(noFx.unread).toHaveLength(1);
  });

  it("sin volumen no dice que se vende fácil", () => {
    const rule = rules(bookOf([holding("stock", "GGAL", 100, { tradedArs: 10 }), holding("stock", "YPFD", 100)]))("exit");
    expect(rule.hits).toEqual([{ label: "GGAL", value: 50 }]);
    expect(rule.unread).toEqual(["YPFD"]);
  });

  it("mide el movimiento contra las ruedas anteriores, y avisa si la historia es corta", () => {
    const key = "stocks:GGAL";
    const book = (dayChangePct: number) => bookOf([holding("stock", "GGAL", 100, { feedKey: key as FeedKey, dayChangePct })]);
    expect(rules(book(-8), { panel: panelOf(key, 80) })("move").hits).toMatchObject([{ label: "GGAL", value: -8 }]);
    expect(rules(book(1), { panel: panelOf(key, 80) })("move")).toMatchObject({ hits: [], unread: [] });
    expect(rules(book(-8), { panel: panelOf(key, 20) })("move")).toMatchObject({ hits: [], unread: ["GGAL"] });
    expect(rules(book(-8))("move").unread).toEqual(["GGAL"]);
  });

  it("nombra la venta de control sin cerrar solo si se tiene la empresa", () => {
    const pendingOf = (company: string) => (company === "MetroGAS" ? { text: "de YPF a Edenor", url: "https://x" } : null);
    const metro = rules(bookOf([holding("stock", "METR", 1)]), { pendingOf });
    expect(metro("control").hits).toHaveLength(1);
    expect(rules(bookOf([holding("stock", "GGAL", 1)]), { pendingOf })("control").hits).toEqual([]);
  });

  it("sin precio, una regla queda sin revisar y el aviso no dice 0%", () => {
    const book = bookOf([holding("stock", "METR", 0, { price: null }), holding("bond", "AL30", 0, { price: null })], [cashflow("2027-01-11", "AL30", 5)]);
    const read = rules(book, { pendingOf: () => ({ text: "venta", url: "https://x" }) });
    for (const id of ["group", "position", "payments", "exit", "move"] as const) expect(read(id).unread, id).toEqual(["METR", "AL30"]);
    expect(read("control").hits.map((h) => h.label)).toEqual(["MetroGAS"]);
    expect(radar(book)[0]).toMatchObject({ title: "Paga AL30", weightPct: null });
  });
});
