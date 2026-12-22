import { adjustFollowingBusinessDay } from "@/lib/calendarAR";
import {
  computeBondRiskMetrics,
  computeImpliedTEA,
  diffCalendarDays,
} from "@/engine/dcfEngine";
import {
  DEFAULT_ARS_FIXED_RATE_VOL_PP,
  DEFAULT_DUAL_VOL_CONFIG,
  margrabeMax,
  valueEmbeddedPut,
} from "@/engine/optionMath";
import type {
  BondValuation,
  ModelTransparency,
  DualOptionPricing,
  DualOptionVolConfig,
  EmbeddedPutAnalysis,
} from "@/types/turbonos";

export { DEFAULT_DUAL_VOL_CONFIG, normalCdf } from "@/engine/optionMath";

/** Desplazamiento de la banda de correlación (±0,25, acotada a [−0,95; 0,95]). */
export const CORRELATION_BAND_SHIFT = 0.25;
export const CORRELATION_BAND_LIMIT = 0.95;
/** Desplazamiento de la banda de volatilidad (±5 pp, piso 1%). */
export const VOL_BAND_SHIFT_PP = 5;
export const VOL_BAND_FLOOR_PP = 1;

const num = (v: number, d = 2) => v.toLocaleString("es-AR", { maximumFractionDigits: d });

/**
 * Valor tiempo de Margrabe (max(A, B) − intrínseco) para una volatilidad y correlación dadas.
 * Menor correlación o mayor volatilidad ⇒ mayor σ_eff ⇒ mayor valor tiempo.
 */
export function margrabeTimeValue(
  pA: number,
  pB: number,
  years: number,
  volAPct: number,
  volBPct: number,
  correlation: number
): number {
  const m = margrabeMax(pA, pB, years, volAPct / 100, volBPct / 100, correlation);
  return Math.max(0, m.totalPV - m.intrinsicPV);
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

  const rhoHigh = Math.min(CORRELATION_BAND_LIMIT, correlation + CORRELATION_BAND_SHIFT);
  const rhoLow = Math.max(-CORRELATION_BAND_LIMIT, correlation - CORRELATION_BAND_SHIFT);
  const volDown = (v: number) => Math.max(VOL_BAND_FLOOR_PP, v - VOL_BAND_SHIFT_PP);
  const tv = (va: number, vb: number, rho: number) => margrabeTimeValue(pA, pB, T, va, vb, rho);
  const transparency: ModelTransparency = {
    modelLabel: "Opción de intercambio de Margrabe",
    assumptions: [
      "Margrabe (1978), lognormal",
      `Vol ${legA.shortLabel} ${num(volAPct, 1)}%`,
      `Vol ${legB.shortLabel} ${num(volBPct, 1)}%`,
      `Correlación ${num(correlation)}`,
      `σ intercambio ${num(spreadVolPct, 1)}%`,
    ],
    bands: [
      {
        metricLabel: "Valor tiempo por correlación",
        low: tv(volAPct, volBPct, rhoHigh),
        base: timeValuePV,
        high: tv(volAPct, volBPct, rhoLow),
        lowLabel: `ρ ${num(rhoHigh)}`,
        baseLabel: `ρ ${num(correlation)}`,
        highLabel: `ρ ${num(rhoLow)}`,
        unit: "price",
      },
      {
        metricLabel: "Valor tiempo por volatilidad",
        low: tv(volDown(volAPct), volDown(volBPct), correlation),
        base: timeValuePV,
        high: tv(volAPct + VOL_BAND_SHIFT_PP, volBPct + VOL_BAND_SHIFT_PP, correlation),
        lowLabel: `σ −${VOL_BAND_SHIFT_PP} pp`,
        baseLabel: "σ base",
        highLabel: `σ +${VOL_BAND_SHIFT_PP} pp`,
        unit: "price",
      },
    ],
    warnings:
      timeValuePctOfMarket !== null && timeValuePctOfMarket > 1
        ? ["El valor tiempo pesa más de 1% del precio: el edge del dual depende de la correlación supuesta."]
        : [],
  };

  return {
    transparency,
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

  const putAt = (volPp: number) =>
    valueEmbeddedPut({
      flows: valuation.projectedFlows,
      putDate: put.date,
      daysToPut,
      strike: put.strikePrice,
      rateVolPp: volPp,
    })?.optionPV ?? null;
  const baseVol = DEFAULT_ARS_FIXED_RATE_VOL_PP;
  const lowVol = Math.max(VOL_BAND_FLOOR_PP, baseVol - VOL_BAND_SHIFT_PP);
  const highVol = baseVol + VOL_BAND_SHIFT_PP;
  const putLow = putAt(lowVol);
  const putHigh = putAt(highVol);
  const transparency: ModelTransparency = {
    modelLabel: "PUT del tenedor (Black sobre el precio forward)",
    assumptions: [
      "Black-76 sobre la continuación forward",
      `Vol de tasa ${num(baseVol, 1)} pp`,
      "Curva forward de la valuación",
      `Strike ${num(put.strikePrice)}`,
    ],
    bands:
      putVal !== null && putLow !== null && putHigh !== null
        ? [
            {
              metricLabel: "Valor de la opción",
              low: putLow,
              base: putVal.optionPV,
              high: putHigh,
              lowLabel: `Vol ${num(lowVol, 1)} pp`,
              baseLabel: `Vol ${num(baseVol, 1)} pp`,
              highLabel: `Vol ${num(highVol, 1)} pp`,
              unit: "price",
            },
          ]
        : [],
    warnings:
      putVal === null
        ? ["Sin flujos posteriores al PUT para valuar la continuación: se usa la diferencia de VP."]
        : [],
  };

  return {
    transparency,
    putFlows,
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
