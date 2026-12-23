/**
 * Margen de mercado sobre TAMAR: lo que paga hoy el precio por encima de la tasa, no el margen
 * con el que se emitió el papel. Es la medida con la que se comparan los bonos a tasa variable,
 * porque no depende de qué camino se suponga para la TAMAR.
 *
 * Método (discount margin): se proyecta la última TAMAR publicada constante hasta el
 * vencimiento, se calcula la TIR a precio de mercado, se la pasa a TNA con la capitalización de
 * la TAMAR (365/32) y se le resta la tasa. En los duales se mide la pata TAMAR.
 *
 * Contraste al 18/12/2026 contra los márgenes de 1816 que publica Petrini Valores: 11 de 13
 * papeles dan igual (0 o 1 pb). M30A7 difiere 4 pb y TMG27, 12: su emisión es la de la Res. Conj.
 * 16/2026 (1/4/2026); BYMA la tiene al 31/3.
 *
 * Puro: sin React ni fetch.
 */
import { createGlobalFromRem, resolveBondCer, getSettlementDateTPlus1, valuateBond } from "@/engine/dcfEngine";
import type { BondValuation, RemDefaults, ScenarioAssumptions } from "@/types/turbonos";

const TAMAR_PERIODS = 365 / 32;

/** TEA (%) → TNA (%) con la capitalización de la TAMAR. */
export function teaToTamarTna(teaPct: number): number {
  return (Math.pow(1 + Math.max(-0.95, teaPct / 100), 1 / TAMAR_PERIODS) - 1) * TAMAR_PERIODS * 100;
}

export interface FloatingMargin {
  /** Margen de mercado sobre TAMAR (TNA, %). */
  marginPct: number;
  /** TAMAR usada (TNA, %). */
  tamarTna: number;
  /** Duales CER/TAMAR: TIR real si al vencimiento paga la pata CER. */
  cerLegRealPct: number | null;
}

export function computeFloatingMargins(
  valuations: BondValuation[],
  rem: RemDefaults,
  valuationDateISO: string
): Record<string, FloatingMargin> {
  const tamarTna = rem.tamarCurrent ?? rem.monthly[0]?.tamarTNA;
  const out: Record<string, FloatingMargin> = {};
  if (!(tamarTna !== undefined && tamarTna > 0)) return out;
  const base = createGlobalFromRem(rem);
  const flat = { inflationMonthlyPct: 0, devalMonthlyPct: 0, tamarTNA: tamarTna };
  // Sin inflación ni devaluación, en un dual gana siempre la pata TAMAR.
  const scenario: ScenarioAssumptions = {
    ...base,
    monthly: base.monthly.map((m) => ({ month: m.month, ...flat })),
    longTerm: flat,
  };
  const settlement = getSettlementDateTPlus1(valuationDateISO);
  for (const v of valuations) {
    const { bond, marketPrice } = v;
    const isDual = bond.type === "DUAL_CER_TAMAR" || bond.type === "DUAL_TAMAR_DL";
    if ((bond.type !== "TAMAR" && !isDual) || v.isAnomalousQuote || marketPrice === null || v.daysToMaturity < 15) continue;
    const res = valuateBond({
      bond,
      rem,
      globalScenario: scenario,
      quote: { ticker: bond.ticker, bid: marketPrice, ask: marketPrice, last: marketPrice, mid: marketPrice, volume: 0, pctChange: null },
      priceMode: "mid",
      valuationDateISO,
    });
    if (res.impliedTEA === null) continue;
    let cerLegRealPct: number | null = null;
    if (bond.type === "DUAL_CER_TAMAR" && bond.cerBase) {
      const cerValue = (100 * resolveBondCer(bond, rem, base, settlement).cerValue) / bond.cerBase;
      cerLegRealPct = (Math.pow(cerValue / marketPrice, 365 / v.daysToMaturity) - 1) * 100;
    }
    out[bond.ticker] = { marginPct: teaToTamarTna(res.impliedTEA) - tamarTna, tamarTna, cerLegRealPct };
  }
  return out;
}
