import type { InsiderSide, InsiderTrade } from "@/types/insiders";

export interface InsiderFilter {
  ticker: string | null;
  side: InsiderSide | null;
  /** Nombre, empresa o ticker. */
  query: string;
  /** Operaciones desde esta fecha, incluida. */
  sinceISO: string | null;
}

export interface InsiderSideTotal {
  count: number;
  usd: number;
  /** Con el precio en pesos o mal cargadas: se cuentan, pero no suman en dólares. */
  withoutUsd: number;
  /** Quién explica la mayor parte del monto. null si nada suma en dólares. */
  top: { person: string; sharePct: number } | null;
}

export interface InsiderCompanyRow {
  ticker: string;
  company: string;
  buys: number;
  buysUsd: number;
  sells: number;
  sellsUsd: number;
  people: number;
}

const DAY_MS = 86_400_000;
/** La fuente corre cada día hábil: con un fin de semana largo en el medio llega a cuatro días. */
const STALE_AFTER_DAYS = 4;

const normalize = (text: string) => text.toLowerCase().normalize("NFD").replace(/\p{Diacritic}/gu, "");

export function shiftDays(iso: string, days: number): string {
  return new Date(Date.parse(`${iso}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
}

/** Las que cumplen el filtro, de la operación más nueva a la más vieja. */
export function filterInsiderTrades(trades: readonly InsiderTrade[], filter: InsiderFilter): InsiderTrade[] {
  const words = normalize(filter.query).split(/\s+/).filter(Boolean);
  return trades
    .filter((t) => {
      if (filter.ticker && t.ticker !== filter.ticker) return false;
      if (filter.side && t.side !== filter.side) return false;
      if (filter.sinceISO && t.tradeDate < filter.sinceISO) return false;
      const text = normalize(`${t.person} ${t.company} ${t.ticker}`);
      return words.every((w) => text.includes(w));
    })
    .sort((a, b) => b.tradeDate.localeCompare(a.tradeDate) || b.filingDate.localeCompare(a.filingDate));
}

export function totalBySide(trades: readonly InsiderTrade[], side: InsiderSide): InsiderSideTotal {
  const own = trades.filter((t) => t.side === side);
  const people = new Map<string, { person: string; usd: number }>();
  let usd = 0;
  let withoutUsd = 0;
  for (const t of own) {
    if (t.valueUsd === null) {
      withoutUsd += 1;
      continue;
    }
    usd += t.valueUsd;
    const entry = people.get(t.personId) ?? { person: t.person, usd: 0 };
    entry.usd += t.valueUsd;
    people.set(t.personId, entry);
  }
  const first = [...people.values()].sort((a, b) => b.usd - a.usd)[0];
  return {
    count: own.length,
    usd,
    withoutUsd,
    top: first && usd > 0 ? { person: first.person, sharePct: (first.usd / usd) * 100 } : null,
  };
}

/** Una fila por empresa con operaciones, de mayor a menor monto operado. */
export function summarizeByCompany(trades: readonly InsiderTrade[]): InsiderCompanyRow[] {
  const rows = new Map<string, InsiderCompanyRow & { ids: Set<string> }>();
  for (const t of trades) {
    const row = rows.get(t.ticker) ?? {
      ticker: t.ticker, company: t.company, buys: 0, buysUsd: 0, sells: 0, sellsUsd: 0, people: 0, ids: new Set<string>(),
    };
    if (t.side === "COMPRA") {
      row.buys += 1;
      row.buysUsd += t.valueUsd ?? 0;
    } else {
      row.sells += 1;
      row.sellsUsd += t.valueUsd ?? 0;
    }
    row.ids.add(t.personId);
    rows.set(t.ticker, row);
  }
  return [...rows.values()]
    .map(({ ids, ...row }) => ({ ...row, people: ids.size }))
    .sort((a, b) => b.buysUsd + b.sellsUsd - (a.buysUsd + a.sellsUsd) || a.ticker.localeCompare(b.ticker));
}

/** La fuente dejó de actualizarse: hay que avisarlo, aunque responda bien. */
export function isInsidersFeedStale(generatedAt: string, todayISO: string): boolean {
  return generatedAt.slice(0, 10) < shiftDays(todayISO, -STALE_AFTER_DAYS);
}
