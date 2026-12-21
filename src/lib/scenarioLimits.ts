import type { SignalThresholds } from "@/types/turbonos";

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

/**
 * Rangos de plausibilidad de una carga del REM (scripts/update-rem.ts), más estrictos que
 * SCENARIO_LIMITS: atrapan errores de unidad (inflación anual cargada como mensual, TNA en
 * fracción) antes de escribir rem_defaults.json. Todo en %.
 */
export const REM_INPUT_LIMITS = {
  inflationMonthlyPct: [-5, 30],
  tamarTNA: [1, 300],
  devalMonthlyPct: [-30, 60],
} as const satisfies Partial<Record<ScenarioLimitField, readonly [number, number]>>;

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

// ─── Umbrales del semáforo de estrategias ────────────────────────────────────


/** Umbrales por defecto del semáforo (valores históricos de decisionEngine). */
export const DEFAULT_SIGNAL_THRESHOLDS: Readonly<SignalThresholds> = Object.freeze({
  embiGo: 750,
  embiOff: 550,
  shortLegGoPct: 14,
  shortLegWatchPct: 11,
  carryMarginGoPct: 2,
  canjeHighPct: 4.5,
  canjeLowPct: 1,
  slopeExtremeBps: -150,
  mepDispersionGoPct: 0.5,
  leverageSpreadGoPct: 3,
});

/** Rangos admisibles de cada umbral (las unidades son las del campo). */
export const SIGNAL_THRESHOLD_LIMITS = {
  embiGo: [100, 5000],
  embiOff: [100, 5000],
  shortLegGoPct: [3, 40],
  shortLegWatchPct: [3, 40],
  carryMarginGoPct: [0, 20],
  canjeHighPct: [-5, 25],
  canjeLowPct: [-5, 25],
  slopeExtremeBps: [-1000, 0],
  mepDispersionGoPct: [0.05, 10],
  leverageSpreadGoPct: [0, 30],
} as const satisfies Record<keyof SignalThresholds, readonly [number, number]>;

export const SIGNAL_THRESHOLD_KEYS = Object.keys(DEFAULT_SIGNAL_THRESHOLDS) as Array<keyof SignalThresholds>;

/** Separaciones mínimas de los pares ordenados (entrar > salir, alto > bajo). */
export const SIGNAL_THRESHOLD_MIN_GAPS = {
  embi: 50,
  shortLeg: 0.5,
  canje: 0.5,
} as const;

export interface SanitizedSignalThresholds {
  /** Umbrales completos y válidos. */
  thresholds: SignalThresholds;
  /** Solo los campos que difieren de los defaults (lo que se persiste). */
  overrides: Partial<SignalThresholds>;
  warnings: string[];
}

const PAIRS: Array<{
  hi: keyof SignalThresholds;
  lo: keyof SignalThresholds;
  gap: number;
  label: string;
}> = [
  { hi: "embiGo", lo: "embiOff", gap: SIGNAL_THRESHOLD_MIN_GAPS.embi, label: "EMBI entrar > salir" },
  { hi: "shortLegGoPct", lo: "shortLegWatchPct", gap: SIGNAL_THRESHOLD_MIN_GAPS.shortLeg, label: "Tramo corto entrar > vigilar" },
  { hi: "canjeHighPct", lo: "canjeLowPct", gap: SIGNAL_THRESHOLD_MIN_GAPS.canje, label: "Canje alto > bajo" },
];

/**
 * Sanea umbrales que llegan de localStorage, JSON o la UI: descarta lo no numérico,
 * acota cada campo a su rango y, si un par ordenado se cruza (o queda más cerca que la
 * separación mínima), vuelve ese par a sus defaults.
 */
export function sanitizeSignalThresholds(raw: unknown): SanitizedSignalThresholds {
  const warnings: string[] = [];
  const t: SignalThresholds = { ...DEFAULT_SIGNAL_THRESHOLDS };
  const src = typeof raw === "object" && raw !== null && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  for (const key of SIGNAL_THRESHOLD_KEYS) {
    const v = src[key];
    if (v === undefined || v === null) continue;
    if (typeof v !== "number" || !Number.isFinite(v)) {
      warnings.push(`Umbral ${key} descartado: no es un número.`);
      continue;
    }
    const [lo, hi] = SIGNAL_THRESHOLD_LIMITS[key];
    const clamped = Math.min(hi, Math.max(lo, v));
    if (clamped !== v) warnings.push(`Umbral ${key} acotado a ${clamped}.`);
    t[key] = clamped;
  }
  for (const p of PAIRS) {
    if (t[p.hi] - t[p.lo] < p.gap) {
      warnings.push(`${p.label} por al menos ${p.gap}: se restauran los defaults del par.`);
      t[p.hi] = DEFAULT_SIGNAL_THRESHOLDS[p.hi];
      t[p.lo] = DEFAULT_SIGNAL_THRESHOLDS[p.lo];
    }
  }
  const overrides: Partial<SignalThresholds> = {};
  for (const key of SIGNAL_THRESHOLD_KEYS) {
    if (t[key] !== DEFAULT_SIGNAL_THRESHOLDS[key]) overrides[key] = t[key];
  }
  return { thresholds: t, overrides, warnings };
}

/** Umbrales efectivos a partir de overrides parciales (validados). */
export function resolveSignalThresholds(overrides?: Partial<SignalThresholds> | null): SignalThresholds {
  return overrides ? sanitizeSignalThresholds(overrides).thresholds : { ...DEFAULT_SIGNAL_THRESHOLDS };
}

export function isCustomSignalThresholds(overrides?: Partial<SignalThresholds> | null): boolean {
  return overrides ? Object.keys(sanitizeSignalThresholds(overrides).overrides).length > 0 : false;
}
