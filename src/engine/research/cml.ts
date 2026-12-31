/**
 * Línea del Mercado de Capitales (CML) y evaluación instantánea de pesos manuales
 * sobre la misma covarianza y los mismos retornos esperados del optimizador.
 * Módulo puro: sin red y sin React.
 */
import { SESSIONS_PER_YEAR } from "@/engine/portfolio/stats";
import { dot, portfolioVolatility, riskContribution } from "@/engine/research/covariance";
import type { CovarianceAnalysis, ExpectedReturn, OptimizedPortfolio, ResearchAssetId } from "@/types/research";

const FLAT = 1e-12;
/** Cuantil normal estándar z(0,95) para VaR paramétrico diario. */
const Z_95 = 1.6448536269514722;

export interface CmlPoint {
  volatility: number;
  expectedReturn: number;
}

export interface CmlResult {
  riskFreeAnnual: number;
  /** Pendiente de la recta, igual al Sharpe de la cartera tangente. */
  slope: number;
  tangency: CmlPoint;
  endVolatility: number;
  /** Dos extremos: tasa sin riesgo (σ = 0) y extremo derecho visible en el gráfico. */
  points: [CmlPoint, CmlPoint];
}

export interface CmlMixResult {
  riskyWeight: number;
  cashWeight: number;
  expectedReturn: number;
  volatility: number;
  sharpe: number | null;
}

export interface ManualPortfolioMetrics {
  normalizedWeights: number[];
  expectedReturn: number;
  volatility: number;
  sharpe: number | null;
  diversificationRatio: number | null;
  /** Aporte porcentual al riesgo de cada activo (suma 1). null si no pudo descomponerse. */
  riskPercent: number[] | null;
  /** VaR diario paramétrico al 95% (negativo indica pérdida). */
  parametricVar95Daily: number;
}

/**
 * Construye la Línea del Mercado de Capitales desde la tasa sin riesgo hasta la cartera de Máximo Sharpe.
 * Devuelve null si falta la tasa sin riesgo, no existe tangente o su Sharpe no es positivo.
 */
export function buildCapitalMarketLine({
  maxSharpe,
  riskFreeAnnual,
  maxVolatility,
}: {
  maxSharpe: Pick<OptimizedPortfolio, "expectedReturn" | "volatility" | "sharpe"> | null;
  riskFreeAnnual: number | null;
  maxVolatility: number;
}): CmlResult | null {
  if (
    riskFreeAnnual === null ||
    !Number.isFinite(riskFreeAnnual) ||
    !maxSharpe ||
    maxSharpe.sharpe === null ||
    !Number.isFinite(maxSharpe.sharpe) ||
    !(maxSharpe.sharpe > 0) ||
    !(maxSharpe.volatility > FLAT)
  ) {
    return null;
  }
  const slope = maxSharpe.sharpe;
  const endVolatility = Math.max(maxVolatility, maxSharpe.volatility * 1.15);
  return {
    riskFreeAnnual,
    slope,
    tangency: {
      volatility: maxSharpe.volatility,
      expectedReturn: maxSharpe.expectedReturn,
    },
    endVolatility,
    points: [
      { volatility: 0, expectedReturn: riskFreeAnnual },
      { volatility: endVolatility, expectedReturn: riskFreeAnnual + slope * endVolatility },
    ],
  };
}

/**
 * Mezcla lineal sin apalancamiento entre la tasa sin riesgo y la cartera tangente de Máximo Sharpe.
 * `riskyWeight` se recorta al intervalo [0, 1].
 */
export function cmlMixPoint(cml: CmlResult, riskyWeight: number): CmlMixResult {
  const w = Number.isFinite(riskyWeight) ? Math.min(1, Math.max(0, riskyWeight)) : 0;
  const cashWeight = 1 - w;
  return {
    riskyWeight: w,
    cashWeight,
    expectedReturn: cml.riskFreeAnnual + w * (cml.tangency.expectedReturn - cml.riskFreeAnnual),
    volatility: w * cml.tangency.volatility,
    sharpe: w > 0 ? cml.slope : null,
  };
}

/**
 * Normaliza pesos crudos no negativos a 100% y devuelve las métricas instantáneas de riesgo y retorno.
 * Devuelve null si los largos no coinciden o si todos los pesos son cero.
 */
export function evaluateManualPortfolio({
  assetIds,
  rawWeights,
  expectedReturns,
  covariance,
  riskFreeAnnual,
}: {
  assetIds: readonly ResearchAssetId[];
  rawWeights: readonly number[];
  expectedReturns: readonly ExpectedReturn[];
  covariance: CovarianceAnalysis | null;
  riskFreeAnnual: number | null;
}): ManualPortfolioMetrics | null {
  if (
    !covariance ||
    assetIds.length === 0 ||
    rawWeights.length !== assetIds.length ||
    expectedReturns.length !== assetIds.length
  ) {
    return null;
  }
  const clamped = rawWeights.map((w) => (Number.isFinite(w) && w > 0 ? w : 0));
  const total = clamped.reduce((sum, w) => sum + w, 0);
  if (!(total > 0)) return null;

  const normalizedWeights = clamped.map((w) => w / total);
  const mu = expectedReturns.map((e) => e.value);
  const expectedReturn = dot(normalizedWeights, mu);
  const volatility = portfolioVolatility(covariance.matrix, normalizedWeights);
  const sharpe = riskFreeAnnual === null || !(volatility > FLAT) ? null : (expectedReturn - riskFreeAnnual) / volatility;
  const risk = riskContribution(assetIds, covariance.matrix, normalizedWeights);
  const parametricVar95Daily =
    expectedReturn / SESSIONS_PER_YEAR - Z_95 * (volatility / Math.sqrt(SESSIONS_PER_YEAR));

  return {
    normalizedWeights,
    expectedReturn,
    volatility,
    sharpe,
    diversificationRatio: risk?.diversificationRatio ?? null,
    riskPercent: risk?.percent ?? null,
    parametricVar95Daily,
  };
}
