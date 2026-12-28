import { NextResponse } from "next/server";
import { applyProtectedCacheHeaders } from "@/lib/appAccess";
import { COMPANY_PAPERS } from "@/lib/equity/companyData";
import { valuationHistoryOf } from "@/lib/equity/valuationHistory";

/** Los balances como se fueron presentando, para las bandas de valuación. Se calcula bajo demanda con caché en CDN. */
const CACHE_OK = { "Cache-Control": "public, s-maxage=86400, stale-while-revalidate=604800" };
const CACHE_MISSING = { "Cache-Control": "public, s-maxage=3600" };

export async function GET(_req: Request, { params }: RouteContext<"/api/equity/valuation/[ticker]">) {
  const { ticker } = await params;
  const paper = COMPANY_PAPERS.find((p) => p.symbol === ticker);
  const history = paper && valuationHistoryOf(paper);
  const response = history
    ? NextResponse.json(history, { headers: CACHE_OK })
    : NextResponse.json({ error: "Sin historia de balances de ese papel" }, { status: 404, headers: CACHE_MISSING });
  applyProtectedCacheHeaders(response.headers);
  return response;
}
