/**
 * Alertas operativas en vivo (puro, sin React ni fetch).
 *
 * Cada regla compara una métrica contra un umbral (ABOVE: valor ≥ umbral; BELOW:
 * valor ≤ umbral). Antes de disparar se exige calidad de precio: con el feed en
 * caché o una cotización STALE / CROSSED / ONE_SIDED / MISSING no se emite nada,
 * y con onlyFreshQuotes tampoco con puntas abiertas (WIDE). Un disparo inicia un
 * cooldown durante el que la regla no vuelve a emitir.
 *
 * Unidades: BondValuation expresa TIR, TEM, paridad y edges en % (12,5 = 12,5%), por
 * eso el spread de un par en pb de TIR es (TIR_A − TIR_B) × 100, el equivalente a
 * (TIR_A − TIR_B) × 10.000 con tasas en decimal.
 */

import { atPutHorizon } from "@/engine/putHorizon";
import { computeQuoteMid } from "@/lib/quoteMid";
import type {
  AlertRule,
  AlertRuleEvaluation,
  AlertTriggerEvent,
  BondAlertMetric,
  BondValuation,
  MarketAlertMetric,
  PriceFeedMeta,
  QuoteQualityStatus,
} from "@/types/turbonos";

export type AlertMarketMetrics = Partial<Record<MarketAlertMetric, number | null>>;

export interface AlertEvaluationContext {
  valuationsByTicker: Readonly<Record<string, BondValuation>>;
  marketMetrics: AlertMarketMetrics;
  feedMeta?: PriceFeedMeta | null;
  nowMs: number;
}

export interface AlertEvaluationResult {
  evaluations: AlertRuleEvaluation[];
  newlyTriggered: AlertTriggerEvent[];
  /** Reglas con lastTriggeredAt actualizado (copias nuevas; los inputs no se mutan). */
  updatedRules: AlertRule[];
}

export const STALE_CACHE_PAUSE_REASON = "Feed en caché sin conexión en vivo";
export const WIDE_PAUSE_REASON = "Puntas abiertas";

const BLOCKING_STATUSES: Readonly<Partial<Record<QuoteQualityStatus, string>>> = {
  STALE: "Cotización vieja o sin puntas activas",
  CROSSED: "Libro cruzado",
  ONE_SIDED: "Una sola punta",
  MISSING: "Sin precio",
};

export const BOND_METRIC_LABELS: Readonly<Record<BondAlertMetric, string>> = {
  TIR: "TIR",
  TEM: "TEM",
  PRICE_MID: "Precio mid",
  PARITY: "Paridad",
  EDGE_LONG: "Edge compra",
  EDGE_SHORT: "Edge venta",
};

export const MARKET_METRIC_LABELS: Readonly<Record<MarketAlertMetric, string>> = {
  MEP: "Dólar MEP",
  CCL: "Dólar CCL",
  CANJE_PCT: "Canje",
  BRECHA_PCT: "Brecha MEP",
  EMBI_BPS: "Riesgo país",
};

/** Unidad en la que se expresan valor y umbral de la regla. */
export function alertRuleUnit(rule: AlertRule, valuation?: BondValuation | null): string {
  switch (rule.type) {
    case "PAIR_SPREAD_BPS":
      return "pb";
    case "MARKET_METRIC":
      return rule.marketMetric === "EMBI_BPS" ? "pb" : rule.marketMetric === "MEP" || rule.marketMetric === "CCL" ? "$" : "%";
    case "BOND_METRIC":
      if (rule.bondMetric === "PRICE_MID") return valuation?.displayCurrency === "USD" ? "US$" : "$";
      return "%";
  }
}

function finite(x: number | null | undefined): number | null {
  return typeof x === "number" && Number.isFinite(x) ? x : null;
}

/** Valor actual de una métrica de bono, en la unidad de BondValuation. */
export function bondMetricValue(v: BondValuation, metric: BondAlertMetric): number | null {
  switch (metric) {
    case "TIR":
      return finite(atPutHorizon(v).impliedTEA);
    case "TEM":
      return finite(atPutHorizon(v).impliedTEM);
    case "PRICE_MID": {
      const q = v.quote;
      const mid = q ? (finite(q.mid) ?? computeQuoteMid(q.bid, q.ask, q.last)) : null;
      return finite(mid ?? v.marketPrice);
    }
    case "PARITY":
      return finite(v.parityPct);
    case "EDGE_LONG":
      return finite(v.longEdgePct);
    case "EDGE_SHORT":
      return finite(v.shortEdgePct);
  }
}

/** Spread entre dos bonos en pb de TIR: (TIR_A − TIR_B) × 100 con TIR en %. */
export function pairSpreadBps(a: BondValuation, b: BondValuation): number | null {
  const ta = finite(atPutHorizon(a).impliedTEA);
  const tb = finite(atPutHorizon(b).impliedTEA);
  return ta === null || tb === null ? null : (ta - tb) * 100;
}

/** Motivo por el que un bono no sirve para disparar, o null si la cotización es usable. */
export function bondQualityBlock(
  v: BondValuation | undefined,
  onlyFreshQuotes: boolean
): string | null {
  if (!v) return "Bono sin valuación";
  if (v.marketPrice === null) return "Sin precio";
  const status = v.quoteQuality?.status;
  if (status) {
    const blocking = BLOCKING_STATUSES[status];
    if (blocking) return blocking;
    if (status === "WIDE" && onlyFreshQuotes) return WIDE_PAUSE_REASON;
  }
  return null;
}

function qualityNoteFor(vals: Array<BondValuation | undefined>): string | undefined {
  const notes: string[] = [];
  for (const v of vals) {
    const s = v?.quoteQuality?.status;
    if (s === "WIDE") notes.push(`${v?.bond.ticker}: puntas abiertas`);
    else if (s === "CLOSED_REF") notes.push(`${v?.bond.ticker}: precio de cierre`);
  }
  return notes.length > 0 ? notes.join(" · ") : undefined;
}

function fmtNumber(x: number, decimals: number): string {
  return x.toLocaleString("es-AR", { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
}

function fmtWithUnit(x: number, unit: string): string {
  if (unit === "pb") return `${fmtNumber(x, 0)} pb`;
  if (unit === "%") return `${fmtNumber(x, 2)}%`;
  return `${unit}${fmtNumber(x, 2)}`;
}

/** Texto legible de la regla, por ejemplo "TIR AL30 por encima de 12,00%". */
export function describeAlertRule(rule: AlertRule, valuation?: BondValuation | null): string {
  if (rule.label) return rule.label;
  const unit = alertRuleUnit(rule, valuation);
  const op = rule.operator === "ABOVE" ? "por encima de" : "por debajo de";
  const subject =
    rule.type === "BOND_METRIC"
      ? `${BOND_METRIC_LABELS[rule.bondMetric ?? "TIR"]} ${rule.ticker ?? "?"}`
      : rule.type === "PAIR_SPREAD_BPS"
        ? `Spread ${rule.tickerA ?? "?"} − ${rule.tickerB ?? "?"}`
        : MARKET_METRIC_LABELS[rule.marketMetric ?? "MEP"];
  return `${subject} ${op} ${fmtWithUnit(rule.threshold, unit)}`;
}

interface Observation {
  value: number | null;
  pauseReason?: string;
  qualityNote?: string;
  valuation?: BondValuation;
}

function observe(rule: AlertRule, ctx: AlertEvaluationContext): Observation {
  if (rule.type === "MARKET_METRIC") {
    const v = finite(rule.marketMetric ? ctx.marketMetrics[rule.marketMetric] : null);
    return v === null ? { value: null, pauseReason: "Sin dato de mercado" } : { value: v };
  }
  if (rule.type === "BOND_METRIC") {
    const val = rule.ticker ? ctx.valuationsByTicker[rule.ticker] : undefined;
    const block = bondQualityBlock(val, rule.onlyFreshQuotes);
    const value = val && rule.bondMetric ? bondMetricValue(val, rule.bondMetric) : null;
    if (block) return { value, pauseReason: block, valuation: val };
    if (value === null) return { value: null, pauseReason: "Métrica sin calcular", valuation: val };
    return { value, qualityNote: qualityNoteFor([val]), valuation: val };
  }
  const a = rule.tickerA ? ctx.valuationsByTicker[rule.tickerA] : undefined;
  const b = rule.tickerB ? ctx.valuationsByTicker[rule.tickerB] : undefined;
  const value = a && b ? pairSpreadBps(a, b) : null;
  const blockA = bondQualityBlock(a, rule.onlyFreshQuotes);
  const blockB = bondQualityBlock(b, rule.onlyFreshQuotes);
  if (blockA) return { value, pauseReason: `${rule.tickerA}: ${blockA}` };
  if (blockB) return { value, pauseReason: `${rule.tickerB}: ${blockB}` };
  if (value === null) return { value: null, pauseReason: "TIR sin calcular" };
  return { value, qualityNote: qualityNoteFor([a, b]) };
}

export function isAlertConditionMet(rule: Pick<AlertRule, "operator" | "threshold">, value: number): boolean {
  return rule.operator === "ABOVE" ? value >= rule.threshold : value <= rule.threshold;
}

export function evaluateAlerts(
  rules: readonly AlertRule[],
  ctx: AlertEvaluationContext
): AlertEvaluationResult {
  const evaluations: AlertRuleEvaluation[] = [];
  const newlyTriggered: AlertTriggerEvent[] = [];
  const updatedRules: AlertRule[] = [];
  const feedCached = ctx.feedMeta?.primarySource === "STALE_CACHE";

  for (const rule of rules) {
    const next: AlertRule = { ...rule };
    updatedRules.push(next);
    const obs: Observation = rule.enabled ? observe(rule, ctx) : { value: null };
    const currentValue = obs.value;
    const distanceToThreshold = currentValue === null ? null : currentValue - rule.threshold;
    const base = { ruleId: rule.id, currentValue, distanceToThreshold };

    if (!rule.enabled) {
      evaluations.push({ ...base, status: "DISABLED" });
      continue;
    }
    if (feedCached) {
      evaluations.push({ ...base, status: "PAUSED_QUALITY", pauseReason: STALE_CACHE_PAUSE_REASON });
      continue;
    }
    if (obs.pauseReason !== undefined || currentValue === null) {
      evaluations.push({ ...base, status: "PAUSED_QUALITY", pauseReason: obs.pauseReason ?? "Sin dato" });
      continue;
    }

    const lastMs = rule.lastTriggeredAt ? Date.parse(rule.lastTriggeredAt) : Number.NaN;
    const inCooldown =
      Number.isFinite(lastMs) && ctx.nowMs - lastMs < rule.cooldownMinutes * 60_000;
    if (inCooldown) {
      evaluations.push({ ...base, status: "COOLDOWN" });
      continue;
    }
    if (!isAlertConditionMet(rule, currentValue)) {
      evaluations.push({ ...base, status: "WATCHING" });
      continue;
    }

    const triggeredAt = new Date(ctx.nowMs).toISOString();
    next.lastTriggeredAt = triggeredAt;
    const event: AlertTriggerEvent = {
      id: `${rule.id}-${ctx.nowMs}`,
      ruleId: rule.id,
      ruleSummary: describeAlertRule(rule, obs.valuation),
      triggeredAt,
      observedValue: currentValue,
      threshold: rule.threshold,
      unit: alertRuleUnit(rule, obs.valuation),
      read: false,
    };
    if (obs.qualityNote) event.qualityNote = obs.qualityNote;
    newlyTriggered.push(event);
    evaluations.push({ ...base, status: "TRIGGERED" });
  }
  return { evaluations, newlyTriggered, updatedRules };
}

/** Suma eventos nuevos al historial (más recientes primero) y lo acota. */
export function appendAlertHistory(
  history: readonly AlertTriggerEvent[],
  events: readonly AlertTriggerEvent[],
  max = 50
): AlertTriggerEvent[] {
  const seen = new Set<string>();
  const out: AlertTriggerEvent[] = [];
  for (const e of [...events].reverse().concat(history)) {
    if (seen.has(e.id)) continue;
    seen.add(e.id);
    out.push(e);
  }
  return out.slice(0, max);
}
