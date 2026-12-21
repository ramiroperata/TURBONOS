import { NextResponse } from "next/server";
import { fetchLiveMacro } from "@/lib/bcraMacro";
import { withRateLimit } from "@/lib/rateLimit";

// 5 minutos: el A3500 cambia a la tarde. CER y TAMAR siguen con 12 h en su propia consulta
// al BCRA (ver bcraMacro.ts), así que esto no suma pedidos por esas series.
export const revalidate = 300;

async function handleGet() {
  const { payload } = await fetchLiveMacro();

  return NextResponse.json(payload, {
    status: 200,
    headers: { "Cache-Control": "public, s-maxage=300, stale-while-revalidate=300" },
  });
}

/** Rate limit por IP: 30 consultas cada 60 s (ver src/lib/rateLimit.ts). */
export const GET = withRateLimit({ routeKey: "macro", limit: 30, windowSec: 60 }, handleGet);
