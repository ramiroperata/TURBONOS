import { NextResponse } from "next/server";
import { formatPrimarySymbol } from "@/lib/primaryConnector";
import { isIolLive } from "@/lib/iolClient";
import { fetchIolQuotes } from "@/lib/iolQuotes";
import { fetchPrimaryMarketData, readPrimaryEnv } from "@/lib/primaryClient";
import { normalizePrimaryQuote } from "@/lib/priceProviders";
import { getMarketSessionAR } from "@/lib/calendarAR";
import { fetchBymaQuotes, fetchData912Quotes } from "@/lib/publicPriceFeeds";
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
      const q = raw ? normalizePrimaryQuote(ticker, raw, getMarketSessionAR(new Date())) : null;
      if (q) quotes[q.ticker] = q;
    }
  };
  await Promise.all(Array.from({ length: PRIMARY_CONCURRENCY }, worker));
  return { quotes };
}

async function handleGet() {
  const providers: PriceProvider[] = [
    { source: "PRIMARY", enabled: readPrimaryEnv() !== null, fetchQuotes: fetchPrimaryQuotes },
    { source: "IOL", enabled: isIolLive(), fetchQuotes: () => fetchIolQuotes("public") },
    {
      source: "DATA912",
      enabled: true,
      fetchQuotes: (signal) => fetchData912Quotes(signal, { init: { next: { revalidate: 15 } } }),
    },
    {
      source: "BYMA",
      enabled: true,
      fallbackOnly: true,
      fetchQuotes: (signal) => fetchBymaQuotes(signal, { init: { next: { revalidate: 30 } } }),
    },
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
        error: "No se pudieron obtener cotizaciones de ninguna fuente",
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
