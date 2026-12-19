import { NextResponse } from "next/server";
import bondsCatalogData from "@/data/bonds_catalog.json";
import remDefaultsData from "@/data/rem_defaults.json";
import {
  computeCrossCurveAnalytics,
  computeLiveFxSnapshot,
} from "@/engine/analyticsEngine";
import {
  createGlobalFromRem,
  getTodayBuenosAiresISO,
  valuateCatalog,
} from "@/engine/dcfEngine";
import { buildHistoryPayload } from "@/engine/historyEngine";
import { computeVolumeAnalytics } from "@/engine/volumeEngine";
import { readStoredSnapshots } from "@/lib/historyStore";
import type {
  BondsCatalogFile,
  HistoryRange,
  MarketQuote,
  RemDefaults,
} from "@/types/turbonos";

export const dynamic = "force-dynamic";

interface RawData912Quote {
  symbol?: string;
  px_bid?: number | string | null;
  px_ask?: number | string | null;
  v?: number | string | null;
  c?: number | string | null;
  pct_change?: number | string | null;
}

function posOrNull(v: unknown): number | null {
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) && n > 0 ? n : null;
}

async function fetchLiveQuotes(): Promise<Record<string, MarketQuote>> {
  const urls = [
    "https://data912.com/live/arg_bonds",
    "https://data912.com/live/arg_notes",
  ];
  const results = await Promise.allSettled(
    urls.map((u) =>
      fetch(u, {
        headers: { Accept: "application/json", "User-Agent": "TURBONOS/1.0" },
        next: { revalidate: 30 },
        signal: AbortSignal.timeout(5000),
      }).then((r) => (r.ok ? r.json() : []))
    )
  );
  const quotes: Record<string, MarketQuote> = {};
  for (const res of results) {
    if (res.status !== "fulfilled" || !Array.isArray(res.value)) continue;
    for (const raw of res.value as RawData912Quote[]) {
      if (!raw?.symbol) continue;
      const ticker = raw.symbol.trim().toUpperCase();
      const bid = posOrNull(raw.px_bid);
      const ask = posOrNull(raw.px_ask);
      const last = posOrNull(raw.c);
      quotes[ticker] = {
        ticker,
        bid,
        ask,
        last,
        mid: bid && ask ? (bid + ask) / 2 : last ?? ask ?? bid,
        bidSize: null,
        askSize: null,
        volume: posOrNull(raw.v),
        pctChange: null,
      };
    }
  }
  return quotes;
}

export async function GET(req: Request) {
  const url = new URL(req.url);
  const rangeParam = url.searchParams.get("range");
  const range: HistoryRange =
    rangeParam === "1M" || rangeParam === "3M" || rangeParam === "6M" || rangeParam === "1A"
      ? rangeParam
      : "1A";
  const tickersParam = url.searchParams.get("tickers");
  const tickers = tickersParam
    ? tickersParam
        .split(",")
        .map((t) => t.trim().toUpperCase())
        .filter(Boolean)
    : undefined;

  const catalog = (bondsCatalogData as BondsCatalogFile).bonds;
  const rem = remDefaultsData as RemDefaults;
  const globalScenario = createGlobalFromRem(rem);
  const valuationDateISO = getTodayBuenosAiresISO();

  const [stored, quotes] = await Promise.all([
    readStoredSnapshots(),
    fetchLiveQuotes(),
  ]);

  const valuations = valuateCatalog({
    catalog,
    rem,
    globalScenario,
    overridesByTicker: {},
    quotes,
    priceMode: "mid",
    valuationDateISO,
    usdPriceBasis: "mep",
  });
  const liveFx = computeLiveFxSnapshot(quotes, rem.fxA3500Current);
  const cross = computeCrossCurveAnalytics(valuations, rem, globalScenario, valuationDateISO, quotes);
  const volumeAnalytics = computeVolumeAnalytics({ catalog, quotes, liveFx });

  const spreadByTicker: Record<string, number | null> = {};
  for (const v of valuations) {
    spreadByTicker[v.bond.ticker] = cross.metricsByTicker[v.bond.ticker]?.spreadVsCurveBps ?? null;
  }

  const payload = buildHistoryPayload({
    snapshots: stored.snapshots,
    backend: stored.backend,
    valuations,
    volumeAnalytics,
    spreadByTicker,
    valuationDateISO,
    tickers,
    range,
  });

  return NextResponse.json(payload, {
    status: 200,
    headers: {
      "Cache-Control": "public, s-maxage=120, stale-while-revalidate=300",
    },
  });
}
