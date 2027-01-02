import { getTodayBuenosAiresISO } from "@/engine/dcfEngine";
import { shiftMonth } from "@/engine/macro/months";
import type { FileSeries } from "@/lib/macro/sources/files/parsers";
import { FILE_START_TIMEOUT_MS, fetchFromSource, SourceError, type SourceBreaker } from "@/lib/macro/sources/sourceFetch";
import { buildTreasuryCsvUrl, parseTreasuryCurves, TREASURY_HEADERS } from "@/lib/ustCurve";
import type { MacroPoint } from "@/types/macro";
import type { UstCurve } from "@/types/turbonos";

/**
 * Tasas del Tesoro de EE.UU. por día. Salen de la misma curva par que usa el resto de la app para medir
 * spreads: el archivo es uno por año y se lee con `parseTreasuryCurves`.
 */
export const TREASURY_NAME = "El Tesoro de EE.UU.";
/** El sitio publica la curva desde 1990. */
export const TREASURY_FIRST_YEAR = 1990;
const TENORS = ["2Y", "10Y"];
/** El tablero lleva catorce meses. */
const BOARD_MONTHS = 14;
/** Sale una vez por día hábil, a la tarde de Nueva York, sin hora fija. Un año cerrado ya no cambia. */
const CURRENT_YEAR_REVALIDATE_SEC = 1800;
const PAST_YEAR_REVALIDATE_SEC = 7 * 86_400;
const TIMEOUT_MS = 8_000;
const MAX_PARALLEL = 6;

async function fetchYear(year: number, thisYear: number, breaker: SourceBreaker): Promise<UstCurve[]> {
  const revalidate = year === thisYear ? CURRENT_YEAR_REVALIDATE_SEC : PAST_YEAR_REVALIDATE_SEC;
  try {
    return await fetchFromSource(
      buildTreasuryCsvUrl(year),
      TREASURY_NAME,
      breaker,
      { headers: TREASURY_HEADERS, next: { revalidate } },
      async (res) => parseTreasuryCurves(await res.text()),
      TIMEOUT_MS,
      FILE_START_TIMEOUT_MS
    );
  } catch (err) {
    // Los primeros días de enero el archivo del año todavía no existe.
    if (year === thisYear && err instanceof SourceError && err.status === 404) return [];
    throw err;
  }
}

/** Las curvas de cada rueda desde el año pedido. Si falla un año falla todo: un hueco no se vería. */
export async function fetchTreasuryCurves(breaker: SourceBreaker, from: number): Promise<UstCurve[]> {
  const thisYear = Number(getTodayBuenosAiresISO().slice(0, 4));
  const years = Array.from({ length: thisYear - from + 1 }, (_, i) => from + i);
  const curves: UstCurve[] = [];
  for (let i = 0; i < years.length; i += MAX_PARALLEL) {
    curves.push(...(await Promise.all(years.slice(i, i + MAX_PARALLEL).map((year) => fetchYear(year, thisYear, breaker)))).flat());
  }
  if (curves.length === 0) throw new SourceError(`${TREASURY_NAME} no trajo las tasas`, false);
  return curves;
}

export async function fetchTreasuryYields(breaker: SourceBreaker, firstYear?: number): Promise<{ series: FileSeries; tag: null }> {
  const from = firstYear ?? Number(shiftMonth(getTodayBuenosAiresISO().slice(0, 7), -BOARD_MONTHS).slice(0, 4));
  const curves = await fetchTreasuryCurves(breaker, from);
  const pointsOf = (tenor: string) =>
    curves.flatMap(({ asOfDate, points }): MacroPoint[] => {
      const point = points.find((p) => p.label === tenor);
      return point ? [[asOfDate, point.yieldPct]] : [];
    });
  return { series: new Map(TENORS.map((tenor) => [tenor, pointsOf(tenor)])), tag: null };
}
