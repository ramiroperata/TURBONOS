import type { FutureVsBandRow } from "@/engine/macro/bandProjection";
import { remDollar } from "@/engine/macro/bandTouch";
import { shiftMonth } from "@/engine/macro/months";
import type { MacroPoint } from "@/types/macro";
import type { RofexCurvePoint } from "@/types/turbonos";

/** Meses hacia adelante que releva el REM: después se completa con el ritmo parejo hasta su dato a 12 meses. */
const SURVEYED_MONTHS = 6;

export interface PriceReferenceRow {
  point: RofexCurvePoint;
  /** El A3500 de la rueda si sube lo que dice el REM hasta el vencimiento. null más allá de lo que cubre. */
  rem: { price: number; estimated: boolean } | null;
  /** Futuro contra el dólar del REM, en %. */
  overRemPct: number | null;
  band: Pick<FutureVsBandRow, "ceiling" | "floor" | "roomPct" | "projected"> | null;
}

/** Cada contrato contra el dólar del REM y contra la banda del día en que vence. */
export function comparePrices(input: {
  points: readonly RofexCurvePoint[];
  /** A3500 de la rueda de los futuros, con su fecha. */
  spot: MacroPoint;
  remPath: ReadonlyArray<{ month: string; devalMonthlyPct: number }>;
  /** Fecha del relevamiento del REM. Sin ella no se sabe qué mes está relevado: va todo como estimado. */
  remSurveyDate: string | undefined;
  bandRows: readonly FutureVsBandRow[];
}): PriceReferenceRow[] {
  const { points, spot, remPath, remSurveyDate, bandRows } = input;
  const lastSurveyed = remSurveyDate ? shiftMonth(remSurveyDate.slice(0, 7), SURVEYED_MONTHS) : "";
  const bands = new Map(bandRows.map((r) => [r.symbol, r]));
  return points.map((point) => {
    const price = remDollar(spot, point.maturityDate, remPath);
    return {
      point,
      rem: price === null ? null : { price, estimated: point.maturityDate.slice(0, 7) > lastSurveyed },
      overRemPct: price === null ? null : (point.midPrice / price - 1) * 100,
      band: bands.get(point.symbol) ?? null,
    };
  });
}
