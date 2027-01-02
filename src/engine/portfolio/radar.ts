/**
 * Radar de la cartera: qué viene para lo que se tiene. Sin modelos ni recomendaciones: cada aviso sale de una
 * fecha conocida.
 */
import { addDays } from "@/engine/calendar/dates";
import { impactRank } from "@/engine/calendar/impact";
import { FAMILY_TAG } from "@/engine/calendar/profiles";
import { decisionName, paperOf, pendingReviews, type DecisionEvent } from "@/engine/portfolio/rationale";
import { adjustFollowingBusinessDay } from "@/lib/calendarAR";
import type { CalendarEvent, InstrumentTag } from "@/types/calendar";
import type { CorporateUpcomingItem } from "@/types/corporateRadar";
import type { CorporateAction } from "@/types/equityData";
import type { BookHolding, FeedKey, PortfolioBook } from "@/types/portfolio";
import type { PortfolioEvent } from "@/types/portfolioV2";
import type { BondCatalogItem } from "@/types/turbonos";

export type RadarEventKind = "payment" | "maturity" | "put" | "corporateAction" | "balance" | "dividend" | "calendar" | "review";

export interface RadarEvent {
  id: string;
  kind: RadarEventKind;
  date: string;
  /** Hora de Buenos Aires. null si no se sabe o no aplica. */
  time: string | null;
  title: string;
  /** Lo que se cobra. null: no es un cobro. */
  amount: { value: number; currency: "ARS" | "USD" } | null;
  /** Qué cambia para operar o cobrar. */
  note: string | null;
  /** Tenencias a las que toca, y cuánto pesan en la cartera, en %. null: ninguna tiene precio. */
  symbols: string[];
  weightPct: number | null;
  isTentative: boolean;
  source: { name: string; url: string | null } | null;
  /** La operación que se dejó para revisar. */
  decision?: DecisionEvent;
}

/** Con qué etiqueta del calendario se cruza una tenencia. null: el calendario no la sigue. */
export function instrumentTagOf(h: BookHolding, bonds: ReadonlyMap<string, Pick<BondCatalogItem, "type">>): InstrumentTag | null {
  switch (h.holdingClass) {
    case "bond": {
      const bond = bonds.get(h.symbol);
      return bond ? FAMILY_TAG[bond.type] : null;
    }
    case "on":
      return "ONs";
    case "stock":
      return "Acciones";
    case "cedear":
      return "CEDEARs";
    default:
      return null;
  }
}

const touched = (list: readonly BookHolding[]) => ({
  symbols: [...new Set([...list].sort((a, b) => b.valueArs - a.valueArs).map((h) => h.symbol))],
  weightPct: list.some((h) => h.valueArs > 0) ? list.reduce((s, h) => s + h.weightPct, 0) : null,
});

/** Se tiene y no se puede valuar: no pesa en la cuenta, pero sigue siendo de la cartera. */
const isUnpriced = (h: BookHolding) => h.holdingClass !== "cash" && h.quantity > 0 && !(h.valueArs > 0);

/** Del calendario general, lo que obliga a hacer algo o suele mover precios. Los pagos salen del libro, con su monto. */
const isWorthShowing = (e: CalendarEvent) =>
  e.confirmation !== "CANCELADO" && e.category !== "PAGOS" && (e.category === "MERCADO" || e.subcategory === "Balances" || impactRank(e.impact.level) >= impactRank("ALTO"));

/** Lo que se tiene y puede verse tocado por algo: todo menos el efectivo, también lo que no tiene precio. */
export const heldAssets = (holdings: readonly BookHolding[]) => holdings.filter((h) => h.holdingClass !== "cash" && (h.valueArs > 0 || isUnpriced(h)));

/** A qué tenencias toca un evento del calendario, y cuánto pesan. null: a ninguna. */
export function touchedBy(
  e: Pick<CalendarEvent, "tickers" | "instruments">,
  held: readonly BookHolding[],
  bonds: ReadonlyMap<string, Pick<BondCatalogItem, "type">>
): { symbols: string[]; weightPct: number | null } | null {
  const tickers = new Set(e.tickers ?? []);
  const affected = held.filter((h) => {
    const tag = instrumentTagOf(h, bonds);
    return tickers.has(h.symbol) || (tag !== null && e.instruments.includes(tag));
  });
  return affected.length > 0 ? touched(affected) : null;
}

export interface RadarInput {
  book: Pick<PortfolioBook, "holdings" | "ledger">;
  catalog: readonly BondCatalogItem[];
  /** Eventos del calendario. Vacío si no llegó. */
  events: readonly CalendarEvent[];
  actionsOf: (key: FeedKey) => readonly CorporateAction[];
  /** Próximos balances (CNV/SEC) y dividendos locales verificados, opcionales. */
  corporateUpcoming?: readonly CorporateUpcomingItem[];
  /** El libro: de ahí salen las operaciones que se dejaron para revisar. */
  ledgerEvents?: readonly PortfolioEvent[];
  todayISO: string;
  days: number;
}

export function buildRadarEvents({ book, catalog, events, actionsOf, corporateUpcoming = [], ledgerEvents = [], todayISO, days }: RadarInput): RadarEvent[] {
  const untilISO = addDays(todayISO, days);
  const inRange = (iso: string) => iso > todayISO && iso <= untilISO;
  const bonds = new Map(catalog.map((b) => [b.ticker, b]));
  const held = heldAssets(book.holdings);
  const of = (symbol: string) => touched(held.filter((h) => h.symbol === symbol && h.species !== null));

  const payments = book.ledger.upcomingCashflows.flatMap((c): RadarEvent[] => {
    if (!inRange(c.date) || !(c.totalAmount > 0)) return [];
    const bond = bonds.get(c.ticker);
    const matures = bond !== undefined && c.date >= bond.maturityDate;
    return [
      {
        id: `cobro-${c.ticker}-${c.date}-${c.currency}`,
        kind: matures ? "maturity" : "payment",
        date: c.date,
        time: null,
        title: matures ? `Vence ${c.ticker}` : `Paga ${c.ticker}`,
        amount: { value: c.totalAmount, currency: c.currency },
        note: matures ? "Es el último pago: el capital queda sin invertir." : null,
        ...of(c.ticker),
        isTentative: false,
        source: null,
      },
    ];
  });

  const puts = [...new Set(held.map((h) => h.symbol))].flatMap((symbol): RadarEvent[] => {
    const put = bonds.get(symbol)?.embeddedPut;
    const date = put ? adjustFollowingBusinessDay(put.date) : null;
    if (!put || !date || !inRange(date)) return [];
    return [
      {
        id: `put-${symbol}`,
        kind: "put",
        date,
        time: null,
        title: `Put de ${symbol}`,
        amount: null,
        note: "Hay que decidir si se ejerce. Mirá en el prospecto con cuántos días hay que avisar.",
        ...of(symbol),
        isTentative: false,
        source: null,
      },
    ];
  });

  const actions = held.flatMap((h): RadarEvent[] =>
    h.feedKey === null || h.species !== null
      ? []
      : actionsOf(h.feedKey)
          .filter((a) => inRange(a.date))
          .map((a) => ({
            id: `accion-${a.key}-${a.date}`,
            kind: "corporateAction",
            date: a.date,
            time: null,
            title: a.kind === "ratio" ? `Cambia el ratio de ${h.symbol}` : a.kind === "stock_dividend" ? `Dividendo en acciones de ${h.symbol}` : a.kind === "split" ? `Split de ${h.symbol}` : `Ajuste del precio de ${h.symbol}`,
            amount: null,
            note: "Cambian la cantidad y el precio, no el valor.",
            ...touched([h]),
            isTentative: false,
            source: a.source,
          }))
  );

  const corporate = corporateUpcoming.flatMap((u): RadarEvent[] => {
    if (!inRange(u.date)) return [];
    const symbolSet = new Set(u.symbols);
    const affected = held.filter((h) => symbolSet.has(h.symbol));
    if (affected.length === 0) return [];
    const matched = touched(affected);
    const primarySymbol = matched.symbols[0] ?? u.issuerName;
    const title =
      u.kind === "balance"
        ? `Balance de ${u.issuerName}`
        : u.kind === "dividend_ex"
          ? `Fecha ex dividendo de ${primarySymbol}`
          : `Paga dividendo ${primarySymbol}`;
    return [
      {
        id: u.id,
        kind: u.kind === "balance" ? "balance" : "dividend",
        date: u.date,
        time: null,
        title,
        amount: null,
        note: u.detail,
        ...matched,
        isTentative: u.isEstimated,
        source: { name: u.source, url: u.url },
      },
    ];
  });

  const agenda = events.flatMap((e): RadarEvent[] => {
    if (!isWorthShowing(e) || !inRange(e.date)) return [];
    const affected = touchedBy(e, held, bonds);
    if (!affected) return [];
    return [
      {
        id: e.id,
        kind: "calendar",
        date: e.date,
        time: e.time,
        title: e.title,
        amount: null,
        note: e.operational ?? e.relevance,
        ...affected,
        isTentative: e.confirmation !== "CONFIRMADO",
        source: e.source,
      },
    ];
  });

  // Lo que pasó de fecha sigue hasta que se cambia: es lo único de esta lista que puede ser de antes de hoy.
  const reviews = pendingReviews(ledgerEvents, new Set(held.map((h) => h.symbol)), untilISO).map(
    ({ event, date }): RadarEvent => ({
      id: `revision-${event.id}`,
      kind: "review",
      date,
      time: null,
      title: `Revisar la ${decisionName(event)}`,
      amount: null,
      note: null,
      ...touched(held.filter((h) => h.symbol === paperOf(event))),
      isTentative: false,
      source: null,
      decision: event,
    })
  );

  // Dos especies de un mismo papel comparten el aviso.
  const unique = new Map([...payments, ...puts, ...actions, ...corporate, ...agenda, ...reviews].map((e) => [e.id, e]));
  return [...unique.values()].sort((a, b) => a.date.localeCompare(b.date) || (a.time ?? "99").localeCompare(b.time ?? "99") || (b.weightPct ?? 0) - (a.weightPct ?? 0));
}
