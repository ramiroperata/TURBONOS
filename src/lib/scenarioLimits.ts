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
  longTermTamarSpreadBps: [-5000, 5000],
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

/** Claves de override por ticker: ticker de BYMA (evita "__proto__", "constructor"…). */
export function isValidTickerKey(k: string): boolean {
  return /^[A-Z0-9]{2,12}$/.test(k);
}

/** Claves de override mensual: YYYY-MM. */
export function isValidMonthKey(k: string): boolean {
  return /^\d{4}-(0[1-9]|1[0-2])$/.test(k);
}
