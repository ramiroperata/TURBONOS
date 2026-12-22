import { NextResponse } from "next/server";
import { formatPrimarySymbol } from "@/lib/primaryConnector";
import { readIolEnv } from "@/lib/iolClient";
import { fetchIolQuotes } from "@/lib/iolQuotes";
import { fetchPrimaryMarketData, readPrimaryEnv } from "@/lib/primaryClient";
import {
  normalizeBymaQuote,
  normalizeData912Quote,
  normalizePrimaryQuote,
  parseBymaRows,
  parseData912Rows,
  type FeedTag,
  type RawBymaRow,
  type RawData912Quote,
} from "@/lib/priceProviders";
import {
  CircuitBreaker,
  PROVIDER_TIMEOUT_MS,
  legacySourceLabel,
  resolvePriceFeed,
  type LiveSourceId,
  type PriceProvider,
  type PriceSnapshot,
  type ProviderFetchResult,
} from "@/lib/priceFeedResilience";
import bondsCatalogData from "@/data/bonds_catalog.json";
import provincialesCatalogData from "@/data/provinciales_catalog.json";
import corporateBondsCatalogData from "@/data/corporate_bonds_catalog.json";
import { detectUncatalogedActiveTickers } from "@/engine/catalogAuditEngine";
import type {
  BondsCatalogFile,
  CorporateBondItem,
  MarketQuote,
  PricesApiResponse,
  ProvincialBondItem,
} from "@/types/turbonos";
import { withRateLimit } from "@/lib/rateLimit";

export const revalidate = 15;

const DATA912_ENDPOINTS = [
  { url: "https://data912.com/live/arg_bonds", feed: "arg_bonds" as const },
  { url: "https://data912.com/live/arg_notes", feed: "arg_notes" as const },
] as const;

const BYMA_ENDPOINTS = [
  "https://open.bymadata.com.ar/vanoms-be-core/rest/api/bymadata/free/public-bonds",
  "https://open.bymadata.com.ar/vanoms-be-core/rest/api/bymadata/free/lebacs",
] as const;

/** Estado por instancia del servidor: breakers por proveedor y último snapshot válido. */
const breakers: Record<LiveSourceId, CircuitBreaker> = {
  PRIMARY: new CircuitBreaker(),
  IOL: new CircuitBreaker(),
  DATA912: new CircuitBreaker(),
  BYMA: new CircuitBreaker(),
};
let lastKnownGood: PriceSnapshot | null = null;

/** Consultas simultáneas máximas contra Primary (market data REST es por símbolo). */
const PRIMARY_CONCURRENCY = 8;
/** Timeout por símbolo: el proveedor completo igual queda acotado a PROVIDER_TIMEOUT_MS. */
const PRIMARY_REQUEST_TIMEOUT_MS = Math.min(2_000, PROVIDER_TIMEOUT_MS);

const catalog = (bondsCatalogData as BondsCatalogFile).bonds;
const provinciales = provincialesCatalogData as ProvincialBondItem[];
const corporates = (corporateBondsCatalogData as { bonds: CorporateBondItem[] }).bonds;
const catalogTickers = catalog.map((b) => b.ticker);

async function fetchData912Feed(url: string, signal: AbortSignal): Promise<RawData912Quote[]> {
  const response = await fetch(url, {
    headers: {
      Accept: "application/json",
      "User-Agent": "TURBONOS/1.0 (+https://turbonos.vercel.app)",
    },
    next: { revalidate: 15 },
    signal,
  });

  if (!response.ok) {
    throw new Error(`Data912 ${url} respondió HTTP ${response.status}`);
  }

  const data: unknown = await response.json();
  return parseData912Rows(data, url);
}

async function fetchData912Quotes(signal: AbortSignal): Promise<ProviderFetchResult> {
  const results = await Promise.allSettled(
    DATA912_ENDPOINTS.map((ep) => fetchData912Feed(ep.url, signal))
  );
  const quotes: Record<string, MarketQuote> = {};
  const feedByTicker: Record<string, FeedTag> = {};
  const partialErrors: string[] = [];
  results.forEach((result, idx) => {
    const feed = DATA912_ENDPOINTS[idx].feed;
    if (result.status === "fulfilled") {
      for (const raw of result.value) {
        const normalized = normalizeData912Quote(raw);
        if (normalized) {
          quotes[normalized.ticker] = normalized;
          feedByTicker[normalized.ticker] = feed;
        }
      }
    } else {
      partialErrors.push(
        `${feed}: ${result.reason instanceof Error ? result.reason.message : String(result.reason)}`
      );
    }
  });
  if (partialErrors.length === DATA912_ENDPOINTS.length) {
    throw new Error(partialErrors.join(" · "));
  }
  return { quotes, feedByTicker, partialErrors };
}

async function fetchBymaQuotes(signal: AbortSignal): Promise<ProviderFetchResult> {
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
        next: { revalidate: 30 },
        signal,
      });
      if (!res.ok) throw new Error(`BYMA respondió HTTP ${res.status}`);
      const json: unknown = await res.json();
      return parseBymaRows(json);
    })
  );

  const errors: string[] = [];
  for (const res of results) {
    if (res.status !== "fulfilled") {
      errors.push(res.reason instanceof Error ? res.reason.message : String(res.reason));
      continue;
    }
    for (const row of res.value) {
      const normalized = normalizeBymaQuote(row);
      if (normalized && !quotes[normalized.ticker]) {
        quotes[normalized.ticker] = normalized;
        feedByTicker[normalized.ticker] = "bymadata";
      }
    }
  }
  if (errors.length === BYMA_ENDPOINTS.length) throw new Error(errors.join(" · "));
  return { quotes, feedByTicker, partialErrors: errors };
}

/** Punta L1 de 24 hs desde Primary para las especies del catálogo (pesos y MEP). */
async function fetchPrimaryQuotes(signal: AbortSignal): Promise<ProviderFetchResult> {
  const tickers = Array.from(
    new Set(catalog.flatMap((b) => [b.ticker, b.tickerMEP].filter((t): t is string => !!t)))
  );
  const quotes: Record<string, MarketQuote> = {};
  let cursor = 0;
  const worker = async () => {
    while (cursor < tickers.length && !signal.aborted) {
      const ticker = tickers[cursor++];
      const raw = await fetchPrimaryMarketData(
        formatPrimarySymbol(ticker, "24hs"),
        1,
        PRIMARY_REQUEST_TIMEOUT_MS
      ).catch(() => null);
      const q = raw ? normalizePrimaryQuote(ticker, raw) : null;
      if (q) quotes[q.ticker] = q;
    }
  };
  await Promise.all(Array.from({ length: PRIMARY_CONCURRENCY }, worker));
  return { quotes };
}

async function handleGet() {
  const providers: PriceProvider[] = [
    { source: "PRIMARY", enabled: readPrimaryEnv() !== null, fetchQuotes: fetchPrimaryQuotes },
    { source: "IOL", enabled: readIolEnv() !== null, fetchQuotes: () => fetchIolQuotes("public") },
    { source: "DATA912", enabled: true, fetchQuotes: fetchData912Quotes },
    { source: "BYMA", enabled: true, fallbackOnly: true, fetchQuotes: fetchBymaQuotes },
  ];

  const feed = await resolvePriceFeed({
    providers,
    breakers,
    catalogTickers,
    lastKnownGood,
  });
  if (feed.snapshot) lastKnownGood = feed.snapshot;

  if (!feed.ok) {
    return NextResponse.json(
      {
        error: "No se pudieron obtener cotizaciones desde Data912 ni BYMA Open Data",
        details: feed.errors,
        meta: feed.meta,
      },
      { status: 502 }
    );
  }

  const { quotes, feedByTicker, meta } = feed;
  let staleCount = 0;
  for (const tk of new Set(catalogTickers)) {
    if (quotes[tk]?.isStaleOrIlliquid) staleCount += 1;
  }

  const uncatalogedTickers = detectUncatalogedActiveTickers({
    quotes,
    feedByTicker,
    catalog,
    provinciales,
    corporates,
    limit: 12,
  });

  const liveSources = feed.servedFromCache
    ? Array.from(new Set(Object.values(feed.sourceByTicker)))
    : meta.activeSources;

  const payload: PricesApiResponse = {
    source: legacySourceLabel(liveSources),
    updatedAt: meta.fetchedAt,
    quotes,
    fallbackUsed: feed.servedFromCache || meta.activeSources.includes("BYMA"),
    staleCount,
    uncatalogedTickers,
    meta,
  };

  return NextResponse.json(payload, {
    status: 200,
    headers: {
      "Cache-Control": feed.servedFromCache
        ? "public, s-maxage=5, stale-while-revalidate=15"
        : "public, s-maxage=15, stale-while-revalidate=30",
    },
  });
}

/** Rate limit por IP: 60 consultas cada 60 s (ver src/lib/rateLimit.ts). */
export const GET = withRateLimit({ routeKey: "prices", limit: 60, windowSec: 60 }, handleGet);
