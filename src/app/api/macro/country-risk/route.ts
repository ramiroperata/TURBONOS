import { loadRiskSplit } from "@/lib/macro/countryRiskSplit";
import { withRateLimit } from "@/lib/rateLimit";

export const maxDuration = 20;

async function handleGet(): Promise<Response> {
  const body = await loadRiskSplit();
  return Response.json(body, {
    status: body.split ? 200 : 503,
    headers: {
      "Cache-Control": !body.split
        ? "no-store"
        : body.error
          ? "public, s-maxage=60, stale-while-revalidate=300"
          : "public, s-maxage=900, stale-while-revalidate=3600",
    },
  });
}

/** Rate limit por IP: 30 consultas cada 60 s (ver src/lib/rateLimit.ts). */
export const GET = withRateLimit({ routeKey: "macro-country-risk", limit: 30, windowSec: 60 }, handleGet);
