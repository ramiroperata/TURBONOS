import { NextResponse } from "next/server";
import { comparablesResponse } from "@/lib/equity/comparables";

/** Se arma en el build: los balances cambian con el código. Los precios se ponen en la pantalla. */
export const dynamic = "force-static";

export const GET = () => NextResponse.json(comparablesResponse());
