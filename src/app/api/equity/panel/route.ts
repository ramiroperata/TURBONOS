import { NextResponse } from "next/server";
import { getEquitySessionAR } from "@/lib/calendarAR";
import { loadEquityPanel } from "@/lib/equity/panelFeed";
import { withRateLimit } from "@/lib/rateLimit";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

async function handleGet(req: Request) {
  const list = new URL(req.url).searchParams.get("list");
  if (list !== "stocks" && list !== "cedears") {
    return NextResponse.json({ error: "La lista tiene que ser stocks o cedears" }, { status: 400 });
  }
  const now = new Date();
  const panel = await loadEquityPanel(list, now);
  if (!panel) {
    return NextResponse.json({ error: "Los precios no están disponibles" }, { status: 503, headers: { "Cache-Control": "no-store" } });
  }
  const cacheControl = panel.isStored
    ? "public, s-maxage=5, stale-while-revalidate=15"
    : getEquitySessionAR(now) === "OPEN"
      ? "public, s-maxage=20, stale-while-revalidate=40"
      : "public, s-maxage=60, stale-while-revalidate=120";
  return NextResponse.json(panel, { headers: { "Cache-Control": cacheControl } });
}

/** Rate limit por IP: 60 consultas cada 60 s (ver src/lib/rateLimit.ts). */
export const GET = withRateLimit({ routeKey: "equity-panel", limit: 60, windowSec: 60 }, handleGet);
