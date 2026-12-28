import { NextResponse } from "next/server";
import { computeQuoteMid } from "@/lib/quoteMid";
import corporateCatalogData from "@/data/corporate_bonds_catalog.json";
import historyAnchorsData from "@/data/history_anchors.json";
import remDefaultsData from "@/data/rem_defaults.json";
import type {
  CorporateBondItem,
  MarketExtraApiResponse,
  MarketQuote,
  RemDefaults,
  RofexContractInput,
} from "@/types/turbonos";
import { getTodayBuenosAiresISO } from "@/engine/dcfEngine";
import { buildCaucionRates, fetchCaucionRows, fetchIolCaucionRates } from "@/lib/caucionesData";
import { getMarketSessionAR, isTradingOnlyDay } from "@/lib/calendarAR";
import { isIolLive } from "@/lib/iolClient";
import { fetchFreshJson } from "@/lib/freshJson";
import { fetchIolQuotes } from "@/lib/iolQuotes";
import { mergeProviderQuotes } from "@/lib/priceFeedResilience";
import { withRateLimit } from "@/lib/rateLimit";
import { STATIC_UST_CURVE, fetchUstCurve } from "@/lib/ustCurve";

export const revalidate = 60;

const ANCHORS = historyAnchorsData as {
  rofexContracts: RofexContractInput[];
};

const CORPORATE_SPECIES = (corporateCatalogData as { bonds: CorporateBondItem[] }).bonds.flatMap((b) =>
  [b.tickerMEP, b.tickerCCL].filter((t) => t != null)
);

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
  const session = getMarketSessionAR(new Date());
  const quotes: Record<string, MarketQuote> = {};
  for (const raw of rows) {
    if (!raw?.symbol || typeof raw.symbol !== "string") continue;
    const ticker = raw.symbol.trim().toUpperCase();
    if (!ticker) continue;
    const bid = posOrNull(raw.px_bid);
    const ask = posOrNull(raw.px_ask);
    const last = posOrNull(raw.c);
    const mid = computeQuoteMid(bid, ask, last, session);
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

  const today = getTodayBuenosAiresISO();
  const [corpRes, caucionRes, embiRes, stocksRes, ustRes, iolCorpRes, iolCaucionRes] = await Promise.allSettled([
    fetchFreshJson("https://data912.com/live/arg_corp", { revalidateSec: 60, maxAgeSec: 90, timeoutMs: 6000 }),
    fetchCaucionRows({ next: { revalidate: 60 } }),
    fetchJson("https://api.argentinadatos.com/v1/finanzas/indices/riesgo-pais/ultimo"),
    fetchJson("https://data912.com/live/arg_stocks"),
    fetchUstCurve(today),
    isIolLive() ? fetchIolQuotes("corporate") : null,
    isIolLive() && !isTradingOnlyDay(today) ? fetchIolCaucionRates(today) : null,
  ]);

  const data912Corp =
    corpRes.status === "fulfilled" && Array.isArray(corpRes.value.body)
      ? normalizeQuotes(corpRes.value.body as RawData912Quote[])
      : {};
  const corpStaleAtMs = corpRes.status === "fulfilled" && corpRes.value.isStale ? corpRes.value.fetchedAtMs : null;
  if (corpStaleAtMs !== null) {
    // Con su hora, la calidad de puntas las marca como viejas.
    for (const quote of Object.values(data912Corp)) quote.quoteTimestamp = corpStaleAtMs;
  }

  if (iolCorpRes.status === "rejected") {
    console.warn("[market-extra] ONs de IOL no disponibles:", String(iolCorpRes.reason));
  }
  const iolCorp =
    iolCorpRes.status === "fulfilled" && iolCorpRes.value ? iolCorpRes.value.quotes : {};
  const corp = mergeProviderQuotes([
    { source: "IOL", quotes: iolCorp },
    { source: "DATA912", quotes: data912Corp },
  ]);
  const corpQuotes = corp.quotes;
  const showsStaleCorp =
    corpStaleAtMs !== null && CORPORATE_SPECIES.some((ticker) => corp.sourceByTicker[ticker] === "DATA912");

  if (iolCaucionRes.status === "rejected") {
    console.warn("[market-extra] Cauciones de IOL no disponibles:", String(iolCaucionRes.reason));
  }
  const caucion = buildCaucionRates(
    caucionRes.status === "fulfilled" ? caucionRes.value : [],
    fallbackTamar,
    today,
    iolCaucionRes.status === "fulfilled" ? iolCaucionRes.value : null
  );

  let embiBps: number | null = null;
  let embiDate: string | null = null;
  let embiSource: MarketExtraApiResponse["embiSource"] = "sovereign_derived";
  if (embiRes.status === "fulfilled" && embiRes.value && typeof embiRes.value === "object") {
    const val = finOrNull((embiRes.value as { valor?: unknown }).valor);
    if (val !== null && val > 50 && val < 10_000) {
      embiBps = Math.round(val);
      embiSource = "argentinadatos";
      const date = (embiRes.value as { fecha?: unknown }).fecha;
      embiDate = typeof date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : null;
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
    embiDate,
    embiSource,
    ust: ustRes.status === "fulfilled" ? ustRes.value : STATIC_UST_CURVE,
    corpQuotes,
    corpSource:
      corp.contribution.IOL > 0
        ? "iol"
        : Object.keys(corpQuotes).length > 0
          ? "data912"
          : "empty",
    corpStaleSince: showsStaleCorp ? new Date(corpStaleAtMs).toISOString() : null,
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
