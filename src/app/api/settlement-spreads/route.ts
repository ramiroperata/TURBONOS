import { NextResponse } from "next/server";
import {
  formatPrimarySymbol,
  normalizePrimaryRestBook,
  type RawPrimaryBookResponse,
} from "@/lib/primaryConnector";

export const dynamic = "force-dynamic";

export interface SettlementLegQuote {
  bid: number | null;
  ask: number | null;
  last: number | null;
  mid: number | null;
}

export interface SettlementSpreadResponse {
  ticker: string;
  source: "primary" | "bymadata" | "data912_24hs_only";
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
  const isCrossed = bid !== null && ask !== null && bid > ask * 1.05;
  const mid = isCrossed
    ? last
    : bid !== null && ask !== null
      ? Number(((bid + ask) / 2).toFixed(4))
      : last ?? ask ?? bid;
  return { bid, ask, last, mid };
}

async function fetchPrimarySettlementLegs(ticker: string): Promise<{
  ci: SettlementLegQuote | null;
  t24: SettlementLegQuote | null;
} | null> {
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
    signal: AbortSignal.timeout(4500),
  });
  if (!authRes.ok) return null;
  const token = authRes.headers.get("X-Auth-Token");
  if (!token) return null;

  const fetchLeg = async (
    settlement: "CI" | "24hs"
  ): Promise<SettlementLegQuote | null> => {
    const symbol = formatPrimarySymbol(ticker, settlement);
    const mdUrl = `${baseUrl}/rest/marketdata/get?marketId=ROFX&symbol=${encodeURIComponent(
      symbol
    )}&entries=BI,OF,LA&depth=1`;
    const mdRes = await fetch(mdUrl, {
      headers: { "X-Auth-Token": token },
      cache: "no-store",
      signal: AbortSignal.timeout(4500),
    });
    if (!mdRes.ok) return null;
    const json = (await mdRes.json()) as RawPrimaryBookResponse;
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

export async function GET(req: Request) {
  const url = new URL(req.url);
  const ticker = (url.searchParams.get("ticker") ?? "AL30")
    .trim()
    .toUpperCase();
  const headers = {
    "Cache-Control": "public, s-maxage=15, stale-while-revalidate=30",
  };

  try {
    const primary = await fetchPrimarySettlementLegs(ticker);
    if (primary?.ci) {
      const payload: SettlementSpreadResponse = {
        ticker,
        source: "primary",
        updatedAt: new Date().toISOString(),
        hasLiveCI: true,
        ci: primary.ci,
        t24: primary.t24,
      };
      return NextResponse.json(payload, { status: 200, headers });
    }
  } catch {
    // Fallback a BYMA Open Data
  }

  try {
    const byma = await fetchBymaSettlementLegs(ticker);
    if (byma?.ci) {
      const payload: SettlementSpreadResponse = {
        ticker,
        source: "bymadata",
        updatedAt: new Date().toISOString(),
        hasLiveCI: true,
        ci: byma.ci,
        t24: byma.t24,
      };
      return NextResponse.json(payload, { status: 200, headers });
    }
  } catch {
    // Fallback a modo 24hs Data912 + paridad CI
  }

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
