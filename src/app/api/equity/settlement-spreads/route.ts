import { NextResponse } from "next/server";
import { applyProtectedCacheHeaders } from "@/lib/appAccess";
import { loadEquitySettlementSpreads } from "@/lib/equity/settlementFeed";
import { withRateLimit } from "@/lib/rateLimit";

export const dynamic = "force-dynamic";

async function handleGet() {
  const payload = await loadEquitySettlementSpreads();
  if (!payload) {
    return NextResponse.json(
      { error: "Las puntas CI vs 24 hs de BYMA no están disponibles en este momento." },
      { status: 503, headers: { "Cache-Control": "no-store" } }
    );
  }
  const publicCache =
    payload.source === "bymadata"
      ? "public, s-maxage=15, stale-while-revalidate=30"
      : "public, s-maxage=10, stale-while-revalidate=20";
  const headers = new Headers();
  applyProtectedCacheHeaders(headers, publicCache);
  return NextResponse.json(payload, { headers });
}

/** Rate limit por IP: 60 consultas cada 60 s (ver src/lib/rateLimit.ts). */
export const GET = withRateLimit(
  { routeKey: "equity-settlement-spreads", limit: 60, windowSec: 60 },
  handleGet
);
