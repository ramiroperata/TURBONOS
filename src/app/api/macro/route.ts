import { NextResponse } from "next/server";
import { fetchLiveMacro } from "@/lib/bcraMacro";
import { withRateLimit } from "@/lib/rateLimit";

// 5 minutos. Cada serie tiene su propia caché en la consulta al BCRA (ver bcraMacro.ts): 15 minutos el
// A3500 y la TAMAR, que salen cada día hábil, y 12 horas el CER.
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
