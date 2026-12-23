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

/** Cambio entre el último dato y el de `sessions` ruedas antes. null si la historia no alcanza. */
export function changeOverSessions(points: readonly MacroPoint[], sessions: number): SessionChange | null {
  const to = points.at(-1);
  const from = points.at(-1 - sessions);
  return to && from ? { from, to, change: to[1] - from[1] } : null;
}

/** Suma un dato que otra consulta trajo antes. No pisa lo que la serie ya tiene. */
export function withNewer(points: readonly MacroPoint[], latest: MacroPoint | null): readonly MacroPoint[] {
  const last = points.at(-1);
  return latest && last && latest[0] > last[0] ? [...points, latest] : points;
}

/** La misma fecha del año anterior. */
export function oneYearBefore(dateISO: string): string {
  const year = Number(dateISO.slice(0, 4)) - 1;
  const rest = dateISO.slice(4);
  return rest === "-02-29" ? `${year}-02-28` : `${year}${rest}`;
}
