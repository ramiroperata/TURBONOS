import { computeBondRiskMetrics, computeImpliedTEA } from "@/engine/dcfEngine";
import { teaToUnit } from "@/engine/yieldDisplay";
import type { BondValuation } from "@/types/turbonos";

/**
 * Un bono en dólares, con la TIR y la duration que salen de `usdPrice`. La valuación trae las de una sola
 * especie, la que se eligió en Renta fija: el mismo bono en MEP y en cable no rinde lo mismo. null: no hay
 * precio en dólares, y tampoco tasa.
 */
export function atUsdPrice(v: BondValuation, usdPrice: number | null): BondValuation {
  // Es el mismo precio con el que se valuó: sus tasas ya sirven.
  if (usdPrice !== null && v.marketPrice !== null && Math.abs(usdPrice / v.marketPrice - 1) < 1e-9) return v;
  const tea = usdPrice !== null ? computeImpliedTEA(v.projectedFlows, usdPrice) : null;
  if (usdPrice === null || tea === null) {
    return { ...v, marketPrice: usdPrice, impliedTEA: null, impliedTEM: null, impliedTNA: null, macaulayDuration: null, modifiedDuration: null, convexity: null, dv01: null };
  }
  return {
    ...v,
    marketPrice: usdPrice,
    impliedTEA: tea,
    impliedTEM: teaToUnit(tea, "tem"),
    impliedTNA: teaToUnit(tea, "tna"),
    ...computeBondRiskMetrics(v.projectedFlows, usdPrice, tea),
  };
}
