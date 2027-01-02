import { NextResponse } from "next/server";
import { getTodayBuenosAiresISO } from "@/engine/dcfEngine";
import { fetchTreasuryCurves, TREASURY_FIRST_YEAR } from "@/lib/macro/sources/treasuryYields";
import { SourceBreaker } from "@/lib/macro/sources/sourceFetch";
import { withRateLimit } from "@/lib/rateLimit";
import type { RiskFreeHistoryResponse } from "@/types/research";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const THREE_MONTHS = "3M";
const breaker = new SourceBreaker();

/** `GET /api/risk-free?from=2000`: la tasa a 3 meses del Tesoro de EE.UU. de cada rueda desde ese año. */
async function handleGet(req: Request) {
  const from = Number(new URL(req.url).searchParams.get("from"));
  const thisYear = Number(getTodayBuenosAiresISO().slice(0, 4));
  if (!Number.isInteger(from) || from < TREASURY_FIRST_YEAR || from > thisYear) {
    return NextResponse.json({ error: `El año desde tiene que estar entre ${TREASURY_FIRST_YEAR} y ${thisYear}` }, { status: 400 });
  }
  try {
    const points = (await fetchTreasuryCurves(breaker, from)).flatMap(({ asOfDate, points: curve }) => {
      const point = curve.find((p) => p.label === THREE_MONTHS);
      return point ? [{ date: asOfDate, rate: Number((point.yieldPct / 100).toFixed(6)) }] : [];
    });
    const payload: RiskFreeHistoryResponse = { dates: points.map((p) => p.date), rates: points.map((p) => p.rate) };
    return NextResponse.json(payload, { headers: { "Cache-Control": "public, s-maxage=3600, stale-while-revalidate=86400" } });
  } catch (err) {
    console.warn("[risk-free]", err instanceof Error ? err.message : "");
    return NextResponse.json({ error: "El Tesoro de EE.UU. no respondió" }, { status: 503, headers: { "Cache-Control": "no-store" } });
  }
}

export const GET = withRateLimit({ routeKey: "risk-free", limit: 30, windowSec: 60 }, handleGet);
