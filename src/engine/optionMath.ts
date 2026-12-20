import type { DualOptionVolConfig } from "@/types/turbonos";

/**
 * Matemática de opciones sin dependencias de motores (la usan dcfEngine, para incluir
 * el valor de las opciones embebidas en el VP, y optionsEngine, para el desglose).
 */

export const DEFAULT_DUAL_VOL_CONFIG: DualOptionVolConfig = {
  volCerPct: 14.0,
  volTamarPct: 10.0,
  volDlPct: 24.0,
  corrCerTamar: 0.65,
  corrDlTamar: 0.35,
};

/**
 * Volatilidad normal anual supuesta de la tasa fija en pesos (puntos porcentuales).
 * Se usa para valuar el PUT del tenedor (TY30P): σ precio ≈ MD forward × σ tasa.
 */
export const DEFAULT_ARS_FIXED_RATE_VOL_PP = 8;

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

export interface MargrabeResult {
  totalPV: number;
  intrinsicPV: number;
  timeValuePV: number;
  deltaA: number;
  deltaB: number;
  probAWins: number;
  sigma: number;
}

/** max(A, B) al vencimiento T (años) con valores presentes pA, pB (Margrabe 1978). */
export function margrabeMax(
  pA: number,
  pB: number,
  T: number,
  volA: number,
  volB: number,
  corr: number
): MargrabeResult {
  const sigma = Math.sqrt(Math.max(0, volA * volA + volB * volB - 2 * corr * volA * volB));
  const volSqrtT = sigma * Math.sqrt(Math.max(0, T));
  const intrinsicPV = Math.max(pA, pB);
  if (volSqrtT < 1e-6 || pA <= 0 || pB <= 0) {
    const aWins = pA >= pB;
    return {
      totalPV: intrinsicPV,
      intrinsicPV,
      timeValuePV: 0,
      deltaA: aWins ? 1 : 0,
      deltaB: aWins ? 0 : 1,
      probAWins: aWins ? 1 : 0,
      sigma,
    };
  }
  const d1 = (Math.log(pA / pB) + 0.5 * volSqrtT * volSqrtT) / volSqrtT;
  const d2 = d1 - volSqrtT;
  const deltaA = normalCdf(d1);
  const deltaB = normalCdf(-d2);
  const totalPV = pA * deltaA + pB * deltaB;
  return {
    totalPV,
    intrinsicPV,
    timeValuePV: Math.max(0, totalPV - intrinsicPV),
    deltaA,
    deltaB,
    probAWins: normalCdf(d2),
    sigma,
  };
}

/** Valor temporal de la opción dual con la configuración de volatilidades por defecto. */
export function dualTimeValuePV(
  type: "DUAL_CER_TAMAR" | "DUAL_TAMAR_DL",
  pA: number,
  pB: number,
  T: number,
  cfg: DualOptionVolConfig = DEFAULT_DUAL_VOL_CONFIG
): number {
  const isCerTamar = type === "DUAL_CER_TAMAR";
  const volA = Math.max(0, isCerTamar ? cfg.volCerPct : cfg.volDlPct) / 100;
  const volB = Math.max(0, cfg.volTamarPct) / 100;
  const corr = Math.max(-0.99, Math.min(0.99, isCerTamar ? cfg.corrCerTamar : cfg.corrDlTamar));
  return margrabeMax(pA, pB, T, volA, volB, corr).timeValuePV;
}

/**
 * PUT europeo (Black-76) sobre el precio forward de un bono.
 * @param forwardPrice valor de continuación a la fecha de ejercicio
 * @param strike precio de ejercicio
 * @param dfToExercise factor de descuento hasta la fecha de ejercicio
 * @param priceVol volatilidad lognormal anual del precio
 */
export function blackPutPV(
  forwardPrice: number,
  strike: number,
  dfToExercise: number,
  T: number,
  priceVol: number
): { totalPV: number; intrinsicPV: number } {
  const intrinsicPV = dfToExercise * Math.max(0, strike - forwardPrice);
  const volSqrtT = priceVol * Math.sqrt(Math.max(0, T));
  if (!(forwardPrice > 0) || !(strike > 0) || volSqrtT < 1e-6) {
    return { totalPV: intrinsicPV, intrinsicPV };
  }
  const d1 = (Math.log(forwardPrice / strike) + 0.5 * volSqrtT * volSqrtT) / volSqrtT;
  const d2 = d1 - volSqrtT;
  const totalPV = dfToExercise * (strike * normalCdf(-d2) - forwardPrice * normalCdf(-d1));
  return { totalPV: Math.max(intrinsicPV, totalPV), intrinsicPV };
}

export interface EmbeddedPutValuation {
  /** Valor a la fecha del PUT de los flujos posteriores (descontados con la curva forward). */
  forwardContinuation: number;
  dfToPut: number;
  yearsToPut: number;
  forwardYieldPct: number | null;
  forwardModifiedDuration: number | null;
  /** Valor presente de la opción (intrínseco + temporal). */
  optionPV: number;
  intrinsicPV: number;
  /** Ejercer si a la fecha del PUT seguir vale menos que el strike. */
  exerciseExpected: boolean;
}

/**
 * Valúa el PUT del tenedor con los flujos ya descontados del bono.
 * Flujos con fecha posterior a `putDate` forman la continuación; el cupón de la fecha
 * del PUT se cobra igual en ambos casos y no entra.
 */
export function valueEmbeddedPut(params: {
  flows: Array<{ date: string; daysFromSettlement: number; nominalAmount: number; discountFactor: number }>;
  putDate: string;
  daysToPut: number;
  strike: number;
  rateVolPp?: number;
}): EmbeddedPutValuation | null {
  const { flows, putDate, daysToPut, strike } = params;
  const rateVol = (params.rateVolPp ?? DEFAULT_ARS_FIXED_RATE_VOL_PP) / 100;
  if (daysToPut <= 0) return null;

  // DF a la fecha del PUT: interpolación log-lineal entre flujos (DF = 1 en t = 0)
  const nodes = [{ d: 0, lnDf: 0 }, ...flows.filter((f) => f.discountFactor > 0).map((f) => ({ d: f.daysFromSettlement, lnDf: Math.log(f.discountFactor) }))].sort((a, b) => a.d - b.d);
  let lnDfPut = nodes[nodes.length - 1].lnDf * (daysToPut / Math.max(1, nodes[nodes.length - 1].d));
  for (let i = 1; i < nodes.length; i++) {
    if (daysToPut <= nodes[i].d) {
      const a = nodes[i - 1];
      const b = nodes[i];
      lnDfPut = a.lnDf + ((daysToPut - a.d) / Math.max(1, b.d - a.d)) * (b.lnDf - a.lnDf);
      break;
    }
  }
  const dfToPut = Math.exp(lnDfPut);
  const cont = flows.filter((f) => f.date > putDate && f.nominalAmount > 0);
  if (cont.length === 0 || !(dfToPut > 0)) return null;

  const forwardContinuation = cont.reduce((acc, f) => acc + (f.nominalAmount * f.discountFactor) / dfToPut, 0);
  const yearsToPut = daysToPut / 365;

  // TIR y duration modificada forward de la continuación
  const pvAt = (y: number) => cont.reduce((acc, f) => acc + f.nominalAmount / Math.pow(1 + y, (f.daysFromSettlement - daysToPut) / 365), 0);
  let lo = -0.5;
  let hi = 5;
  let forwardYield: number | null = null;
  if (pvAt(lo) >= forwardContinuation && pvAt(hi) <= forwardContinuation) {
    for (let i = 0; i < 100; i++) {
      const mid = (lo + hi) / 2;
      if (pvAt(mid) > forwardContinuation) lo = mid;
      else hi = mid;
    }
    forwardYield = (lo + hi) / 2;
  }
  let forwardModifiedDuration: number | null = null;
  if (forwardYield !== null) {
    const y = forwardYield;
    const mac = cont.reduce((acc, f) => {
      const t = (f.daysFromSettlement - daysToPut) / 365;
      return acc + t * f.nominalAmount / Math.pow(1 + y, t);
    }, 0) / forwardContinuation;
    forwardModifiedDuration = mac / (1 + y);
  }

  const priceVol = (forwardModifiedDuration ?? 0) * rateVol;
  const { totalPV, intrinsicPV } = blackPutPV(forwardContinuation, strike, dfToPut, yearsToPut, priceVol);
  return {
    forwardContinuation,
    dfToPut,
    yearsToPut,
    forwardYieldPct: forwardYield !== null ? forwardYield * 100 : null,
    forwardModifiedDuration,
    optionPV: totalPV,
    intrinsicPV,
    exerciseExpected: forwardContinuation < strike,
  };
}
