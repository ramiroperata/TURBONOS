/**
 * Cuatro carteras y la frontera eficiente, sin ventas en corto. Todas salen de la misma covarianza y los
 * mismos retornos esperados, así que se pueden comparar en un gráfico. Un retorno esperado es un supuesto:
 * mínima varianza, ERC y HRP no lo usan para elegir los pesos.
 */
import { mean, SESSIONS_PER_YEAR, stdev } from "@/engine/portfolio/stats";
import { analyzeCovariance, dot, matVec, portfolioVolatility, riskContribution } from "@/engine/research/covariance";
import { infeasibility, isWithin, projectWeights, type FeasibleSet } from "@/engine/research/projection";
import type {
  AlignedDataset,
  ExpectedReturn,
  FrontierPoint,
  OptimizationConstraints,
  OptimizationResult,
  OptimizedPortfolio,
  OptimizedPortfolioKind,
} from "@/types/research";

export const FRONTIER_POINTS = 28;
const FISTA_MAX_ITERS = 4000;
const FISTA_TOL = 1e-11;
const ASCENT_MAX_ITERS = 400;
const FLAT = 1e-12;
/** Cuánto pueden moverse los pesos al aplicar los topes antes de avisar. */
const BOUND_TOL = 1e-6;

const tickerOf = (id: string) => id.split(":").at(-1)!;

type Matrix = ReadonlyArray<readonly number[]>;

export interface OptimizationInput {
  dataset: AlignedDataset;
  constraints: OptimizationConstraints;
  riskFreeAnnual: number | null;
  /** TIR en dólares de los bonos y ONs, en fracción. Para `hybrid_tir`. */
  yieldByAsset?: Readonly<Record<string, number>>;
  /** Retorno anual que cargó el usuario, en fracción. Para `custom`. */
  customReturnByAsset?: Readonly<Record<string, number>>;
}

export function defaultConstraints(): OptimizationConstraints {
  return {
    minWeight: 0,
    maxWeight: 1,
    maxWeightByAsset: {},
    groupCaps: [],
    covarianceMethod: "ledoit_wolf",
    expectedReturnMode: "historical",
  };
}

// ---------------------------------------------------------------------------
// Supuestos
// ---------------------------------------------------------------------------

function geometricAnnualReturn(series: readonly number[]): number {
  if (series.length === 0) return 0;
  let logSum = 0;
  for (const r of series) {
    if (!(r > -1)) return (mean(series) ?? 0) * SESSIONS_PER_YEAR;
    logSum += Math.log(1 + r);
  }
  return Math.exp((logSum / series.length) * SESSIONS_PER_YEAR) - 1;
}

/** Retorno compuesto anual histórico, la TIR de hoy o lo que cargó el usuario, según el modo. */
export function expectedReturnsOf(input: OptimizationInput): { values: ExpectedReturn[]; warnings: string[] } {
  const { dataset, constraints, yieldByAsset = {}, customReturnByAsset = {} } = input;
  const mode = constraints.expectedReturnMode;
  const missing: string[] = [];
  const values = dataset.assetIds.map((id, i): ExpectedReturn => {
    const historical: ExpectedReturn = { value: geometricAnnualReturn(dataset.returns[i]), source: "historical" };
    if (mode === "historical") return historical;
    const given = mode === "custom" ? customReturnByAsset[id] : yieldByAsset[id];
    if (given !== undefined && Number.isFinite(given)) return { value: given, source: mode === "custom" ? "custom" : "tir" };
    if (mode === "custom" || id.startsWith("turbonos:bonds:")) missing.push(tickerOf(id));
    return historical;
  });
  const warnings =
    missing.length === 0
      ? []
      : [`${mode === "custom" ? "Sin retorno cargado" : "Sin TIR de hoy"}: ${missing.join(", ")}. Va el promedio histórico.`];
  return { values, warnings };
}

function feasibleSet(assetIds: readonly string[], c: OptimizationConstraints): FeasibleSet {
  return {
    lower: assetIds.map(() => Math.max(0, c.minWeight)),
    upper: assetIds.map((id) => Math.min(1, c.maxWeight, c.maxWeightByAsset[id] ?? 1)),
    groups: c.groupCaps
      .map((g) => ({ members: [...new Set(g.assetIds)].map((id) => assetIds.indexOf(id)).filter((i) => i >= 0), cap: g.maxWeight }))
      .filter((g) => g.members.length > 0),
  };
}

// ---------------------------------------------------------------------------
// Media y varianza
// ---------------------------------------------------------------------------

/** Cota del mayor autovalor: con ella el paso de FISTA nunca se pasa. */
const spectralBound = (m: Matrix) => Math.max(...m.map((row) => row.reduce((s, v) => s + Math.abs(v), 0)));

/** min (γ/2)·wᵀΣw − μᵀw sobre los pesos permitidos, por gradiente proyectado acelerado con reinicio. */
export function solveMeanVariance(cov: Matrix, mu: readonly number[], gamma: number, set: FeasibleSet, start?: readonly number[]): number[] {
  const step = 1 / (gamma * spectralBound(cov));
  let w = projectWeights(start ?? mu.map(() => 1 / mu.length), set);
  let y = w;
  let momentum = 1;
  for (let k = 0; k < FISTA_MAX_ITERS; k++) {
    const gradient = matVec(cov, y).map((g, i) => gamma * g - mu[i]);
    const next = projectWeights(y.map((yi, i) => yi - step * gradient[i]), set);
    const move = next.map((x, i) => x - w[i]);
    // Si la inercia va contra el descenso, se la descarta.
    const isUphill = dot(y.map((yi, i) => yi - next[i]), move) > 0;
    const nextMomentum = isUphill ? 1 : (1 + Math.sqrt(1 + 4 * momentum * momentum)) / 2;
    const beta = isUphill ? 0 : (momentum - 1) / nextMomentum;
    y = next.map((x, i) => x + beta * move[i]);
    w = next;
    momentum = nextMomentum;
    if (k > 0 && !isUphill && Math.max(...move.map(Math.abs)) < FISTA_TOL) break;
  }
  return w;
}

const pointAt = (weights: number[], mu: readonly number[], cov: Matrix, rf: number | null): FrontierPoint => {
  const expectedReturn = dot(weights, mu);
  const volatility = portfolioVolatility(cov, weights);
  return { weights, expectedReturn, volatility, sharpe: rf === null || volatility < FLAT ? null : (expectedReturn - rf) / volatility };
};

/**
 * De la mínima varianza al máximo retorno, barriendo γ. Primero se busca entre qué valores de γ cambia la
 * cartera: fuera de ese tramo todos los puntos serían el mismo.
 */
function efficientFrontier(cov: Matrix, mu: readonly number[], set: FeasibleSet, gmv: number[], rf: number | null): FrontierPoint[] {
  const point = (w: number[]) => pointAt(w, mu, cov, rf);
  const lowest = point(gmv);
  const spread = Math.max(...mu) - Math.min(...mu);
  if (spread < FLAT) return [lowest];
  const variance = mean(cov.map((row, i) => row[i]))!;
  const unit = spread / variance;
  const solve = (gamma: number, start: readonly number[]) => solveMeanVariance(cov, mu, gamma, set, start);
  const top = point(solve(unit * 1e-6, gmv));
  const range = top.expectedReturn - lowest.expectedReturn;
  if (range < 1e-9) return [lowest];

  /** γ en el que la cartera recorrió la fracción `share` del camino entre las dos puntas. */
  const gammaAt = (share: number) => {
    let [lo, hi] = [Math.log(unit * 1e-6), Math.log(unit * 1e6)];
    let warm = gmv;
    for (let k = 0; k < 24; k++) {
      const mid = (lo + hi) / 2;
      warm = solve(Math.exp(mid), warm);
      if ((dot(warm, mu) - lowest.expectedReturn) / range > share) lo = mid;
      else hi = mid;
    }
    return (lo + hi) / 2;
  };
  const from = gammaAt(0.01);
  const to = gammaAt(0.99);
  const inner = FRONTIER_POINTS - 2;
  const points = [lowest];
  let warm = gmv;
  for (let k = 0; k < inner; k++) {
    warm = solve(Math.exp(from + ((to - from) * k) / (inner - 1)), warm);
    points.push(point(warm));
  }
  points.push(top);
  return points.sort((a, b) => a.volatility - b.volatility);
}

/** Sube el Sharpe por gradiente proyectado desde cada semilla y se queda con el mejor. */
function maximizeSharpe(cov: Matrix, mu: readonly number[], rf: number, set: FeasibleSet, seeds: ReadonlyArray<readonly number[]>): number[] {
  const sharpe = (w: readonly number[]) => (dot(w, mu) - rf) / portfolioVolatility(cov, w);
  let best: number[] = [...seeds[0]];
  for (const seed of seeds) {
    let w = [...seed];
    let current = sharpe(w);
    let step = 1;
    for (let k = 0; k < ASCENT_MAX_ITERS; k++) {
      const sigmaW = matVec(cov, w);
      const variance = dot(w, sigmaW);
      const excess = dot(w, mu) - rf;
      const vol = Math.sqrt(variance);
      const gradient = mu.map((m, i) => (m - rf) / vol - (excess * sigmaW[i]) / (variance * vol));
      let isBetter = false;
      while (step > 1e-10) {
        const next = projectWeights(w.map((x, i) => x + step * gradient[i]), set);
        const value = sharpe(next);
        if (value > current + 1e-13) {
          w = next;
          current = value;
          isBetter = true;
          step *= 2;
          break;
        }
        step /= 2;
      }
      if (!isBetter) break;
    }
    if (current > sharpe(best)) best = w;
  }
  return best;
}

// ---------------------------------------------------------------------------
// Paridad de riesgo y HRP
// ---------------------------------------------------------------------------

/** Igual aporte al riesgo: ½xᵀΣx − Σ ln xᵢ por descenso cíclico, con cada coordenada en forma cerrada (Spinu, 2013). */
export function equalRiskWeights(cov: Matrix): number[] {
  const x = cov.map((row, i) => 1 / Math.sqrt(row[i]));
  for (let sweep = 0; sweep < 1000; sweep++) {
    let change = 0;
    for (let i = 0; i < x.length; i++) {
      const variance = cov[i][i];
      const others = dot(cov[i], x) - variance * x[i];
      const next = (-others + Math.sqrt(others * others + 4 * variance)) / (2 * variance);
      change = Math.max(change, Math.abs(next / x[i] - 1));
      x[i] = next;
    }
    if (change < 1e-13) break;
  }
  const total = x.reduce((s, v) => s + v, 0);
  return x.map((v) => v / total);
}

/** Orden de las hojas al unir siempre los dos grupos con la menor distancia entre dos de sus miembros. */
export function singleLinkageOrder(distance: Matrix): number[] {
  let clusters = distance.map((_, i) => [i]);
  while (clusters.length > 1) {
    let best = { a: 0, b: 1, d: Infinity };
    for (let a = 0; a < clusters.length; a++) {
      for (let b = a + 1; b < clusters.length; b++) {
        const d = Math.min(...clusters[a].flatMap((i) => clusters[b].map((j) => distance[i][j])));
        if (d < best.d) best = { a, b, d };
      }
    }
    const merged = [...clusters[best.a], ...clusters[best.b]];
    clusters = [...clusters.filter((_, k) => k !== best.a && k !== best.b), merged];
  }
  return clusters[0];
}

/** Paridad de riesgo jerárquica: agrupa por correlación y reparte por varianza inversa (López de Prado, 2016). */
export function hrpWeights(cov: Matrix, correlation: ReadonlyArray<ReadonlyArray<number | null>>): number[] {
  const distance = correlation.map((row) => row.map((r) => Math.sqrt(Math.max(0, (1 - (r ?? 0)) / 2))));
  const weights = cov.map(() => 1);
  const clusterVariance = (members: readonly number[]) => {
    const inverse = members.map((i) => 1 / cov[i][i]);
    const total = inverse.reduce((s, v) => s + v, 0);
    const w = inverse.map((v) => v / total);
    return members.reduce((s, i, a) => s + w[a] * members.reduce((r, j, b) => r + w[b] * cov[i][j], 0), 0);
  };
  const split = (members: readonly number[]) => {
    if (members.length < 2) return;
    const half = Math.floor(members.length / 2);
    const [left, right] = [members.slice(0, half), members.slice(half)];
    const [vl, vr] = [clusterVariance(left), clusterVariance(right)];
    const share = 1 - vl / (vl + vr);
    for (const i of left) weights[i] *= share;
    for (const i of right) weights[i] *= 1 - share;
    split(left);
    split(right);
  };
  split(singleLinkageOrder(distance));
  return weights;
}

// ---------------------------------------------------------------------------
// Resultado
// ---------------------------------------------------------------------------

const NO_PORTFOLIOS: Record<OptimizedPortfolioKind, null> = { max_sharpe: null, gmv: null, erc: null, hrp: null };

export function optimizePortfolios(input: OptimizationInput): OptimizationResult {
  const { dataset, constraints, riskFreeAnnual: rf } = input;
  const { assetIds, returns } = dataset;
  const base: OptimizationResult = {
    feasible: false,
    infeasibleReason: null,
    assetIds,
    expectedReturns: [],
    covariance: null,
    frontier: [],
    portfolios: NO_PORTFOLIOS,
    warnings: [],
  };
  const covariance = analyzeCovariance(assetIds, returns, constraints.covarianceMethod);
  if (!covariance) return { ...base, infeasibleReason: "No hay ruedas en común suficientes para calcular la covarianza." };
  const expected = expectedReturnsOf(input);
  const warnings = [...expected.warnings, ...covariance.warnings];
  const known = { ...base, expectedReturns: expected.values, covariance, warnings };
  const set = feasibleSet(assetIds, constraints);
  const infeasibleReason = infeasibility(set);
  if (infeasibleReason) return { ...known, infeasibleReason };
  // Se mira en los retornos: el ajuste de la covarianza le daría una volatilidad mínima a un precio quieto.
  const flat = assetIds.filter((_, i) => stdev(returns[i])! < FLAT).map(tickerOf);
  if (flat.length > 0) return { ...known, infeasibleReason: `Sin variaciones de precio en la muestra: ${flat.join(", ")}.` };

  const cov = covariance.matrix;
  const mu = expected.values.map((e) => e.value);
  const build = (kind: OptimizedPortfolioKind, weights: number[], own: string[] = []): OptimizedPortfolio | null => {
    const risk = riskContribution(assetIds, cov, weights);
    return risk && isWithin(weights, set) ? { kind, ...pointAt(weights, mu, cov, rf), risk, warnings: own } : null;
  };
  /** ERC y HRP no conocen los topes: se calculan libres y se llevan al punto permitido más cercano. */
  const bounded = (kind: OptimizedPortfolioKind, free: number[], label: string) => {
    const weights = projectWeights(free, set);
    const isMoved = weights.some((w, i) => Math.abs(w - free[i]) > BOUND_TOL);
    return build(kind, weights, isMoved ? [`Los límites de peso no dejan llegar a ${label}: va la cartera permitida más cercana.`] : []);
  };

  const gmv = solveMeanVariance(cov, mu.map(() => 0), 1, set);
  const frontier = efficientFrontier(cov, mu, set, gmv, rf);
  const top = frontier.reduce((best, p) => ((p.sharpe ?? -Infinity) > (best.sharpe ?? -Infinity) ? p : best));
  const erc = bounded("erc", equalRiskWeights(cov), "aportes iguales al riesgo");
  const hrp = bounded("hrp", hrpWeights(cov, covariance.correlation), "los pesos de HRP");

  let maxSharpe: OptimizedPortfolio | null = null;
  if (rf === null) warnings.push("Falta la tasa sin riesgo: no se calcula la cartera de máximo Sharpe.");
  else if (!((top.sharpe ?? 0) > 0)) {
    warnings.push("Ninguna combinación rinde más que la tasa sin riesgo: no hay cartera de máximo Sharpe.");
  } else {
    const seeds = [top.weights, gmv, projectWeights(mu.map(() => 1 / mu.length), set), ...(erc ? [erc.weights] : [])];
    maxSharpe = build("max_sharpe", maximizeSharpe(cov, mu, rf, set, seeds));
  }
  return { ...known, feasible: true, frontier, portfolios: { max_sharpe: maxSharpe, gmv: build("gmv", gmv), erc, hrp } };
}

/**
 * Resuelve una sola cartera sin calcular la frontera de 28 puntos (pensado para Walk-Forward).
 * Devuelve null si la ventana no tiene covarianza válida, el conjunto no es factible o hay activos quietos.
 */
export function solveSinglePortfolio(
  input: OptimizationInput,
  kind: OptimizedPortfolioKind
): { weights: number[]; usedFallback: boolean } | null {
  const { dataset, constraints, riskFreeAnnual: rf } = input;
  const { assetIds, returns } = dataset;
  const covariance = analyzeCovariance(assetIds, returns, constraints.covarianceMethod);
  if (!covariance) return null;
  const set = feasibleSet(assetIds, constraints);
  if (infeasibility(set)) return null;
  if (assetIds.some((_, i) => stdev(returns[i])! < FLAT)) return null;

  const cov = covariance.matrix;
  const zeros = assetIds.map(() => 0);

  if (kind === "gmv") {
    const weights = solveMeanVariance(cov, zeros, 1, set);
    return isWithin(weights, set) ? { weights, usedFallback: false } : null;
  }
  if (kind === "erc") {
    const weights = projectWeights(equalRiskWeights(cov), set);
    return isWithin(weights, set) ? { weights, usedFallback: false } : null;
  }
  if (kind === "hrp") {
    const weights = projectWeights(hrpWeights(cov, covariance.correlation), set);
    return isWithin(weights, set) ? { weights, usedFallback: false } : null;
  }

  // max_sharpe
  const gmv = solveMeanVariance(cov, zeros, 1, set);
  if (rf === null) return isWithin(gmv, set) ? { weights: gmv, usedFallback: true } : null;

  const mu = expectedReturnsOf(input).values.map((e) => e.value);
  const spread = Math.max(...mu) - Math.min(...mu);
  const variance = mean(cov.map((row, i) => row[i]))!;
  const maxMu = spread < FLAT || !(variance > 0) ? gmv : solveMeanVariance(cov, mu, (spread / variance) * 1e-6, set, gmv);
  const eq = projectWeights(mu.map(() => 1 / mu.length), set);
  const erc = projectWeights(equalRiskWeights(cov), set);
  const seeds = [maxMu, gmv, eq, erc];

  if (!seeds.some((w) => dot(w, mu) - rf > FLAT)) {
    return isWithin(gmv, set) ? { weights: gmv, usedFallback: true } : null;
  }
  const weights = maximizeSharpe(cov, mu, rf, set, seeds);
  return isWithin(weights, set) ? { weights, usedFallback: false } : null;
}
