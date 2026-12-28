import { NextResponse } from "next/server";
import { applyProtectedCacheHeaders } from "@/lib/appAccess";
import { COMPANY_PAPERS, companyDataOf } from "@/lib/equity/companyData";

/** Se calcula bajo demanda con caché en CDN: evita cientos de rutas estáticas en cada build. Los precios se ponen en la pantalla. */
const CACHE_OK = { "Cache-Control": "public, s-maxage=86400, stale-while-revalidate=604800" };
const CACHE_MISSING = { "Cache-Control": "public, s-maxage=3600" };

export async function GET(_req: Request, { params }: RouteContext<"/api/equity/company/[ticker]">) {
  const { ticker } = await params;
  const paper = COMPANY_PAPERS.find((p) => p.symbol === ticker);
  const response = paper
    ? NextResponse.json(companyDataOf(paper), { headers: CACHE_OK })
    : NextResponse.json({ error: "Sin balances de ese papel" }, { status: 404, headers: CACHE_MISSING });
  applyProtectedCacheHeaders(response.headers);
  return response;
}
