import { describe, expect, it } from "vitest";
import bondsData from "@/data/bonds_catalog.json";
import { assessImpact } from "@/engine/calendar/impact";
import { score } from "@/engine/calendar/profiles";
import { buildRadarEvents, type RadarInput } from "@/engine/portfolio/radar";
import type { CalendarEvent, InstrumentTag } from "@/types/calendar";
import type { BookHolding, FeedKey, HoldingClass, PortfolioBook } from "@/types/portfolio";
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

  it("sin precio, el aviso no dice 0%", () => {
    const book = bookOf([holding("bond", "AL30", 0, { price: null })], [cashflow("2027-01-11", "AL30", 5)]);
    expect(radar(book)[0]).toMatchObject({ title: "Paga AL30", weightPct: null });
  });

  it("suma próximos balances y dividendos corporativos dentro del plazo con peso agregado", () => {
    const book = bookOf([holding("stock", "YPFD", 12), holding("on", "YMCIO", 8), holding("bond", "AL30", 80)]);
    const events = radar(book, {
      days: 30,
      corporateUpcoming: [
        {
          id: "bal-ypf",
          kind: "balance",
          date: "2027-01-15",
          closeISO: "2026-12-31",
          issuerName: "YPF",
          symbols: ["YPFD", "YMCIO"],
          source: "CNV",
          isLate: false,
          isEstimated: false,
          detail: "Cierre 31/12/2026",
          url: "https://www.cnv.gov.ar",
        },
        {
          id: "div-ex-ypfd",
          kind: "dividend_ex",
          date: "2027-01-20",
          closeISO: null,
          issuerName: "YPF",
          symbols: ["YPFD"],
          source: "CNV",
          isLate: false,
          isEstimated: false,
          detail: "$ 10,00 por acción",
          url: "https://aif2.cnv.gov.ar/presentations/publicview/1",
        },
        {
          id: "bal-far",
          kind: "balance",
          date: "2027-05-12",
          closeISO: "2027-03-31",
          issuerName: "YPF",
          symbols: ["YPFD"],
          source: "CNV",
          isLate: false,
          isEstimated: false,
          detail: "Fuera de rango",
          url: null,
        },
      ],
    });
    expect(events.map((e) => [e.id, e.kind, e.weightPct])).toEqual([
      ["bal-ypf", "balance", 20],
      ["div-ex-ypfd", "dividend", 12],
    ]);
    expect(events[0].title).toBe("Balance de YPF");
    expect(events[1].title).toBe("Fecha ex dividendo de YPFD");
  });
});
