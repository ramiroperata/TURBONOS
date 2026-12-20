/**
 * Curva cero cupón Nelson-Siegel ajustada a precios de bonos con cupones.
 *
 * s(t) = β0 + β1·L1(t) + β2·L2(t)   (tasa spot continua, t en años)
 * L1 = (1 − e^(−t/τ)) / (t/τ),  L2 = L1 − e^(−t/τ)
 *
 * Para cada τ de una grilla se resuelven los β por Gauss-Newton minimizando errores
 * de precio ponderados por 1/(P·D)² (≈ errores en TIR), y se elige el τ de menor error.
 */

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
}

export interface ZeroCurveFit {
  /** Tasa spot efectiva anual (TEA, %) a t años */
  spotTeaPct: (t: number) => number;
  /** Factor de descuento a t años */
  discountFactor: (t: number) => number;
  params: { beta0: number; beta1: number; beta2: number; tau: number };
  /** Error cuadrático medio en TIR (pb) */
  rmseBps: number;
}

const TAU_GRID = [0.5, 1, 1.5, 2, 3, 4, 6];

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

function fitForTau(
  bonds: ZeroCurveBond[],
  tau: number,
  start: number[]
): { beta: number[]; sse: number } | null {
  let beta = [...start];
  const w = bonds.map((b) => (b.weight ?? 1) / Math.pow(b.price * Math.max(0.1, b.duration), 2));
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
    if (!step || step.some((v) => !Number.isFinite(v))) return null;
    beta = beta.map((v, k) => v + step[k]);
    if (Math.max(...step.map(Math.abs)) < 1e-10) break;
  }
  let sse = 0;
  bonds.forEach((b, i) => {
    const r = modelPrice(b, beta, tau) - b.price;
    sse += w[i] * r * r;
  });
  return Number.isFinite(sse) ? { beta, sse } : null;
}

/**
 * Ajusta la curva. Devuelve null con menos de 3 bonos o si ningún τ produce una
 * curva razonable (spot entre 0% y 60% en 3 meses–30 años).
 */
export function fitNelsonSiegelZeroCurve(bonds: ZeroCurveBond[]): ZeroCurveFit | null {
  const valid = bonds.filter(
    (b) => b.price > 0 && b.flows.length > 0 && b.flows.every((f) => f.t > 0 && f.cf >= 0)
  );
  if (valid.length < 3) return null;

  // Arranque: tasa continua plana que reprecia el bono mediano
  const start = [Math.log(1.1), 0, 0];

  let best: { beta: number[]; sse: number; tau: number } | null = null;
  for (const tau of TAU_GRID) {
    const res = fitForTau(valid, tau, start);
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

  const { beta, tau, sse } = best;
  const spotCont = (t: number) => {
    const L = loadings(Math.max(1e-6, t), tau);
    return beta[0] * L[0] + beta[1] * L[1] + beta[2] * L[2];
  };
  return {
    spotTeaPct: (t) => (Math.exp(spotCont(t)) - 1) * 100,
    discountFactor: (t) => (t <= 0 ? 1 : Math.exp(-spotCont(t) * t)),
    params: { beta0: beta[0], beta1: beta[1], beta2: beta[2], tau },
    rmseBps: Math.sqrt(sse / valid.length) * 10_000,
  };
}
