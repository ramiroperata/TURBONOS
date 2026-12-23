import type { MacroCatalogEntry } from "@/data/macro/catalog";
import { endOfMonthISO, shiftMonth } from "@/engine/macro/months";
import { lastOnOrBefore } from "@/engine/macro/points";
import {
  addArgBusinessDays,
  adjustFollowingBusinessDay,
  countArgBusinessDays,
  isArgBusinessDay,
  subArgBusinessDays,
} from "@/lib/calendarAR";
import type { MacroPoint, ReleaseEvent } from "@/types/macro";

export interface Freshness {
  state: "al día" | "demorado" | "sin datos";
  /** Último dato hasta hoy. En los pronósticos, el del mes en curso. */
  latest: MacroPoint | null;
  /** Hasta cuándo es normal esperar el próximo dato. */
  nextDue: string | null;
  /** true si esa fecha la anunció el organismo; false si se calcula con lo que la serie tarda siempre. */
  announced: boolean;
  /** Días hábiles pasados desde esa fecha. */
  lateBy: number;
  /** Última fecha publicada, si va más allá de hoy (bandas). */
  publishedUntil: string | null;
}

/**
 * Una serie está demorada cuando ya pasó el día en que el próximo dato tenía que estar: el que
 * anunció el organismo o, si no hay fecha, lo que esa serie tarda siempre. Un dato de hace tres
 * días puede estar al día.
 */
export function assessFreshness(
  def: Pick<MacroCatalogEntry, "frequency" | "normalLag" | "publishedAhead" | "forecastMonths" | "release">,
  points: readonly MacroPoint[],
  todayISO: string,
  calendar: readonly ReleaseEvent[] = []
): Freshness {
  const latest = lastOnOrBefore(points, def.forecastMonths ? endOfMonthISO(todayISO.slice(0, 7)) : todayISO);
  const lastPublished = points.at(-1)?.[0] ?? null;
  if (!latest || !lastPublished) {
    return { state: "sin datos", latest: null, nextDue: null, announced: false, lateBy: 0, publishedUntil: null };
  }

  // Las bandas salen por adelantado: alcanza con que cubran hasta hoy.
  const covers = def.publishedAhead && lastPublished !== null && lastPublished > latest[0] ? lastPublished : null;
  const lastDate = covers ?? latest[0];
  let announced: string | null = null;
  let nextDue: string;
  if (def.frequency === "D") nextDue = addArgBusinessDays(addArgBusinessDays(lastDate, 1), def.normalLag);
  else {
    // El mes que falta: en un pronóstico, el de la próxima encuesta y no el último pronosticado.
    const nextPeriod = shiftMonth(lastPublished.slice(0, 7), 1 - (def.forecastMonths ?? 0));
    announced = calendar.find((e) => e.release === def.release && e.period === nextPeriod)?.date ?? null;
    nextDue = announced ?? dueAfterMonth(nextPeriod, def.normalLag);
  }
  const late = todayISO > nextDue;
  return {
    state: late ? "demorado" : "al día",
    latest,
    nextDue,
    announced: announced !== null,
    lateBy: late ? countArgBusinessDays(nextDue, todayISO) : 0,
    publishedUntil: covers,
  };
}

/** Rueda a la que corresponden los últimos precios: la de hoy o, si no hay mercado, la anterior. */
export function currentSession(todayISO: string): string {
  return isArgBusinessDay(todayISO) ? todayISO : subArgBusinessDays(todayISO, 1);
}

/** `days` días corridos después del fin de `month`, corrido al hábil siguiente si cae feriado. */
function dueAfterMonth(month: string, days: number): string {
  const end = Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0);
  return adjustFollowingBusinessDay(new Date(end + days * 86_400_000).toISOString().slice(0, 10));
}
