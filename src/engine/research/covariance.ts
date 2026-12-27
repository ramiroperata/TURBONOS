/**
 * Covarianza anualizada y reparto del riesgo. La muestral con muchos activos y poca historia exagera las
 * correlaciones más extremas; Ledoit-Wolf la acerca a una con correlación constante, en la proporción que
 * minimiza el error esperado ("Honey, I Shrunk the Sample Covariance Matrix", 2004).
 */
import { covariance, mean, SESSIONS_PER_YEAR } from "@/engine/portfolio/stats";
import type { CovarianceAnalysis, CovarianceMethod, ResearchAssetId, RiskContributionResult } from "@/types/research";

const FLAT = 1e-12;
const MIN_OBSERVATIONS = 2;
const LOW_OBSERVATIONS = 60;
/** Lo que se suma a la diagonal, sobre la varianza media, si la matriz queda singular. */
const RIDGE = 1e-8;
/** Pivote mínimo, sobre la diagonal, para dar por buena la descomposición. */
const PIVOT = 1e-12;

export const dot = (a: readonly number[], b: readonly number[]): number => {
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += a[i] * b[i];
  return sum;
};

export const matVec = (m: ReadonlyArray<readonly number[]>, v: readonly number[]): number[] => m.map((row) => dot(row, v));

/** Prueba de Cholesky: existe solo si la matriz es definida positiva. */
export function isPositiveDefinite(m: ReadonlyArray<readonly number[]>): boolean {
  const n = m.length;
  const l: number[][] = m.map(() => new Array<number>(n).fill(0));
  for (let i = 0; i < n; i++) {
    for (let j = 0; j <= i; j++) {
      let sum = m[i][j];
      for (let k = 0; k < j; k++) sum -= l[i][k] * l[j][k];
      if (i !== j) l[i][j] = sum / l[j][j];
      else if (!(sum > PIVOT * m[i][i])) return false;
      else l[i][i] = Math.sqrt(sum);
    }
  }
  return true;
}

/** Correlación de una matriz de covarianzas. null si un activo no se mueve. */
export function correlationFrom(cov: ReadonlyArray<readonly number[]>): Array<Array<number | null>> {
  const sd = cov.map((row, i) => Math.sqrt(Math.max(0, row[i])));
  return cov.map((row, i) =>
    row.map((c, j) => {
      if (sd[i] < FLAT || sd[j] < FLAT) return null;
      return i === j ? 1 : Math.max(-1, Math.min(1, c / (sd[i] * sd[j])));
    })
  );
}

function averageOffDiagonal(corr: ReadonlyArray<ReadonlyArray<number | null>>): number | null {
  return mean(corr.flatMap((row, i) => row.slice(i + 1).flatMap((c) => c ?? [])));
}

/**
 * Intensidad óptima δ hacia el objetivo de correlación constante, y ese objetivo. Los momentos van con
 * 1/T, como en el trabajo original; δ no depende de esa escala.
 */
function shrinkageIntensity(returns: ReadonlyArray<readonly number[]>, cov: ReadonlyArray<readonly number[]>): { delta: number; target: number[][] } {
  const n = returns.length;
  const t = returns[0].length;
  const scale = (t - 1) / t;
  const s = cov.map((row) => row.map((v) => v * scale));
  const sd = s.map((row, i) => Math.sqrt(row[i]));
  const rBar = averageOffDiagonal(correlationFrom(s)) ?? 0;
  const f = s.map((row, i) => row.map((v, j) => (i === j ? v : rBar * sd[i] * sd[j])));
  const x = returns.map((r) => {
    const m = mean(r)!;
    return r.map((v) => v - m);
  });

  let pi = 0;
  let rho = 0;
  let gamma = 0;
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      gamma += (f[i][j] - s[i][j]) ** 2;
      let piIJ = 0;
      let thetaII = 0;
      let thetaJJ = 0;
      for (let k = 0; k < t; k++) {
        const cross = x[i][k] * x[j][k] - s[i][j];
        piIJ += cross * cross;
        thetaII += (x[i][k] * x[i][k] - s[i][i]) * cross;
        thetaJJ += (x[j][k] * x[j][k] - s[j][j]) * cross;
      }
      pi += piIJ / t;
      if (i === j) rho += piIJ / t;
      else if (sd[i] > FLAT && sd[j] > FLAT) rho += (rBar / 2) * ((sd[j] / sd[i]) * (thetaII / t) + (sd[i] / sd[j]) * (thetaJJ / t));
    }
  }
  // Con uno o dos activos el objetivo es la propia muestral: no hay nada que acercar.
  const trace = s.reduce((sum, row, i) => sum + row[i], 0);
  const delta = gamma <= (FLAT * trace) ** 2 ? 0 : Math.max(0, Math.min(1, (pi - rho) / gamma / t));
  return { delta, target: f.map((row) => row.map((v) => v / scale)) };
}

/** null si faltan retornos para calcularla. Todas las series tienen que estar en las mismas ruedas. */
export function analyzeCovariance(
  assetIds: readonly ResearchAssetId[],
  returns: ReadonlyArray<readonly number[]>,
  method: CovarianceMethod
): CovarianceAnalysis | null {
  const n = returns.length;
  const t = returns[0]?.length ?? 0;
  if (n === 0 || n !== assetIds.length || t < MIN_OBSERVATIONS || returns.some((r) => r.length !== t)) return null;
  const sample = returns.map(() => new Array<number>(n).fill(0));
  for (let i = 0; i < n; i++) {
    for (let j = i; j < n; j++) sample[i][j] = sample[j][i] = covariance(returns[i], returns[j])!;
  }

  const warnings: string[] = [];
  let daily = sample;
  let shrinkage = 0;
  if (method === "ledoit_wolf") {
    const { delta, target } = shrinkageIntensity(returns, sample);
    shrinkage = delta;
    daily = sample.map((row, i) => row.map((v, j) => delta * target[i][j] + (1 - delta) * v));
  }
  if (t < LOW_OBSERVATIONS) warnings.push(`Covarianza con ${t} retornos diarios: con menos de ${LOW_OBSERVATIONS} es poco confiable.`);

  let isDefinite = isPositiveDefinite(daily);
  if (!isDefinite && method === "ledoit_wolf") {
    // Dos series idénticas, o un activo que no se movió: la correlación constante tampoco alcanza.
    const ridge = (RIDGE * daily.reduce((s, row, i) => s + row[i], 0)) / n;
    daily = daily.map((row, i) => row.map((v, j) => (i === j ? v + ridge : v)));
    isDefinite = isPositiveDefinite(daily);
    warnings.push("Hay activos casi idénticos o que no se movieron: se sumó un ajuste mínimo para poder calcular.");
  }
  if (!isDefinite) warnings.push("La covarianza muestral no alcanza para distinguir los activos. Usá Ledoit-Wolf o más historia.");

  const matrix = daily.map((row) => row.map((v) => v * SESSIONS_PER_YEAR));
  const correlation = correlationFrom(matrix);
  return {
    method,
    assetIds: [...assetIds],
    matrix,
    correlation,
    volatilities: matrix.map((row, i) => Math.sqrt(row[i])),
    shrinkage,
    averageCorrelation: averageOffDiagonal(correlation),
    observations: t,
    isPositiveDefinite: isDefinite,
    warnings,
  };
}

export const portfolioVolatility = (matrix: ReadonlyArray<readonly number[]>, weights: readonly number[]): number =>
  Math.sqrt(Math.max(0, dot(weights, matVec(matrix, weights))));

/** Qué activo pone el riesgo. null si la cartera no se mueve: no hay riesgo para repartir. */
export function riskContribution(
  assetIds: readonly ResearchAssetId[],
  matrix: ReadonlyArray<readonly number[]>,
  weights: readonly number[]
): RiskContributionResult | null {
  const volatility = portfolioVolatility(matrix, weights);
  if (volatility < FLAT) return null;
  const marginal = matVec(matrix, weights).map((v) => v / volatility);
  const contribution = marginal.map((m, i) => m * weights[i]);
  const percent = contribution.map((c) => c / volatility);
  const undiversified = weights.reduce((s, w, i) => s + w * Math.sqrt(matrix[i][i]), 0);
  return {
    assetIds: [...assetIds],
    weights: [...weights],
    volatility,
    marginal,
    contribution,
    percent,
    diversificationRatio: undiversified / volatility,
    effectiveNBetsWeights: 1 / dot(weights, weights),
    effectiveNBetsRisk: 1 / dot(percent, percent),
  };
}
