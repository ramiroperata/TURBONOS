/**
 * Rangos admisibles de los supuestos de escenario (todo en % salvo indicación).
 *
 * Los escenarios entran desde localStorage, archivos JSON importados y links
 * compartidos (?sc=): un valor fuera de rango (TNA de 1e9, CER negativo, inflación
 * mensual de 500%) rompe los solvers o produce valuaciones absurdas sin avisar.
 * Un valor fuera de rango se descarta y rige el de la capa inferior (REM / catálogo).
 */
export const SCENARIO_LIMITS = {
  discountRateTNA: [0, 1000],
  discountRateUSD: [0, 200],
  cerCurrent: [1, 1e7],
  fxA3500Current: [1, 1e7],
  targetRealRatePct: [-50, 100],
  /** Prima del empalme largo de la curva en pesos sobre TAMAR forward (pb). */
  longEndSpreadBps: [-200, 1500],
  mepBrechaTarget12mPct: [-90, 1000],
  /** Spread sobre TAMAR/Badlar por ticker, en puntos de TNA. */
  spreadTNA: [-50, 100],
  inflationMonthlyPct: [-20, 100],
  tamarTNA: [0, 1000],
  devalMonthlyPct: [-50, 200],
} as const satisfies Record<string, readonly [number, number]>;

export type ScenarioLimitField = keyof typeof SCENARIO_LIMITS;

export function inScenarioRange(field: ScenarioLimitField, v: unknown): v is number {
  if (typeof v !== "number" || !Number.isFinite(v)) return false;
  const [lo, hi] = SCENARIO_LIMITS[field];
  return v >= lo && v <= hi;
}

/** Valores por defecto de los supuestos que se acotan (clamp) en lugar de descartarse. */
export const SCENARIO_DEFAULTS = {
  longEndSpreadBps: 200,
} as const satisfies Partial<Record<ScenarioLimitField, number>>;

/**
 * Acota un valor al rango admisible. No finito → null (rige el default o la capa inferior).
 * Con `integer`, redondea antes de acotar.
 */
export function clampScenarioValue(
  field: ScenarioLimitField,
  v: unknown,
  opts: { integer?: boolean } = {}
): number | null {
  if (typeof v !== "number" || !Number.isFinite(v)) return null;
  const [lo, hi] = SCENARIO_LIMITS[field];
  const x = opts.integer ? Math.round(v) : v;
  return Math.min(hi, Math.max(lo, x));
}

/** Prima del empalme largo saneada: legado `longTermTamarSpreadBps` incluido, acotada y entera. */
export function sanitizeLongEndSpreadBps(value: unknown, legacy?: unknown): number | null {
  return clampScenarioValue("longEndSpreadBps", value, { integer: true }) ??
    clampScenarioValue("longEndSpreadBps", legacy, { integer: true });
}

/** Claves de override por ticker: ticker de BYMA (evita "__proto__", "constructor"…). */
export function isValidTickerKey(k: string): boolean {
  return /^[A-Z0-9]{2,12}$/.test(k);
}

/** Claves de override mensual: YYYY-MM. */
export function isValidMonthKey(k: string): boolean {
  return /^\d{4}-(0[1-9]|1[0-2])$/.test(k);
}
