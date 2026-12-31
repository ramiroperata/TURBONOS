import { NextResponse } from "next/server";
import { loadPortfolioCorporateRadar } from "@/lib/portfolio/corporateRadarLoader";
import { withRateLimit } from "@/lib/rateLimit";
import type { CorporateSourceStatus } from "@/types/corporateRadar";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

const SYMBOL_RE = /^[A-Z0-9._-]{1,15}$/;
const MAX_SYMBOLS_PER_PARAM = 30;

function parseSymbols(raw: string | null): string[] {
  if (!raw) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of raw.split(",")) {
    const symbol = part.trim().toUpperCase();
    if (!symbol || !SYMBOL_RE.test(symbol) || seen.has(symbol)) continue;
    seen.add(symbol);
    out.push(symbol);
    if (out.length >= MAX_SYMBOLS_PER_PARAM) break;
  }
  return out;
}

const isDegraded = (status: CorporateSourceStatus) =>
  status === "error" || status === "partial" || status === "stored";

async function handleGet(req: Request) {
  const { searchParams } = new URL(req.url);
  const stocks = parseSymbols(searchParams.get("stocks"));
  const cedears = parseSymbols(searchParams.get("cedears"));
  const ons = parseSymbols(searchParams.get("ons"));

  if (stocks.length === 0 && cedears.length === 0 && ons.length === 0) {
    return NextResponse.json(
      { error: "Indicá al menos una acción, un CEDEAR o una ON." },
      { status: 400 }
    );
  }

  const data = await loadPortfolioCorporateRadar({ stocks, cedears, ons });
  const anyDegraded =
    isDegraded(data.sources.cnv.status) ||
    isDegraded(data.sources.sec.status) ||
    isDegraded(data.sources.insiders.status);

  const cacheControl = anyDegraded
    ? "public, s-maxage=300, stale-while-revalidate=300"
    : "public, s-maxage=1800, stale-while-revalidate=7200";

  return NextResponse.json(data, { headers: { "Cache-Control": cacheControl } });
}

/** Rate limit por IP: 30 consultas cada 60 s (ver src/lib/rateLimit.ts). */
export const GET = withRateLimit(
  { routeKey: "portfolio-corporate-radar", limit: 30, windowSec: 60 },
  handleGet
);
