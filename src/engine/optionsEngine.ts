import { adjustFollowingBusinessDay } from "@/lib/calendarAR";
import {
  computeBondRiskMetrics,
  computeImpliedTEA,
  diffCalendarDays,
} from "@/engine/dcfEngine";
import type {
  BondValuation,
  DualOptionPricing,
  DualOptionVolConfig,
  EmbeddedPutAnalysis,
} from "@/types/turbonos";

export const DEFAULT_DUAL_VOL_CONFIG: DualOptionVolConfig = {
  volCerPct: 14.0,
  volTamarPct: 10.0,
  volDlPct: 24.0,
  corrCerTamar: 0.65,
  corrDlTamar: 0.35,
};

/**
 * Función de distribución acumulada normal estándar N(x)
 * mediante aproximación racional de Abramowitz & Stegun (error < 1e-7).
 */
export function normalCdf(x: number): number {
  if (!Number.isFinite(x)) return x > 0 ? 1 : 0;
  if (x < 0) return 1 - normalCdf(-x);
  const t = 1 / (1 + 0.2316419 * x);
  const poly =
    t *
    (0.31938153 +
      t *
        (-0.356563782 +
          t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
  const pdf = Math.exp(-0.5 * x * x) / Math.sqrt(2 * Math.PI);
  return Math.min(1, Math.max(0, 1 - pdf * poly));
}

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

  const sA = volAPct / 100;
  const sB = volBPct / 100;
  const sigma = Math.sqrt(Math.max(0, sA * sA + sB * sB - 2 * correlation * sA * sB));
  const spreadVolPct = sigma * 100;
  const volSqrtT = sigma * Math.sqrt(T);
  const intrinsicPV = Math.max(pA, pB);

  let deltaLegA: number;
  let deltaLegB: number;
  let probLegAWins: number;
  let totalOptionPV: number;

  if (volSqrtT < 1e-6) {
    if (pA >= pB) {
      deltaLegA = 1;
      deltaLegB = 0;
      probLegAWins = 1;
    } else {
      deltaLegA = 0;
      deltaLegB = 1;
      probLegAWins = 0;
    }
    totalOptionPV = intrinsicPV;
  } else {
    const d1 = (Math.log(pA / pB) + 0.5 * volSqrtT * volSqrtT) / volSqrtT;
    const d2 = d1 - volSqrtT;
    deltaLegA = normalCdf(d1);
    deltaLegB = normalCdf(-d2);
    probLegAWins = normalCdf(d2);
    totalOptionPV = pA * deltaLegA + pB * deltaLegB;
  }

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
  const ytwPct =
    ytmPct !== null && ytpPct !== null
      ? Math.min(ytmPct, ytpPct)
      : (ytmPct ?? ytpPct);
  const ytbPct =
    ytmPct !== null && ytpPct !== null
      ? Math.max(ytmPct, ytpPct)
      : (ytmPct ?? ytpPct);

  const discRate = Math.max(-0.95, valuation.effectiveDiscountRateTEA / 100);
  const pvToPut = putFlows.reduce(
    (sum, f) => sum + f.nominalAmount / Math.pow(1 + discRate, f.daysFromSettlement / 365),
    0
  );
  const pvToMaturity = valuation.presentValue;
  const putFloorValuePV = Math.max(0, pvToPut - pvToMaturity);

  const isPutInTheMoney =
    ytpPct !== null && ytmPct !== null
      ? ytpPct > ytmPct + 0.05
      : pvToPut > pvToMaturity + 0.05;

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
