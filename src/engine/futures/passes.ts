import { futurePriceFor } from "@/engine/futures/curve";
import { ratesFromRatio, type TermRates } from "@/engine/futures/rateConversion";
import type { RofexCurvePoint, SyntheticsPriceBasis } from "@/types/turbonos";

/** Comprar el largo y vender el corto ("buy"), o al revés. */
export type PassSide = "buy" | "sell";

export interface FuturesPass {
  short: RofexCurvePoint;
  long: RofexCurvePoint;
  /** Días entre un vencimiento y el otro. */
  days: number;
  /** Pesos por dólar que se pagan (comprando el pase) o se cobran (vendiéndolo). */
  points: number;
  rates: TermRates | null;
}

/**
 * El pase armado con dos contratos. En ejecutable cada pata va a la punta que le toca: comprar el pase
 * paga el ask del largo y cobra el bid del corto. null si falta alguna.
 */
export function buildPass(short: RofexCurvePoint, long: RofexCurvePoint, side: PassSide = "buy", priceBasis: SyntheticsPriceBasis = "mid"): FuturesPass | null {
  const days = long.days - short.days;
  const far = futurePriceFor(long, side, priceBasis);
  const near = futurePriceFor(short, side === "buy" ? "sell" : "buy", priceBasis);
  if (days <= 0 || !far || !near) return null;
  return { short, long, days, points: far.price - near.price, rates: ratesFromRatio(far.price / near.price, days) };
}

/** Todos los pases posibles, del corto al largo: la matriz triangular leída por filas. */
export function buildPassMatrix(points: readonly RofexCurvePoint[], priceBasis: SyntheticsPriceBasis = "mid"): FuturesPass[] {
  return points.flatMap((short, i) => points.slice(i + 1).flatMap((long) => buildPass(short, long, "buy", priceBasis) ?? []));
}
