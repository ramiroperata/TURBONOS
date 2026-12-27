import { NextResponse } from "next/server";
import { COMPANY_PAPERS, companyStatementsOf } from "@/lib/equity/companyData";

/** Los estados contables completos de una empresa, por papel. Se arma en el build: cambian con el código. */
export const dynamic = "force-static";
export const dynamicParams = false;
export const generateStaticParams = (): Array<{ ticker: string }> =>
  COMPANY_PAPERS.filter((paper) => companyStatementsOf(paper) !== null).map(({ symbol }) => ({ ticker: symbol }));

export async function GET(_req: Request, { params }: RouteContext<"/api/equity/statements/[ticker]">) {
  const { ticker } = await params;
  const paper = COMPANY_PAPERS.find((p) => p.symbol === ticker);
  const statements = paper && companyStatementsOf(paper);
  return statements ? NextResponse.json(statements) : NextResponse.json({ error: "Sin estados contables de ese papel" }, { status: 404 });
}
