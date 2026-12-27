import { subArgSessions } from "@/lib/calendarAR";
import type { EquityHistoryResponse, EquityPanelResponse, EquityQuote } from "@/types/equity";

/** `count` ruedas de BYMA que terminan en `endISO`. */
export const sessionsUntil = (endISO: string, count: number): string[] =>
  Array.from({ length: count }, (_, i) => subArgSessions(endISO, count - 1 - i));

const flat = (n: number, value: number | null) => Array.from({ length: n }, () => value);

export function historyOf(dates: string[], prices: Record<string, Array<number | null>>, extra: Partial<EquityHistoryResponse> = {}): EquityHistoryResponse {
  const n = dates.length;
  return {
    updatedAt: "2026-12-26T12:00:00.000Z",
    dates,
    prices,
    currency: Object.fromEntries(Object.keys(prices).map((k) => [k, "ARS"])),
    payments: Object.fromEntries(Object.keys(prices).map((k) => [k, []])),
    adjustments: [],
    lastTrades: {},
    missing: [],
    fx: { mep: flat(n, 1000), ccl: flat(n, 1000), official: flat(n, 1000) },
    cer: flat(n, 100),
    rates: { plazoFijo: flat(n, null), tamar: flat(n, null) },
    today: { date: dates.at(-1) ?? "", cer: null, official: null },
    normal: {},
    turnover: {},
    parts: 1,
    isPartial: false,
    ...extra,
  };
}

export const quoteOf = (symbol: string, extra: Partial<EquityQuote> = {}): EquityQuote => ({
  symbol,
  last: 100,
  bid: null,
  ask: null,
  bidSize: null,
  askSize: null,
  pctChange: null,
  volume: null,
  operations: null,
  source: "data912",
  ...extra,
});

export const panelOf = (quotes: EquityQuote[], extra: Partial<EquityPanelResponse> = {}): EquityPanelResponse => ({
  list: "stocks",
  updatedAt: "2026-12-23T18:00:00.000Z",
  quotes: Object.fromEntries(quotes.map((q) => [q.symbol, q])),
  newYork: {},
  dollarSpecies: {},
  sources: ["data912"],
  issue: null,
  isStored: false,
  ...extra,
});
