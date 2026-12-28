import { NextResponse } from "next/server";
import { screenerResponse } from "@/lib/equity/screener";

/** Se arma en el build: los balances y los avisos de dividendos cambian con el código. Los precios se ponen en la pantalla. */
export const dynamic = "force-static";

export const GET = () => NextResponse.json(screenerResponse());
