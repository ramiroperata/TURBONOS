/**
 * Curva de spread sobre una curva de referencia, ajustada a precios de bonos con cupones.
 *
 * Cada bono llega con sus flujos ya descontados con la referencia (pv0) y se busca un
 * spread continuo s(t) tal que Σ pv0·e^(−s(t)·t) ≈ precio, con forma Nelson-Siegel:
 *   s(t) = β0 + β1·L1(t) + β2·L2(t)
 *
 * El error se mide en precio relativo (ln VP − ln P) y se pondera por la varianza esperable
 * de cada nodo: ruido de precio (igual para todos) más ruido de modelo proporcional a la
 * duration. Un papel de 20 días con 10 centavos de ruido no define una tasa, y uno de
 * 10 años no puede arrastrar toda la curva por un desvío de spread.
 *
 * β1 y β2 llevan un prior centrado en cero: con uno o dos nodos el resultado es un nivel
 * paralelo, sin forma inventada. Puro, sin React ni fetch.
 */

export interface SpreadCurveNode {
  ticker: string;
  price: number;
  /** t en años desde que corre el spread; pv0 = flujo × factor de descuento de referencia. */
  flows: Array<{ t: number; pv0: number }>;
  /** Peso por calidad de cotización en (0, 1]. */
  weight?: number;
}

export interface SpreadCurveFit {
  /** Spread continuo (decimal) a t años. */
  spreadAt: (t: number) => number;
  /** Spread acumulado s(t)·t: el factor de descuento de la curva es referencia × e^(−acumulado). */
  cumulativeAt: (t: number) => number;
  /** τ del mejor ajuste individual; la curva es el promedio ponderado de la grilla. */
  tau: number;
  usedTickers: string[];
}

/** Ruido de precio esperable (relativo) de una punta media: 0,15%. */
const PRICE_NOISE = 0.0015;
/** Dispersión de spread propia de cada bono: 25 pb. */
const YIELD_NOISE = 0.0025;
/** Varianza esperable del error relativo de precio de un bono con esa duration. */
export const spreadNodeVariance = (duration: number) => PRICE_NOISE ** 2 + (YIELD_NOISE * duration) ** 2;
/** Residuos por encima de este múltiplo de su desvío esperable pesan menos (Huber). */
const HUBER_K = 2;
const PRIOR_SD = [0.5, 0.15, 0.15] as const;
const TAU_GRID = [0.5, 1, 2, 4] as const;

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

/** `flowLoadings`: las cargas de cada pago con el τ que se está ajustando. */
function evalNode(node: SpreadCurveNode, beta: number[], flowLoadings: ReadonlyArray<[number, number, number]>) {
  let pv = 0;
  let tPv = 0;
  let g0 = 0;
  let g1 = 0;
  let g2 = 0;
  for (let i = 0; i < node.flows.length; i++) {
    const { t, pv0 } = node.flows[i];
    const [l0, l1, l2] = flowLoadings[i];
    const s = beta[0] * l0 + beta[1] * l1 + beta[2] * l2;
    const d = pv0 * Math.exp(-s * t);
    pv += d;
    tPv += t * d;
    g0 -= t * l0 * d;
    g1 -= t * l1 * d;
    g2 -= t * l2 * d;
  }
  return {
    residual: Math.log(pv / node.price),
    duration: tPv / pv,
    grad: [g0 / pv, g1 / pv, g2 / pv],
  };
}

function fitForTau(nodes: SpreadCurveNode[], tau: number): { beta: number[]; cost: number } | null {
  let beta = [0, 0, 0];
  let cost = Infinity;
  const nodeLoadings = nodes.map((n) => n.flows.map((f) => loadings(f.t, tau)));
  for (let iter = 0; iter < 60; iter++) {
    const A = [0, 1, 2].map((k) => [0, 1, 2].map((j) => (j === k ? 1 / PRIOR_SD[k] ** 2 : 0)));
    const g = beta.map((b, k) => b / PRIOR_SD[k] ** 2);
    cost = beta.reduce((acc, b, k) => acc + (b / PRIOR_SD[k]) ** 2, 0);
    for (let n = 0; n < nodes.length; n++) {
      const node = nodes[n];
      const { residual, duration, grad } = evalNode(node, beta, nodeLoadings[n]);
      if (!Number.isFinite(residual)) return null;
      const variance = spreadNodeVariance(duration);
      const z = Math.abs(residual) / Math.sqrt(variance);
      const huber = z > HUBER_K ? HUBER_K / z : 1;
      const w = ((node.weight ?? 1) * huber) / variance;
      cost += (node.weight ?? 1) * (z > HUBER_K ? HUBER_K * (2 * z - HUBER_K) : z * z);
      for (let k = 0; k < 3; k++) {
        g[k] += w * grad[k] * residual;
        for (let j = 0; j < 3; j++) A[k][j] += w * grad[k] * grad[j];
      }
    }
    const step = solve3(A, g.map((v) => -v));
    if (!step || step.some((v) => !Number.isFinite(v))) return null;
    // Un paso enorme sale de un arranque lejano: se acota para no salir de la zona lineal.
    const scale = Math.min(1, 0.5 / Math.max(1e-12, ...step.map(Math.abs)));
    beta = beta.map((b, k) => b + scale * step[k]);
    if (Math.max(...step.map(Math.abs)) < 1e-9) break;
  }
  return Number.isFinite(cost) ? { beta, cost } : null;
}

/** Devuelve null sin nodos utilizables o si ningún τ converge. */
export function fitSpreadCurve(nodes: SpreadCurveNode[]): SpreadCurveFit | null {
  const valid = nodes.filter(
    (n) =>
      n.price > 0 &&
      Number.isFinite(n.price) &&
      (n.weight ?? 1) > 0 &&
      n.flows.length > 0 &&
      n.flows.every((f) => f.t >= 0 && f.pv0 >= 0 && Number.isFinite(f.pv0)) &&
      n.flows.some((f) => f.pv0 > 0)
  );
  if (valid.length === 0) return null;
  const fits = TAU_GRID.flatMap((tau) => {
    const res = fitForTau(valid, tau);
    return res ? [{ ...res, tau }] : [];
  });
  if (fits.length === 0) return null;
  // Promedio por verosimilitud en vez de elegir un solo τ: con dos τ casi empatados, un
  // cambio mínimo de precio hacía saltar la curva de uno a otro y movía varios puntos la cola.
  const best = fits.reduce((a, b) => (b.cost < a.cost ? b : a));
  const raw = fits.map((f) => Math.exp((best.cost - f.cost) / 2));
  const total = raw.reduce((a, w) => a + w, 0);
  const spreadAt = (t: number) =>
    fits.reduce((acc, { beta, tau }, i) => {
      const L = loadings(Math.max(1e-6, t), tau);
      return acc + (raw[i] / total) * (beta[0] * L[0] + beta[1] * L[1] + beta[2] * L[2]);
    }, 0);
  return {
    spreadAt,
    cumulativeAt: (t) => (t <= 0 ? 0 : spreadAt(t) * t),
    tau: best.tau,
    usedTickers: valid.map((n) => n.ticker),
  };
}
