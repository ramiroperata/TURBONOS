import { NextResponse } from "next/server";
import { fetchLiveMacro } from "@/lib/bcraMacro";
import { withRateLimit } from "@/lib/rateLimit";

export const revalidate = 43200; // 12 horas

async function handleGet() {
  const { payload, hasLiveData } = await fetchLiveMacro();

  return NextResponse.json(payload, {
    status: 200,
    headers: {
      "Cache-Control": hasLiveData
        ? "public, s-maxage=43200, stale-while-revalidate=3600"
        : "public, s-maxage=300, stale-while-revalidate=3600",
    },
  });
}

/** Rate limit por IP: 30 consultas cada 60 s (ver src/lib/rateLimit.ts). */
export const GET = withRateLimit({ routeKey: "macro", limit: 30, windowSec: 60 }, handleGet);
