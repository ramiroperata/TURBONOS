/**
 * Cuánto se mueve un papel y con qué. No tiene estadística propia: volatilidad y caídas salen de Investigación
 * (`research/stats.ts`), la beta es la de Cartera (`portfolio/stats.ts`) y las fechas se cruzan con `alignSeries`,
 * que no rellena ningún faltante.
 *
 * Beta y sensibilidad al riesgo país van con cambios semanales: de un día para el otro, un papel que opera poco o un
 * mercado que cierra a otra hora corren los movimientos de rueda y achican el número.
 */
import { fitLine } from "@/engine/leastSquares";
import { beta, correlation } from "@/engine/portfolio/stats";
import { alignSeries } from "@/engine/research/alignSeries";
import { annualVolatility, topDrawdowns } from "@/engine/research/stats";
import { dayNumToIso, isArgTradingDay, isoToDayNum } from "@/lib/calendarAR";
import type { DrawdownEpisode } from "@/types/research";

/** Con menos semanas, un número así cambia con cada dato nuevo. */
export const MIN_WEEKS = 30;
/** El riesgo país se mueve de a decenas de puntos: la sensibilidad se lee por cada 10%. */
export const EMBI_STEP_PCT = 10;

export const THIN_WARNING = "Opera poco: la beta y la sensibilidad pueden resultar falsamente bajas por falta de operaciones.";

/** Precio, índice o puntos básicos por fecha. Un hueco va en null o no va. */
export interface LevelPoint {
  date: string;
  value: number | null;
}

/** Las series en sus fechas comunes. Alcanza con el orden: `alignSeries` pide un identificador por serie. */
export function alignLevels(series: ReadonlyArray<readonly LevelPoint[]>, from?: string): { dates: string[]; returns: number[][] } {
  const { dates, returns } = alignSeries(
    series.map((points, i) => {
      const known = points.filter((p): p is { date: string; value: number } => p.value !== null);
      return { id: `yahoo:${i}` as const, dates: known.map((p) => p.date), values: known.map((p) => p.value) };
    }),
    { from }
  );
  return { dates, returns };
}

export interface PathRisk {
  /** Anualizada, en fracción. null: menos de 20 retornos de una rueda a la siguiente. */
  volatility: number | null;
  /** Los retornos con que se midió: los que juntan varias ruedas, porque falta un dato en el medio, no entran. */
  volatilitySessions: number;
  /** La peor caída desde un máximo. null: nunca cayó, o no hay historia. */
  maxDrawdown: DrawdownEpisode | null;
  sessions: number;
  startISO: string | null;
  endISO: string | null;
}

/** `points` trae todas las ruedas, también las que no tienen dato: así se sabe cuáles son seguidas. */
export function pathRisk(points: readonly LevelPoint[], from?: string): PathRisk {
  const { dates, returns } = alignLevels([points], from);
  const at = new Map(points.map((p, i) => [p.date, i]));
  // Un retorno de varios días anualizado como si fuera de uno exagera la volatilidad.
  const daily = returns[0].filter((_, i) => at.get(dates[i + 1])! - at.get(dates[i])! === 1);
  return {
    volatility: annualVolatility(daily),
    volatilitySessions: daily.length,
    maxDrawdown: topDrawdowns(dates, returns[0], 1)[0] ?? null,
    sessions: returns[0].length,
    startISO: dates[0] ?? null,
    endISO: dates.at(-1) ?? null,
  };
}

export interface WeeklyChanges {
  /** Último día de cada semana con los dos datos. Una fecha más que cambios, salvo que falte alguna semana. */
  startISO: string | null;
  endISO: string | null;
  asset: number[];
  reference: number[];
}

const DAYS = 7;
/** El día 0 (1/1/1970) fue jueves: la semana va de lunes a domingo. */
const weekOf = (dateISO: string) => Math.floor((isoToDayNum(dateISO) + 3) / DAYS);

/** La semana ya cerró: después de esa fecha no le queda ninguna rueda. */
function isWeekClosed(dateISO: string): boolean {
  const day = isoToDayNum(dateISO);
  for (let next = day + 1; weekOf(dayNumToIso(next)) === weekOf(dateISO); next++) {
    if (isArgTradingDay(dayNumToIso(next))) return false;
  }
  return true;
}

/** Cambios entre el último dato común de una semana y el de la siguiente. Si falta una semana, ese salto no entra. */
export function weeklyChanges(asset: readonly LevelPoint[], reference: readonly LevelPoint[], from?: string): WeeklyChanges {
  const { dates, returns } = alignLevels([asset, reference], from);
  const closes: Array<{ date: string; asset: number; reference: number }> = [];
  let [a, b] = [1, 1];
  dates.forEach((date, i) => {
    if (i > 0) {
      a *= 1 + returns[0][i - 1];
      b *= 1 + returns[1][i - 1];
    }
    const isLast = i === dates.length - 1;
    if (isLast ? isWeekClosed(date) : weekOf(dates[i + 1]) !== weekOf(date)) closes.push({ date, asset: a, reference: b });
  });
  const steps = closes.slice(1).flatMap((now, i) => (weekOf(now.date) - weekOf(closes[i].date) === 1 ? [{ now, then: closes[i] }] : []));
  return {
    startISO: steps[0]?.then.date ?? null,
    endISO: steps.at(-1)?.now.date ?? null,
    asset: steps.map(({ now, then }) => now.asset / then.asset - 1),
    reference: steps.map(({ now, then }) => now.reference / then.reference - 1),
  };
}

export interface WeeklyBeta {
  /** null: menos de `MIN_WEEKS` semanas, o la referencia no se movió. */
  beta: number | null;
  rSquared: number | null;
  weeksCount: number;
  startISO: string | null;
  endISO: string | null;
}

/** Cuánto se movió el papel por cada 1% de la referencia, semana a semana. */
export function weeklyBeta(asset: readonly LevelPoint[], reference: readonly LevelPoint[], from?: string): WeeklyBeta {
  const weeks = weeklyChanges(asset, reference, from);
  const weeksCount = weeks.asset.length;
  const isEnough = weeksCount >= MIN_WEEKS;
  const r = isEnough ? correlation(weeks.asset, weeks.reference) : null;
  return {
    beta: isEnough ? beta(weeks.asset, weeks.reference) : null,
    rSquared: r === null ? null : r * r,
    weeksCount,
    startISO: weeks.startISO,
    endISO: weeks.endISO,
  };
}

export interface EmbiSensitivity {
  /** Cambio del papel en dólares CCL, en %, por cada +10% del riesgo país. null: menos de `MIN_WEEKS` semanas. */
  elasticity: number | null;
  /** Error estándar, en la misma unidad. */
  stdError: number | null;
  rSquared: number | null;
  weeksCount: number;
  startISO: string | null;
  endISO: string | null;
}

/** Δ% del papel en dólares = α + β × Δ% del riesgo país, por semana. `assetUsd` va al CCL. */
export function embiSensitivity(assetUsd: readonly LevelPoint[], embi: readonly LevelPoint[], from?: string): EmbiSensitivity {
  const weeks = weeklyChanges(assetUsd, embi, from);
  const weeksCount = weeks.asset.length;
  const line = weeksCount >= MIN_WEEKS ? fitLine(weeks.asset.map((y, i) => ({ x: weeks.reference[i], y }))) : null;
  return {
    elasticity: line && line.beta * EMBI_STEP_PCT,
    stdError: line && line.stdError * EMBI_STEP_PCT,
    rSquared: line && line.r2,
    weeksCount,
    startISO: weeks.startISO,
    endISO: weeks.endISO,
  };
}

/** Lo que hay que saber antes de leer la beta. null: nada. */
export const riskWarning = (isThin: boolean): string | null => (isThin ? THIN_WARNING : null);
