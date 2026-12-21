import type { BondValuation, ModelTransparency, UstCurvePoint } from "@/types/turbonos";
import { bootstrapUstZeroCurve } from "./curveAnalyticsEngine";

/**
 * Probabilidad de default implícita (hazard rate constante λ por bono)
 * y recupero implícito bajo convención Recovery of Face Value (RFV)
 * descontando supervivencia y recupero sobre la curva cero cupón del Tesoro de EE.UU.
 */

export interface ImpliedDefaultRow {
  ticker: string;
  quoteTicker: string;
  law: "NY" | "ARG";
  price: number;
  residualPct: number;
  modifiedDuration: number | null;
  maturityYears: number;
  impliedTeaPct: number | null;
  annualHazardPct: number;
  pd1yPct: number;
  pd3yPct: number;
  pd5yPct: number;
  pdToMaturityPct: number;
  impliedRecoveryPct: number | null;
}

export interface DefaultTermPoint {
  horizonYears: number;
  label: string;
  pdNyPct: number | null;
  pdArgPct: number | null;
}

export interface ImpliedDefaultSummary {
  recoveryAssumedPct: number;
  nyHazardPct: number | null;
  argHazardPct: number | null;
  referenceHazardUsedPct: number | null;
  pd1yNyPct: number | null;
  pd3yNyPct: number | null;
  pd5yNyPct: number | null;
  pd5yArgPct: number | null;
}

export interface ImpliedDefaultAnalysis {
  rows: ImpliedDefaultRow[];
  summary: ImpliedDefaultSummary;
  termStructure: DefaultTermPoint[];
  /** Supuestos del modelo y banda de PD 5 años por recupero RFV 25% · base · 45%. */
  transparency: ModelTransparency;
}

/** Recuperos RFV de la banda de sensibilidad (%). */
export const PD_BAND_LOW_RECOVERY_PCT = 25;
export const PD_BAND_HIGH_RECOVERY_PCT = 45;

function median(values: number[]): number | null {
  const sorted = values.filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  if (sorted.length === 0) return null;
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? (sorted[mid - 1] + sorted[mid]) / 2
    : sorted[mid];
}

function zeroDiscountFactor(
  zeroCurve: Array<{ years: number; zeroTeaPct: number }>,
  years: number
): number {
  if (years <= 0 || zeroCurve.length === 0) return 1;
  let zeroPct: number;
  if (years <= zeroCurve[0].years) {
    zeroPct = zeroCurve[0].zeroTeaPct;
  } else if (years >= zeroCurve[zeroCurve.length - 1].years) {
    zeroPct = zeroCurve[zeroCurve.length - 1].zeroTeaPct;
  } else {
    const idx = Math.min(zeroCurve.length - 2, Math.floor(years * 2) - 1);
    const p0 = zeroCurve[Math.max(0, idx)];
    const p1 = zeroCurve[Math.max(0, idx) + 1];
    const w = (years - p0.years) / Math.max(1e-6, p1.years - p0.years);
    zeroPct = p0.zeroTeaPct + (p1.zeroTeaPct - p0.zeroTeaPct) * w;
  }
  return 1 / Math.pow(1 + zeroPct / 100, years);
}

/**
 * Calcula valor presente bajo intensidad de default constante `lambda`:
 * - survivalPv: Σ CF_i * DF_UST(t_i) * exp(-λ * t_i)
 * - defaultUnitPv: Σ C(u) * DF_UST(u) * (exp(-λ * u_{k-1}) - exp(-λ * u_k))
 *   (por cada 1.00 de tasa de recupero R)
 */
export function priceUnderIntensity(params: {
  flows: Array<{ years: number; amount: number; principal: number }>;
  residualPer100: number;
  zeroCurve: Array<{ years: number; zeroTeaPct: number }>;
  lambda: number;
  recoveryRate: number;
}): { totalPv: number; survivalPv: number; defaultUnitPv: number } {
  const { flows, residualPer100, zeroCurve, lambda, recoveryRate } = params;
  const futureFlows = flows
    .filter((f) => f.years > 0 && f.amount > 0)
    .sort((a, b) => a.years - b.years);

  if (futureFlows.length === 0) {
    return { totalPv: 0, survivalPv: 0, defaultUnitPv: 0 };
  }

  let survivalPv = 0;
  for (const f of futureFlows) {
    const df = zeroDiscountFactor(zeroCurve, f.years);
    survivalPv += f.amount * df * Math.exp(-lambda * f.years);
  }

  const maxYears = futureFlows[futureFlows.length - 1].years;
  const dt = 0.1;
  const steps = Math.max(1, Math.ceil(maxYears / dt));
  let defaultUnitPv = 0;

  let remainingPrincipal = Math.max(0, residualPer100);
  let flowIdx = 0;
  for (let k = 1; k <= steps; k++) {
    const u0 = (k - 1) * dt;
    const u1 = Math.min(maxYears, k * dt);
    const uMid = (u0 + u1) / 2;

    while (flowIdx < futureFlows.length && futureFlows[flowIdx].years <= u0) {
      remainingPrincipal = Math.max(0, remainingPrincipal - futureFlows[flowIdx].principal);
      flowIdx += 1;
    }

    const defaultProb = Math.exp(-lambda * u0) - Math.exp(-lambda * u1);
    const df = zeroDiscountFactor(zeroCurve, uMid);
    defaultUnitPv += remainingPrincipal * df * defaultProb;
  }

  return {
    totalPv: survivalPv + recoveryRate * defaultUnitPv,
    survivalPv,
    defaultUnitPv,
  };
}

function solveHazardLambda(params: {
  marketPrice: number;
  flows: Array<{ years: number; amount: number; principal: number }>;
  residualPer100: number;
  zeroCurve: Array<{ years: number; zeroTeaPct: number }>;
  recoveryRate: number;
}): number | null {
  const { marketPrice, flows, residualPer100, zeroCurve, recoveryRate } = params;
  if (!(marketPrice > 0) || flows.length === 0 || zeroCurve.length === 0) return null;

  const evalPv = (lambda: number) =>
    priceUnderIntensity({ flows, residualPer100, zeroCurve, lambda, recoveryRate }).totalPv;

  let lo = 0;
  let hi = 1.5;
  const pvLo = evalPv(lo);
  const pvHi = evalPv(hi);
  if (pvLo <= marketPrice) return 0;
  if (pvHi >= marketPrice) return null;

  for (let i = 0; i < 60; i++) {
    const mid = (lo + hi) / 2;
    if (evalPv(mid) > marketPrice) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

const cumPdPct = (lambda: number, years: number) =>
  Number.isFinite(lambda) ? (1 - Math.exp(-lambda * years)) * 100 : 100;

/**
 * Como solveHazardLambda, pero si ni una intensidad del 150% anual explica el precio
 * (precio ≤ recupero asumido) devuelve Infinity: PD = 100%, nunca NaN.
 */
function solveHazardLambdaCapped(params: Parameters<typeof solveHazardLambda>[0]): number | null {
  const { marketPrice, flows, zeroCurve, residualPer100, recoveryRate } = params;
  if (!(marketPrice > 0) || flows.length === 0 || zeroCurve.length === 0) return null;
  const pvHi = priceUnderIntensity({ flows, residualPer100, zeroCurve, lambda: 1.5, recoveryRate }).totalPv;
  if (pvHi >= marketPrice) return Infinity;
  return solveHazardLambda(params);
}

export function computeImpliedDefaultAnalysis(params: {
  valuations: BondValuation[];
  ustCurve: UstCurvePoint[];
  recoveryPct: number;
  referenceHazardPct?: number | null;
}): ImpliedDefaultAnalysis {
  const { valuations, ustCurve, recoveryPct, referenceHazardPct } = params;
  const zeroCurve = bootstrapUstZeroCurve(ustCurve);
  const recoveryRate = Math.max(0, Math.min(0.95, recoveryPct / 100));

  const prelim: Array<{
    v: BondValuation;
    law: "NY" | "ARG";
    flows: Array<{ years: number; amount: number; principal: number }>;
    residualPer100: number;
    maturityYears: number;
    lambda: number;
  }> = [];

  for (const v of valuations) {
    if (v.bond.type !== "HARD_DOLLAR" || v.isAnomalousQuote) continue;
    if (v.marketPrice === null || !(v.marketPrice > 0)) continue;
    const law: "NY" | "ARG" = v.bond.law === "NY" ? "NY" : "ARG";
    const flows = v.projectedFlows
      .filter((f) => f.daysFromSettlement > 0 && f.nominalAmount > 0)
      .map((f) => ({
        years: f.daysFromSettlement / 365,
        amount: f.nominalAmount,
        principal: Math.max(0, f.nominalPrincipal),
      }));
    if (flows.length === 0) continue;

    const rawRes = v.bond.residualPct;
    const fallbackRawRes =
      rawRes !== undefined && rawRes > 0
        ? rawRes <= 1
          ? rawRes * 100
          : rawRes
        : 100;
    const futurePrincipalSum = flows.reduce((a, f) => a + f.principal, 0);
    const residualPer100 =
      futurePrincipalSum > 0 ? futurePrincipalSum : fallbackRawRes;

    const lambda = solveHazardLambda({
      marketPrice: v.marketPrice,
      flows,
      residualPer100,
      zeroCurve,
      recoveryRate,
    });
    if (lambda === null) continue;

    prelim.push({
      v,
      law,
      flows,
      residualPer100,
      maturityYears: flows[flows.length - 1].years,
      lambda,
    });
  }

  const nyHazardPct = median(
    prelim.filter((p) => p.law === "NY").map((p) => p.lambda * 100)
  );
  const argHazardPct = median(
    prelim.filter((p) => p.law === "ARG").map((p) => p.lambda * 100)
  );

  const refHazardPct =
    referenceHazardPct !== undefined &&
    referenceHazardPct !== null &&
    Number.isFinite(referenceHazardPct) &&
    referenceHazardPct >= 0
      ? referenceHazardPct
      : nyHazardPct ?? argHazardPct;

  const refLambda = refHazardPct !== null ? refHazardPct / 100 : null;

  const rows: ImpliedDefaultRow[] = prelim
    .map((p) => {
      let impliedRecoveryPct: number | null = null;
      if (refLambda !== null && refLambda > 1e-4) {
        const res = priceUnderIntensity({
          flows: p.flows,
          residualPer100: p.residualPer100,
          zeroCurve,
          lambda: refLambda,
          recoveryRate: 0,
        });
        if (res.defaultUnitPv > 1e-4) {
          const rawR = ((p.v.marketPrice! - res.survivalPv) / res.defaultUnitPv) * 100;
          impliedRecoveryPct = Number(Math.max(0, Math.min(100, rawR)).toFixed(1));
        }
      }

      return {
        ticker: p.v.bond.ticker,
        quoteTicker: p.v.quoteTicker,
        law: p.law,
        price: p.v.marketPrice!,
        residualPct: Number(p.residualPer100.toFixed(1)),
        modifiedDuration: p.v.modifiedDuration,
        maturityYears: Number(p.maturityYears.toFixed(2)),
        impliedTeaPct: p.v.impliedTEA,
        annualHazardPct: Number((p.lambda * 100).toFixed(2)),
        pd1yPct: Number(cumPdPct(p.lambda, 1).toFixed(1)),
        pd3yPct: Number(cumPdPct(p.lambda, 3).toFixed(1)),
        pd5yPct: Number(cumPdPct(p.lambda, 5).toFixed(1)),
        pdToMaturityPct: Number(cumPdPct(p.lambda, p.maturityYears).toFixed(1)),
        impliedRecoveryPct,
      };
    })
    .sort((a, b) => a.maturityYears - b.maturityYears);

  const nyLam = nyHazardPct !== null ? nyHazardPct / 100 : null;
  const argLam = argHazardPct !== null ? argHazardPct / 100 : null;

  const horizons = [1, 2, 3, 5, 7, 10];
  const termStructure: DefaultTermPoint[] = horizons.map((h) => ({
    horizonYears: h,
    label: `${h}A`,
    pdNyPct: nyLam !== null ? Number(cumPdPct(nyLam, h).toFixed(1)) : null,
    pdArgPct: argLam !== null ? Number(cumPdPct(argLam, h).toFixed(1)) : null,
  }));

  // Banda de sensibilidad: mismos bonos Ley NY, misma curva, recupero RFV 25% · base · 45%.
  // A mayor recupero, mayor intensidad para explicar el mismo precio (λ ≈ s / (1 − R)).
  const lowR = Math.min(PD_BAND_LOW_RECOVERY_PCT, recoveryPct);
  const highR = Math.max(PD_BAND_HIGH_RECOVERY_PCT, recoveryPct);
  const nyPrelim = prelim.filter((p) => p.law === "NY");
  let cappedAtHigh = false;
  const nyPd5At = (rPct: number): number | null => {
    if (nyPrelim.length === 0) return null;
    const rate = Math.max(0, Math.min(0.95, rPct / 100));
    const lambdas = nyPrelim
      .map((p) =>
        solveHazardLambdaCapped({
          marketPrice: p.v.marketPrice ?? 0,
          flows: p.flows,
          residualPer100: p.residualPer100,
          zeroCurve,
          recoveryRate: rate,
        })
      )
      .filter((l): l is number => l !== null);
    if (lambdas.some((l) => !Number.isFinite(l))) cappedAtHigh = true;
    const sorted = [...lambdas].sort((a, b) => a - b);
    if (sorted.length === 0) return null;
    const mid = Math.floor(sorted.length / 2);
    const med = sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
    return cumPdPct(med, 5);
  };
  const basePd5 = nyLam !== null ? cumPdPct(nyLam, 5) : null;
  const lowPd5 = nyPd5At(lowR);
  const highPd5 = nyPd5At(highR);
  const warnings = [
    "Un hazard constante no distingue la concentración de vencimientos cortos vs largos: la PD a 1 año y a 10 años salen de la misma intensidad.",
  ];
  if (cappedAtHigh) {
    warnings.push("Precio ≤ recupero asumido en algún Global: la PD de ese bono se acota a 100%.");
  }
  const transparency: ModelTransparency = {
    modelLabel: "PD implícita (hazard rate constante, RFV)",
    assumptions: [
      "Hazard rate constante en el tiempo",
      `Recupero base RFV ${recoveryPct.toLocaleString("es-AR")}%`,
      "Curva libre de riesgo UST",
      "Mediana de los Globales Ley NY",
    ],
    bands:
      basePd5 !== null && lowPd5 !== null && highPd5 !== null
        ? [
            {
              metricLabel: "PD acumulada 5 años (Ley NY)",
              low: Math.min(lowPd5, basePd5),
              base: basePd5,
              high: Math.max(highPd5, basePd5),
              lowLabel: `RFV ${lowR}%`,
              baseLabel: `RFV ${recoveryPct.toLocaleString("es-AR")}%`,
              highLabel: `RFV ${highR}%`,
              unit: "pct",
            },
          ]
        : [],
    warnings,
  };

  return {
    transparency,
    rows,
    summary: {
      recoveryAssumedPct: recoveryPct,
      nyHazardPct: nyHazardPct !== null ? Number(nyHazardPct.toFixed(2)) : null,
      argHazardPct: argHazardPct !== null ? Number(argHazardPct.toFixed(2)) : null,
      referenceHazardUsedPct:
        refHazardPct !== null ? Number(refHazardPct.toFixed(2)) : null,
      pd1yNyPct: nyLam !== null ? Number(cumPdPct(nyLam, 1).toFixed(1)) : null,
      pd3yNyPct: nyLam !== null ? Number(cumPdPct(nyLam, 3).toFixed(1)) : null,
      pd5yNyPct: nyLam !== null ? Number(cumPdPct(nyLam, 5).toFixed(1)) : null,
      pd5yArgPct: argLam !== null ? Number(cumPdPct(argLam, 5).toFixed(1)) : null,
    },
    termStructure,
  };
}
