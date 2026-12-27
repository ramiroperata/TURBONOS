/**
 * Radar de la cartera: qué viene para lo que se tiene y qué reglas fijas se cumplen hoy. Sin modelos ni
 * recomendaciones: cada aviso sale de una fecha conocida o de un umbral escrito acá, y dice cuál es.
 */
import { addDays } from "@/engine/calendar/dates";
import { impactRank } from "@/engine/calendar/impact";
import { FAMILY_TAG } from "@/engine/calendar/profiles";
import type { TaggedHolding } from "@/engine/portfolio/allocation";
import { exitRows } from "@/engine/portfolio/liquidity";
import { nativeReturns, type ReturnPanel } from "@/engine/portfolio/returnPanel";
import { stdev } from "@/engine/portfolio/stats";
import { adjustFollowingBusinessDay } from "@/lib/calendarAR";
import type { CalendarEvent, InstrumentTag } from "@/types/calendar";
import type { CorporateAction } from "@/types/equityData";
import type { BookHolding, FeedKey, PortfolioBook } from "@/types/portfolio";
import type { BondCatalogItem } from "@/types/turbonos";

// ---------------------------------------------------------------------------
// Lo que viene
// ---------------------------------------------------------------------------

export type RadarEventKind = "payment" | "maturity" | "put" | "corporateAction" | "calendar";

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

export interface RadarInput {
  book: Pick<PortfolioBook, "holdings" | "ledger">;
  catalog: readonly BondCatalogItem[];
  /** Eventos del calendario. Vacío si no llegó. */
  events: readonly CalendarEvent[];
  actionsOf: (key: FeedKey) => readonly CorporateAction[];
  todayISO: string;
  days: number;
}

export function buildRadarEvents({ book, catalog, events, actionsOf, todayISO, days }: RadarInput): RadarEvent[] {
  const untilISO = addDays(todayISO, days);
  const inRange = (iso: string) => iso > todayISO && iso <= untilISO;
  const bonds = new Map(catalog.map((b) => [b.ticker, b]));
  const held = book.holdings.filter((h) => h.holdingClass !== "cash" && (h.valueArs > 0 || isUnpriced(h)));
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

  const agenda = events.flatMap((e): RadarEvent[] => {
    if (!isWorthShowing(e) || !inRange(e.date)) return [];
    const tickers = new Set(e.tickers ?? []);
    const affected = held.filter((h) => {
      const tag = instrumentTagOf(h, bonds);
      return tickers.has(h.symbol) || (tag !== null && e.instruments.includes(tag));
    });
    if (affected.length === 0) return [];
    return [
      {
        id: e.id,
        kind: "calendar",
        date: e.date,
        time: e.time,
        title: e.title,
        amount: null,
        note: e.operational ?? e.relevance,
        ...touched(affected),
        isTentative: e.confirmation !== "CONFIRMADO",
        source: e.source,
      },
    ];
  });

  // Dos especies de un mismo papel comparten el aviso.
  const unique = new Map([...payments, ...puts, ...actions, ...agenda].map((e) => [e.id, e]));
  return [...unique.values()].sort((a, b) => a.date.localeCompare(b.date) || (a.time ?? "99").localeCompare(b.time ?? "99") || (b.weightPct ?? 0) - (a.weightPct ?? 0));
}

// ---------------------------------------------------------------------------
// Reglas
// ---------------------------------------------------------------------------

/** Umbrales propios, iguales para todas las carteras. Se muestran con cada regla. */
export const RULE_LIMITS = {
  /** % de la cartera en un solo grupo económico. */
  groupPct: 20,
  /** % de la cartera en un solo papel. */
  positionPct: 25,
  /** % de la cartera que se cobra en bonos y ONs dentro de `paymentDays`. */
  paymentsPct: 15,
  paymentDays: 90,
  /** Ruedas para vender una tenencia, tomando `volumeSharePct` de lo operado. */
  exitSessions: 5,
  volumeSharePct: 20,
  /** Cuántos desvíos de su variación diaria. */
  moveSigmas: 3,
  moveSessions: 60,
  minMoveSessions: 40,
} as const;

export type RuleId = "group" | "position" | "payments" | "exit" | "move" | "control";

export interface RuleHit {
  label: string;
  /** El número que cumple la regla, en la unidad de cada una. null: no lleva. */
  value: number | null;
  /** Solo en `move`: a cuántos desvíos equivale. Solo en `control`: qué está pendiente. */
  sigmas?: number;
  text?: string;
  url?: string;
}

export interface RuleReading {
  id: RuleId;
  hits: RuleHit[];
  /** Lo que no se pudo revisar. No es lo mismo que estar bien. */
  unread: string[];
}

export interface RulesInput {
  book: Pick<PortfolioBook, "holdings" | "ledger" | "fx" | "dateISO">;
  /** Las tenencias con valor, ya ubicadas en su emisor y su grupo. */
  rows: readonly TaggedHolding[];
  /** El emisor de una acción, una ON o un CEDEAR, tenga precio o no. */
  companyOf: (h: BookHolding) => string | null;
  panel: ReturnPanel | null;
  /** Cambio de control firmado y sin cerrar de una empresa. */
  pendingOf: (company: string) => { text: string; url: string } | null;
  todayISO: string;
}

const isCompany = (r: TaggedHolding) =>
  (r.holding.holdingClass === "on" || r.holding.holdingClass === "stock" || r.holding.holdingClass === "cedear") && !r.tags.sector.startsWith("ETF");

function weightsBy(rows: readonly TaggedHolding[], label: (r: TaggedHolding) => string): Array<[string, number]> {
  const total = rows.reduce((s, r) => s + r.holding.valueArs, 0);
  const sums = new Map<string, number>();
  for (const r of rows) sums.set(label(r), (sums.get(label(r)) ?? 0) + r.holding.valueArs);
  return [...sums].map(([name, value]): [string, number] => [name, total > 0 ? (value / total) * 100 : 0]).sort((a, b) => b[1] - a[1]);
}

const over = (weights: ReadonlyArray<[string, number]>, limit: number, allowed: ReadonlySet<string>): RuleHit[] =>
  weights.filter(([name, pct]) => allowed.has(name) && pct > limit).map(([label, value]) => ({ label, value }));

function paymentsRule({ book, rows, todayISO }: RulesInput, unpriced: string[]): RuleReading {
  const until = addDays(todayISO, RULE_LIMITS.paymentDays);
  const due = book.ledger.upcomingCashflows.filter((c) => c.date > todayISO && c.date <= until);
  if (book.fx.mep === null && due.some((c) => c.currency === "USD")) return { id: "payments", hits: [], unread: ["dólar MEP"] };
  const total = rows.reduce((s, r) => s + r.holding.valueArs, 0);
  const pct = total > 0 ? (due.reduce((s, c) => s + c.totalAmount * (c.currency === "USD" ? book.fx.mep! : 1), 0) / total) * 100 : 0;
  return { id: "payments", hits: pct > RULE_LIMITS.paymentsPct ? [{ label: "Cobros de bonos y ONs", value: pct }] : [], unread: unpriced };
}

function moveRule({ book, panel }: RulesInput): RuleReading {
  // Un papel con dos especies se lista una vez, con la que más se movió.
  const hits = new Map<string, RuleHit>();
  const unread: string[] = [];
  for (const h of book.holdings) {
    if (h.holdingClass === "cash" || h.holdingClass === "fci" || !(h.valueArs > 0 || isUnpriced(h))) continue;
    const closes = h.feedKey && panel ? panel.history.prices[h.feedKey] : undefined;
    const paysToday = h.feedKey !== null && panel?.history.payments[h.feedKey]?.some((p) => p.date === book.dateISO);
    // El día en que el precio suelta un cupón, la baja no es un movimiento.
    if (!h.feedKey || !panel || !closes || h.dayChangePct === null || paysToday) {
      unread.push(h.symbol);
      continue;
    }
    const past = nativeReturns(panel, h.feedKey)
      .filter((r, i): r is number => r !== null && panel.dates[i] < book.dateISO)
      .slice(-RULE_LIMITS.moveSessions);
    const deviation = past.length >= RULE_LIMITS.minMoveSessions ? stdev(past) : null;
    if (!deviation) {
      unread.push(h.symbol);
      continue;
    }
    const sigmas = Math.abs(h.dayChangePct / 100) / deviation;
    if (sigmas > RULE_LIMITS.moveSigmas && sigmas > (hits.get(h.symbol)?.sigmas ?? 0)) hits.set(h.symbol, { label: h.symbol, value: h.dayChangePct, sigmas });
  }
  return { id: "move", hits: [...hits.values()], unread: [...new Set(unread)] };
}

/** Las seis reglas, siempre en el mismo orden, se cumplan o no. */
export function evaluateRules(input: RulesInput): RuleReading[] {
  const { rows, panel, pendingOf, companyOf, book } = input;
  const companies = rows.filter(isCompany);
  const exits = exitRows(book.holdings, RULE_LIMITS.volumeSharePct, panel?.history.normalTurnover);
  const invested = rows.filter((r) => r.holding.holdingClass !== "cash" && r.holding.holdingClass !== "fci");
  const unpriced = [...new Set(book.holdings.filter(isUnpriced).map((h) => h.symbol))];
  return [
    { id: "group", hits: over(weightsBy(rows, (r) => r.tags.grupo), RULE_LIMITS.groupPct, new Set(companies.map((r) => r.tags.grupo))), unread: unpriced },
    { id: "position", hits: over(weightsBy(rows, (r) => r.holding.symbol), RULE_LIMITS.positionPct, new Set(invested.map((r) => r.holding.symbol))), unread: unpriced },
    paymentsRule(input, unpriced),
    {
      id: "exit",
      hits: exits.flatMap((r) => (r.sessions !== null && r.sessions > RULE_LIMITS.exitSessions ? [{ label: r.symbol, value: r.sessions }] : [])),
      unread: [...new Set([...exits.filter((r) => r.sessions === null).map((r) => r.symbol), ...unpriced])],
    },
    moveRule(input),
    {
      id: "control",
      hits: [...new Set(book.holdings.map(companyOf))].flatMap((company) => {
        const pending = company === null ? null : pendingOf(company);
        return company !== null && pending ? [{ label: company, value: null, text: pending.text, url: pending.url }] : [];
      }),
      unread: [],
    },
  ];
}
