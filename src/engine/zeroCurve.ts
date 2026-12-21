/**
 * Curva cero cupón Nelson-Siegel ajustada a precios de bonos con cupones.
 *
 * s(t) = β0 + β1·L1(t) + β2·L2(t)   (tasa spot continua, t en años)
 * L1 = (1 − e^(−t/τ)) / (t/τ),  L2 = L1 − e^(−t/τ)
 *
 * Para cada τ de una grilla se resuelven los β por Gauss-Newton minimizando errores
 * de precio ponderados por 1/(P·D)² (≈ errores en TIR), y se elige el τ de menor error.
 *
 * Calibración robusta:
 * - Cada observación pesa además su curveWeight (calidad de la cotización): el residuo
 *   se multiplica por √w, es decir w entra multiplicando en JᵀWJ. curveWeight = 0 excluye.
 * - Dos pasadas de Huber sobre el residuo en TIR (δ = 150 pb): ψ = 1 si |e| ≤ δ, δ/|e| si no.
 * - Failsafe: con menos de 4 nodos elegibles se suman los WIDE / CLOSED_REF / ONE_SIDED
 *   excluidos con peso 0,25 y la curva queda DEGRADED.
 */

import type {
  CurveCalibrationQuality,
  ModelTransparency,
  NelsonSiegelFitMetrics,
  QuoteQualityStatus,
} from "@/types/turbonos";

export interface ZeroCurveBond {
  ticker: string;
  /** Precio sucio por 100 VN */
  price: number;
  /** Flujos futuros: t en años desde liquidación, cf por 100 VN */
  flows: Array<{ t: number; cf: number }>;
  /** Duration modificada aproximada (años), para pasar errores de precio a TIR */
  duration: number;
  /** Peso relativo adicional (p. ej. por liquidez) */
  weight?: number;
  /** Peso por calidad de cotización en [0, 1] (default 1). 0 excluye el nodo. */
  curveWeight?: number;
  /** Estado de la cotización, para el failsafe y los motivos de exclusión. */
  qualityStatus?: QuoteQualityStatus;
  qualityReason?: string;
}

export interface ZeroCurveFit {
  /** Tasa spot efectiva anual (TEA, %) a t años */
  spotTeaPct: (t: number) => number;
  /** Factor de descuento a t años */
  discountFactor: (t: number) => number;
  params: { beta0: number; beta1: number; beta2: number; tau: number };
  /** Error cuadrático medio en TIR (pb) */
  rmseBps: number;
  /** Calidad del ajuste: nodos, RMSE, error máximo y avisos. */
  fitMetrics: NelsonSiegelFitMetrics;
  /** Error en TIR (pb, mercado − modelo) por ticker usado en el ajuste. */
  residualBpsByTicker: Record<string, number>;
  calibrationQuality: CurveCalibrationQuality;
  usedTickers: string[];
  excludedTickers: Array<{ ticker: string; reason: string }>;
}

/** Umbral de Huber sobre el residuo en TIR (decimal): 150 pb. */
export const HUBER_DELTA_YIELD = 0.015;
/** Mínimo de nodos elegibles para no degradar la curva USD. */
export const MIN_USD_CURVE_NODES = 4;
/** Peso de los nodos que reingresan por el failsafe. */
export const FAILSAFE_NODE_WEIGHT = 0.25;
const RELAXABLE: ReadonlySet<QuoteQualityStatus> = new Set(["WIDE", "CLOSED_REF", "ONE_SIDED"]);

const TAU_GRID = [0.5, 1, 1.5, 2, 3, 4, 6];

/** Con esta cantidad de nodos o menos el ajuste NS queda acotado (3 parámetros + τ). */
export const NS_LOW_NODE_COUNT = 5;
/** RMSE (pb) por encima del cual el ajuste NS se considera de error alto. */
export const NS_HIGH_RMSE_BPS = 35;

/**
 * Métricas de calidad de ajuste a partir de los errores en TIR (pb) de cada nodo:
 * RMSE = √(Σ e² / N) y MaxErr = max |e|.
 */
export function computeNelsonSiegelFitMetrics(
  residualsBps: number[],
  tau: number
): NelsonSiegelFitMetrics {
  const finite = residualsBps.filter((e) => Number.isFinite(e));
  const n = finite.length;
  const rmseBps = n > 0 ? Math.sqrt(finite.reduce((a, e) => a + e * e, 0) / n) : 0;
  const maxAbsErrorBps = n > 0 ? Math.max(...finite.map((e) => Math.abs(e))) : 0;
  return {
    nodeCount: n,
    rmseBps,
    maxAbsErrorBps,
    tau,
    lowNodeCountWarning: n <= NS_LOW_NODE_COUNT,
    highFitErrorWarning: rmseBps > NS_HIGH_RMSE_BPS,
  };
}

/** Un desvío contra la curva menor (en valor absoluto) que su RMSE es ruido de ajuste. */
export function isWithinFitNoise(spreadBps: number | null | undefined, rmseBps: number): boolean {
  return spreadBps !== null && spreadBps !== undefined && Number.isFinite(spreadBps) && Math.abs(spreadBps) < rmseBps;
}

const fmtBps = (v: number) => `${Math.round(v)} pb`;

/** Supuestos y avisos de la curva NS para mostrar junto a los spreads que la usan. */
export function nelsonSiegelTransparency(
  metrics: NelsonSiegelFitMetrics,
  spreadsOverCurve: Array<{ label: string; bps: number | null }> = []
): ModelTransparency {
  const warnings: string[] = [];
  if (metrics.lowNodeCountWarning) {
    warnings.push(`Ajuste acotado: solo ${metrics.nodeCount} Globales para 4 parámetros (β0, β1, β2, τ).`);
  }
  if (metrics.highFitErrorWarning) {
    warnings.push(`Error de ajuste alto: RMSE ${fmtBps(metrics.rmseBps)} (umbral ${NS_HIGH_RMSE_BPS} pb).`);
  }
  for (const s of spreadsOverCurve) {
    if (isWithinFitNoise(s.bps, metrics.rmseBps)) {
      warnings.push(`${s.label} (${fmtBps(s.bps ?? 0)}) cae dentro del ruido de ajuste de la curva.`);
    }
  }
  return {
    modelLabel: "Curva cero Nelson-Siegel (Globales Ley NY)",
    assumptions: [
      `${metrics.nodeCount} nodos`,
      `RMSE ${fmtBps(metrics.rmseBps)}`,
      `Error máx. ${fmtBps(metrics.maxAbsErrorBps)}`,
      `τ = ${metrics.tau.toLocaleString("es-AR")} años`,
      "Tasa spot continua, precios sucios",
    ],
    warnings,
  };
}

function loadings(t: number, tau: number): [number, number, number] {
  const x = Math.max(1e-9, t) / tau;
  const ex = Math.exp(-x);
  const l1 = x < 1e-6 ? 1 - x / 2 : (1 - ex) / x;
  return [1, l1, l1 - ex];
}

function solve3(A: number[][], b: number[]): number[] | null {
  const M = A.map((row, i) => [...row, b[i]]);
  for (let c = 0; c < 3; c++) {
    let p = c;
    for (let r = c + 1; r < 3; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    if (Math.abs(M[p][c]) < 1e-14) return null;
    [M[c], M[p]] = [M[p], M[c]];
    for (let r = 0; r < 3; r++) {
      if (r === c) continue;
      const f = M[r][c] / M[c][c];
      for (let k = c; k < 4; k++) M[r][k] -= f * M[c][k];
    }
  }
  return [M[0][3] / M[0][0], M[1][3] / M[1][1], M[2][3] / M[2][2]];
}

function modelPrice(bond: ZeroCurveBond, beta: number[], tau: number): number {
  let pv = 0;
  for (const f of bond.flows) {
    const L = loadings(f.t, tau);
    const s = beta[0] * L[0] + beta[1] * L[1] + beta[2] * L[2];
    pv += f.cf * Math.exp(-s * f.t);
  }
  return pv;
}

function yieldResidual(bond: ZeroCurveBond, beta: number[], tau: number): number {
  return (modelPrice(bond, beta, tau) - bond.price) / (bond.price * Math.max(0.1, bond.duration));
}

function fitForTau(
  bonds: ZeroCurveBond[],
  tau: number,
  start: number[],
  baseWeights: number[]
): { beta: number[]; sse: number } | null {
  let beta = [...start];
  let w = baseWeights;
  const gaussNewton = (): boolean => {
    for (let iter = 0; iter < 50; iter++) {
      const JtWJ = [
        [0, 0, 0],
        [0, 0, 0],
        [0, 0, 0],
      ];
      const JtWr = [0, 0, 0];
      bonds.forEach((b, i) => {
        const grad = [0, 0, 0];
        let pv = 0;
        for (const f of b.flows) {
          const L = loadings(f.t, tau);
          const s = beta[0] * L[0] + beta[1] * L[1] + beta[2] * L[2];
          const d = f.cf * Math.exp(-s * f.t);
          pv += d;
          for (let k = 0; k < 3; k++) grad[k] += -f.t * L[k] * d;
        }
        const r = pv - b.price;
        for (let j = 0; j < 3; j++) {
          JtWr[j] += w[i] * grad[j] * r;
          for (let k = 0; k < 3; k++) JtWJ[j][k] += w[i] * grad[j] * grad[k];
        }
      });
      // Levenberg: amortiguación leve para estabilidad con pocos bonos
      for (let k = 0; k < 3; k++) JtWJ[k][k] *= 1 + 1e-3;
      const step = solve3(JtWJ, JtWr.map((v) => -v));
      if (!step || step.some((v) => !Number.isFinite(v))) return false;
      beta = beta.map((v, k) => v + step[k]);
      if (Math.max(...step.map(Math.abs)) < 1e-10) break;
    }
    return true;
  };
  if (!gaussNewton()) return null;
  // Dos pasadas de Huber: baja el peso de los nodos con residuo en TIR > δ.
  for (let pass = 0; pass < 2; pass++) {
    w = bonds.map((b, i) => {
      const e = Math.abs(yieldResidual(b, beta, tau));
      const psi = Number.isFinite(e) && e > HUBER_DELTA_YIELD ? HUBER_DELTA_YIELD / e : 1;
      return baseWeights[i] * psi;
    });
    if (!gaussNewton()) return null;
  }
  let sse = 0;
  let wSum = 0;
  bonds.forEach((b, i) => {
    const r = modelPrice(b, beta, tau) - b.price;
    sse += w[i] * r * r;
    wSum += baseWeights[i] > 0 ? 1 : 0;
  });
  return Number.isFinite(sse) && wSum > 0 && beta.every(Number.isFinite) ? { beta, sse } : null;
}

/**
 * Ajusta la curva. Devuelve null con menos de 3 bonos utilizables (incluso tras el
 * failsafe) o si ningún τ produce una curva razonable (spot entre 0% y 60% en
 * 3 meses–30 años). Nunca devuelve NaN.
 */
export function fitNelsonSiegelZeroCurve(bonds: ZeroCurveBond[]): ZeroCurveFit | null {
  const excludedTickers: Array<{ ticker: string; reason: string }> = [];
  const wellFormed = bonds.filter((b) => {
    const ok =
      b.price > 0 &&
      Number.isFinite(b.price) &&
      b.flows.length > 0 &&
      b.flows.every((f) => f.t > 0 && f.cf >= 0 && Number.isFinite(f.t) && Number.isFinite(f.cf));
    if (!ok) excludedTickers.push({ ticker: b.ticker, reason: "Flujos o precio inválidos" });
    return ok;
  });
  const qualityWeight = (b: ZeroCurveBond) => {
    const cw = b.curveWeight ?? 1;
    return Number.isFinite(cw) ? Math.min(1, Math.max(0, cw)) : 0;
  };
  const eligible = wellFormed.filter((b) => qualityWeight(b) > 0);
  let degraded = eligible.length < MIN_USD_CURVE_NODES;
  const nodes: Array<{ bond: ZeroCurveBond; q: number }> = eligible.map((b) => ({ bond: b, q: qualityWeight(b) }));
  for (const b of wellFormed) {
    if (qualityWeight(b) > 0) continue;
    const canRelax = degraded && b.qualityStatus !== undefined && RELAXABLE.has(b.qualityStatus);
    if (canRelax) {
      nodes.push({ bond: b, q: FAILSAFE_NODE_WEIGHT });
    } else {
      excludedTickers.push({
        ticker: b.ticker,
        reason: b.qualityReason ?? `Peso de calibración 0${b.qualityStatus ? ` (${b.qualityStatus})` : ""}`,
      });
    }
  }
  if (nodes.length < 3) return null;
  if (nodes.length < MIN_USD_CURVE_NODES) degraded = true;

  const valid = nodes.map((n) => n.bond);
  const baseWeights = nodes.map(
    (n) => ((n.bond.weight ?? 1) * n.q) / Math.pow(n.bond.price * Math.max(0.1, n.bond.duration), 2)
  );

  // Arranque: tasa continua plana que reprecia el bono mediano
  const start = [Math.log(1.1), 0, 0];

  let best: { beta: number[]; sse: number; tau: number } | null = null;
  for (const tau of TAU_GRID) {
    const res = fitForTau(valid, tau, start, baseWeights);
    if (!res) continue;
    let sane = true;
    for (const t of [0.25, 0.5, 1, 2, 5, 10, 20, 30]) {
      const L = loadings(t, tau);
      const s = res.beta[0] * L[0] + res.beta[1] * L[1] + res.beta[2] * L[2];
      if (!(s > 0 && s < Math.log(1.6))) {
        sane = false;
        break;
      }
    }
    if (sane && (!best || res.sse < best.sse)) best = { ...res, tau };
  }
  if (!best) return null;

  const { beta, tau } = best;
  const spotCont = (t: number) => {
    const L = loadings(Math.max(1e-6, t), tau);
    return beta[0] * L[0] + beta[1] * L[1] + beta[2] * L[2];
  };
  // RMSE en TIR sin ponderar por calidad (comparable entre corridas).
  const residualBpsByTicker: Record<string, number> = {};
  const residualsBps = valid.map((b) => {
    const e = yieldResidual(b, beta, tau) * 10_000;
    residualBpsByTicker[b.ticker] = e;
    return e;
  });
  const fitMetrics = computeNelsonSiegelFitMetrics(residualsBps, tau);
  return {
    spotTeaPct: (t) => (Math.exp(spotCont(t)) - 1) * 100,
    discountFactor: (t) => (t <= 0 ? 1 : Math.exp(-spotCont(t) * t)),
    params: { beta0: beta[0], beta1: beta[1], beta2: beta[2], tau },
    rmseBps: fitMetrics.rmseBps,
    fitMetrics,
    residualBpsByTicker,
    calibrationQuality: degraded ? "DEGRADED" : "OK",
    usedTickers: valid.map((b) => b.ticker),
    excludedTickers,
  };
}
