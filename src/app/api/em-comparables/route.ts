import { NextResponse } from "next/server";
import { getTodayBuenosAiresISO } from "@/engine/dcfEngine";
import { BCRP_EMBIG_SERIES, fetchEmLiveData } from "@/lib/emLiveData";
import { withRateLimit } from "@/lib/rateLimit";

export const revalidate = 3600;

async function handleGet() {
  const data = await fetchEmLiveData(getTodayBuenosAiresISO());
  const complete = data.ust5y !== null && BCRP_EMBIG_SERIES.every((s) => data.embig[s.code]);
  return NextResponse.json(data, {
    headers: {
      // Con alguna fuente caída se reintenta a los 5 minutos.
      "Cache-Control": complete
        ? "public, s-maxage=3600, stale-while-revalidate=7200"
        : "public, s-maxage=300, stale-while-revalidate=300",
    },
  });
}

/** Rate limit por IP: 30 consultas cada 60 s (ver src/lib/rateLimit.ts). */
export const GET = withRateLimit({ routeKey: "em-comparables", limit: 30, windowSec: 60 }, handleGet);
