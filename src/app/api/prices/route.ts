import { NextResponse } from "next/server";
import type { MarketQuote, PricesApiResponse } from "@/types/turbonos";

export const revalidate = 15;

const DATA912_ENDPOINTS = [
  "https://data912.com/live/arg_bonds",
  "https://data912.com/live/arg_notes",
] as const;

interface RawData912Quote {
  symbol?: string;
  px_bid?: number | string | null;
  px_ask?: number | string | null;
  q_bid?: number | string | null;
  q_ask?: number | string | null;
  q_op?: number | string | null;
  v?: number | string | null;
  c?: number | string | null;
  pct_change?: number | string | null;
}

function toPositiveNumberOrNull(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const num = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(num) || num <= 0) return null;
  return num;
}

function toFiniteNumberOrNull(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const num = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(num)) return null;
  return num;
}

function normalizeQuote(raw: RawData912Quote): MarketQuote | null {
  if (!raw.symbol || typeof raw.symbol !== "string") return null;
  const ticker = raw.symbol.trim().toUpperCase();
  if (!ticker) return null;

  const bid = toPositiveNumberOrNull(raw.px_bid);
  const ask = toPositiveNumberOrNull(raw.px_ask);
  const last = toPositiveNumberOrNull(raw.c);
  const bidSize = toPositiveNumberOrNull(raw.q_bid);
  const askSize = toPositiveNumberOrNull(raw.q_ask);
  const volume = toPositiveNumberOrNull(raw.v);
  const operationsCount = toPositiveNumberOrNull(raw.q_op);
  const pctChange = toFiniteNumberOrNull(raw.pct_change);

  const isCrossedBook = bid !== null && ask !== null && bid > ask * 1.05;

  let mid: number | null = null;
  if (isCrossedBook) {
    mid = last ?? null;
  } else if (bid !== null && ask !== null) {
    mid = Number(((bid + ask) / 2).toFixed(4));
  } else if (last !== null) {
    mid = last;
  } else if (ask !== null) {
    mid = ask;
  } else if (bid !== null) {
    mid = bid;
  }

  return {
    ticker,
    bid,
    ask,
    last,
    mid,
    bidSize,
    askSize,
    volume,
    pctChange,
    operationsCount,
  };
}

async function fetchData912Feed(url: string): Promise<RawData912Quote[]> {
  const response = await fetch(url, {
    headers: {
      Accept: "application/json",
      "User-Agent": "TURBONOS/1.0 (+https://turbonos.vercel.app)",
    },
    next: { revalidate: 15 },
  });

  if (!response.ok) {
    throw new Error(`Data912 ${url} respondió HTTP ${response.status}`);
  }

  const data: unknown = await response.json();
  if (!Array.isArray(data)) {
    throw new Error(`Formato inesperado desde ${url}`);
  }

  return data as RawData912Quote[];
}

export async function GET() {
  const results = await Promise.allSettled(
    DATA912_ENDPOINTS.map((url) => fetchData912Feed(url))
  );

  const quotes: Record<string, MarketQuote> = {};
  let succeededCount = 0;
  const errors: string[] = [];

  for (const result of results) {
    if (result.status === "fulfilled") {
      succeededCount += 1;
      for (const raw of result.value) {
        const normalized = normalizeQuote(raw);
        if (normalized) {
          quotes[normalized.ticker] = normalized;
        }
      }
    } else {
      errors.push(
        result.reason instanceof Error
          ? result.reason.message
          : String(result.reason)
      );
    }
  }

  if (succeededCount === 0) {
    return NextResponse.json(
      {
        error: "No se pudieron obtener cotizaciones desde Data912",
        details: errors,
      },
      { status: 502 }
    );
  }

  const payload: PricesApiResponse = {
    source: "data912",
    updatedAt: new Date().toISOString(),
    quotes,
  };

  return NextResponse.json(payload, {
    status: 200,
    headers: {
      "Cache-Control": "public, s-maxage=15, stale-while-revalidate=30",
    },
  });
}
