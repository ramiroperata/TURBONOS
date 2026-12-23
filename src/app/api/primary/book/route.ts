import { NextResponse } from "next/server";
import { getMarketSessionAR } from "@/lib/calendarAR";
import { computeQuoteMid } from "@/lib/quoteMid";
import { isIolLive } from "@/lib/iolClient";
import { fetchIolBook } from "@/lib/iolQuotes";
import { fetchPrimaryMarketData } from "@/lib/primaryClient";
import {
  buildData912FallbackBook,
  formatPrimarySymbol,
  normalizePrimaryRestBook,
  normalizeTickerParam,
} from "@/lib/primaryConnector";
import type { MarketQuote } from "@/types/turbonos";
import { withRateLimit } from "@/lib/rateLimit";

export const dynamic = "force-dynamic";

interface RawData912Quote {
  symbol?: string;
  px_bid?: number | string | null;
  px_ask?: number | string | null;
  q_bid?: number | string | null;
  q_ask?: number | string | null;
  c?: number | string | null;
}

function posOrNull(v: unknown): number | null {
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) && n > 0 ? n : null;
}

async function fetchPrimaryLiveBook(
  ticker: string,
  settlement: "CI" | "24hs"
) {
  const json = await fetchPrimaryMarketData(formatPrimarySymbol(ticker, settlement), 5);
  return json ? normalizePrimaryRestBook(ticker, settlement, json) : null;
}

async function fetchData912QuoteForTicker(ticker: string): Promise<MarketQuote | null> {
  const urls = [
    "https://data912.com/live/arg_bonds",
    "https://data912.com/live/arg_notes",
    "https://data912.com/live/arg_corp",
  ];
  const results = await Promise.allSettled(
    urls.map((u) =>
      fetch(u, {
        headers: { Accept: "application/json", "User-Agent": "TURBONOS/1.0" },
        next: { revalidate: 15 },
        signal: AbortSignal.timeout(5000),
      }).then((r) => (r.ok ? r.json() : []))
    )
  );
  const target = ticker.toUpperCase();
  for (const res of results) {
    if (res.status !== "fulfilled" || !Array.isArray(res.value)) continue;
    const match = (res.value as RawData912Quote[]).find(
      (r) => typeof r?.symbol === "string" && r.symbol.trim().toUpperCase() === target
    );
    if (match) {
      const bid = posOrNull(match.px_bid);
      const ask = posOrNull(match.px_ask);
      const last = posOrNull(match.c);
      return {
        ticker: target,
        bid,
        ask,
        last,
        mid: computeQuoteMid(bid, ask, last, getMarketSessionAR(new Date())),
        bidSize: posOrNull(match.q_bid),
        askSize: posOrNull(match.q_ask),
        volume: null,
      };
    }
  }
  return null;
}

// Caché corta en CDN: varias pestañas/usuarios mirando el mismo libro comparten
// una sola consulta a Primary cada pocos segundos.
const BOOK_CACHE_HEADERS = {
  "Cache-Control": "public, s-maxage=5, stale-while-revalidate=10",
};

async function handleGet(req: Request) {
  const url = new URL(req.url);
  const ticker = normalizeTickerParam(url.searchParams.get("ticker") ?? "AL30");
  if (!ticker) {
    return NextResponse.json({ error: "ticker inválido" }, { status: 400 });
  }
  const settlement: "CI" | "24hs" =
    url.searchParams.get("settlement") === "CI" ? "CI" : "24hs";

  try {
    const liveBook = await fetchPrimaryLiveBook(ticker, settlement);
    if (liveBook) {
      return NextResponse.json(liveBook, { status: 200, headers: BOOK_CACHE_HEADERS });
    }
  } catch (err) {
    console.warn("[/api/primary/book] Primary fallback:", String(err));
  }

  if (isIolLive()) {
    try {
      const iolBook = await fetchIolBook(ticker, settlement);
      if (iolBook) {
        return NextResponse.json(iolBook, { status: 200, headers: BOOK_CACHE_HEADERS });
      }
    } catch (err) {
      console.warn("[/api/primary/book] IOL fallback:", String(err));
    }
  }

  const quote = await fetchData912QuoteForTicker(ticker);
  const fallback = buildData912FallbackBook(ticker, settlement, quote);
  return NextResponse.json(fallback, { status: 200, headers: BOOK_CACHE_HEADERS });
}

/** Rate limit por IP: 30 consultas cada 60 s (ver src/lib/rateLimit.ts). */
export const GET = withRateLimit({ routeKey: "primary-book", limit: 30, windowSec: 60 }, handleGet);
