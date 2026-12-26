/**
 * Estadística de retornos, la misma para rendimiento y para riesgo. Desvíos y covarianzas muestrales
 * (n − 1). null cuando no hay datos para la cuenta, nunca un cero de relleno.
 */
import type { ReturnSeries } from "@/engine/portfolio/returnPanel";

/** Ruedas con las que se anualiza un desvío diario. */
export const SESSIONS_PER_YEAR = 252;

export function mean(a: readonly number[]): number | null {
  if (a.length === 0) return null;
  let sum = 0;
  for (const x of a) sum += x;
  return sum / a.length;
}

export function covariance(a: readonly number[], b: readonly number[]): number | null {
  const n = Math.min(a.length, b.length);
  if (n < 2 || a.length !== b.length) return null;
  const ma = mean(a)!;
  const mb = mean(b)!;
  let sum = 0;
  for (let i = 0; i < n; i++) sum += (a[i] - ma) * (b[i] - mb);
  return sum / (n - 1);
}

export function stdev(a: readonly number[]): number | null {
  const variance = covariance(a, a);
  return variance === null ? null : Math.sqrt(variance);
}

/** Por debajo de esto un desvío es ruido de redondeo: una serie que no se mueve no tiene correlación. */
const FLAT = 1e-12;

export function correlation(a: readonly number[], b: readonly number[]): number | null {
  const cov = covariance(a, b);
  const sa = stdev(a);
  const sb = stdev(b);
  if (cov === null || sa === null || sb === null || sa < FLAT || sb < FLAT) return null;
  return Math.max(-1, Math.min(1, cov / (sa * sb)));
}

/** Cuánto se mueve `asset` por cada 1% que se mueve `benchmark`. */
export function beta(asset: readonly number[], benchmark: readonly number[]): number | null {
  const cov = covariance(asset, benchmark);
  const sb = stdev(benchmark);
  if (cov === null || sb === null || sb < FLAT) return null;
  return cov / (sb * sb);
}

/** Las ruedas en las que hay dato de los dos. */
export function pairs(a: ReturnSeries, b: ReturnSeries): [number[], number[]] {
  const left: number[] = [];
  const right: number[] = [];
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) {
    const x = a[i];
    const y = b[i];
    if (x === null || y === null) continue;
    left.push(x);
    right.push(y);
  }
  return [left, right];
}
