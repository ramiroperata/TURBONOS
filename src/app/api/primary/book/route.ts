import { NextResponse } from "next/server";
import {
  buildData912FallbackBook,
  formatPrimarySymbol,
  normalizePrimaryRestBook,
  type RawPrimaryBookResponse,
} from "@/lib/primaryConnector";
import type { MarketQuote } from "@/types/turbonos";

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
  const baseUrl = process.env.PRIMARY_API_URL?.replace(/\/+$/, "");
  const username = process.env.PRIMARY_USERNAME;
  const password = process.env.PRIMARY_PASSWORD;
  if (!baseUrl || !username || !password) return null;

  const authRes = await fetch(`${baseUrl}/auth/getToken`, {
    method: "POST",
    headers: {
      "X-Username": username,
      "X-Password": password,
    },
    signal: AbortSignal.timeout(5000),
  });
  if (!authRes.ok) return null;
  const token = authRes.headers.get("X-Auth-Token");
  if (!token) return null;

  const symbol = formatPrimarySymbol(ticker, settlement);
  const mdUrl = `${baseUrl}/rest/marketdata/get?marketId=ROFX&symbol=${encodeURIComponent(
    symbol
  )}&entries=BI,OF,LA&depth=5`;
  const mdRes = await fetch(mdUrl, {
    headers: { "X-Auth-Token": token },
    cache: "no-store",
    signal: AbortSignal.timeout(5000),
  });
  if (!mdRes.ok) return null;
  const json = (await mdRes.json()) as RawPrimaryBookResponse;
  return normalizePrimaryRestBook(ticker, settlement, json);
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
        mid: bid && ask ? (bid + ask) / 2 : last ?? ask ?? bid,
        bidSize: posOrNull(match.q_bid),
        askSize: posOrNull(match.q_ask),
        volume: null,
      };
    }
  }
  return null;
}

export async function GET(req: Request) {
  const url = new URL(req.url);
  const ticker = (url.searchParams.get("ticker") ?? "AL30").trim().toUpperCase();
  const settlement: "CI" | "24hs" =
    url.searchParams.get("settlement") === "CI" ? "CI" : "24hs";

  try {
    const liveBook = await fetchPrimaryLiveBook(ticker, settlement);
    if (liveBook) {
      return NextResponse.json(liveBook, { status: 200 });
    }
  } catch (err) {
    console.warn("[/api/primary/book] Primary fallback:", String(err));
  }

  const quote = await fetchData912QuoteForTicker(ticker);
  const fallback = buildData912FallbackBook(ticker, settlement, quote);
  return NextResponse.json(fallback, { status: 200 });
}
