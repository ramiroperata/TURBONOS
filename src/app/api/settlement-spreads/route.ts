import { NextResponse } from "next/server";
import { computeQuoteMid, hasTwoSidedBook } from "@/lib/quoteMid";
import { getTodayBuenosAiresISO } from "@/engine/dcfEngine";
import { getMarketSessionAR, isTradingOnlyDay } from "@/lib/calendarAR";
import { isIolLive } from "@/lib/iolClient";
import { fetchIolBook } from "@/lib/iolQuotes";
import { fetchPrimaryMarketData } from "@/lib/primaryClient";
import {
  formatPrimarySymbol,
  normalizePrimaryRestBook,
  normalizeTickerParam,
} from "@/lib/primaryConnector";
import { withRateLimit } from "@/lib/rateLimit";

export const dynamic = "force-dynamic";

export interface SettlementLegQuote {
  bid: number | null;
  ask: number | null;
  last: number | null;
  mid: number | null;
}

export interface SettlementSpreadResponse {
  ticker: string;
  source: "primary" | "iol" | "bymadata" | "data912_24hs_only";
  updatedAt: string;
  hasLiveCI: boolean;
  ci: SettlementLegQuote | null;
  t24: SettlementLegQuote | null;
}

interface RawBymaBondRow {
  symbol?: string;
  settlementType?: string;
  bidPrice?: number | string | null;
  offerPrice?: number | string | null;
  trade?: number | string | null;
  closingPrice?: number | string | null;
}

function posOrNull(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function buildLeg(
  bid: number | null,
  ask: number | null,
  last: number | null
): SettlementLegQuote | null {
  if (bid === null && ask === null && last === null) return null;
  const mid = computeQuoteMid(bid, ask, last, getMarketSessionAR(new Date()));
  return { bid, ask, last, mid };
}

async function fetchPrimarySettlementLegs(ticker: string): Promise<{
  ci: SettlementLegQuote | null;
  t24: SettlementLegQuote | null;
} | null> {
  const fetchLeg = async (
    settlement: "CI" | "24hs"
  ): Promise<SettlementLegQuote | null> => {
    const json = await fetchPrimaryMarketData(
      formatPrimarySymbol(ticker, settlement),
      1,
      4500
    );
    if (!json) return null;
    const book = normalizePrimaryRestBook(ticker, settlement, json);
    return buildLeg(
      posOrNull(book.bids[0]?.price),
      posOrNull(book.asks[0]?.price),
      posOrNull(book.last)
    );
  };

  const [ciRes, t24Res] = await Promise.allSettled([
    fetchLeg("CI"),
    fetchLeg("24hs"),
  ]);
  const ci = ciRes.status === "fulfilled" ? ciRes.value : null;
  const t24 = t24Res.status === "fulfilled" ? t24Res.value : null;
  if (!ci) return null;
  return { ci, t24 };
}

async function fetchIolSettlementLegs(ticker: string): Promise<{
  ci: SettlementLegQuote | null;
  t24: SettlementLegQuote | null;
} | null> {
  if (!isIolLive()) return null;
  const fetchLeg = async (settlement: "CI" | "24hs") => {
    const book = await fetchIolBook(ticker, settlement);
    return book ? buildLeg(book.bids[0]?.price ?? null, book.asks[0]?.price ?? null, null) : null;
  };
  const [ciRes, t24Res] = await Promise.allSettled([fetchLeg("CI"), fetchLeg("24hs")]);
  const ci = ciRes.status === "fulfilled" ? ciRes.value : null;
  const t24 = t24Res.status === "fulfilled" ? t24Res.value : null;
  return ci ? { ci, t24 } : null;
}

const BYMA_ENDPOINTS = [
  "https://open.bymadata.com.ar/vanoms-be-core/rest/api/bymadata/free/public-bonds",
  "https://open.bymadata.com.ar/vanoms-be-core/rest/api/bymadata/free/lebacs",
] as const;

async function fetchBymaSettlementLegs(ticker: string): Promise<{
  ci: SettlementLegQuote | null;
  t24: SettlementLegQuote | null;
} | null> {
  const results = await Promise.allSettled(
    BYMA_ENDPOINTS.map((url) =>
      fetch(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
          "User-Agent": "Mozilla/5.0 TURBONOS/1.0",
        },
        body: "{}",
        next: { revalidate: 15 },
        signal: AbortSignal.timeout(4500),
      }).then(async (res) => {
        if (!res.ok) return [] as RawBymaBondRow[];
        const json = (await res.json()) as { data?: unknown };
        return Array.isArray(json?.data) ? (json.data as RawBymaBondRow[]) : [];
      })
    )
  );

  let ci: SettlementLegQuote | null = null;
  let t24: SettlementLegQuote | null = null;

  for (const r of results) {
    if (r.status !== "fulfilled") continue;
    for (const row of r.value) {
      if (typeof row.symbol !== "string") continue;
      if (row.symbol.trim().toUpperCase() !== ticker) continue;
      const leg = buildLeg(
        posOrNull(row.bidPrice),
        posOrNull(row.offerPrice),
        posOrNull(row.trade) ?? posOrNull(row.closingPrice)
      );
      if (!leg) continue;
      if (row.settlementType === "1" && !ci) ci = leg;
      if (row.settlementType === "2" && !t24) t24 = leg;
    }
  }

  if (!ci) return null;
  return { ci, t24 };
}

async function handleGet(req: Request) {
  const url = new URL(req.url);
  const ticker = normalizeTickerParam(url.searchParams.get("ticker") ?? "AL30");
  if (!ticker) {
    return NextResponse.json({ error: "ticker inválido" }, { status: 400 });
  }
  const headers = {
    "Cache-Control": "public, s-maxage=15, stale-while-revalidate=30",
  };

  // Gana la primera fuente con las dos puntas de CI. Si ninguna las tiene, la primera con algo.
  const sources = [
    { source: "primary" as const, fetchLegs: fetchPrimarySettlementLegs },
    { source: "iol" as const, fetchLegs: fetchIolSettlementLegs },
    { source: "bymadata" as const, fetchLegs: fetchBymaSettlementLegs },
  ];
  let found: SettlementSpreadResponse | null = null;
  // Un día sin liquidación no hay CI: una punta que aparezca es de la rueda anterior.
  for (const { source, fetchLegs } of isTradingOnlyDay(getTodayBuenosAiresISO()) ? [] : sources) {
    // Una fuente caída no corta la búsqueda: sigue la próxima.
    const legs = await fetchLegs(ticker).catch(() => null);
    if (!legs?.ci) continue;
    const complete = hasTwoSidedBook(legs.ci);
    if (complete || !found) {
      found = {
        ticker,
        source,
        updatedAt: new Date().toISOString(),
        hasLiveCI: true,
        ci: legs.ci,
        t24: legs.t24,
      };
    }
    if (complete) break;
  }
  if (found) return NextResponse.json(found, { status: 200, headers });

  // Hoy no hay CI, o ninguna fuente lo trajo: el panel usa 24 hs de /api/prices + paridad CI.
  const payload: SettlementSpreadResponse = {
    ticker,
    source: "data912_24hs_only",
    updatedAt: new Date().toISOString(),
    hasLiveCI: false,
    ci: null,
    t24: null,
  };
  return NextResponse.json(payload, { status: 200, headers });
}

/** Rate limit por IP: 60 consultas cada 60 s (ver src/lib/rateLimit.ts). */
export const GET = withRateLimit({ routeKey: "settlement-spreads", limit: 60, windowSec: 60 }, handleGet);
