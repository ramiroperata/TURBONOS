import { NextResponse } from "next/server";
import { loadMacroRegimes } from "@/lib/research/macroRegimesLoader";
import { withRateLimit } from "@/lib/rateLimit";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

async function handleGet(): Promise<Response> {
  const data = await loadMacroRegimes();
  const hasAny = data.us.months.length > 0 || data.ar.months.length > 0;
  const anyDegraded = Boolean(data.us.error || data.ar.error || data.us.isStored || data.ar.isStored);

  const cacheControl = !hasAny
    ? "no-store"
    : anyDegraded
      ? "public, s-maxage=300, stale-while-revalidate=600"
      : "public, s-maxage=3600, stale-while-revalidate=21600";

  return NextResponse.json(data, {
    status: hasAny ? 200 : 503,
    headers: { "Cache-Control": cacheControl },
  });
}

/** Rate limit por IP: 30 consultas cada 60 s (ver src/lib/rateLimit.ts). */
export const GET = withRateLimit({ routeKey: "research-regimes", limit: 30, windowSec: 60 }, handleGet);
