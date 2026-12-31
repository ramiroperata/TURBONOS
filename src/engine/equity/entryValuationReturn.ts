/**
 * Relación histórica entre el múltiplo de entrada y el retorno anualizado subsiguiente.
 *
 * Usa los múltiplos punto-en-el-tiempo de `valuationBands.ts` (sin mirar al futuro) y la serie de precios o retorno
 * total alineada en la misma moneda. Muestrea la última rueda válida de cada mes para no apilar 250 puntos casi iguales
 * por año. Las ventanas futuras de 1, 2 o 3 años se superponen entre meses consecutivos: describe la historia observada,
 * no pronostica ni da recomendaciones.
 */
import { daysBetween } from "@/engine/calendar/dates";
import { fitLine } from "@/engine/leastSquares";
import { quantile } from "@/engine/portfolio/risk";
import type { BandMultiple, DateRange, MultiplePoint } from "./valuationBands";

export type ForwardHorizonYears = 1 | 2 | 3;
export const FORWARD_HORIZONS: readonly ForwardHorizonYears[] = [1, 2, 3];

export const MIN_ENTRY_OBSERVATIONS = 12;
/** Tolerancia máxima desde la fecha objetivo hasta la primera rueda disponible. */
const MAX_EXIT_LAG_DAYS = 20;
/** Recorte de múltiplos extremos (ganancias cercanas a cero) para no distorsionar la escala ni la recta. */
const OUTLIER_P90_MULTIPLIER = 2.5;

export interface ReturnPoint {
  date: string;
  value: number | null;
}

export interface EntryValuationObservation {
  entryDate: string;
  exitDate: string;
  closeISO: string | null;
  entryMultiple: number;
  annualReturnPct: number;
  totalReturnPct: number;
  inCepo: boolean;
}

export interface EntryValuationLine {
  beta: number;
  intercept: number;
  r2: number;
  tStat: number;
  stdError: number;
  startX: number;
  startY: number;
  endX: number;
  endY: number;
}

export type EntryZoneKey = "bajo" | "medio" | "alto";

export interface EntryValuationZone {
  key: EntryZoneKey;
  label: string;
  minMultiple: number | null;
  maxMultiple: number | null;
  count: number;
  medianAnnualReturnPct: number;
  positivePct: number;
  minAnnualReturnPct: number;
  maxAnnualReturnPct: number;
  isCurrent: boolean;
}

export interface EntryValuationAnalysis {
  multiple: BandMultiple;
  horizonYears: ForwardHorizonYears;
  observations: EntryValuationObservation[];
  excludedOutliers: number;
  outlierCap: number | null;
  p25: number;
  p50: number;
  p75: number;
  currentMultiple: number | null;
  currentZone: EntryZoneKey | null;
  line: EntryValuationLine | null;
  zones: EntryValuationZone[];
  startISO: string;
  endISO: string;
  cepoCount: number;
}

export interface EntryValuationResult {
  analysis: EntryValuationAnalysis | null;
  observationCount: number;
  insufficientReason: string | null;
}

/** Suma años de calendario respetando bisiestos (29/02 pasa a 28/02 si el año destino no lo es). */
export function addYearsISO(dateISO: string, years: number): string {
  const [year, month, day] = dateISO.split("-").map(Number);
  const targetYear = year + years;
  const maxDay = new Date(Date.UTC(targetYear, month, 0)).getUTCDate();
  return new Date(Date.UTC(targetYear, month - 1, Math.min(day, maxDay))).toISOString().slice(0, 10);
}

/** Primera posición con `date >= target` en un arreglo ordenado ascendente. */
function findFirstOnOrAfter(rows: ReadonlyArray<{ date: string; value: number }>, target: string): number {
  let [low, high] = [0, rows.length];
  while (low < high) {
    const middle = (low + high) >> 1;
    if (rows[middle].date < target) low = middle + 1;
    else high = middle;
  }
  return low;
}

function zoneOf(value: number, p25: number, p75: number): EntryZoneKey {
  if (value < p25) return "bajo";
  if (value > p75) return "alto";
  return "medio";
}

function summarizeZone(
  key: EntryZoneKey,
  label: string,
  minMultiple: number | null,
  maxMultiple: number | null,
  items: readonly EntryValuationObservation[],
  currentZone: EntryZoneKey | null
): EntryValuationZone | null {
  if (items.length === 0) return null;
  const returns = items.map((o) => o.annualReturnPct);
  const positive = returns.filter((r) => r >= 0).length;
  return {
    key,
    label,
    minMultiple,
    maxMultiple,
    count: items.length,
    medianAnnualReturnPct: quantile(returns, 0.5)!,
    positivePct: (positive / items.length) * 100,
    minAnnualReturnPct: Math.min(...returns),
    maxAnnualReturnPct: Math.max(...returns),
    isCurrent: currentZone === key,
  };
}

export function analyzeEntryValuationReturn({
  multiples,
  prices,
  multiple,
  horizonYears,
  cepo = [],
  fromISO,
}: {
  multiples: readonly MultiplePoint[];
  prices: readonly ReturnPoint[];
  multiple: BandMultiple;
  horizonYears: ForwardHorizonYears;
  cepo?: readonly DateRange[];
  fromISO?: string;
}): EntryValuationResult {
  const validPrices: Array<{ date: string; value: number }> = [];
  const priceByDate = new Map<string, number>();
  for (const point of prices) {
    if (point.value !== null && Number.isFinite(point.value) && point.value > 0) {
      validPrices.push({ date: point.date, value: point.value });
      priceByDate.set(point.date, point.value);
    }
  }
  validPrices.sort((a, b) => a.date.localeCompare(b.date));

  const last = multiples.at(-1)?.[multiple] ?? null;
  const currentMultiple = last !== null && Number.isFinite(last) && last > 0 ? last : null;

  // Última rueda válida de cada mes calendario YYYY-MM.
  const monthlyEntries = new Map<string, { point: MultiplePoint; entryMultiple: number; entryPrice: number }>();
  for (const point of multiples) {
    if (fromISO && point.date < fromISO) continue;
    const entryMultiple = point[multiple];
    const entryPrice = priceByDate.get(point.date);
    if (entryMultiple === null || !Number.isFinite(entryMultiple) || entryMultiple <= 0 || entryPrice === undefined) continue;
    monthlyEntries.set(point.date.slice(0, 7), { point, entryMultiple, entryPrice });
  }

  const raw: EntryValuationObservation[] = [];
  const orderedMonths = [...monthlyEntries.keys()].sort();
  for (const month of orderedMonths) {
    const { point, entryMultiple, entryPrice } = monthlyEntries.get(month)!;
    const targetExit = addYearsISO(point.date, horizonYears);
    const exitIdx = findFirstOnOrAfter(validPrices, targetExit);
    if (exitIdx >= validPrices.length) continue;
    const exit = validPrices[exitIdx];
    if (daysBetween(targetExit, exit.date) > MAX_EXIT_LAG_DAYS) continue;
    const elapsedYears = daysBetween(point.date, exit.date) / 365.25;
    if (!(elapsedYears > 0.5)) continue;
    const ratio = exit.value / entryPrice;
    const totalReturnPct = (ratio - 1) * 100;
    const annualReturnPct = (ratio ** (1 / elapsedYears) - 1) * 100;
    if (!Number.isFinite(annualReturnPct) || !Number.isFinite(totalReturnPct)) continue;
    const inCepo = cepo.some((r) => point.date >= r.from && point.date <= r.to);
    raw.push({
      entryDate: point.date,
      exitDate: exit.date,
      closeISO: point.closeISO,
      entryMultiple,
      annualReturnPct,
      totalReturnPct,
      inCepo,
    });
  }

  if (raw.length < MIN_ENTRY_OBSERVATIONS) {
    const yearsText = horizonYears === 1 ? "1 año" : `${horizonYears} años`;
    return {
      analysis: null,
      observationCount: raw.length,
      insufficientReason:
        raw.length === 0
          ? `No hay meses con múltiplo y retorno madurado a ${yearsText}.`
          : `Solo hay ${raw.length} ${raw.length === 1 ? "mes" : "meses"} con retorno madurado a ${yearsText}; se necesitan al menos ${MIN_ENTRY_OBSERVATIONS}.`,
    };
  }

  const rawP90 = quantile(raw.map((o) => o.entryMultiple), 0.9)!;
  const cap = rawP90 * OUTLIER_P90_MULTIPLIER;
  const observations = raw.filter((o) => o.entryMultiple <= cap);
  const excludedOutliers = raw.length - observations.length;

  if (observations.length < MIN_ENTRY_OBSERVATIONS) {
    return {
      analysis: null,
      observationCount: observations.length,
      insufficientReason: `Tras apartar múltiplos extremos quedan ${observations.length} meses válidos; se necesitan al menos ${MIN_ENTRY_OBSERVATIONS}.`,
    };
  }

  const xs = observations.map((o) => o.entryMultiple);
  const ys = observations.map((o) => o.annualReturnPct);
  const p25 = quantile(xs, 0.25)!;
  const p50 = quantile(xs, 0.5)!;
  const p75 = quantile(xs, 0.75)!;
  const currentZone = currentMultiple === null ? null : zoneOf(currentMultiple, p25, p75);

  const fitted = fitLine(observations.map((o) => ({ x: o.entryMultiple, y: o.annualReturnPct })));
  let line: EntryValuationLine | null = null;
  if (fitted) {
    const meanX = xs.reduce((sum, x) => sum + x, 0) / xs.length;
    const meanY = ys.reduce((sum, y) => sum + y, 0) / ys.length;
    const intercept = meanY - fitted.beta * meanX;
    const startX = Math.min(...xs);
    const endX = Math.max(...xs);
    line = {
      beta: fitted.beta,
      intercept,
      r2: fitted.r2,
      tStat: fitted.tStat,
      stdError: fitted.stdError,
      startX,
      startY: intercept + fitted.beta * startX,
      endX,
      endY: intercept + fitted.beta * endX,
    };
  }

  const zones = [
    summarizeZone("bajo", "Debajo de P25", null, p25, observations.filter((o) => o.entryMultiple < p25), currentZone),
    summarizeZone("medio", "Entre P25 y P75", p25, p75, observations.filter((o) => o.entryMultiple >= p25 && o.entryMultiple <= p75), currentZone),
    summarizeZone("alto", "Por encima de P75", p75, null, observations.filter((o) => o.entryMultiple > p75), currentZone),
  ].filter((z): z is EntryValuationZone => z !== null);

  return {
    analysis: {
      multiple,
      horizonYears,
      observations,
      excludedOutliers,
      outlierCap: excludedOutliers > 0 ? cap : null,
      p25,
      p50,
      p75,
      currentMultiple,
      currentZone,
      line,
      zones,
      startISO: observations[0].entryDate,
      endISO: observations.at(-1)!.entryDate,
      cepoCount: observations.filter((o) => o.inCepo).length,
    },
    observationCount: observations.length,
    insufficientReason: null,
  };
}
