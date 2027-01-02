/**
 * Métricas de una serie de retornos diarios en dólares. Media, desvío, beta, correlación, Sharpe, Sortino
 * y VaR son los mismos motores de Cartera; acá se suma lo que Cartera no tiene. Lo que la muestra no
 * alcanza a medir va en null, con un aviso.
 */
import { tailRisk } from "@/engine/portfolio/risk";
import { beta, correlation, mean, SESSIONS_PER_YEAR, stdev } from "@/engine/portfolio/stats";
import { computeRiskAdjustedMetrics } from "@/engine/portfolio/twr";
import { dailyRiskFree, isCovered, type RiskFree } from "@/engine/riskFreeHistory";
import { isoToDayNum } from "@/lib/calendarAR";
import type { BenchmarkMetrics, DrawdownEpisode, PortfolioMetrics } from "@/types/research";

export const MIN_VOL_OBS = 20;
export const MIN_RATIO_OBS = 60;
export const LOW_SAMPLE_OBS = 126;
const MIN_CAGR_DAYS = 30;
const YEAR_DAYS = 365;
/** Por debajo de esto un desvío es ruido de redondeo. */
const FLAT = 1e-12;
const TOP_DRAWDOWNS = 5;

/** Nunca deja salir NaN ni Infinity. */
export const finiteOrNull = (v: number | null): number | null => (v !== null && Number.isFinite(v) ? v : null);

/** ACT/365. null con menos de 30 días: anualizar tan poco no dice nada. */
export function cagrOf(growth: number, calendarDays: number): number | null {
  if (calendarDays < MIN_CAGR_DAYS || !(growth > 0)) return null;
  return finiteOrNull(growth ** (YEAR_DAYS / calendarDays) - 1);
}

export function annualVolatility(returns: readonly number[]): number | null {
  if (returns.length < MIN_VOL_OBS) return null;
  const sd = stdev(returns);
  return sd === null ? null : sd * Math.sqrt(SESSIONS_PER_YEAR);
}

/** Caída desde el máximo previo en cada fecha, con la base en 0. Un elemento más que `returns`. */
export function drawdownCurve(returns: readonly number[]): number[] {
  let level = 1;
  let peak = 1;
  const out = [0];
  for (const r of returns) {
    level *= 1 + r;
    if (level > peak) peak = level;
    out.push(level / peak - 1);
  }
  return out;
}

/** Las caídas más profundas, cada una desde su máximo hasta que lo recupera. No se superponen. */
export function topDrawdowns(dates: readonly string[], returns: readonly number[], limit = TOP_DRAWDOWNS): DrawdownEpisode[] {
  const curve = drawdownCurve(returns);
  const episodes: DrawdownEpisode[] = [];
  const days = (from: string, to: string) => isoToDayNum(to) - isoToDayNum(from);
  const close = (peak: number, trough: number, recovery: number | null) => {
    episodes.push({
      depth: curve[trough],
      peakDate: dates[peak],
      troughDate: dates[trough],
      recoveryDate: recovery === null ? null : dates[recovery],
      daysToTrough: days(dates[peak], dates[trough]),
      daysToRecovery: recovery === null ? null : days(dates[trough], dates[recovery]),
    });
  };
  let peak = 0;
  let trough: number | null = null;
  for (let i = 1; i < curve.length; i++) {
    if (curve[i] < -FLAT) {
      if (trough === null || curve[i] < curve[trough]) trough = i;
      continue;
    }
    if (trough !== null) close(peak, trough, i);
    peak = i;
    trough = null;
  }
  if (trough !== null) close(peak, trough, null);
  return episodes.sort((a, b) => a.depth - b.depth).slice(0, limit);
}

/** Asimetría y curtosis en exceso con corrección de muestra, como en una planilla. */
function shape(returns: readonly number[]): { skewness: number | null; excessKurtosis: number | null } {
  const n = returns.length;
  const m = mean(returns);
  const sd = stdev(returns);
  if (n < MIN_VOL_OBS || m === null || sd === null || sd < FLAT) return { skewness: null, excessKurtosis: null };
  let third = 0;
  let fourth = 0;
  for (const r of returns) {
    const z = (r - m) / sd;
    third += z ** 3;
    fourth += z ** 4;
  }
  return {
    skewness: finiteOrNull((n / ((n - 1) * (n - 2))) * third),
    excessKurtosis: finiteOrNull(
      ((n * (n + 1)) / ((n - 1) * (n - 2) * (n - 3))) * fourth - (3 * (n - 1) ** 2) / ((n - 2) * (n - 3))
    ),
  };
}

/** Lo que se ganó por encima de la tasa sin riesgo sobre lo que se perdió por debajo. */
function omegaRatio(returns: readonly number[], thresholds: readonly number[]): number | null {
  if (returns.length < MIN_RATIO_OBS) return null;
  let gains = 0;
  let losses = 0;
  returns.forEach((r, i) => {
    if (r > thresholds[i]) gains += r - thresholds[i];
    else losses += thresholds[i] - r;
  });
  return losses < FLAT ? null : finiteOrNull(gains / losses);
}

function capture(returns: readonly number[], benchmark: readonly number[], isIn: (b: number) => boolean): number | null {
  const days = benchmark.flatMap((b, i) => (isIn(b) ? [i] : []));
  const own = mean(days.map((i) => returns[i]));
  const reference = mean(days.map((i) => benchmark[i]));
  return own === null || reference === null || Math.abs(reference) < FLAT ? null : finiteOrNull(own / reference);
}

const NO_RELATIVE: BenchmarkMetrics = {
  beta: null,
  alphaAnnual: null,
  trackingErrorAnnual: null,
  informationRatio: null,
  upCapture: null,
  downCapture: null,
  correlation: null,
};

/** Las tres series tienen que estar en las mismas ruedas. `riskFreeDaily`: lo que rindió la tasa en cada una. */
export function benchmarkMetrics(returns: readonly number[], benchmark: readonly number[], riskFreeDaily: readonly number[]): BenchmarkMetrics {
  if (returns.length !== benchmark.length || returns.length < MIN_RATIO_OBS) return NO_RELATIVE;
  const rf = mean(riskFreeDaily)!;
  const slope = beta(returns, benchmark);
  const diff = returns.map((r, i) => r - benchmark[i]);
  const trackingDaily = stdev(diff);
  const trackingErrorAnnual = trackingDaily === null ? null : trackingDaily * Math.sqrt(SESSIONS_PER_YEAR);
  return {
    beta: finiteOrNull(slope),
    alphaAnnual: slope === null ? null : finiteOrNull((mean(returns)! - rf - slope * (mean(benchmark)! - rf)) * SESSIONS_PER_YEAR),
    trackingErrorAnnual,
    informationRatio:
      trackingDaily === null || trackingErrorAnnual === null || trackingDaily < FLAT
        ? null
        : finiteOrNull((mean(diff)! * SESSIONS_PER_YEAR) / trackingErrorAnnual),
    upCapture: capture(returns, benchmark, (b) => b > 0),
    downCapture: capture(returns, benchmark, (b) => b < 0),
    correlation: correlation(returns, benchmark),
  };
}

export interface MetricsInput {
  /** Una fecha más que retornos: la primera es la base. */
  dates: readonly string[];
  returns: readonly number[];
  /** La de cada fecha, o una sola. Sin la de alguna rueda no hay Sharpe, Sortino, Omega ni alfa. */
  riskFree: RiskFree;
  benchmark?: readonly number[] | null;
}

export function computePortfolioMetrics({ dates, returns, riskFree, benchmark = null }: MetricsInput): PortfolioMetrics {
  const n = returns.length;
  const calendarDays = n > 0 ? isoToDayNum(dates[dates.length - 1]) - isoToDayNum(dates[0]) : 0;
  const growth = returns.reduce((g, r) => g * (1 + r), 1);
  const cagr = n > 0 ? cagrOf(growth, calendarDays) : null;
  const curve = drawdownCurve(returns);
  const maxDrawdown = n > 0 ? curve.reduce((min, d) => Math.min(min, d), 0) : null;
  const rates = dailyRiskFree(riskFree, dates);
  const rf = isCovered(rates) ? rates : null;
  const ratios = rf && computeRiskAdjustedMetrics(returns, rf);
  const tail = tailRisk(returns, 95, 1);

  const warnings: string[] = [];
  if (n > 0 && calendarDays < MIN_CAGR_DAYS) warnings.push("Menos de 30 días: no se anualiza el retorno.");
  else if (n > 0 && calendarDays < YEAR_DAYS) warnings.push("Menos de un año: el retorno anualizado exagera lo que pasó en pocos meses.");
  if (n < MIN_RATIO_OBS) warnings.push(`${n} retornos diarios: hacen falta ${MIN_RATIO_OBS} para Sharpe, Sortino, Omega y VaR.`);
  else if (n < LOW_SAMPLE_OBS) warnings.push(`Muestra corta: ${n} retornos diarios. Los ratios pueden cambiar mucho.`);
  if (rf === null) warnings.push("Falta la tasa sin riesgo de todo el período o de una parte: no se calculan Sharpe, Sortino ni Omega.");

  return {
    observations: n,
    calendarDays,
    totalReturn: n > 0 ? finiteOrNull(growth - 1) : null,
    cagr,
    volatility: annualVolatility(returns),
    sharpe: finiteOrNull(ratios?.sharpe ?? null),
    sortino: finiteOrNull(ratios?.sortino ?? null),
    calmar:
      calendarDays >= YEAR_DAYS && cagr !== null && maxDrawdown !== null && maxDrawdown < -FLAT ? finiteOrNull(cagr / -maxDrawdown) : null,
    omega: rf && omegaRatio(returns, rf),
    maxDrawdown,
    ulcerIndex: n > 0 ? Math.sqrt(mean(curve.map((d) => d * d))!) : null,
    var95: tail && tail.varPct / 100,
    cvar95: tail && tail.esPct / 100,
    ...shape(returns),
    topDrawdowns: topDrawdowns(dates, returns),
    lowSample: n >= MIN_RATIO_OBS && n < LOW_SAMPLE_OBS,
    relative: benchmark && rf ? benchmarkMetrics(returns, benchmark, rf) : null,
    warnings,
  };
}
