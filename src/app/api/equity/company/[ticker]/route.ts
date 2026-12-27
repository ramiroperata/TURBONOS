import { NextResponse } from "next/server";
import { COMPANY_PAPERS, companyDataOf } from "@/lib/equity/companyData";

/** Se arma en el build, una respuesta por papel: los balances cambian con el código. Los precios se ponen en la pantalla. */
export const dynamic = "force-static";
export const dynamicParams = false;
export const generateStaticParams = (): Array<{ ticker: string }> => COMPANY_PAPERS.map(({ symbol }) => ({ ticker: symbol }));

export async function GET(_req: Request, { params }: RouteContext<"/api/equity/company/[ticker]">) {
  const { ticker } = await params;
  const paper = COMPANY_PAPERS.find((p) => p.symbol === ticker);
  return paper ? NextResponse.json(companyDataOf(paper)) : NextResponse.json({ error: "Sin balances de ese papel" }, { status: 404 });
}
