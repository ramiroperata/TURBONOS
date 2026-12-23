import { endOfMonthISO } from "@/engine/macro/months";
import { isArgBusinessDay, subArgBusinessDays } from "@/lib/calendarAR";
import type { MacroPoint } from "@/types/macro";

/** Último punto con fecha ≤ `dateISO`. */
export function lastOnOrBefore(points: readonly MacroPoint[], dateISO: string): MacroPoint | null {
  let lo = 0;
  let hi = points.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (points[mid][0] <= dateISO) lo = mid + 1;
    else hi = mid;
  }
  return lo > 0 ? points[lo - 1] : null;
}

/** Puntos con fecha en (afterISO, untilISO]. */
export function pointsBetween(points: readonly MacroPoint[], afterISO: string, untilISO: string): MacroPoint[] {
  return points.filter(([date]) => date > afterISO && date <= untilISO);
}

export function averageOf(points: readonly MacroPoint[]): number | null {
  return points.length > 0 ? points.reduce((sum, [, value]) => sum + value, 0) / points.length : null;
}

export interface SessionChange {
  from: MacroPoint;
  to: MacroPoint;
  change: number;
}

function changeUntil(points: readonly MacroPoint[], to: MacroPoint, sessions: number): SessionChange | null {
  const from = lastOnOrBefore(points, subArgBusinessDays(to[0], sessions));
  return from && { from, to, change: to[1] - from[1] };
}

/**
 * Cambio entre el último dato y el que regía `sessions` ruedas de Buenos Aires antes. null si la historia
 * no alcanza. Se cuentan ruedas y no datos: el riesgo país sale también en los feriados argentinos, y
 * contando datos su mes sería más corto que el del dólar.
 */
export function changeOverSessions(points: readonly MacroPoint[], sessions: number): SessionChange | null {
  const to = points.at(-1);
  return to ? changeUntil(points, to, sessions) : null;
}

/** El mismo cambio, medido en cada rueda de la serie. */
export function sessionChanges(points: readonly MacroPoint[], sessions: number): SessionChange[] {
  return points.flatMap((to) => (isArgBusinessDay(to[0]) ? (changeUntil(points, to, sessions) ?? []) : []));
}

/** Suma un dato que otra consulta trajo antes. No pisa lo que la serie ya tiene. */
export function withNewer(points: readonly MacroPoint[], latest: MacroPoint | null): readonly MacroPoint[] {
  const last = points.at(-1);
  return latest && last && latest[0] > last[0] ? [...points, latest] : points;
}

/** Variación en % entre el dato de `fromISO`, o el anterior más cercano, y el último. null si no llega hasta ahí. */
export function pctChangeSince(points: readonly MacroPoint[], fromISO: string): number | null {
  const last = points.at(-1);
  const from = lastOnOrBefore(points, fromISO);
  return last && from && from[1] > 0 ? (last[1] / from[1] - 1) * 100 : null;
}

/** La misma fecha del año anterior. */
export function oneYearBefore(dateISO: string): string {
  const year = Number(dateISO.slice(0, 4)) - 1;
  const rest = dateISO.slice(4);
  return rest === "-02-29" ? `${year}-02-28` : `${year}${rest}`;
}

/** Promedio de cada mes, con la fecha del último día. */
export function monthlyAverages(points: readonly MacroPoint[]): MacroPoint[] {
  const months = new Map<string, { sum: number; days: number }>();
  for (const [date, value] of points) {
    const month = months.get(date.slice(0, 7)) ?? { sum: 0, days: 0 };
    months.set(date.slice(0, 7), { sum: month.sum + value, days: month.days + 1 });
  }
  return [...months].map(([month, { sum, days }]) => [endOfMonthISO(month), sum / days]);
}

/** Desde `fromISO`: qué porcentaje de los datos de los últimos `years` años es igual o menor al de cada fecha. */
export function rollingPercentile(points: readonly MacroPoint[], years: number, fromISO: string): MacroPoint[] {
  const out: MacroPoint[] = [];
  let start = 0;
  points.forEach(([date, value], i) => {
    const windowStart = `${Number(date.slice(0, 4)) - years}${date.slice(4)}`;
    while (points[start][0] < windowStart) start += 1;
    // Sin la ventana completa, el porcentaje no es de esos años.
    if (date < fromISO || points[0][0] > windowStart) return;
    let below = 0;
    for (let j = start; j <= i; j++) if (points[j][1] <= value) below += 1;
    out.push([date, (below / (i - start + 1)) * 100]);
  });
  return out;
}
