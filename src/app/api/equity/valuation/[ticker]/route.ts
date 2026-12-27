import { NextResponse } from "next/server";
import { COMPANY_PAPERS } from "@/lib/equity/companyData";
import { valuationHistoryOf } from "@/lib/equity/valuationHistory";

/** Los balances como se fueron presentando, para las bandas de valuación. Se arma en el build: cambian con el código. */
export const dynamic = "force-static";
export const dynamicParams = false;
export const generateStaticParams = (): Array<{ ticker: string }> =>
  COMPANY_PAPERS.filter((paper) => valuationHistoryOf(paper) !== null).map(({ symbol }) => ({ ticker: symbol }));

export async function GET(_req: Request, { params }: RouteContext<"/api/equity/valuation/[ticker]">) {
  const { ticker } = await params;
  const paper = COMPANY_PAPERS.find((p) => p.symbol === ticker);
  const history = paper && valuationHistoryOf(paper);
  return history ? NextResponse.json(history) : NextResponse.json({ error: "Sin historia de balances de ese papel" }, { status: 404 });
}
