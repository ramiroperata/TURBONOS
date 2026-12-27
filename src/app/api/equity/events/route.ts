import { NextResponse } from "next/server";
import { stockListing } from "@/lib/equity/catalog";
import { loadCompanyEvents } from "@/lib/equity/companyEvents";
import { withRateLimit } from "@/lib/rateLimit";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

async function handleGet(req: Request) {
  const symbol = new URL(req.url).searchParams.get("symbol")?.trim().toUpperCase() ?? "";
  if (!stockListing(symbol)?.cuit) {
    return NextResponse.json({ error: "Pedí symbol con una acción argentina, como GGAL" }, { status: 400 });
  }
  const data = await loadCompanyEvents(symbol);
  if (!data) {
    return NextResponse.json({ error: "La CNV no responde" }, { status: 503, headers: { "Cache-Control": "no-store" } });
  }
  const cacheControl = data.isStored ? "public, s-maxage=300, stale-while-revalidate=300" : "public, s-maxage=1800, stale-while-revalidate=21600";
  return NextResponse.json(data, { headers: { "Cache-Control": cacheControl } });
}

/** Rate limit por IP: 30 consultas cada 60 s (ver src/lib/rateLimit.ts). */
export const GET = withRateLimit({ routeKey: "equity-events", limit: 30, windowSec: 60 }, handleGet);
