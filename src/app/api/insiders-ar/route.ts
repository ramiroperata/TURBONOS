import { NextResponse } from "next/server";
import { fetchInsiders } from "@/lib/insidersFeed";
import { withRateLimit } from "@/lib/rateLimit";

export const revalidate = 1800;

async function handleGet() {
  const data = await fetchInsiders();
  if (!data) {
    return NextResponse.json(
      { error: "La fuente de insiders no responde." },
      { status: 503, headers: { "Cache-Control": "no-store" } }
    );
  }
  return NextResponse.json(data, {
    headers: {
      // Con una lectura guardada se reintenta a los 5 minutos.
      "Cache-Control":
        data.source === "vivo"
          ? "public, s-maxage=1800, stale-while-revalidate=3600"
          : "public, s-maxage=300, stale-while-revalidate=300",
    },
  });
}

/** Rate limit por IP: 30 consultas cada 60 s (ver src/lib/rateLimit.ts). */
export const GET = withRateLimit({ routeKey: "insiders-ar", limit: 30, windowSec: 60 }, handleGet);
