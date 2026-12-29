import { NextResponse } from "next/server";
import { applyProtectedCacheHeaders } from "@/lib/appAccess";
import { loadEquityOptions } from "@/lib/equity/optionsFeed";
import { withRateLimit } from "@/lib/rateLimit";

export const dynamic = "force-dynamic";

async function handleGet() {
  const payload = await loadEquityOptions();
  if (!payload) {
    return NextResponse.json(
      { error: "La cadena de opciones BYMA no está disponible en este momento." },
      { status: 503, headers: { "Cache-Control": "no-store" } }
    );
  }
  const publicCache =
    payload.source === "data912"
      ? "public, s-maxage=15, stale-while-revalidate=45"
      : "public, s-maxage=10, stale-while-revalidate=20";
  const headers = new Headers();
  applyProtectedCacheHeaders(headers, publicCache);
  return NextResponse.json(payload, { headers });
}

/** Rate limit por IP: 60 consultas cada 60 s (ver src/lib/rateLimit.ts). */
export const GET = withRateLimit({ routeKey: "equity-options", limit: 60, windowSec: 60 }, handleGet);
