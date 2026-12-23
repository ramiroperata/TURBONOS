import { addDaysISO } from "@/engine/curveEngine";
import { lastOnOrBefore } from "@/engine/macro/points";
import type { MacroPoint } from "@/types/macro";

/**
 * Cuánto del cambio del riesgo país acompaña al resto de los emergentes y cuánto es propio. Con los
 * cambios semanales de las últimas 52 semanas se ajusta
 *
 *   ΔEMBI = a + b × Δspread de bonos emergentes de alto rendimiento
 *
 * y de ahí: global = b × Δspread, propio = ΔEMBI − global.
 */
export const REGRESSION_WEEKS = 52;
export const SPLIT_WEEKS = [4, 13, 26, 52] as const;
/** Con menos que esto, el spread emergente casi no explica al riesgo país: la separación no dice nada. */
export const MIN_R2 = 0.15;

export interface RiskPeriod {
  weeks: number;
  /** Todo en puntos básicos. */
  change: number;
  global: number;
  own: number;
}

export interface RiskSplit {
  /** Último día con los dos datos. */
  asOf: string;
  /** Puntos de riesgo país por cada punto de spread emergente. */
  beta: number;
  tStat: number;
  r2: number;
  /** false si el ajuste es muy flojo para separar. */
  isStable: boolean;
  periods: RiskPeriod[];
}

/** 5 es viernes. */
const FRIDAY = 5;
const weekday = (dateISO: string) => new Date(`${dateISO}T12:00:00Z`).getUTCDay();

/** Pares de cierre de cada semana, del más viejo al más nuevo. La última puede estar a medio andar. */
function weeklyCloses(embi: readonly MacroPoint[], spread: readonly MacroPoint[], weeks: number): Array<{ embi: number; spread: number }> | null {
  const asOf = lastCommonDate(embi, spread);
  if (!asOf) return null;
  const lastFriday = addDaysISO(asOf, (FRIDAY - weekday(asOf) + 7) % 7);
  const closes: Array<{ embi: number; spread: number }> = [];
  for (let back = weeks; back >= 0; back--) {
    const friday = addDaysISO(lastFriday, -7 * back);
    const until = friday < asOf ? friday : asOf;
    const [e, s] = [lastOnOrBefore(embi, until), lastOnOrBefore(spread, until)];
    // Una semana sin ningún dato repetiría la anterior y contaría como un cambio de cero.
    if (!e || !s || e[0] <= addDaysISO(friday, -7) || s[0] <= addDaysISO(friday, -7)) return null;
    closes.push({ embi: e[1], spread: s[1] });
  }
  return closes;
}

export function lastCommonDate(embi: readonly MacroPoint[], spread: readonly MacroPoint[]): string | null {
  const [a, b] = [embi.at(-1)?.[0], spread.at(-1)?.[0]];
  return a && b ? (a < b ? a : b) : null;
}

/** `embi` y `spread` en puntos básicos. null si falta alguna semana del año. */
export function splitCountryRisk(embi: readonly MacroPoint[], spread: readonly MacroPoint[]): RiskSplit | null {
  const closes = weeklyCloses(embi, spread, REGRESSION_WEEKS);
  const asOf = lastCommonDate(embi, spread);
  if (!closes || !asOf) return null;
  const changes = closes.slice(1).map((now, i) => ({ x: now.spread - closes[i].spread, y: now.embi - closes[i].embi }));
  const fit = fitLine(changes);
  if (!fit) return null;
  const last = closes[closes.length - 1];
  return {
    asOf,
    ...fit,
    isStable: fit.r2 >= MIN_R2,
    periods: SPLIT_WEEKS.map((weeks) => {
      const then = closes[closes.length - 1 - weeks];
      const change = last.embi - then.embi;
      const global = fit.beta * (last.spread - then.spread);
      return { weeks, change, global, own: change - global };
    }),
  };
}

/** Recta por mínimos cuadrados. El error de la pendiente no supone que todas las semanas sean igual de volátiles (HC1). */
function fitLine(points: ReadonlyArray<{ x: number; y: number }>): { beta: number; tStat: number; r2: number } | null {
  const n = points.length;
  const [mx, my] = [points.reduce((s, p) => s + p.x, 0) / n, points.reduce((s, p) => s + p.y, 0) / n];
  const sxx = points.reduce((s, p) => s + (p.x - mx) ** 2, 0);
  const syy = points.reduce((s, p) => s + (p.y - my) ** 2, 0);
  if (sxx === 0 || syy === 0) return null;
  const beta = points.reduce((s, p) => s + (p.x - mx) * (p.y - my), 0) / sxx;
  const residuals = points.map((p) => p.y - my - beta * (p.x - mx));
  const variance = (points.reduce((s, p, i) => s + ((p.x - mx) * residuals[i]) ** 2, 0) / sxx ** 2) * (n / (n - 2));
  return { beta, tStat: beta / Math.sqrt(variance), r2: 1 - residuals.reduce((s, r) => s + r * r, 0) / syy };
}
