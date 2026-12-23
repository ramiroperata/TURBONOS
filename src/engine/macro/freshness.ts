import type { MacroCatalogEntry } from "@/data/macro/catalog";
import { shiftMonth } from "@/engine/macro/bandProjection";
import { lastOnOrBefore } from "@/engine/macro/points";
import {
  addArgBusinessDays,
  adjustFollowingBusinessDay,
  countArgBusinessDays,
  isArgBusinessDay,
  subArgBusinessDays,
} from "@/lib/calendarAR";
import type { MacroPoint } from "@/types/macro";

export interface Freshness {
  state: "al día" | "demorado" | "sin datos";
  /** Último dato hasta hoy. */
  latest: MacroPoint | null;
  /** Hasta cuándo es normal esperar el próximo dato. */
  nextDue: string | null;
  /** Días hábiles pasados desde esa fecha. */
  lateBy: number;
  /** Última fecha publicada, si va más allá de hoy (bandas). */
  publishedUntil: string | null;
}

/**
 * Una serie está demorada cuando ya pasó el día en que el próximo dato tenía que estar, según lo
 * que esa serie tarda siempre. Un dato de hace tres días puede estar al día.
 */
export function assessFreshness(
  def: Pick<MacroCatalogEntry, "frequency" | "normalLag" | "publishedAhead">,
  points: readonly MacroPoint[],
  todayISO: string
): Freshness {
  const latest = lastOnOrBefore(points, todayISO);
  const lastPublished = points.at(-1)?.[0] ?? null;
  if (!latest) return { state: "sin datos", latest: null, nextDue: null, lateBy: 0, publishedUntil: null };

  // Las bandas salen por adelantado: alcanza con que cubran hasta hoy.
  const covers = def.publishedAhead && lastPublished !== null && lastPublished > latest[0] ? lastPublished : null;
  const lastDate = covers ?? latest[0];
  const nextDue =
    def.frequency === "D"
      ? addArgBusinessDays(addArgBusinessDays(lastDate, 1), def.normalLag)
      : dueAfterMonth(shiftMonth(lastDate.slice(0, 7), 1), def.normalLag);
  const late = todayISO > nextDue;
  return {
    state: late ? "demorado" : "al día",
    latest,
    nextDue,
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
