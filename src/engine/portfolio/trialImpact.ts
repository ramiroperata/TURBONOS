/**
 * La cartera antes y después de una operación que todavía no se hizo, en pocas medidas: duration, moneda, cobros
 * y liquidez. Cada una sale del mismo motor que la muestra en Cartera.
 */
import { allocationBars, tagHoldings, type AllocationReference } from "@/engine/portfolio/allocation";
import { buildKeyRates } from "@/engine/portfolio/keyRates";
import { exitRows, exitSummary, type ExitRow } from "@/engine/portfolio/liquidity";
import type { ResolvedLeg, TrialCost } from "@/engine/portfolio/tradeTrial";
import { convertCurrency } from "@/engine/portfolio/unifiedLedger";
import { computePortfolioCashflowCalendar } from "@/engine/portfolioCashflowEngine";
import type { NormalTurnover } from "@/types/equity";
import type { PortfolioBook } from "@/types/portfolio";
import type { BondValuation, PortfolioCashflowEvent, PortfolioPosition, PortfolioTrade } from "@/types/turbonos";

export interface Change<T = number | null> {
  before: T;
  after: T;
}

/** Una cartera completa: la que está guardada o la copia con la operación. */
export interface TrialSide {
  book: PortfolioBook;
  trades: PortfolioTrade[];
  positions: PortfolioPosition[];
}

export interface TrialImpact {
  totalArs: Change<number>;
  /** Duration modificada de los bonos, en años. null: no hay bonos con precio. */
  duration: Change;
  /** Cuánto pierde cada familia si su tasa sube 1 pb, en dólares, con su duration. No se suman entre sí. */
  rates: Array<{ label: string; duration: Change; dv01Usd: Change<number> }>;
  /** Peso de cada exposición, en %. */
  currencies: Array<{ label: string; weightPct: Change<number> }>;
  /** Cupones y amortizaciones de los próximos 12 meses, en la moneda en que se pagan. */
  income: { ars: Change<number>; usd: Change<number> };
  incomeMonths: Array<{ month: string; ars: Change<number>; usd: Change<number> }>;
  /** Parte de lo que tiene volumen que se vende en una rueda, en %. */
  inOneSessionPct: Change;
  /** La tenencia que más tarda en venderse. */
  longest: Change<ExitRow | null>;
  /** Saldos en la caja, por moneda. */
  cash: Array<{ key: string; label: string; amount: Change<number>; isUsd: boolean }>;
}

/** Junta dos listas por su nombre, en el orden de la primera. */
function paired<T>(before: readonly T[], after: readonly T[], label: (row: T) => string): Array<{ label: string; before: T | undefined; after: T | undefined }> {
  const names = [...new Set([...before, ...after].map(label))];
  const find = (rows: readonly T[], name: string) => rows.find((r) => label(r) === name);
  return names.map((name) => ({ label: name, before: find(before, name), after: find(after, name) }));
}

function byMonth(events: readonly PortfolioCashflowEvent[]): Array<{ month: string; ars: number; usd: number }> {
  const months = new Map<string, { month: string; ars: number; usd: number }>();
  for (const e of events) {
    const month = e.paymentDate.slice(0, 7);
    const row = months.get(month) ?? { month, ars: 0, usd: 0 };
    row[e.currency === "USD" ? "usd" : "ars"] += e.totalAmount;
    months.set(month, row);
  }
  return [...months.values()];
}

export function trialImpact(
  before: TrialSide,
  after: TrialSide,
  context: {
    valuations: BondValuation[];
    reference: AllocationReference;
    normalByKey: Readonly<Record<string, NormalTurnover>>;
    todayISO: string;
    /** Qué parte de lo operado se vendería por rueda, en %. */
    sharePct: number;
  }
): TrialImpact {
  const last12 = new Date(Date.parse(`${context.todayISO}T12:00:00Z`) + 365 * 86_400_000).toISOString().slice(0, 10);
  const read = ({ book, trades, positions }: TrialSide) => {
    const calendar = computePortfolioCashflowCalendar({ trades, legacyPositions: positions, valuations: context.valuations, todayDate: context.todayISO, mepRate: book.fx.mep });
    const exits = exitRows(book.holdings, context.sharePct, context.normalByKey);
    return {
      calendar,
      months: byMonth(calendar.events.filter((e) => e.paymentDate <= last12)),
      rates: buildKeyRates(book.ledger.holdings, context.valuations).rows,
      currencies: allocationBars(tagHoldings(book.holdings, context.reference), "moneda"),
      exits: exitSummary(exits),
      cash: book.holdings.filter((h) => h.cashKind === "balance"),
    };
  };
  const [a, b] = [read(before), read(after)];
  const months = paired(a.months, b.months, (m) => m.month).sort((x, y) => x.label.localeCompare(y.label));
  return {
    totalArs: { before: before.book.totalArs, after: after.book.totalArs },
    duration: { before: before.book.ledger.weightedModDuration, after: after.book.ledger.weightedModDuration },
    rates: paired(a.rates, b.rates, (r) => r.factor).map((r) => ({
      label: r.label,
      duration: { before: r.before?.duration ?? null, after: r.after?.duration ?? null },
      dv01Usd: { before: sum(r.before?.dv01Usd), after: sum(r.after?.dv01Usd) },
    })),
    currencies: paired(a.currencies, b.currencies, (c) => c.label)
      .map((c) => ({ label: c.label, weightPct: { before: c.before?.weightPct ?? 0, after: c.after?.weightPct ?? 0 } }))
      .sort((x, y) => Math.max(y.weightPct.before, y.weightPct.after) - Math.max(x.weightPct.before, x.weightPct.after)),
    income: {
      ars: { before: a.calendar.windows.next12Months.arsTotal, after: b.calendar.windows.next12Months.arsTotal },
      usd: { before: a.calendar.windows.next12Months.usdTotal, after: b.calendar.windows.next12Months.usdTotal },
    },
    incomeMonths: months.map((m) => ({
      month: m.label,
      ars: { before: m.before?.ars ?? 0, after: m.after?.ars ?? 0 },
      usd: { before: m.before?.usd ?? 0, after: m.after?.usd ?? 0 },
    })),
    inOneSessionPct: { before: a.exits.inOneSessionPct, after: b.exits.inOneSessionPct },
    longest: { before: a.exits.longest, after: b.exits.longest },
    cash: paired(a.cash, b.cash, (h) => h.key).map(({ label: key, before: x, after: y }) => ({
      key,
      label: (x ?? y)!.name,
      amount: { before: x?.quantity ?? 0, after: y?.quantity ?? 0 },
      isUsd: (x ?? y)!.currency === "USD",
    })),
  };
}

const sum = (values: readonly number[] | undefined) => values?.reduce((s, v) => s + v, 0) ?? 0;

/** Cuánto pesa cada punta en lo que opera ese papel en una rueda normal, en %. null: sin dato. */
export function shareOfNormalTurnover(leg: ResolvedLeg, sides: readonly TrialSide[], normalByKey: Readonly<Record<string, NormalTurnover>>): number | null {
  const holding = sides.flatMap((s) => s.book.holdings).find((h) => h.key === leg.key);
  const median = holding?.feedKey ? (normalByKey[holding.feedKey]?.medianArs ?? 0) : 0;
  const ars = convertCurrency(leg.gross, leg.currency, "ARS", sides[0].book.fx);
  return median > 0 && ars !== null ? (ars / median) * 100 : null;
}

/**
 * Lo que cambia el total y no es un costo: Cartera valúa al último operado, y la operación se hace a las puntas.
 * null: la caja no está en la cuenta, y el total cambia por lo que se compra o se vende.
 */
export function valuationGap(impact: TrialImpact, cost: TrialCost | null, hasCash: boolean): number | null {
  return cost === null || !hasCash ? null : impact.totalArs.after - impact.totalArs.before + cost.totalArs;
}

/** Monedas que quedan en rojo por la operación, no de antes. */
export const shortfalls = (impact: TrialImpact) => impact.cash.filter((c) => c.amount.after < -1 && c.amount.after < c.amount.before - 1);
