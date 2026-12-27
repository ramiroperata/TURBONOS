import { NextResponse } from "next/server";
import { withRateLimit } from "@/lib/rateLimit";
import { loadResearchHistory } from "@/lib/research/loadHistory";
import { RETRYABLE_FAILURES, RESEARCH_RATE_LIMIT_RPM } from "@/types/research";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** Bastante más que los 15 activos permitidos: corta un pedido armado para hacer trabajar de más al servidor. */
const MAX_IDS = 60;

async function handleGet(req: Request) {
  const ids = [...new Set((new URL(req.url).searchParams.get("ids") ?? "").split(",").map((id) => id.trim()).filter(Boolean))];
  if (ids.length === 0 || ids.length > MAX_IDS) {
    return NextResponse.json({ error: "Indicá qué activos querés, separados por comas" }, { status: 400 });
  }
  const payload = await loadResearchHistory(ids);
  // Con una fuente caída o con lo último guardado, caché corta: apenas vuelva la fuente tiene que verse el dato bueno.
  const isPartial =
    payload.failed.some((f) => RETRYABLE_FAILURES.includes(f.code)) ||
    payload.series.some((s) => s.isStored) ||
    payload.riskFree?.source !== "US_TREASURY_OFFICIAL";
  const cacheControl = isPartial ? "public, s-maxage=60, stale-while-revalidate=120" : "public, s-maxage=1800, stale-while-revalidate=3600";
  return NextResponse.json(payload, { headers: { "Cache-Control": cacheControl } });
}

export const GET = withRateLimit({ routeKey: "research-history", limit: RESEARCH_RATE_LIMIT_RPM, windowSec: 60 }, handleGet);
