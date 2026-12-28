import { NextResponse } from "next/server";
import { getTodayBuenosAiresISO } from "@/engine/dcfEngine";
import { DATA912_TICKER } from "@/lib/data912History";
import { MAX_QUOTE_FUNDS, MAX_QUOTE_SYMBOLS } from "@/lib/portfolio/marketRequests";
import { buildQuotesPayload, loadQuotesSources } from "@/lib/portfolio/quotes";
import { withRateLimit } from "@/lib/rateLimit";

export const dynamic = "force-dynamic";

const MAX_FUND_NAME = 120;

const list = (value: string | null) => [...new Set((value ?? "").split(",").map((s) => s.trim()).filter(Boolean))];

async function handleGet(req: Request) {
  const params = new URL(req.url).searchParams;
  const symbols = list(params.get("symbols"))
    .map((s) => s.toUpperCase())
    .filter((s) => DATA912_TICKER.test(s));
  const funds = list(params.get("funds")).filter((f) => f.length <= MAX_FUND_NAME);
  if (symbols.length > MAX_QUOTE_SYMBOLS || funds.length > MAX_QUOTE_FUNDS) {
    return NextResponse.json({ error: `Pedí hasta ${MAX_QUOTE_SYMBOLS} símbolos y ${MAX_QUOTE_FUNDS} fondos por consulta.` }, { status: 400 });
  }

  const { isPartial, ...sources } = await loadQuotesSources(funds.length > 0);
  if (sources.stocks.length === 0 && sources.cedears.length === 0 && sources.fundRows.length === 0) {
    return NextResponse.json(
      { error: "Las cotizaciones no están disponibles" },
      { status: 503, headers: { "Cache-Control": "no-store" } }
    );
  }
  const payload = buildQuotesPayload({
    symbols,
    funds,
    ...sources,
    todayISO: getTodayBuenosAiresISO(),
    updatedAt: new Date().toISOString(),
  });
  return NextResponse.json(payload, {
    headers: {
      "Cache-Control": isPartial ? "public, s-maxage=15, stale-while-revalidate=30" : "public, s-maxage=60, stale-while-revalidate=120",
    },
  });
}

/** Rate limit por IP: 60 consultas cada 60 s (ver src/lib/rateLimit.ts). */
export const GET = withRateLimit({ routeKey: "portfolio-quotes", limit: 60, windowSec: 60 }, handleGet);
