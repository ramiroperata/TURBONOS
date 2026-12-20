import { NextResponse } from "next/server";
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

export const revalidate = 15;

const DATA912_ENDPOINTS = [
  { url: "https://data912.com/live/arg_bonds", feed: "arg_bonds" as const },
  { url: "https://data912.com/live/arg_notes", feed: "arg_notes" as const },
] as const;

const BYMA_ENDPOINTS = [
  "https://open.bymadata.com.ar/vanoms-be-core/rest/api/bymadata/free/public-bonds",
  "https://open.bymadata.com.ar/vanoms-be-core/rest/api/bymadata/free/lebacs",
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

interface RawBymaRow {
  symbol?: string;
  settlementType?: string;
  bidPrice?: number | string | null;
  offerPrice?: number | string | null;
  quantityBid?: number | string | null;
  quantityOffer?: number | string | null;
  trade?: number | string | null;
  closingPrice?: number | string | null;
  volume?: number | string | null;
  volumeAmount?: number | string | null;
  numberOfOrders?: number | string | null;
  variation?: number | string | null;
  imbalance?: number | string | null;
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

function computeStaleness(
  bid: number | null,
  ask: number | null,
  volume: number | null,
  operationsCount: number | null
): { isStaleOrIlliquid: boolean; stalenessReason: MarketQuote["stalenessReason"] } {
  if ((volume ?? 0) <= 0 && (operationsCount ?? 0) <= 0) {
    return { isStaleOrIlliquid: true, stalenessReason: "no_volume_today" };
  }
  if (bid === null && ask === null) {
    return { isStaleOrIlliquid: true, stalenessReason: "no_two_sided_book" };
  }
  return { isStaleOrIlliquid: false, stalenessReason: null };
}

function computeMid(
  bid: number | null,
  ask: number | null,
  last: number | null
): number | null {
  const isCrossedBook = bid !== null && ask !== null && bid > ask * 1.05;
  if (isCrossedBook) return last ?? null;
  if (bid !== null && ask !== null) return Number(((bid + ask) / 2).toFixed(4));
  return last ?? ask ?? bid ?? null;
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
  const { isStaleOrIlliquid, stalenessReason } = computeStaleness(
    bid,
    ask,
    volume,
    operationsCount
  );

  return {
    ticker,
    bid,
    ask,
    last,
    mid: computeMid(bid, ask, last),
    bidSize,
    askSize,
    volume,
    pctChange,
    operationsCount,
    quoteSource: "data912",
    isStaleOrIlliquid,
    stalenessReason,
  };
}

function normalizeBymaQuote(raw: RawBymaRow): MarketQuote | null {
  if (!raw.symbol || typeof raw.symbol !== "string") return null;
  // Preferir plazo 24hs (settlementType "2") o no especificado
  const st = String(raw.settlementType ?? "").trim();
  if (st && st !== "2" && st !== "24HS" && st !== "3") return null;
  const ticker = raw.symbol.trim().toUpperCase();
  if (!ticker) return null;

  const bid = toPositiveNumberOrNull(raw.bidPrice);
  const ask = toPositiveNumberOrNull(raw.offerPrice);
  const last = toPositiveNumberOrNull(raw.trade) ?? toPositiveNumberOrNull(raw.closingPrice);
  const mid = computeMid(bid, ask, last);
  const bidSize = toPositiveNumberOrNull(raw.quantityBid);
  const askSize = toPositiveNumberOrNull(raw.quantityOffer);
  const nominalVolume = toPositiveNumberOrNull(raw.volume);
  const volumeAmount = toPositiveNumberOrNull(raw.volumeAmount);
  const refPx = last ?? mid ?? ask ?? bid;
  // MarketQuote.volume siempre en Valor Nominal (VN); BYMA volumeAmount viene en monto efectivo
  const volume =
    nominalVolume ??
    (volumeAmount !== null && refPx !== null && refPx > 0
      ? Math.round((volumeAmount / refPx) * 100)
      : null);
  const operationsCount = toPositiveNumberOrNull(raw.numberOfOrders);
  if (bid === null && ask === null && last === null) return null;

  const { isStaleOrIlliquid, stalenessReason } = computeStaleness(
    bid,
    ask,
    volume,
    operationsCount
  );

  return {
    ticker,
    bid,
    ask,
    last,
    mid,
    bidSize,
    askSize,
    volume,
    pctChange: toFiniteNumberOrNull(raw.variation),
    operationsCount,
    quoteSource: "bymadata",
    isStaleOrIlliquid,
    stalenessReason,
  };
}

async function fetchData912Feed(url: string): Promise<RawData912Quote[]> {
  const response = await fetch(url, {
    headers: {
      Accept: "application/json",
      "User-Agent": "TURBONOS/1.0 (+https://turbonos.vercel.app)",
    },
    next: { revalidate: 15 },
    signal: AbortSignal.timeout(5500),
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

async function fetchBymaFallbackQuotes(): Promise<Record<string, MarketQuote>> {
  const out: Record<string, MarketQuote> = {};
  const results = await Promise.allSettled(
    BYMA_ENDPOINTS.map(async (url) => {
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
        signal: AbortSignal.timeout(5500),
      });
      if (!res.ok) return [];
      const json: unknown = await res.json();
      if (Array.isArray(json)) return json as RawBymaRow[];
      if (json && typeof json === "object" && Array.isArray((json as { data?: unknown }).data)) {
        return (json as { data: RawBymaRow[] }).data;
      }
      return [];
    })
  );

  for (const res of results) {
    if (res.status !== "fulfilled") continue;
    for (const row of res.value) {
      const normalized = normalizeBymaQuote(row);
      if (normalized && !out[normalized.ticker]) {
        out[normalized.ticker] = normalized;
      }
    }
  }
  return out;
}

export async function GET() {
  const results = await Promise.allSettled(
    DATA912_ENDPOINTS.map((ep) => fetchData912Feed(ep.url))
  );

  const quotes: Record<string, MarketQuote> = {};
  const feedByTicker: Record<string, "arg_bonds" | "arg_notes" | "bymadata"> = {};
  let data912Succeeded = 0;
  const errors: string[] = [];

  results.forEach((result, idx) => {
    const feed = DATA912_ENDPOINTS[idx].feed;
    if (result.status === "fulfilled") {
      data912Succeeded += 1;
      for (const raw of result.value) {
        const normalized = normalizeQuote(raw);
        if (normalized) {
          quotes[normalized.ticker] = normalized;
          feedByTicker[normalized.ticker] = feed;
        }
      }
    } else {
      errors.push(
        result.reason instanceof Error
          ? result.reason.message
          : String(result.reason)
      );
    }
  });

  // Fallback automático a BYMA Open Data si falló algún feed de Data912 o vino vacío
  let fallbackUsed = false;
  let bymaCount = 0;
  if (data912Succeeded < DATA912_ENDPOINTS.length || Object.keys(quotes).length === 0) {
    const bymaQuotes = await fetchBymaFallbackQuotes();
    for (const [tk, q] of Object.entries(bymaQuotes)) {
      if (!quotes[tk]) {
        quotes[tk] = q;
        feedByTicker[tk] = "bymadata";
        bymaCount += 1;
      }
    }
    if (bymaCount > 0) {
      fallbackUsed = true;
    }
  }

  if (Object.keys(quotes).length === 0) {
    return NextResponse.json(
      {
        error: "No se pudieron obtener cotizaciones desde Data912 ni BYMA Open Data",
        details: errors,
      },
      { status: 502 }
    );
  }

  const catalog = (bondsCatalogData as BondsCatalogFile).bonds;
  const provinciales = provincialesCatalogData as ProvincialBondItem[];
  const corporates = (corporateBondsCatalogData as { bonds: CorporateBondItem[] }).bonds;

  const catalogSet = new Set(catalog.map((b) => b.ticker));
  let staleCount = 0;
  for (const tk of catalogSet) {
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

  const source: PricesApiResponse["source"] =
    data912Succeeded === 0 && bymaCount > 0
      ? "bymadata"
      : fallbackUsed && bymaCount > 0
        ? "data912+bymadata"
        : "data912";

  const payload: PricesApiResponse = {
    source,
    updatedAt: new Date().toISOString(),
    quotes,
    fallbackUsed,
    staleCount,
    uncatalogedTickers,
  };

  return NextResponse.json(payload, {
    status: 200,
    headers: {
      "Cache-Control": "public, s-maxage=15, stale-while-revalidate=30",
    },
  });
}
