import { format, getDaysInMonth, parseISO, subMonths } from "date-fns";
import { calendarDayNum, dayNumToIso, subArgBusinessDays } from "@/lib/calendarAR";

/**
 * Proyección auditable del CER diario (Com. "A" 3507 BCRA).
 *
 * - Fechas cubiertas por la serie diaria publicada por el BCRA (serie 30, que suele
 *   llegar hasta el día 15 del mes siguiente): se usa el dato oficial, nunca el
 *   sendero del escenario.
 * - Fechas posteriores al último dato publicado: escalón oficial 16→15. Cada día d
 *   pertenece al período [16/m, 15/(m+1)] con m = mes(d) si día(d) >= 16 o
 *   m = mes(d) − 1 si día(d) <= 15. El período tiene N_m = días del mes m y
 *   capitaliza la inflación del mes m − 1:
 *       CER(d) = CER(d − 1) · (1 + π_{m−1})^(1 / N_m)
 *   El encadenado día por día se calcula por tramos, (1 + π)^(días / N_m), que es
 *   algebraicamente idéntico.
 * - Meses fuera del sendero del escenario: los resuelve la función de inflación que
 *   recibe el motor (en TURBONOS, `getMacroForMonth`: antes del primer mes usa el
 *   primero y después del horizonte REM usa la inflación de largo plazo).
 *
 * Puro: sin React ni fetch.
 */

export type CerSource = "BCRA_PUBLISHED" | "PROJECTED_16_15";

export const DEFAULT_CER_LAG_BUSINESS_DAYS = 10;

export interface CerSeriesInput {
  cerByDate?: Record<string, number>;
  cerLastPublishedDate?: string;
}

export interface CerProjectionOptions {
  /**
   * Ancla cuando no hay serie diaria (p. ej. tests o REM sin datos BCRA): el CER
   * spot del escenario y su fecha. Hacia atrás se deshace el escalón 16→15 con el IPC ya
   * publicado; sin ese IPC se toma el valor del ancla, que infla la TIR real de los cortos.
   */
  fallbackAnchor?: { date: string; value: number; ipcByMonth?: Record<string, number> };
}

export interface CerProjection {
  value: number;
  source: CerSource;
  /** Último dato publicado usado como base (null si no hubo serie ni ancla). */
  baseDate: string | null;
  /** Meses de IPC usados por la proyección (vacío si es dato publicado). */
  ipcMonths: string[];
}

export interface FlowCerResolution {
  /** Fecha de referencia: pago ajustado − lag hábil (10 por defecto). */
  cerRefDate: string;
  cerValue: number;
  cerSource: CerSource;
  ipcMonths: string[];
}

export interface CerPeriodSegment {
  /** Mes calendario (YYYY-MM) cuyo IPC oficial alimenta este tramo CER */
  ipcMonth: string;
  /** Cantidad de días calendario en el sub-tramo */
  days: number;
  /** Total de días del período oficial 16/m → 15/(m+1) (N_m = días del mes m) */
  periodDays: number;
}

export interface CerOfficialPeriod {
  /** Mes m del período [16/m, 15/(m+1)] (YYYY-MM). */
  periodMonth: string;
  /** Mes m − 1 cuyo IPC capitaliza el período. */
  ipcMonth: string;
  startDate: string;
  endDate: string;
  /** N_m: días corridos entre 16/m y 15/(m+1) inclusive. */
  days: number;
}

function parseNoon(isoDate: string): Date {
  return parseISO(`${isoDate}T12:00:00`);
}

// El período de un día depende solo de la fecha.
const officialPeriodCache = new Map<string, CerOfficialPeriod>();

/** Período oficial al que pertenece un día calendario. */
export function cerOfficialPeriod(dateISO: string): CerOfficialPeriod {
  const hit = officialPeriodCache.get(dateISO);
  if (hit) return hit;
  const period = Object.freeze(buildOfficialPeriod(dateISO));
  if (officialPeriodCache.size >= SEGMENT_CACHE_LIMIT) officialPeriodCache.clear();
  officialPeriodCache.set(dateISO, period);
  return period;
}

function buildOfficialPeriod(dateISO: string): CerOfficialPeriod {
  const d = parseNoon(dateISO);
  const m = d.getDate() >= 16 ? d : subMonths(d, 1);
  const periodStart = new Date(m.getFullYear(), m.getMonth(), 16, 12, 0, 0);
  const periodEnd = new Date(m.getFullYear(), m.getMonth() + 1, 15, 12, 0, 0);
  return {
    periodMonth: format(periodStart, "yyyy-MM"),
    ipcMonth: format(subMonths(periodStart, 1), "yyyy-MM"),
    startDate: format(periodStart, "yyyy-MM-dd"),
    endDate: format(periodEnd, "yyyy-MM-dd"),
    days: getDaysInMonth(periodStart),
  };
}

/** Factor diario (1 + π_{m−1})^(1/N_m) del día `dateISO`. */
export function cerDailyFactor(
  dateISO: string,
  inflationPctForMonth: (ipcMonth: string) => number
): number {
  const p = cerOfficialPeriod(dateISO);
  return Math.pow(1 + inflationPctForMonth(p.ipcMonth) / 100, 1 / p.days);
}

// Caché acotada: los mismos intervalos se repiten miles de veces por recálculo.
const SEGMENT_CACHE_LIMIT = 20_000;
const cerPeriodsCache = new Map<string, readonly CerPeriodSegment[]>();

/**
 * Divide el intervalo (startISO, endISO] en tramos del período oficial 16→15.
 * Ejemplo: (2027-01-15, 2027-02-15] es el período de enero (N = 31) y capitaliza
 * el IPC de 2026-12.
 */
export function iterateCerPeriods(startISO: string, endISO: string): CerPeriodSegment[] {
  if (endISO <= startISO) return [];
  const key = `${startISO}|${endISO}`;
  const hit = cerPeriodsCache.get(key);
  if (hit) return hit as CerPeriodSegment[];
  const built = buildCerPeriods(startISO, endISO);
  for (const seg of built) Object.freeze(seg);
  Object.freeze(built);
  if (cerPeriodsCache.size >= SEGMENT_CACHE_LIMIT) cerPeriodsCache.clear();
  cerPeriodsCache.set(key, built);
  return built;
}

function buildCerPeriods(startISO: string, endISO: string): CerPeriodSegment[] {
  let cursor = calendarDayNum(startISO);
  const end = calendarDayNum(endISO);
  const segments: CerPeriodSegment[] = [];
  while (cursor < end) {
    // El primer día incluido es cursor + 1: su período termina el 15 siguiente.
    const period = cerOfficialPeriod(dayNumToIso(cursor + 1));
    const segmentEnd = Math.min(calendarDayNum(period.endDate), end);
    segments.push({ ipcMonth: period.ipcMonth, days: segmentEnd - cursor, periodDays: period.days });
    cursor = segmentEnd;
  }
  return segments;
}

/** Factor CER acumulado en (startISO, endISO] con el escalón 16→15. */
export function cerGrowthFactor(
  startISO: string,
  endISO: string,
  inflationPctForMonth: (ipcMonth: string) => number,
  ipcMonthsOut?: Set<string>
): number {
  let factor = 1;
  for (const seg of iterateCerPeriods(startISO, endISO)) {
    ipcMonthsOut?.add(seg.ipcMonth);
    factor *= Math.pow(1 + inflationPctForMonth(seg.ipcMonth) / 100, seg.days / seg.periodDays);
  }
  return factor;
}

// Fechas ordenadas por serie (la serie llega como objeto inmutable desde /api/macro).
const sortedDatesCache = new WeakMap<Record<string, number>, string[]>();

function publishedDates(cerByDate: Record<string, number>): string[] {
  const hit = sortedDatesCache.get(cerByDate);
  if (hit) return hit;
  const dates = Object.keys(cerByDate)
    .filter((d) => Number.isFinite(cerByDate[d]) && cerByDate[d] > 0)
    .sort();
  sortedDatesCache.set(cerByDate, dates);
  return dates;
}

/** Último dato publicado con fecha <= target (o el primero si target es anterior a la serie). */
function publishedAtOrBefore(dates: string[], target: string): string {
  let lo = 0;
  let hi = dates.length - 1;
  let best = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (dates[mid] <= target) {
      best = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return dates[Math.max(0, best)];
}

/**
 * CER de `targetDate`: dato BCRA si está publicado; si no, encadena el escalón
 * oficial 16→15 desde el último dato publicado.
 */
export function projectCerIndex(
  targetDate: string,
  series: CerSeriesInput,
  inflationPctForMonth: (ipcMonth: string) => number,
  options: CerProjectionOptions = {}
): CerProjection {
  const byDate = series.cerByDate;
  const dates = byDate ? publishedDates(byDate) : [];
  if (byDate && dates.length > 0) {
    const lastPublished =
      series.cerLastPublishedDate && dates.includes(series.cerLastPublishedDate)
        ? series.cerLastPublishedDate
        : dates[dates.length - 1];
    if (targetDate <= lastPublished) {
      const d = publishedAtOrBefore(dates, targetDate);
      return { value: byDate[d], source: "BCRA_PUBLISHED", baseDate: d, ipcMonths: [] };
    }
    const months = new Set<string>();
    const factor = cerGrowthFactor(lastPublished, targetDate, inflationPctForMonth, months);
    return {
      value: byDate[lastPublished] * factor,
      source: "PROJECTED_16_15",
      baseDate: lastPublished,
      ipcMonths: [...months],
    };
  }

  const anchor = options.fallbackAnchor;
  if (!anchor) return { value: Number.NaN, source: "PROJECTED_16_15", baseDate: null, ipcMonths: [] };
  if (targetDate < anchor.date && anchor.ipcByMonth) {
    const known = anchor.ipcByMonth;
    const months = new Set<string>();
    const factor = cerGrowthFactor(targetDate, anchor.date, (m) => known[m] ?? Number.NaN, months);
    if (Number.isFinite(factor)) {
      return { value: anchor.value / factor, source: "BCRA_PUBLISHED", baseDate: anchor.date, ipcMonths: [...months] };
    }
  }
  if (targetDate <= anchor.date) {
    return { value: anchor.value, source: "BCRA_PUBLISHED", baseDate: anchor.date, ipcMonths: [] };
  }
  const months = new Set<string>();
  const factor = cerGrowthFactor(anchor.date, targetDate, inflationPctForMonth, months);
  return {
    value: anchor.value * factor,
    source: "PROJECTED_16_15",
    baseDate: anchor.date,
    ipcMonths: [...months],
  };
}

/** Fecha de referencia del CER: pago (o liquidación) ajustado − lag hábil argentino. */
export function cerReferenceDate(
  paymentDateAdjusted: string,
  lagBusinessDays: number = DEFAULT_CER_LAG_BUSINESS_DAYS
): string {
  return subArgBusinessDays(paymentDateAdjusted, lagBusinessDays);
}

/** CER aplicable a un flujo o a la liquidación, con su metadata de auditoría. */
export function resolveCerForDate(
  paymentDateAdjusted: string,
  series: CerSeriesInput,
  inflationPctForMonth: (ipcMonth: string) => number,
  options: CerProjectionOptions & { lagBusinessDays?: number } = {}
): FlowCerResolution {
  const cerRefDate = cerReferenceDate(paymentDateAdjusted, options.lagBusinessDays);
  const p = projectCerIndex(cerRefDate, series, inflationPctForMonth, options);
  return { cerRefDate, cerValue: p.value, cerSource: p.source, ipcMonths: p.ipcMonths };
}

/**
 * Último dato publicado de la serie diaria BCRA, o null si no hay serie. Con serie,
 * el CER spot del escenario no mueve valuaciones: lo usa solo el ancla sin serie.
 */
export function cerSeriesLastPublishedDate(series: CerSeriesInput): string | null {
  const byDate = series.cerByDate;
  if (!byDate) return null;
  const dates = publishedDates(byDate);
  if (dates.length === 0) return null;
  return series.cerLastPublishedDate && dates.includes(series.cerLastPublishedDate)
    ? series.cerLastPublishedDate
    : dates[dates.length - 1];
}

/**
 * Último día cuyo CER ya se conoce: el último publicado o, sin serie, el fin del período 16→15
 * en curso (el IPC que lo alimenta ya salió). Un bono que toma un CER anterior a esta fecha es
 * un papel a tasa fija: su "TIR real" y su inflación implícita no dicen nada de expectativas.
 */
export function lastKnownCerDate(series: CerSeriesInput & { cerAsOfDate?: string; asOfDate: string }): string {
  return cerSeriesLastPublishedDate(series) ?? cerOfficialPeriod(series.cerAsOfDate ?? series.asOfDate).endDate;
}

/** true si el CER del pago final del bono ya se conoce. */
export function isCerFixed(
  maturityPayDate: string,
  series: Parameters<typeof lastKnownCerDate>[0],
  lagBusinessDays?: number
): boolean {
  return cerReferenceDate(maturityPayDate, lagBusinessDays) <= lastKnownCerDate(series);
}
