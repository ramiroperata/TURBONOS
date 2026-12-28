import { ratesFromRatio } from "@/engine/futures/rateConversion";

/**
 * Futuro teórico: el A3500 llevado al vencimiento con la tasa en pesos y sin la tasa en dólares.
 * Con la tasa en dólares en 0, la diferencia contra el futuro es la tasa en dólares cubierta, no un
 * precio equivocado.
 */
export function theoreticalFuture(input: { spot: number; days: number; arsTeaPct: number; usdTeaPct?: number }): number {
  const { spot, days, arsTeaPct, usdTeaPct = 0 } = input;
  return spot * Math.pow((1 + arsTeaPct / 100) / (1 + usdTeaPct / 100), days / 365);
}

/**
 * Cuánto cuesta entrar y salir, en puntos de TNA: el ancho de las puntas más las comisiones, llevados a
 * un año. null si falta una punta o el plazo es muy corto para anualizar.
 */
export function roundTripCostPct(input: { spot: number; days: number; bid: number | null; ask: number | null; feesPct: number }): number | null {
  const { spot, days, bid, ask, feesPct } = input;
  if (!bid || !ask || ask < bid) return null;
  return ratesFromRatio(1 + (ask - bid) / spot + feesPct / 100, days)?.tnaPct ?? null;
}
