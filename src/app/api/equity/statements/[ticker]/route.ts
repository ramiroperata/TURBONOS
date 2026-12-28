import { NextResponse } from "next/server";
import { applyProtectedCacheHeaders } from "@/lib/appAccess";
import { COMPANY_PAPERS, companyStatementsOf } from "@/lib/equity/companyData";

/** Los estados contables completos de una empresa, bajo demanda con caché en CDN: evita cientos de rutas estáticas en cada build. */
const CACHE_OK = { "Cache-Control": "public, s-maxage=86400, stale-while-revalidate=604800" };
const CACHE_MISSING = { "Cache-Control": "public, s-maxage=3600" };

export async function GET(_req: Request, { params }: RouteContext<"/api/equity/statements/[ticker]">) {
  const { ticker } = await params;
  const paper = COMPANY_PAPERS.find((p) => p.symbol === ticker);
  const statements = paper && companyStatementsOf(paper);
  const response = statements
    ? NextResponse.json(statements, { headers: CACHE_OK })
    : NextResponse.json({ error: "Sin estados contables de ese papel" }, { status: 404, headers: CACHE_MISSING });
  applyProtectedCacheHeaders(response.headers);
  return response;
}
