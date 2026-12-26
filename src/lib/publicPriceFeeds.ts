import { getMarketSessionAR } from "@/lib/calendarAR";
import type { ProviderFetchResult } from "@/lib/priceFeedResilience";
import {
  normalizeBymaQuote,
  normalizeData912Quote,
  parseBymaRows,
  parseData912Rows,
  type FeedTag,
  type RawBymaRow,
  type RawData912Quote,
} from "@/lib/priceProviders";
import type { MarketQuote } from "@/types/turbonos";

/** Feeds públicos sin credenciales, compartidos por /api/prices y el cron de la foto diaria. */

const DATA912_ENDPOINTS = [
  { url: "https://data912.com/live/arg_bonds", feed: "arg_bonds" as const },
  { url: "https://data912.com/live/arg_notes", feed: "arg_notes" as const },
] as const;

export const DATA912_EQUITY_URL = {
  stock: "https://data912.com/live/arg_stocks",
  cedear: "https://data912.com/live/arg_cedears",
} as const;

const BYMA_ENDPOINTS = [
  "https://open.bymadata.com.ar/vanoms-be-core/rest/api/bymadata/free/public-bonds",
  "https://open.bymadata.com.ar/vanoms-be-core/rest/api/bymadata/free/lebacs",
] as const;

export interface FeedFetchOptions {
  /** Caché del fetch (`next.revalidate` en vivo, `cache: "no-store"` en el cron). */
  init: RequestInit & { next?: { revalidate?: number } };
  /** Espera antes de cada reintento. Con reintentos, una lista vacía cuenta como falla. */
  retryDelaysMs?: readonly number[];
  /** Tope de cada intento, para que uno colgado no consuma los siguientes. */
  attemptTimeoutMs?: number;
}

const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

function attemptSignal(signal: AbortSignal | undefined, timeoutMs: number | undefined): AbortSignal | undefined {
  if (timeoutMs === undefined) return signal;
  const timeout = AbortSignal.timeout(timeoutMs);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

/** Filas de un endpoint de Data912, con los reintentos que pida el llamador. */
export async function fetchData912Rows(
  url: string,
  options: FeedFetchOptions,
  signal?: AbortSignal
): Promise<RawData912Quote[]> {
  const delays = options.retryDelaysMs ?? [];
  for (let attempt = 0; ; attempt++) {
    try {
      const response = await fetch(url, {
        headers: {
          Accept: "application/json",
          "User-Agent": "TURBONOS/1.0 (+https://turbonos.vercel.app)",
        },
        ...options.init,
        signal: attemptSignal(signal, options.attemptTimeoutMs),
      });
      if (!response.ok) throw new Error(`Data912 ${url} respondió HTTP ${response.status}`);
      const rows = parseData912Rows(await response.json(), url);
      if (rows.length === 0 && delays.length > 0) throw new Error(`Data912 ${url} respondió vacío`);
      return rows;
    } catch (err) {
      if (attempt >= delays.length || signal?.aborted) throw err;
      await new Promise((resolve) => setTimeout(resolve, delays[attempt]));
    }
  }
}

export async function fetchData912Quotes(
  signal: AbortSignal,
  options: FeedFetchOptions
): Promise<ProviderFetchResult> {
  const results = await Promise.allSettled(
    DATA912_ENDPOINTS.map((ep) => fetchData912Rows(ep.url, options, signal))
  );
  const session = getMarketSessionAR(new Date());
  const quotes: Record<string, MarketQuote> = {};
  const feedByTicker: Record<string, FeedTag> = {};
  const partialErrors: string[] = [];
  results.forEach((result, idx) => {
    const feed = DATA912_ENDPOINTS[idx].feed;
    if (result.status === "rejected") {
      partialErrors.push(`${feed}: ${message(result.reason)}`);
      return;
    }
    for (const raw of result.value) {
      const normalized = normalizeData912Quote(raw, session);
      if (normalized) {
        quotes[normalized.ticker] = normalized;
        feedByTicker[normalized.ticker] = feed;
      }
    }
  });
  if (partialErrors.length === DATA912_ENDPOINTS.length) {
    throw new Error(partialErrors.join(" · "));
  }
  return { quotes, feedByTicker, partialErrors };
}

export async function fetchBymaQuotes(
  signal: AbortSignal,
  options: Omit<FeedFetchOptions, "retryDelaysMs">
): Promise<ProviderFetchResult> {
  const quotes: Record<string, MarketQuote> = {};
  const feedByTicker: Record<string, FeedTag> = {};
  const results = await Promise.allSettled(
    BYMA_ENDPOINTS.map(async (url): Promise<RawBymaRow[]> => {
      const res = await fetch(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
          "User-Agent": "TURBONOS/1.0",
        },
        body: JSON.stringify({
          excludeZeroPxAndQty: false,
          T2: false,
          T1: true,
          T0: false,
          "Content-Type": "application/json",
        }),
        ...options.init,
        signal: attemptSignal(signal, options.attemptTimeoutMs),
      });
      if (!res.ok) throw new Error(`BYMA respondió HTTP ${res.status}`);
      return parseBymaRows(await res.json());
    })
  );

  const session = getMarketSessionAR(new Date());
  const errors: string[] = [];
  for (const res of results) {
    if (res.status !== "fulfilled") {
      errors.push(message(res.reason));
      continue;
    }
    for (const row of res.value) {
      const normalized = normalizeBymaQuote(row, session);
      if (normalized && !quotes[normalized.ticker]) {
        quotes[normalized.ticker] = normalized;
        feedByTicker[normalized.ticker] = "bymadata";
      }
    }
  }
  if (errors.length === BYMA_ENDPOINTS.length) throw new Error(errors.join(" · "));
  return { quotes, feedByTicker, partialErrors: errors };
}
