import { NextResponse } from "next/server";
import { computeQuoteMid } from "@/lib/quoteMid";
import historyAnchorsData from "@/data/history_anchors.json";
import remDefaultsData from "@/data/rem_defaults.json";
import type {
  CaucionRates,
  MarketExtraApiResponse,
  MarketQuote,
  RemDefaults,
  RofexContractInput,
  UstCurvePoint,
} from "@/types/turbonos";
import { withRateLimit } from "@/lib/rateLimit";

export const revalidate = 60;

const ANCHORS = historyAnchorsData as {
  ustCurve: UstCurvePoint[];
  rofexContracts: RofexContractInput[];
};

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
  days_to_maturity?: number | string | null;
  tna?: number | string | null;
}

function posOrNull(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function finOrNull(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : null;
}

function normalizeQuotes(rows: RawData912Quote[]): Record<string, MarketQuote> {
  const quotes: Record<string, MarketQuote> = {};
  for (const raw of rows) {
    if (!raw?.symbol || typeof raw.symbol !== "string") continue;
    const ticker = raw.symbol.trim().toUpperCase();
    if (!ticker) continue;
    const bid = posOrNull(raw.px_bid);
    const ask = posOrNull(raw.px_ask);
    const last = posOrNull(raw.c);
    const mid = computeQuoteMid(bid, ask, last);
    quotes[ticker] = {
      ticker,
      bid,
      ask,
      last,
      mid,
      bidSize: posOrNull(raw.q_bid),
      askSize: posOrNull(raw.q_ask),
      volume: posOrNull(raw.v),
      pctChange: finOrNull(raw.pct_change),
      operationsCount: posOrNull(raw.q_op),
    };
  }
  return quotes;
}

function extractCaucion(rows: RawData912Quote[], fallbackTna: number): CaucionRates {
  let d1: number | null = null;
  let d7: number | null = null;
  let d30: number | null = null;

  for (const r of rows) {
    const days = posOrNull(r.days_to_maturity);
    const rate = posOrNull(r.tna) ?? posOrNull(r.c);
    if (days === null || rate === null || rate > 250) continue;
    if (days <= 3 && d1 === null) d1 = rate;
    else if (days >= 5 && days <= 10 && d7 === null) d7 = rate;
    else if (days >= 25 && days <= 35 && d30 === null) d30 = rate;
  }

  if (d1 !== null || d7 !== null || d30 !== null) {
    return {
      d1Tna: d1 ?? d7,
      d7Tna: d7 ?? d1,
      d30Tna: d30 ?? d7 ?? d1,
      source: "data912",
    };
  }

  // Fallback conservador estimado desde TAMAR - 3,0 / 2,4 / 1,8 pp
  return {
    d1Tna: Number(Math.max(12, fallbackTna - 3.0).toFixed(2)),
    d7Tna: Number(Math.max(12, fallbackTna - 2.4).toFixed(2)),
    d30Tna: Number(Math.max(12, fallbackTna - 1.8).toFixed(2)),
    source: "estimated",
  };
}

async function fetchJson(url: string): Promise<unknown> {
  const res = await fetch(url, {
    headers: { Accept: "application/json", "User-Agent": "TURBONOS/1.0" },
    next: { revalidate: 60 },
    signal: AbortSignal.timeout(6000),
  });
  if (!res.ok) throw new Error(`${url} HTTP ${res.status}`);
  return res.json();
}

async function handleGet() {
  const rem = remDefaultsData as RemDefaults;
  const fallbackTamar = rem.monthly[0]?.tamarTNA ?? 25.4;

  const [corpRes, caucionRes, embiRes, stocksRes] = await Promise.allSettled([
    fetchJson("https://data912.com/live/arg_corp"),
    fetchJson("https://data912.com/live/cauciones"),
    fetchJson("https://api.argentinadatos.com/v1/finanzas/indices/riesgo-pais/ultimo"),
    fetchJson("https://data912.com/live/arg_stocks"),
  ]);

  const corpQuotes =
    corpRes.status === "fulfilled" && Array.isArray(corpRes.value)
      ? normalizeQuotes(corpRes.value as RawData912Quote[])
      : {};

  const caucion =
    caucionRes.status === "fulfilled" && Array.isArray(caucionRes.value)
      ? extractCaucion(caucionRes.value as RawData912Quote[], fallbackTamar)
      : extractCaucion([], fallbackTamar);

  let embiBps: number | null = null;
  let embiSource: MarketExtraApiResponse["embiSource"] = "sovereign_derived";
  if (embiRes.status === "fulfilled" && embiRes.value && typeof embiRes.value === "object") {
    const val = finOrNull((embiRes.value as { valor?: unknown }).valor);
    if (val !== null && val > 50 && val < 10_000) {
      embiBps = Math.round(val);
      embiSource = "argentinadatos";
    }
  }

  let ggalPctChange: number | null = null;
  if (stocksRes.status === "fulfilled" && Array.isArray(stocksRes.value)) {
    const ggal = (stocksRes.value as RawData912Quote[]).find(
      (s) => typeof s.symbol === "string" && s.symbol.toUpperCase() === "GGAL"
    );
    ggalPctChange = finOrNull(ggal?.pct_change);
  }

  const payload: MarketExtraApiResponse = {
    updatedAt: new Date().toISOString(),
    caucion,
    embiBps,
    embiSource,
    ustCurve: ANCHORS.ustCurve,
    ustSource: "reference",
    corpQuotes,
    corpSource: Object.keys(corpQuotes).length > 0 ? "data912" : "empty",
    ggalPctChange,
    rofexContracts: ANCHORS.rofexContracts,
    rofexSource: "reference",
  };

  return NextResponse.json(payload, {
    status: 200,
    headers: {
      "Cache-Control": "public, s-maxage=60, stale-while-revalidate=120",
    },
  });
}

/** Rate limit por IP: 30 consultas cada 60 s (ver src/lib/rateLimit.ts). */
export const GET = withRateLimit({ routeKey: "market-extra", limit: 30, windowSec: 60 }, handleGet);
