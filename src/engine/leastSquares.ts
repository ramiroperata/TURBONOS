export interface FittedLine {
  /** Pendiente: cuánto cambia `y` por cada unidad de `x`. */
  beta: number;
  /** Error estándar de la pendiente. */
  stdError: number;
  tStat: number;
  r2: number;
}

/** Recta por mínimos cuadrados. El error de la pendiente no supone que todas las semanas sean igual de volátiles (HC1). */
export function fitLine(points: ReadonlyArray<{ x: number; y: number }>): FittedLine | null {
  const n = points.length;
  if (n < 3) return null;
  const [mx, my] = [points.reduce((s, p) => s + p.x, 0) / n, points.reduce((s, p) => s + p.y, 0) / n];
  const sxx = points.reduce((s, p) => s + (p.x - mx) ** 2, 0);
  const syy = points.reduce((s, p) => s + (p.y - my) ** 2, 0);
  if (sxx === 0 || syy === 0) return null;
  const beta = points.reduce((s, p) => s + (p.x - mx) * (p.y - my), 0) / sxx;
  const residuals = points.map((p) => p.y - my - beta * (p.x - mx));
  const variance = (points.reduce((s, p, i) => s + ((p.x - mx) * residuals[i]) ** 2, 0) / sxx ** 2) * (n / (n - 2));
  const stdError = Math.sqrt(variance);
  return { beta, stdError, tStat: beta / stdError, r2: 1 - residuals.reduce((s, r) => s + r * r, 0) / syy };
}
