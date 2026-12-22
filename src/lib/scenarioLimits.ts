import type {
  AlertOperator,
  AlertRule,
  AlertRuleType,
  AlertTriggerEvent,
  BondAlertMetric,
  MarketAlertMetric,
  SignalThresholds,
} from "@/types/turbonos";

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

// ─── Margen de la caución tomadora ───────────────────────────────────────────

/**
 * Puntos de TNA que se suman a la caución colocadora (única punta publicada) para estimar
 * la tomadora: bid-ask de pantalla y derechos de mercado no modelados por separado.
 */
export const DEFAULT_CAUCION_TAKER_MARGIN_PCT = 1.5;
export const CAUCION_TAKER_MARGIN_LIMITS = [0, 15] as const;

/** Margen acotado al rango admisible; null si no es un número. */
export function sanitizeCaucionTakerMargin(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  const [min, max] = CAUCION_TAKER_MARGIN_LIMITS;
  return Math.min(max, Math.max(min, value));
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
  rotationMinEdgePct: 1,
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
  rotationMinEdgePct: [0.1, 20],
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

// ─── Alertas operativas ──────────────────────────────────────────────────────

export const ALERT_LIMITS = {
  maxRules: 50,
  maxHistory: 50,
  cooldownMinutes: [1, 1440],
  defaultCooldownMinutes: 30,
  maxLabelLength: 80,
  maxIdLength: 64,
} as const;

export const ALERT_RULE_TYPES: readonly AlertRuleType[] = ["BOND_METRIC", "PAIR_SPREAD_BPS", "MARKET_METRIC"];
export const BOND_ALERT_METRICS: readonly BondAlertMetric[] = [
  "TIR",
  "TEM",
  "PRICE_MID",
  "PARITY",
  "EDGE_LONG",
  "EDGE_SHORT",
];
export const MARKET_ALERT_METRICS: readonly MarketAlertMetric[] = ["MEP", "CCL", "CANJE_PCT", "BRECHA_PCT", "EMBI_BPS"];
const ALERT_OPERATORS: readonly AlertOperator[] = ["ABOVE", "BELOW"];

function includes<T extends string>(list: readonly T[], v: unknown): v is T {
  return typeof v === "string" && (list as readonly string[]).includes(v);
}

function isIsoTimestamp(v: unknown): v is string {
  return typeof v === "string" && v.length <= 40 && Number.isFinite(Date.parse(v));
}

function tickerField(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const t = v.trim().toUpperCase();
  return isValidTickerKey(t) ? t : null;
}

export interface SanitizedAlertRules {
  rules: AlertRule[];
  warnings: string[];
}

/**
 * Sanea reglas de alerta que llegan de localStorage, de un respaldo o de la UI:
 * descarta reglas sin campos obligatorios para su tipo, umbrales no finitos u
 * operadores desconocidos; acota el cooldown a [1, 1440] minutos y corta en 50 reglas.
 */
export function sanitizeAlertRules(raw: unknown): SanitizedAlertRules {
  const warnings: string[] = [];
  if (!Array.isArray(raw)) {
    if (raw !== undefined && raw !== null) warnings.push("Alertas con formato inválido: se ignoran.");
    return { rules: [], warnings };
  }
  const rules: AlertRule[] = [];
  const ids = new Set<string>();
  let truncated = 0;
  raw.forEach((item, i) => {
    const label = `Alerta #${i + 1}`;
    if (typeof item !== "object" || item === null || Array.isArray(item)) {
      warnings.push(`${label}: no es un objeto válido, se descarta.`);
      return;
    }
    const r = item as Record<string, unknown>;
    const id = typeof r.id === "string" ? r.id.trim() : "";
    if (!id || id.length > ALERT_LIMITS.maxIdLength) {
      warnings.push(`${label}: id inválido, se descarta.`);
      return;
    }
    if (ids.has(id)) {
      warnings.push(`${label}: id repetido, se descarta.`);
      return;
    }
    if (!includes(ALERT_RULE_TYPES, r.type)) {
      warnings.push(`${label}: tipo desconocido, se descarta.`);
      return;
    }
    if (!includes(ALERT_OPERATORS, r.operator)) {
      warnings.push(`${label}: operador inválido (ABOVE o BELOW), se descarta.`);
      return;
    }
    if (typeof r.threshold !== "number" || !Number.isFinite(r.threshold)) {
      warnings.push(`${label}: umbral no numérico, se descarta.`);
      return;
    }
    if (!isIsoTimestamp(r.createdAt)) {
      warnings.push(`${label}: fecha de creación inválida, se descarta.`);
      return;
    }
    const rule: AlertRule = {
      id,
      type: r.type,
      enabled: r.enabled !== false,
      operator: r.operator,
      threshold: r.threshold,
      cooldownMinutes: ALERT_LIMITS.defaultCooldownMinutes,
      onlyFreshQuotes: r.onlyFreshQuotes !== false,
      createdAt: r.createdAt,
    };
    if (r.cooldownMinutes !== undefined) {
      if (typeof r.cooldownMinutes !== "number" || !Number.isFinite(r.cooldownMinutes)) {
        warnings.push(`${label}: cooldown inválido, se usan ${ALERT_LIMITS.defaultCooldownMinutes} min.`);
      } else {
        const [lo, hi] = ALERT_LIMITS.cooldownMinutes;
        const c = Math.min(hi, Math.max(lo, Math.round(r.cooldownMinutes)));
        if (c !== r.cooldownMinutes) warnings.push(`${label}: cooldown acotado a ${c} min.`);
        rule.cooldownMinutes = c;
      }
    }
    if (typeof r.label === "string" && r.label.trim()) {
      rule.label = r.label.trim().slice(0, ALERT_LIMITS.maxLabelLength);
    }
    if (isIsoTimestamp(r.lastTriggeredAt)) rule.lastTriggeredAt = r.lastTriggeredAt;

    if (rule.type === "BOND_METRIC") {
      const ticker = tickerField(r.ticker);
      if (!ticker || !includes(BOND_ALERT_METRICS, r.bondMetric)) {
        warnings.push(`${label}: falta el bono o la métrica, se descarta.`);
        return;
      }
      rule.ticker = ticker;
      rule.bondMetric = r.bondMetric;
    } else if (rule.type === "PAIR_SPREAD_BPS") {
      const a = tickerField(r.tickerA);
      const b = tickerField(r.tickerB);
      if (!a || !b || a === b) {
        warnings.push(`${label}: el spread necesita dos bonos distintos, se descarta.`);
        return;
      }
      rule.tickerA = a;
      rule.tickerB = b;
    } else {
      if (!includes(MARKET_ALERT_METRICS, r.marketMetric)) {
        warnings.push(`${label}: métrica de mercado inválida, se descarta.`);
        return;
      }
      rule.marketMetric = r.marketMetric;
    }
    if (rules.length >= ALERT_LIMITS.maxRules) {
      truncated += 1;
      return;
    }
    ids.add(id);
    rules.push(rule);
  });
  if (truncated > 0) {
    warnings.push(`Máximo ${ALERT_LIMITS.maxRules} alertas: se descartan ${truncated}.`);
  }
  return { rules, warnings };
}

/** Historial de disparos saneado y acotado a los últimos 50 (más recientes primero). */
export function sanitizeAlertHistory(raw: unknown): AlertTriggerEvent[] {
  if (!Array.isArray(raw)) return [];
  const out: AlertTriggerEvent[] = [];
  for (const item of raw) {
    if (typeof item !== "object" || item === null) continue;
    const e = item as Record<string, unknown>;
    if (typeof e.id !== "string" || typeof e.ruleId !== "string" || typeof e.ruleSummary !== "string") continue;
    if (!isIsoTimestamp(e.triggeredAt)) continue;
    if (typeof e.observedValue !== "number" || !Number.isFinite(e.observedValue)) continue;
    if (typeof e.threshold !== "number" || !Number.isFinite(e.threshold)) continue;
    const ev: AlertTriggerEvent = {
      id: e.id,
      ruleId: e.ruleId,
      ruleSummary: e.ruleSummary.slice(0, 200),
      triggeredAt: e.triggeredAt,
      observedValue: e.observedValue,
      threshold: e.threshold,
      unit: typeof e.unit === "string" ? e.unit.slice(0, 8) : "",
      read: e.read === true,
    };
    if (typeof e.qualityNote === "string" && e.qualityNote) ev.qualityNote = e.qualityNote.slice(0, 200);
    out.push(ev);
  }
  return out
    .sort((a, b) => Date.parse(b.triggeredAt) - Date.parse(a.triggeredAt))
    .slice(0, ALERT_LIMITS.maxHistory);
}
