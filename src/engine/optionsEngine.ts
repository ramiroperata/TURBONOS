import { adjustFollowingBusinessDay } from "@/lib/calendarAR";
import {
  computeBondRiskMetrics,
  computeImpliedTEA,
  diffCalendarDays,
} from "@/engine/dcfEngine";
import { DEFAULT_DUAL_VOL_CONFIG, margrabeMax, valueEmbeddedPut } from "@/engine/optionMath";
import type {
  BondValuation,
  DualOptionPricing,
  DualOptionVolConfig,
  EmbeddedPutAnalysis,
} from "@/types/turbonos";

export { DEFAULT_DUAL_VOL_CONFIG, normalCdf } from "@/engine/optionMath";

/**
 * Valúa la opción de intercambio embebida en Bonos Duales (max(Pata A, Pata B))
 * mediante la fórmula analítica exacta de Margrabe (1978).
 */
export function priceDualOptionMargrabe(
  valuation: BondValuation,
  volConfig?: Partial<DualOptionVolConfig>
): DualOptionPricing | null {
  if (!valuation.dualPayoff || valuation.daysToMaturity <= 0) return null;

  const cfg: DualOptionVolConfig = {
    ...DEFAULT_DUAL_VOL_CONFIG,
    ...volConfig,
  };

  const { legA, legB } = valuation.dualPayoff;
  const pA = legA.presentValue;
  const pB = legB.presentValue;
  const T = valuation.daysToMaturity / 365;

  if (pA <= 0 || pB <= 0) return null;

  const isCerTamar = valuation.bond.type === "DUAL_CER_TAMAR";
  const volAPct = Math.max(0, isCerTamar ? cfg.volCerPct : cfg.volDlPct);
  const volBPct = Math.max(0, cfg.volTamarPct);
  const correlation = Math.max(
    -0.99,
    Math.min(0.99, isCerTamar ? cfg.corrCerTamar : cfg.corrDlTamar)
  );

  const m = margrabeMax(pA, pB, T, volAPct / 100, volBPct / 100, correlation);
  const spreadVolPct = m.sigma * 100;
  const intrinsicPV = m.intrinsicPV;
  const deltaLegA = m.deltaA;
  const deltaLegB = m.deltaB;
  const probLegAWins = m.probAWins;
  const totalOptionPV = m.totalPV;

  const timeValuePV = Math.max(0, totalOptionPV - intrinsicPV);
  const timeValuePctOfIntrinsic =
    intrinsicPV > 0 ? (timeValuePV / intrinsicPV) * 100 : 0;
  const timeValuePctOfMarket =
    valuation.marketPrice !== null && valuation.marketPrice > 0
      ? (timeValuePV / valuation.marketPrice) * 100
      : null;

  return {
    legALabel: legA.shortLabel,
    legBLabel: legB.shortLabel,
    legAPV: pA,
    legBPV: pB,
    intrinsicPV,
    timeValuePV,
    totalOptionPV,
    timeValuePctOfIntrinsic,
    timeValuePctOfMarket,
    deltaLegA,
    deltaLegB,
    probLegAWins,
    spreadVolPct,
    volAPct,
    volBPct,
    correlation,
    yearsToMaturity: T,
  };
}

/**
 * Analiza bonos con opción PUT embebida (ej. TY30P, BPOA8):
 * calcula YTM, YTP (Yield to Put), YTW, YTB, Modified Duration a cada fecha
 * y el valor piso de la opción de rescate anticipado.
 */
export function computeEmbeddedPutAnalysis(
  valuation: BondValuation
): EmbeddedPutAnalysis | null {
  const put = valuation.bond.embeddedPut;
  if (!put) return null;

  const putPaymentDate = adjustFollowingBusinessDay(put.date);
  const daysToPut = diffCalendarDays(valuation.settlementDate, putPaymentDate);
  if (daysToPut <= 0) return null;

  const putFlows: Array<{ daysFromSettlement: number; nominalAmount: number }> = [];
  let hasFlowOnPutDate = false;

  for (const flow of valuation.projectedFlows) {
    if (flow.date < put.date) {
      putFlows.push({
        daysFromSettlement: flow.daysFromSettlement,
        nominalAmount: flow.nominalAmount,
      });
    } else if (flow.date === put.date) {
      const remainingStrike = Math.max(0, put.strikePrice - flow.nominalPrincipal);
      putFlows.push({
        daysFromSettlement: flow.daysFromSettlement,
        nominalAmount: flow.nominalAmount + remainingStrike,
      });
      hasFlowOnPutDate = true;
    }
  }

  if (!hasFlowOnPutDate) {
    putFlows.push({
      daysFromSettlement: daysToPut,
      nominalAmount: put.strikePrice,
    });
  }

  const mktPx =
    valuation.marketPrice !== null && valuation.marketPrice > 0
      ? valuation.marketPrice
      : null;

  const ytmPct = valuation.impliedTEA;
  const ytpPct = mktPx !== null ? computeImpliedTEA(putFlows, mktPx) : null;
  // El PUT es del tenedor: él elige, así que el rendimiento que puede asegurarse comprando
  // hoy es el mayor de YTM e YTP (el "worst" de un callable no aplica acá).
  const ytbPct =
    ytmPct !== null && ytpPct !== null ? Math.max(ytmPct, ytpPct) : (ytmPct ?? ytpPct);
  const ytwPct = ytbPct;

  const pvToMaturity = valuation.straightPresentValue ?? valuation.presentValue;
  const putVal = valueEmbeddedPut({
    flows: valuation.projectedFlows,
    putDate: put.date,
    daysToPut,
    strike: put.strikePrice,
  });
  const discRate = Math.max(-0.95, valuation.effectiveDiscountRateTEA / 100);
  const pvToPut =
    putVal !== null
      ? pvToMaturity - putVal.forwardContinuation * putVal.dfToPut + put.strikePrice * putVal.dfToPut
      : putFlows.reduce(
          (sum, f) => sum + f.nominalAmount / Math.pow(1 + discRate, f.daysFromSettlement / 365),
          0
        );
  // Valor de la opción: intrínseco forward + valor temporal (Black, vol de tasa supuesta)
  const putFloorValuePV = putVal?.optionPV ?? Math.max(0, pvToPut - pvToMaturity);

  // Criterio de ejercicio: a la fecha del PUT se ejerce si seguir vale menos que el strike
  // con la curva forward actual (no comparando TIRs a plazos distintos).
  const isPutInTheMoney = putVal !== null ? putVal.exerciseExpected : pvToPut > pvToMaturity;

  const mdToMaturity = valuation.modifiedDuration;
  const mdToPut =
    mktPx !== null && ytpPct !== null
      ? computeBondRiskMetrics(putFlows, mktPx, ytpPct).modifiedDuration
      : null;

  return {
    putDate: put.date,
    putPaymentDate,
    daysToPut,
    strikePrice: put.strikePrice,
    ytmPct,
    ytpPct,
    ytwPct,
    ytbPct,
    mdToMaturity,
    mdToPut,
    isPutInTheMoney,
    recommendedExercise: isPutInTheMoney ? "PUT" : "HOLD_TO_MATURITY",
    putFloorValuePV,
    pvToMaturity,
    pvToPut,
    description: put.description,
  };
}
