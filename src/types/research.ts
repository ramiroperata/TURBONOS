/**
 * Investigación: laboratorio cuantitativo en dólares. Todas las tasas, retornos y pesos van en fracción
 * (0,05 es 5%); la pantalla los pasa a porcentaje. Un dato que no se puede calcular va en null, nunca en
 * cero, en NaN ni en Infinity.
 */
import type { FeedKey } from "./portfolio";

// ---------------------------------------------------------------------------
// Activos y límites
// ---------------------------------------------------------------------------

/** De dónde sale la serie: `yahoo:SPY` o `turbonos:bonds:AL30D`. */
export type ResearchAssetId = `yahoo:${string}` | `turbonos:${FeedKey}`;

/** Lo único que puede entrar en la dirección de Yahoo: sin barras, puntos y comas ni espacios. */
export const YAHOO_SYMBOL_RE = /^[A-Z0-9][A-Z0-9.\-^=]{0,14}$/;
export const MAX_RESEARCH_ASSETS = 15;
/** Pedidos por minuto y por IP. */
export const RESEARCH_RATE_LIMIT_RPM = 30;

// ---------------------------------------------------------------------------
// Series
// ---------------------------------------------------------------------------

export type ResearchSource = "yahoo" | "turbonos";
/** `total_return` incluye lo que pagó el activo; `price_return`, solo el precio. */
export type ResearchReturnType = "total_return" | "price_return";

export interface ResearchSeries {
  id: ResearchAssetId;
  symbol: string;
  name: string;
  source: ResearchSource;
  returnType: ResearchReturnType;
  currency: "USD";
  /** De la rueda más vieja a la más nueva. */
  dates: string[];
  /** Un nivel por fecha, siempre mayor que cero. Solo importa el cociente entre fechas. */
  values: number[];
  /** Dividendos en dólares por acción de hoy, por fecha ex. Falta si la fuente no los informa. */
  dividends?: Array<{ date: string; amount: number }>;
  /** Cuándo se bajó de la fuente (ISO). */
  fetchedAt: string;
  /** La fuente no respondió: es lo último guardado, hasta la última fecha de `dates`. */
  isStored?: boolean;
  warnings: string[];
}

export interface ResearchRiskFreeInfo {
  /** Tasa anual en fracción. */
  annualRate: number;
  label: string;
  asOfDate: string;
  source: "US_TREASURY_OFFICIAL" | "STATIC_FALLBACK";
}

/** `GET /api/risk-free?from=2000`: una tasa anual por rueda del Tesoro, en fracción. */
export interface RiskFreeHistoryResponse {
  dates: string[];
  rates: number[];
}

export type ResearchFailureCode =
  | "INVALID_ID"
  | "TOO_MANY_ASSETS"
  | "NON_USD_CURRENCY"
  | "NOT_FOUND"
  | "NO_HISTORY"
  /** La fuente contestó 429 o 403: hay que esperar. */
  | "RATE_LIMITED"
  /** La fuente falló (5xx, tiempo agotado o respuesta ilegible). */
  | "UPSTREAM_ERROR"
  | "SOURCE_UNAVAILABLE";

/** Fallas que se pasan solas: tiene sentido reintentar. */
export const RETRYABLE_FAILURES: readonly ResearchFailureCode[] = ["RATE_LIMITED", "UPSTREAM_ERROR", "SOURCE_UNAVAILABLE"];

export interface ResearchHistoryFailure {
  /** Como lo escribió el usuario: puede no ser un id válido. */
  id: string;
  code: ResearchFailureCode;
  message: string;
}

/** `GET /api/research/history?ids=yahoo:SPY,turbonos:bonds:AL30D` */
export interface ResearchHistoryResponse {
  updatedAt: string;
  series: ResearchSeries[];
  failed: ResearchHistoryFailure[];
  /** null: ni el Tesoro ni el respaldo traen la tasa a 3 meses. */
  riskFree: ResearchRiskFreeInfo | null;
}

/** Ruedas en las que tienen dato todos los activos. */
export interface AlignedDataset {
  assetIds: ResearchAssetId[];
  /** Fechas comunes. La primera es la base: no tiene retorno. */
  dates: string[];
  /** Retornos simples por activo, en el orden de `assetIds`. Uno menos que `dates`. */
  returns: number[][];
  effectiveStartDate: string | null;
  effectiveEndDate: string | null;
  /** Cantidad de fechas comunes. */
  tradingDays: number;
  /** El que empieza más tarde y por eso acorta la muestra. null si todos empiezan el mismo día. */
  limitingAssetId: ResearchAssetId | null;
  /** Ruedas propias de cada activo que quedan afuera por no ser comunes a todos. */
  droppedDaysByAsset: Record<string, number>;
  warnings: string[];
}

// ---------------------------------------------------------------------------
// Backtest
// ---------------------------------------------------------------------------

export type ResearchRebalance =
  | "none"
  | "monthly"
  | "quarterly"
  | "annual"
  | "band_3pct"
  | "band_5pct"
  | "band_10pct"
  | "cashflow_only";
export type ResearchContributionFreq = "none" | "monthly" | "quarterly" | "annual";

export interface ResearchPortfolioSpec {
  id: string;
  name: string;
  /** Pesos objetivo por activo. Si no suman 1 se llevan a 1 con un aviso. */
  weights: Record<string, number>;
  rebalance: ResearchRebalance;
  /** En dólares. */
  initialCapital: number;
  /** En dólares por período: positivo es aporte y negativo, retiro. */
  periodicContribution: number;
  contributionFreq: ResearchContributionFreq;
  /** Costo de cada rebalanceo, en puntos básicos de lo que se mueve. */
  transactionCostBps: number;
  /** Costo anual de gestión, custodia o TER del fondo, en puntos básicos. */
  annualFeeBps?: number;
}

export interface DrawdownEpisode {
  /** Negativa. */
  depth: number;
  peakDate: string;
  troughDate: string;
  /** null: todavía no volvió al máximo. */
  recoveryDate: string | null;
  /** Días corridos del pico al valle, y del valle a la recuperación. */
  daysToTrough: number;
  daysToRecovery: number | null;
}

export interface BenchmarkMetrics {
  beta: number | null;
  /** Alfa de Jensen anualizado: exceso medio menos beta por el exceso medio del benchmark. */
  alphaAnnual: number | null;
  trackingErrorAnnual: number | null;
  informationRatio: number | null;
  /** Retorno medio en las ruedas en que el benchmark subió (o bajó), sobre el del benchmark. */
  upCapture: number | null;
  downCapture: number | null;
  correlation: number | null;
}

export interface PortfolioMetrics {
  /** Retornos diarios con los que se calculó. */
  observations: number;
  calendarDays: number;
  totalReturn: number | null;
  /** ACT/365. null con menos de 30 días. */
  cagr: number | null;
  volatility: number | null;
  sharpe: number | null;
  sortino: number | null;
  calmar: number | null;
  omega: number | null;
  maxDrawdown: number | null;
  ulcerIndex: number | null;
  /** Retorno de una rueda, negativo si es pérdida. */
  var95: number | null;
  cvar95: number | null;
  skewness: number | null;
  excessKurtosis: number | null;
  topDrawdowns: DrawdownEpisode[];
  /** Entre 60 y 125 ruedas: los ratios se muestran con aviso. */
  lowSample: boolean;
  relative: BenchmarkMetrics | null;
  warnings: string[];
}

export interface BacktestPoint {
  date: string;
  /** Capital en dólares, con aportes y retiros. */
  value: number;
  /** Rendimiento sin el efecto de los aportes, en base 1. */
  twrIndex: number;
  /** Caída de `twrIndex` desde su máximo. */
  drawdown: number;
}

/** Con ventana completa: 252 ruedas en las de un año y 756 en la de tres. */
export interface RollingPoint {
  date: string;
  cagr1Y: number | null;
  vol1Y: number | null;
  sharpe1Y: number | null;
  corrBenchmark1Y: number | null;
  cagr3Y: number | null;
}

export interface CalendarReturnRow {
  year: number;
  /** De enero a diciembre. null: sin dato. */
  months: Array<number | null>;
  /** Meses (de 0 a 11) que la muestra no cubre enteros. */
  partialMonths: number[];
  total: number;
  isPartial: boolean;
}

export interface AssetAttributionRow {
  assetId: ResearchAssetId;
  targetWeight: number;
  averageWeight: number;
  finalWeight: number;
  /** Retorno compuesto propio del activo en el período. null si no hay retornos. */
  assetTotalReturn: number | null;
  /** Aporte al retorno bruto encadenado (Carino): suma el retorno bruto del período. */
  returnContribution: number;
  /** Aporte a la peor caída (Carino). null si no hubo caída. */
  worstDrawdownContribution: number | null;
}

export interface CohortHorizonStats {
  years: number;
  sessions: number;
  count: number;
  /** Fracción de ventanas con CAGR >= 0 (0 a 1). */
  positivePct: number;
  minCagr: number;
  p25Cagr: number;
  medianCagr: number;
  p75Cagr: number;
  maxCagr: number;
  worstPeriod: { from: string; to: string };
  bestPeriod: { from: string; to: string };
}

export interface RebalanceComparisonRow {
  rebalance: ResearchRebalance;
  cagr: number | null;
  volatility: number | null;
  sharpe: number | null;
  maxDrawdown: number | null;
  rebalanceCount: number;
  turnoverAnnualized: number | null;
  totalCostsPaid: number;
  finalValue: number;
}

export interface CrisisScenario {
  id: string;
  label: string;
  from: string;
  to: string;
  note: string;
}

export interface CrisisPerformanceRow {
  crisis: CrisisScenario;
  covered: boolean;
  totalReturn: number | null;
  maxDrawdown: number | null;
}

export interface BacktestResult {
  spec: ResearchPortfolioSpec;
  points: BacktestPoint[];
  /** Retornos diarios de `twrIndex`, con los costos adentro. */
  dailyReturns: number[];
  metrics: PortfolioMetrics;
  rolling: RollingPoint[];
  calendar: CalendarReturnRow[];
  finalValue: number;
  /** Capital inicial más aportes menos retiros. */
  netContributed: number;
  turnoverAnnualized: number | null;
  rebalanceCount: number;
  /** En dólares, por rebalancear. */
  totalCostsPaid: number;
  /** En dólares, por costo anual de gestión o TER. */
  totalAnnualFeesPaid: number;
  /** Tasa interna de retorno anual del inversor con aportes y retiros (ACT/365). */
  investorXirr: number | null;
  /** Rueda en la que los retiros agotaron el capital. */
  depletedDate: string | null;
  /** Pesos al último cierre. */
  finalWeights: Record<string, number>;
  /** Serie de pesos al cierre `[activo][t]` (mismo orden que `assetAttribution` y largo que `points`). */
  weightSeries: number[][];
  assetAttribution: AssetAttributionRow[];
  warnings: string[];
}

// ---------------------------------------------------------------------------
// Covarianza y riesgo
// ---------------------------------------------------------------------------

export type CovarianceMethod = "ledoit_wolf" | "sample";

export interface CovarianceAnalysis {
  method: CovarianceMethod;
  assetIds: ResearchAssetId[];
  /** Anualizada con 252 ruedas. */
  matrix: number[][];
  /** null cuando uno de los dos no se mueve. */
  correlation: Array<Array<number | null>>;
  volatilities: number[];
  /** Cuánto pesa el objetivo de correlación constante, entre 0 y 1. 0 en la muestral. */
  shrinkage: number;
  averageCorrelation: number | null;
  observations: number;
  isPositiveDefinite: boolean;
  warnings: string[];
}

export interface RiskContributionResult {
  assetIds: ResearchAssetId[];
  weights: number[];
  /** Volatilidad anual de la cartera. */
  volatility: number;
  /** Cuánto sube la volatilidad por cada punto más de peso. */
  marginal: number[];
  /** Suman la volatilidad. */
  contribution: number[];
  /** Suman 1. Negativa: el activo baja el riesgo. */
  percent: number[];
  diversificationRatio: number;
  /** 1 / Σ w²: a cuántos activos de igual peso equivale. */
  effectiveNBetsWeights: number;
  /** 1 / Σ PCR²: a cuántos activos con igual aporte al riesgo equivale. */
  effectiveNBetsRisk: number;
}

// ---------------------------------------------------------------------------
// Optimización
// ---------------------------------------------------------------------------

export type ExpectedReturnMode = "historical" | "hybrid_tir" | "custom";
export type ExpectedReturnSource = "historical" | "tir" | "custom";

export interface GroupCap {
  name: string;
  assetIds: ResearchAssetId[];
  maxWeight: number;
}

export interface OptimizationConstraints {
  minWeight: number;
  maxWeight: number;
  /** Tope propio de un activo: vale el más bajo entre este y `maxWeight`. */
  maxWeightByAsset: Record<string, number>;
  groupCaps: GroupCap[];
  covarianceMethod: CovarianceMethod;
  expectedReturnMode: ExpectedReturnMode;
}

export interface ExpectedReturn {
  value: number;
  source: ExpectedReturnSource;
}

export type OptimizedPortfolioKind = "max_sharpe" | "gmv" | "erc" | "hrp";

export interface FrontierPoint {
  weights: number[];
  expectedReturn: number;
  volatility: number;
  sharpe: number | null;
}

export interface OptimizedPortfolio extends FrontierPoint {
  kind: OptimizedPortfolioKind;
  risk: RiskContributionResult;
  warnings: string[];
}

export interface OptimizationResult {
  feasible: boolean;
  /** Por qué no hay solución. null si la hay. */
  infeasibleReason: string | null;
  assetIds: ResearchAssetId[];
  expectedReturns: ExpectedReturn[];
  covariance: CovarianceAnalysis | null;
  /** De menor a mayor riesgo. */
  frontier: FrontierPoint[];
  portfolios: Record<OptimizedPortfolioKind, OptimizedPortfolio | null>;
  warnings: string[];
}

// ---------------------------------------------------------------------------
// Estrategias dinámicas y Walk-Forward (fuera de muestra)
// ---------------------------------------------------------------------------

/** Efectivo virtual al 0%: nunca proyecta la tasa UST 3M actual hacia atrás. */
export const CASH_ASSET_ID = "cash:USD" as const;
export type StrategyAssetId = ResearchAssetId | typeof CASH_ASSET_ID;

export type StrategyKind = "walk_forward" | "momentum" | "trend_sma" | "inverse_vol" | "vol_target";
export type StrategyRebalanceFreq = "monthly" | "quarterly" | "annual";
export type WalkForwardWindowType = "rolling" | "expanding";
export type StrategyBaseWeightsMode = "portfolio" | "equal";

export interface StrategyConfig {
  kind: StrategyKind;
  rebalanceFreq: StrategyRebalanceFreq;
  optimizerKind: OptimizedPortfolioKind;
  /** Ruedas de entrenamiento para Walk-Forward. */
  trainDays: number;
  windowType: WalkForwardWindowType;
  /** Ventana en ruedas para momentum relativo y absoluto. */
  momentumLookback: number;
  momentumTopK: number;
  absoluteFilter: boolean;
  /** Días de la media móvil simple de tendencia. */
  smaDays: number;
  /** Ruedas para estimar volatilidad en inverse_vol y vol_target. */
  volWindowDays: number;
  /** Tope máximo por activo en inverse_vol (en fracción, 0 a 1). */
  maxWeightCap: number;
  /** Volatilidad anual objetivo en vol_target (en fracción). */
  targetVolAnnual: number;
  /** Pesos base para trend_sma y vol_target. */
  baseWeightsMode: StrategyBaseWeightsMode;
  /** Activo defensivo: un id del universo o `cash:USD` (0%). */
  defensiveAssetId: StrategyAssetId;
}

export interface StrategyRebalanceEvent {
  date: string;
  turnover: number;
  weights: Record<string, number>;
  usedFallback?: boolean;
}

export interface StrategyAttributionRow {
  assetId: StrategyAssetId;
  averageWeight: number;
  finalWeight: number;
  assetTotalReturn: number | null;
  returnContribution: number;
  worstDrawdownContribution: number | null;
}

export interface StrategyBacktestResult {
  config: StrategyConfig;
  assetIds: StrategyAssetId[];
  startDate: string;
  endDate: string;
  warmupDays: number;
  points: BacktestPoint[];
  dailyReturns: number[];
  metrics: PortfolioMetrics;
  rolling: RollingPoint[];
  calendar: CalendarReturnRow[];
  finalValue: number;
  netContributed: number;
  turnoverAnnualized: number | null;
  rebalanceCount: number;
  totalCostsPaid: number;
  totalAnnualFeesPaid: number;
  investorXirr: number | null;
  depletedDate: string | null;
  finalWeights: Record<string, number>;
  /** Pesos que elegiría la regla al último cierre disponible (informativo). */
  latestSignal: StrategyRebalanceEvent;
  /** Serie de pesos al cierre `[activo][t]` (incluye `cash:USD` si se usó). */
  weightSeries: number[][];
  assetAttribution: StrategyAttributionRow[];
  /** Peso medio en el refugio defensivo (null si la estrategia no usa refugio). */
  avgDefensiveWeight: number | null;
  /** Cantidad de decisiones en las que Walk-Forward usó respaldo (GMV o pesos previos). */
  fallbackCount: number;
  /** Total de decisiones tomadas por la regla (incluye la inicial). */
  totalWindows: number;
  rebalanceHistory: StrategyRebalanceEvent[];
  warnings: string[];
}

// ---------------------------------------------------------------------------
// Monte Carlo, pruebas de estrés y sensibilidad de parámetros (Etapa 3)
// ---------------------------------------------------------------------------

export type MonteCarloMethod = "block_bootstrap" | "parametric";

export interface MonteCarloConfig {
  method: MonteCarloMethod;
  horizonYears: number;
  simulations: number;
  /** Tamaño del bloque diario en `block_bootstrap` (21 ruedas ≈ 1 mes). */
  blockSize?: number;
  /** Meta de capital final en dólares (opcional). */
  targetCapital?: number | null;
  /** Semilla determinística para reproducibilidad. */
  seed?: number;
}

export interface MonteCarloPathPoint {
  month: number;
  year: number;
  p5: number;
  p25: number;
  p50: number;
  p75: number;
  p95: number;
  /** Capital acumulado aportado (piso 0). */
  contributed: number;
}

export interface MonteCarloResult {
  config: MonteCarloConfig;
  observations: number;
  path: MonteCarloPathPoint[];
  finalP5: number;
  finalP25: number;
  finalP50: number;
  finalP75: number;
  finalP95: number;
  netContributed: number;
  cagrP5: number | null;
  cagrP50: number | null;
  cagrP95: number | null;
  /** Mediana de la caída máxima de TWR a lo largo del horizonte. */
  maxDrawdownP50: number;
  /** Percentil 5 (peor 5% de las simulaciones) de la caída máxima. */
  maxDrawdownP95: number;
  probGain: number;
  probLoss: number;
  probDepletion: number;
  probTarget: number | null;
  warnings: string[];
}

export type StressGroupKey = "equity" | "bonds" | "commodity" | "argentina";

export interface StressScenarioPreset {
  id: string;
  label: string;
  note: string;
  shocksByGroup: Record<StressGroupKey, number>;
}

export interface StressAssetImpact {
  assetId: ResearchAssetId;
  weight: number;
  shock: number;
  contribution: number;
  pnlUsd: number;
  betaToDriver?: number | null;
  correlationToDriver?: number | null;
  ungrouped?: boolean;
}

export interface StressTestResult {
  label: string;
  portfolioReturn: number;
  pnlUsd: number;
  postValue: number;
  rows: StressAssetImpact[];
  warnings: string[];
}

export type SensitivityMetric = "sharpe" | "cagr" | "maxDrawdown";

export interface SensitivityCell {
  rowIndex: number;
  colIndex: number;
  patch: Partial<StrategyConfig>;
  isCurrent: boolean;
  valid: boolean;
  sharpe: number | null;
  cagr: number | null;
  maxDrawdown: number | null;
  turnover: number | null;
}

export interface SensitivityGrid {
  kind: StrategyKind;
  rowLabel: string;
  colLabel: string;
  rows: string[];
  cols: string[];
  cells: SensitivityCell[][];
  validCount: number;
  totalCells: number;
  minSharpe: number | null;
  medianSharpe: number | null;
  maxSharpe: number | null;
  minCagr: number | null;
  medianCagr: number | null;
  maxCagr: number | null;
  positiveSharpePct: number | null;
}
