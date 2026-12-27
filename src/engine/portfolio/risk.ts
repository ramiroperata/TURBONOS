/**
 * Riesgo de la cartera de hoy: los pesos actuales con los retornos que tuvo cada activo. Lo que no
 * tiene historia queda afuera de la cuenta y se informa; nunca se toma como si no se moviera.
 */
import {
  assetReturns,
  benchmarkReturns,
  convertReturns,
  pesosPer,
  zeroWhenQuiet,
  type ReturnPanel,
  type ReturnSeries,
} from "@/engine/portfolio/returnPanel";
import { beta, correlation, covariance, mean, pairs, SESSIONS_PER_YEAR, stdev } from "@/engine/portfolio/stats";
import type { Benchmark, BookHolding, PortfolioBook, ReturnCurrency } from "@/types/portfolio";

export type RiskCurrency = Extract<ReturnCurrency, "ARS" | "MEP" | "CCL">;

export const RISK_WINDOWS = { "6m": 126, "1a": 252, "3a": 756 } as const;
export type RiskWindow = keyof typeof RISK_WINDOWS;

/** Con menos ruedas en común no se informa correlación ni beta. */
export const MIN_PAIRS = 40;
/** Con menos ruedas un activo no entra en la cuenta. */
export const MIN_SESSIONS = 60;
/** Desde qué peso (en %) un activo más nuevo que la ventana la acorta, en vez de quedar afuera. */
export const HEAVY_PCT = 5;
/** Un activo que tuvo precio en menos ruedas que esto daría una volatilidad falsamente baja. */
const MIN_TRADED_SHARE = 0.75;
/** Ruedas seguidas sin precio al final: su historia se cortó. */
const MAX_STALE = 10;
/** Por debajo de este desvío diario la cartera está quieta: no hay riesgo que repartir. */
const FLAT = 1e-9;

export const VOL_WINDOWS = [20, 60, 252] as const;
export type VolWindow = (typeof VOL_WINDOWS)[number];

const DOLLAR: Benchmark = { id: "mep", name: "Dólar MEP", components: [{ ref: { kind: "fx", route: "mep" }, weightPct: 100 }] };

export const dollarReturns = (panel: ReturnPanel, currency: ReturnCurrency): ReturnSeries => benchmarkReturns(panel, DOLLAR, currency);

/** Retorno de una tenencia. null si no hay historia de su precio. */
export function holdingReturns(panel: ReturnPanel, h: BookHolding, currency: ReturnCurrency): ReturnSeries | null {
  if (h.holdingClass === "cash") {
    if (h.currency === "USD") return dollarReturns(panel, currency);
    const pesos = panel.dates.map((): number => 1);
    return convertReturns(
      panel.dates.map(() => 0),
      pesos,
      pesosPer(panel, currency),
      panel.dates.map(() => true)
    );
  }
  if (h.feedKey === null) return null;
  const returns = assetReturns(panel, h.feedKey, currency);
  return returns.some((r) => r !== null) ? returns : null;
}

export type ExclusionReason = "sin-historia" | "nuevo" | "opera-poco" | "cortada";

export interface ExcludedAsset {
  key: string;
  symbol: string;
  weightPct: number;
  reason: ExclusionReason;
}

export interface SampleAsset {
  holding: BookHolding;
  /** Peso dentro de la parte que entra en la cuenta. Suman 1. */
  weight: number;
  /** Alineados con `dates`; las ruedas sin precio valen 0 porque la siguiente junta los días. */
  returns: number[];
  /** Los mismos, con null donde no hubo precio. */
  raw: ReturnSeries;
}

/** Las ruedas y los activos con los que se hace la cuenta. */
export interface RiskSample {
  currency: ReturnCurrency;
  dates: string[];
  /** Rueda anterior a la primera: de ahí parte la curva. */
  baseDate: string;
  assets: SampleAsset[];
  excluded: ExcludedAsset[];
  /** Retorno de la cartera con los pesos de hoy, sobre la parte que entra. */
  portfolio: number[];
  /** Qué parte del valor entra, en %. */
  coveragePct: number;
  coveredArs: number;
  /** El activo que acortó la ventana, si alguno lo hizo. */
  shortenedBy: string | null;
  /** Primera posición de la muestra en el panel. */
  offset: number;
}

/**
 * Arma la muestra. Un activo entra si tiene al menos 60 ruedas y operó en la mayoría. Si empezó a
 * cotizar dentro de la ventana, la acorta cuando pesa 5% o más; si pesa menos, queda afuera.
 */
export function buildRiskSample(
  panel: ReturnPanel,
  book: PortfolioBook,
  currency: ReturnCurrency,
  sessions: number
): RiskSample | null {
  const n = panel.dates.length;
  // La primera rueda del panel nunca tiene retorno.
  const windowStart = Math.max(1, n - sessions);
  const excluded: ExcludedAsset[] = [];
  const candidates: Array<{ holding: BookHolding; raw: ReturnSeries; filled: ReturnSeries; first: number }> = [];

  for (const holding of book.holdings) {
    if (!(holding.valueArs > 0)) continue;
    const out = (reason: ExclusionReason) =>
      excluded.push({ key: holding.key, symbol: holding.symbol, weightPct: holding.weightPct, reason });
    const raw = holdingReturns(panel, holding, currency);
    if (raw === null) {
      out("sin-historia");
      continue;
    }
    const first = raw.findIndex((r) => r !== null);
    const last = raw.findLastIndex((r) => r !== null);
    const from = Math.max(first, windowStart);
    if (n - 1 - last > MAX_STALE) out("cortada");
    else if (n - from < Math.min(MIN_SESSIONS, sessions)) out("nuevo");
    else if (raw.slice(from).filter((r) => r !== null).length < MIN_TRADED_SHARE * (n - from)) out("opera-poco");
    else if (first > windowStart && holding.weightPct < HEAVY_PCT) out("nuevo");
    else candidates.push({ holding, raw, filled: zeroWhenQuiet(raw), first });
  }

  const coveredArs = candidates.reduce((s, c) => s + c.holding.valueArs, 0);
  if (candidates.length === 0 || !(coveredArs > 0)) return null;
  const start = Math.max(windowStart, ...candidates.map((c) => c.first));
  const shortest = candidates.reduce((a, b) => (b.first > a.first ? b : a));
  const assets = candidates.map(({ holding, raw, filled }) => ({
    holding,
    weight: holding.valueArs / coveredArs,
    returns: filled.slice(start).map((r) => r ?? 0),
    raw: raw.slice(start),
  }));
  const dates = panel.dates.slice(start);
  return {
    currency,
    dates,
    baseDate: panel.dates[start - 1],
    assets,
    excluded,
    portfolio: dates.map((_, i) => assets.reduce((s, a) => s + a.weight * a.returns[i], 0)),
    coveragePct: book.ownedArs > 0 ? (coveredArs / book.ownedArs) * 100 : 0,
    coveredArs,
    shortenedBy: start > windowStart ? shortest.holding.symbol : null,
    offset: start,
  };
}

/** Un valor en pesos de hoy, en la moneda elegida. null si falta el tipo de cambio. */
export const inCurrency = (valueArs: number, currency: RiskCurrency, book: PortfolioBook): number | null => {
  if (currency === "ARS") return valueArs;
  const fx = currency === "MEP" ? book.fx.mep : book.fx.ccl;
  return fx !== null && fx > 0 ? valueArs / fx : null;
};

const annualize = (daily: number | null) => (daily === null ? null : daily * Math.sqrt(SESSIONS_PER_YEAR) * 100);

export const annualVolPct = (returns: readonly number[]): number | null => annualize(stdev(returns));

/** Volatilidad anualizada de las últimas `sessions` ruedas, en %. null si falta más de un quinto. */
export function trailingVolPct(returns: ReturnSeries, sessions: number): number | null {
  const known = returns.slice(-sessions).filter((r): r is number => r !== null);
  return known.length < sessions * 0.8 ? null : annualVolPct(known);
}

// ---------------------------------------------------------------------------
// Beta y correlaciones
// ---------------------------------------------------------------------------

export interface BetaReading {
  beta: number | null;
  /** Qué parte de las variaciones acompaña a la referencia, de 0 a 1. */
  r2: number | null;
  sessions: number;
}

export function readBeta(asset: ReturnSeries, reference: ReturnSeries): BetaReading {
  const [a, b] = pairs(asset, reference);
  if (a.length < MIN_PAIRS) return { beta: null, r2: null, sessions: a.length };
  const slope = beta(a, b);
  const r = correlation(a, b);
  return { beta: slope, r2: slope === null ? null : r === null ? 0 : r * r, sessions: a.length };
}

export interface CorrelationSeries {
  id: string;
  label: string;
  /** Alineada con las demás. */
  returns: ReturnSeries;
  /** El dólar o el benchmark, no una tenencia. */
  isReference?: boolean;
}

export interface CorrelationCell {
  /** null con menos de 40 ruedas en común o si una de las dos no se mueve. */
  value: number | null;
  sessions: number;
}

export function correlationMatrix(series: readonly CorrelationSeries[]): CorrelationCell[][] {
  const cells: CorrelationCell[][] = series.map(() => []);
  for (let i = 0; i < series.length; i++) {
    for (let j = i; j < series.length; j++) {
      const [a, b] = pairs(series[i].returns, series[j].returns);
      const cell = { value: a.length < MIN_PAIRS ? null : correlation(a, b), sessions: a.length };
      cells[i][j] = cell;
      cells[j][i] = cell;
    }
  }
  return cells;
}

// ---------------------------------------------------------------------------
// Caída máxima
// ---------------------------------------------------------------------------

export interface DrawdownReading {
  /** Caída desde el máximo previo en cada rueda, en %. Arranca en la rueda base, en 0. */
  curve: Array<{ date: string; pct: number }>;
  /** La peor, en % (negativa). 0 si nunca bajó del máximo. */
  maxPct: number;
  peakDate: string | null;
  troughDate: string | null;
  /** Primera rueda en la que volvió al máximo. null si todavía no. */
  recoveryDate: string | null;
  /** Caída de hoy desde el máximo, en %. */
  currentPct: number;
}

export function readDrawdown(baseDate: string, dates: readonly string[], returns: readonly number[]): DrawdownReading {
  let level = 1;
  let peak = 1;
  let peakDate = baseDate;
  let worst = { pct: 0, peakDate: null as string | null, date: null as string | null, peak: 1 };
  let recoveryDate: string | null = null;
  const curve = [{ date: baseDate, pct: 0 }];
  dates.forEach((date, i) => {
    level *= 1 + returns[i];
    if (level >= peak) {
      peak = level;
      peakDate = date;
    }
    const pct = (level / peak - 1) * 100;
    if (pct < worst.pct) {
      worst = { pct, peakDate, date, peak };
      recoveryDate = null;
    } else if (worst.date !== null && recoveryDate === null && level >= worst.peak) {
      recoveryDate = date;
    }
    curve.push({ date, pct });
  });
  return {
    curve,
    maxPct: worst.pct,
    peakDate: worst.peakDate,
    troughDate: worst.date,
    recoveryDate,
    currentPct: curve[curve.length - 1].pct,
  };
}

// ---------------------------------------------------------------------------
// VaR
// ---------------------------------------------------------------------------

/** Retornos compuestos de `k` ruedas seguidas, uno por rueda (superpuestos). */
export function rollingReturns(returns: readonly number[], k: number): number[] {
  if (k <= 1) return [...returns];
  const out: number[] = [];
  for (let i = k - 1; i < returns.length; i++) {
    let level = 1;
    for (let j = i - k + 1; j <= i; j++) level *= 1 + returns[j];
    out.push(level - 1);
  }
  return out;
}

/** Percentil con interpolación lineal: el mismo de PERCENTIL en una planilla. */
export function quantile(values: readonly number[], p: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const at = p * (sorted.length - 1);
  const lo = Math.floor(at);
  const hi = Math.min(sorted.length - 1, lo + 1);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (at - lo);
}

export interface ReturnBin {
  /** Bordes en %, el de abajo incluido. */
  from: number;
  to: number;
  /** Ruedas en el umbral o peores. */
  tail: number;
  rest: number;
}

const BIN_STEPS = [0.1, 0.2, 0.25, 0.5, 1, 2, 5, 10];
const MAX_BINS = 32;

/** Cuántas ruedas cayeron en cada tramo de retorno, separando las que pasaron el umbral. */
export function returnHistogram(returns: ReadonlyArray<number | null>, thresholdPct: number): ReturnBin[] {
  const pcts = returns.filter((r): r is number => r !== null).map((r) => r * 100);
  if (pcts.length === 0) return [];
  const lo = Math.min(...pcts);
  const hi = Math.max(...pcts);
  const step = BIN_STEPS.find((x) => (hi - lo) / x <= MAX_BINS - 2) ?? BIN_STEPS[BIN_STEPS.length - 1];
  const first = Math.floor(lo / step + 1e-9);
  const last = Math.floor(hi / step + 1e-9);
  const bins = Array.from({ length: last - first + 1 }, (_, i): ReturnBin => ({ from: (first + i) * step, to: (first + i + 1) * step, tail: 0, rest: 0 }));
  for (const v of pcts) bins[Math.floor(v / step + 1e-9) - first][v <= thresholdPct ? "tail" : "rest"]++;
  return bins;
}

/** Valor de la normal que deja `1 − confianza` en la cola. */
const NORMAL_Z = { 95: 1.644854, 99: 2.326348 } as const;
export type Confidence = keyof typeof NORMAL_Z;

export interface TailRisk {
  confidence: Confidence;
  /** Ruedas. */
  horizon: 1 | 10;
  /** Retorno que solo se superó para abajo en 5 (o 1) de cada 100 casos, en %. */
  varPct: number;
  /** Promedio de los casos iguales o peores que ese, en %. */
  esPct: number;
  /** Con cuántos casos se calculó, y cuántos quedaron en la cola. */
  observations: number;
  tailCount: number;
  /** El mismo VaR si los retornos fueran normales con media cero, en %. */
  normalPct: number;
}

/** El de 10 ruedas usa retornos de 10 ruedas, no el de una multiplicado por √10. */
export function tailRisk(returns: readonly number[], confidence: Confidence, horizon: 1 | 10): TailRisk | null {
  const cases = rollingReturns(returns, horizon);
  const daily = stdev(returns);
  if (returns.length < MIN_SESSIONS || daily === null) return null;
  const threshold = quantile(cases, 1 - confidence / 100)!;
  const tail = cases.filter((r) => r <= threshold);
  return {
    confidence,
    horizon,
    varPct: threshold * 100,
    esPct: mean(tail)! * 100,
    observations: cases.length,
    tailCount: tail.length,
    normalPct: -NORMAL_Z[confidence] * daily * Math.sqrt(horizon) * 100,
  };
}

// ---------------------------------------------------------------------------
// Aporte al riesgo
// ---------------------------------------------------------------------------

export interface RiskContribution {
  key: string;
  symbol: string;
  name: string;
  /** Peso dentro de la parte con historia, en %. */
  weightPct: number;
  /** Volatilidad propia en la muestra, en %. */
  volPct: number | null;
  /** Qué parte de la volatilidad de la cartera pone, en %. Suman 100. Negativo: la baja. */
  volSharePct: number | null;
  /** Qué parte puso de lo que se perdió, en promedio, en las peores ruedas (5%). Suman 100. */
  tailSharePct: number | null;
}

export function riskContributions(sample: RiskSample): RiskContribution[] {
  const { assets, portfolio } = sample;
  const sd = stdev(portfolio);
  const variance = sd === null || sd < FLAT ? null : sd * sd;
  const threshold = quantile(portfolio, 0.05);
  const tail = threshold === null ? [] : portfolio.flatMap((r, i) => (r <= threshold ? [i] : []));
  const tailLoss = tail.reduce((s, i) => s + portfolio[i], 0);
  return assets
    .map(({ holding, weight, returns }) => ({
      key: holding.key,
      symbol: holding.symbol,
      name: holding.name,
      weightPct: weight * 100,
      volPct: annualVolPct(returns),
      volSharePct: variance === null ? null : ((weight * covariance(returns, portfolio)!) / variance) * 100,
      tailSharePct: tailLoss < 0 ? ((weight * tail.reduce((s, i) => s + returns[i], 0)) / tailLoss) * 100 : null,
    }))
    .sort((a, b) => (b.volSharePct ?? 0) - (a.volSharePct ?? 0));
}

/** Volatilidad si los activos se movieran todos juntos: el promedio de las propias, por peso. */
export const undiversifiedVolPct = (contributions: readonly RiskContribution[]): number =>
  contributions.reduce((s, c) => s + (c.weightPct / 100) * (c.volPct ?? 0), 0);

// ---------------------------------------------------------------------------
// Dólar
// ---------------------------------------------------------------------------

export interface DollarBeta {
  daily: BetaReading;
  /** Con variaciones de 5 ruedas: limpia el ruido de precios que cierran a distinta hora. */
  weekly: BetaReading;
}

const overlapped = (returns: ReturnSeries, k: number): ReturnSeries => rollingReturns(returns.map((r) => r ?? 0), k);

/** Cuánto se movió la cartera en pesos por cada 1% que se movió el MEP. `sample` tiene que estar en pesos. */
export function readDollarBeta(panel: ReturnPanel, sample: RiskSample): DollarBeta {
  const dollar = zeroWhenQuiet(dollarReturns(panel, "ARS")).slice(sample.offset);
  return {
    daily: readBeta(sample.portfolio, dollar),
    weekly: readBeta(overlapped(sample.portfolio, 5), overlapped(dollar, 5)),
  };
}
