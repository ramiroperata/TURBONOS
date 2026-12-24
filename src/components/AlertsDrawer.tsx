"use client";

import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { Bell, BellRing, Check, Plus, Trash2, X } from "lucide-react";
import {
  BOND_METRIC_LABELS,
  MARKET_METRIC_LABELS,
  alertRuleUnit,
  appendAlertHistory,
  bondMetricValue,
  describeAlertRule,
  evaluateAlerts,
  pairSpreadBps,
  type AlertMarketMetrics,
} from "@/engine/alertsEngine";
import { ALERT_LIMITS, BOND_ALERT_METRICS, MARKET_ALERT_METRICS } from "@/lib/scenarioLimits";
import {
  parseAlertHistory,
  parseAlertRules,
  readRawAlertDesktopNotify,
  readRawAlertHistory,
  readRawAlertRules,
  saveAlertDesktopNotify,
  saveAlertHistory,
  saveAlertRules,
  subscribeStorage,
} from "@/lib/storage";
import { formatDateAR, formatNumberAR, formatTimeAR } from "@/lib/format";
import type {
  AlertOperator,
  AlertRule,
  AlertRuleEvaluation,
  AlertRuleStatus,
  AlertRuleType,
  BondAlertMetric,
  BondValuation,
  MarketAlertMetric,
  PriceFeedMeta,
} from "@/types/turbonos";

const EVAL_INTERVAL_MS = 30_000;

const INPUT =
  "w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-elevated)] px-2 py-1.5 text-xs text-[var(--ink-primary)]";
const LABEL = "mb-1 block text-[0.625rem] font-semibold uppercase text-[var(--ink-rail-muted)]";

const STATUS_META: Record<AlertRuleStatus, { label: string; className: string }> = {
  WATCHING: {
    label: "Vigilando",
    className: "border-[var(--border-strong)] bg-[var(--surface-subtle)] text-[var(--ink-secondary)]",
  },
  TRIGGERED: {
    label: "Disparada",
    className: "border-[var(--brand-accent)] bg-[var(--brand-soft)] text-[var(--brand-accent)]",
  },
  COOLDOWN: {
    label: "En cooldown",
    className: "border-[var(--brand-accent)] bg-[var(--brand-soft)] text-[var(--brand-accent)]",
  },
  PAUSED_QUALITY: {
    label: "Pausada por liquidez",
    className: "border-[var(--signal-warn)] bg-[var(--signal-warn-soft)] text-[var(--signal-warn)]",
  },
  DISABLED: {
    label: "Desactivada",
    className: "border-[var(--border-hairline)] bg-[var(--surface-subtle)] text-[var(--ink-muted)]",
  },
};

const TYPE_LABELS: Record<AlertRuleType, string> = {
  BOND_METRIC: "Bono",
  PAIR_SPREAD_BPS: "Spread en pb de TIR",
  MARKET_METRIC: "Mercado",
};

function fmtValue(x: number | null, unit: string): string {
  if (x === null) return "—";
  if (unit === "pb") return `${formatNumberAR(x, 0)} pb`;
  if (unit === "%") return `${formatNumberAR(x, 2)}%`;
  return `${unit}${formatNumberAR(x, 2)}`;
}

function notificationSupported(): boolean {
  return typeof window !== "undefined" && "Notification" in window;
}

function newRuleId(): string {
  const uid =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID().slice(0, 8)
      : Math.random().toString(36).slice(2, 10);
  return `al-${uid}`;
}

interface DraftRule {
  type: AlertRuleType;
  ticker: string;
  bondMetric: BondAlertMetric;
  tickerA: string;
  tickerB: string;
  marketMetric: MarketAlertMetric;
  operator: AlertOperator;
  threshold: string;
  cooldownMinutes: string;
  onlyFreshQuotes: boolean;
}

function initialDraft(tickers: string[], prefillTicker: string | null): DraftRule {
  const first = prefillTicker ?? (tickers.includes("AL30") ? "AL30" : (tickers[0] ?? ""));
  return {
    type: "BOND_METRIC",
    ticker: first,
    bondMetric: "TIR",
    tickerA: tickers.includes("AL30") ? "AL30" : (tickers[0] ?? ""),
    tickerB: tickers.includes("GD30") ? "GD30" : (tickers[1] ?? ""),
    marketMetric: "MEP",
    operator: "ABOVE",
    threshold: "",
    cooldownMinutes: String(ALERT_LIMITS.defaultCooldownMinutes),
    onlyFreshQuotes: true,
  };
}

/** Redondeo del valor vivo para precargar un umbral (no inventa precios: parte del dato actual). */
function roundForThreshold(x: number | null, unit: string): string {
  if (x === null) return "";
  if (unit === "pb") return String(Math.round(x));
  return String(Math.round(x * 100) / 100);
}

function AlertRuleForm({
  tickers,
  prefillTicker,
  valuationsByTicker,
  marketMetrics,
  canAdd,
  onAdd,
}: {
  tickers: string[];
  prefillTicker: string | null;
  valuationsByTicker: Record<string, BondValuation>;
  marketMetrics: AlertMarketMetrics;
  canAdd: boolean;
  onAdd: (rule: AlertRule) => void;
}) {
  const [draft, setDraft] = useState<DraftRule>(() => initialDraft(tickers, prefillTicker));
  const [error, setError] = useState<string | null>(null);
  const set = <K extends keyof DraftRule>(k: K, v: DraftRule[K]) => setDraft((d) => ({ ...d, [k]: v }));

  const liveValue = (d: DraftRule): number | null => {
    if (d.type === "BOND_METRIC") {
      const v = valuationsByTicker[d.ticker];
      return v ? bondMetricValue(v, d.bondMetric) : null;
    }
    if (d.type === "PAIR_SPREAD_BPS") {
      const a = valuationsByTicker[d.tickerA];
      const b = valuationsByTicker[d.tickerB];
      return a && b ? pairSpreadBps(a, b) : null;
    }
    const m = marketMetrics[d.marketMetric];
    return m ?? null;
  };

  const draftRule = (d: DraftRule): AlertRule => ({
    id: "borrador",
    type: d.type,
    enabled: true,
    operator: d.operator,
    threshold: 0,
    cooldownMinutes: ALERT_LIMITS.defaultCooldownMinutes,
    onlyFreshQuotes: d.onlyFreshQuotes,
    createdAt: new Date(0).toISOString(),
    ...(d.type === "BOND_METRIC" ? { ticker: d.ticker, bondMetric: d.bondMetric } : {}),
    ...(d.type === "PAIR_SPREAD_BPS" ? { tickerA: d.tickerA, tickerB: d.tickerB } : {}),
    ...(d.type === "MARKET_METRIC" ? { marketMetric: d.marketMetric } : {}),
  });

  const unit = alertRuleUnit(draftRule(draft), valuationsByTicker[draft.ticker]);
  const current = liveValue(draft);

  const applyQuick = (patch: Partial<DraftRule>) => {
    setError(null);
    setDraft((d) => {
      const next = { ...d, ...patch };
      const u = alertRuleUnit(draftRule(next), valuationsByTicker[next.ticker]);
      return { ...next, threshold: roundForThreshold(liveValue(next), u) };
    });
  };

  const handleSubmit = () => {
    const threshold = Number(draft.threshold.replace(",", "."));
    const cooldown = Number(draft.cooldownMinutes);
    if (draft.threshold.trim() === "" || !Number.isFinite(threshold)) {
      setError("Ingresá un umbral numérico.");
      return;
    }
    if (draft.type === "PAIR_SPREAD_BPS" && draft.tickerA === draft.tickerB) {
      setError("Elegí dos bonos distintos para el spread.");
      return;
    }
    const [lo, hi] = ALERT_LIMITS.cooldownMinutes;
    onAdd({
      ...draftRule(draft),
      id: newRuleId(),
      threshold,
      cooldownMinutes: Number.isFinite(cooldown) ? Math.min(hi, Math.max(lo, Math.round(cooldown))) : ALERT_LIMITS.defaultCooldownMinutes,
      createdAt: new Date().toISOString(),
    });
    setError(null);
    setDraft((d) => ({ ...d, threshold: "" }));
  };

  const tickerOptions = tickers.map((t) => (
    <option key={t} value={t}>
      {t}
    </option>
  ));

  return (
    <div className="space-y-3 rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-subtle)] p-3">
      <div className="flex flex-wrap gap-1.5">
        <span className="text-[0.625rem] font-semibold uppercase text-[var(--ink-rail-muted)]">Accesos rápidos:</span>
        <button
          type="button"
          onClick={() => applyQuick({ type: "PAIR_SPREAD_BPS", operator: "ABOVE", tickerA: "AL30", tickerB: "GD30" })}
          className="cursor-pointer rounded-md border border-[var(--border-hairline)] px-2 py-0.5 text-[0.66rem] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
        >
          Spread AL30 − GD30
        </button>
        <button
          type="button"
          onClick={() => applyQuick({ type: "MARKET_METRIC", marketMetric: "BRECHA_PCT", operator: "ABOVE" })}
          className="cursor-pointer rounded-md border border-[var(--border-hairline)] px-2 py-0.5 text-[0.66rem] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
        >
          Brecha MEP
        </button>
        <button
          type="button"
          onClick={() => applyQuick({ type: "BOND_METRIC", bondMetric: "TIR", operator: "ABOVE" })}
          className="cursor-pointer rounded-md border border-[var(--border-hairline)] px-2 py-0.5 text-[0.66rem] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
        >
          TIR de {draft.ticker || "un bono"}
        </button>
      </div>
      <p className="text-[0.66rem] text-[var(--ink-muted)]">
        Los accesos rápidos precargan el valor vivo como umbral: ajustalo antes de guardar.
      </p>

      <div className="grid grid-cols-2 gap-2">
        <div className="col-span-2">
          <label htmlFor="al-type" className={LABEL}>
            Tipo
          </label>
          <select
            id="al-type"
            value={draft.type}
            onChange={(e) => set("type", e.target.value as AlertRuleType)}
            className={INPUT}
          >
            {(Object.keys(TYPE_LABELS) as AlertRuleType[]).map((t) => (
              <option key={t} value={t}>
                {TYPE_LABELS[t]}
              </option>
            ))}
          </select>
        </div>

        {draft.type === "BOND_METRIC" && (
          <>
            <div>
              <label htmlFor="al-ticker" className={LABEL}>
                Bono
              </label>
              <select id="al-ticker" value={draft.ticker} onChange={(e) => set("ticker", e.target.value)} className={`${INPUT} font-mono`}>
                {tickerOptions}
              </select>
            </div>
            <div>
              <label htmlFor="al-metric" className={LABEL}>
                Métrica
              </label>
              <select
                id="al-metric"
                value={draft.bondMetric}
                onChange={(e) => set("bondMetric", e.target.value as BondAlertMetric)}
                className={INPUT}
              >
                {BOND_ALERT_METRICS.map((m) => (
                  <option key={m} value={m}>
                    {BOND_METRIC_LABELS[m]}
                  </option>
                ))}
              </select>
            </div>
          </>
        )}

        {draft.type === "PAIR_SPREAD_BPS" && (
          <>
            <div>
              <label htmlFor="al-ticker-a" className={LABEL}>
                Bono A
              </label>
              <select id="al-ticker-a" value={draft.tickerA} onChange={(e) => set("tickerA", e.target.value)} className={`${INPUT} font-mono`}>
                {tickerOptions}
              </select>
            </div>
            <div>
              <label htmlFor="al-ticker-b" className={LABEL}>
                Bono B
              </label>
              <select id="al-ticker-b" value={draft.tickerB} onChange={(e) => set("tickerB", e.target.value)} className={`${INPUT} font-mono`}>
                {tickerOptions}
              </select>
            </div>
            <p className="col-span-2 text-[0.66rem] text-[var(--ink-muted)]">Spread = TIR A − TIR B, en puntos básicos de TIR.</p>
          </>
        )}

        {draft.type === "MARKET_METRIC" && (
          <div className="col-span-2">
            <label htmlFor="al-market" className={LABEL}>
              Indicador
            </label>
            <select
              id="al-market"
              value={draft.marketMetric}
              onChange={(e) => set("marketMetric", e.target.value as MarketAlertMetric)}
              className={INPUT}
            >
              {MARKET_ALERT_METRICS.map((m) => (
                <option key={m} value={m}>
                  {MARKET_METRIC_LABELS[m]}
                </option>
              ))}
            </select>
          </div>
        )}

        <div>
          <label htmlFor="al-operator" className={LABEL}>
            Condición
          </label>
          <select
            id="al-operator"
            value={draft.operator}
            onChange={(e) => set("operator", e.target.value as AlertOperator)}
            className={INPUT}
          >
            <option value="ABOVE">Por encima de</option>
            <option value="BELOW">Por debajo de</option>
          </select>
        </div>
        <div>
          <label htmlFor="al-threshold" className={LABEL}>
            Umbral ({unit})
          </label>
          <input
            id="al-threshold"
            inputMode="decimal"
            value={draft.threshold}
            onChange={(e) => set("threshold", e.target.value)}
            placeholder={current !== null ? roundForThreshold(current, unit) : ""}
            className={`${INPUT} font-mono`}
          />
        </div>
        <div>
          <label htmlFor="al-cooldown" className={LABEL}>
            Cooldown (min)
          </label>
          <input
            id="al-cooldown"
            inputMode="numeric"
            value={draft.cooldownMinutes}
            onChange={(e) => set("cooldownMinutes", e.target.value)}
            className={`${INPUT} font-mono`}
          />
        </div>
        <div className="flex items-end pb-1.5">
          <label className="inline-flex cursor-pointer items-center gap-1.5 text-[0.6875rem] text-[var(--ink-secondary)]">
            <input
              type="checkbox"
              checked={draft.onlyFreshQuotes}
              onChange={(e) => set("onlyFreshQuotes", e.target.checked)}
              className="accent-[var(--brand-accent)]"
            />
            Solo con puntas firmes
          </label>
        </div>
      </div>

      <div className="flex items-center justify-between gap-2">
        <span className="font-mono text-[0.6875rem] text-[var(--ink-secondary)]">Ahora: {fmtValue(current, unit)}</span>
        <button
          type="button"
          onClick={handleSubmit}
          disabled={!canAdd}
          className="accent-solid inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold disabled:cursor-not-allowed disabled:opacity-50"
        >
          <Plus className="h-3.5 w-3.5" />
          Crear alerta
        </button>
      </div>
      {!canAdd && (
        <p className="text-[0.6875rem] text-[var(--signal-warn)]">Llegaste al máximo de {ALERT_LIMITS.maxRules} alertas.</p>
      )}
      {error && <p className="text-[0.6875rem] text-[var(--signal-neg)]">{error}</p>}
    </div>
  );
}

interface AlertsDrawerProps {
  valuations: BondValuation[];
  marketMetrics: AlertMarketMetrics;
  feedMeta: PriceFeedMeta | null;
  isOpen: boolean;
  onOpenChange: (open: boolean) => void;
  /** Ticker a precargar en el formulario (acceso "Crear alerta" del detalle de bono). */
  prefillTicker: string | null;
  /** Cambia cada vez que se pide precargar, para reiniciar el formulario. */
  prefillNonce: number;
}

/**
 * Campana de alertas de la barra superior + drawer de reglas e historial.
 * Evalúa las reglas con cada actualización de precios y cada 30 s.
 */
export function AlertsDrawer({
  valuations,
  marketMetrics,
  feedMeta,
  isOpen,
  onOpenChange,
  prefillTicker,
  prefillNonce,
}: AlertsDrawerProps) {
  const rawRules = useSyncExternalStore(subscribeStorage, readRawAlertRules, () => null);
  const rawHistory = useSyncExternalStore(subscribeStorage, readRawAlertHistory, () => null);
  const rawDesktop = useSyncExternalStore(subscribeStorage, readRawAlertDesktopNotify, () => null);
  const rules = useMemo(() => parseAlertRules(rawRules), [rawRules]);
  const history = useMemo(() => parseAlertHistory(rawHistory), [rawHistory]);
  const desktopNotify = rawDesktop === "1";

  // Un pedido de "Crear alerta" (nonce nuevo) vuelve a la pestaña Reglas.
  const [tabState, setTabState] = useState<{ tab: "rules" | "history"; nonce: number }>({
    tab: "rules",
    nonce: prefillNonce,
  });
  const tab = tabState.nonce === prefillNonce ? tabState.tab : "rules";
  const setTab = (next: "rules" | "history") => setTabState({ tab: next, nonce: prefillNonce });
  const [nowMs, setNowMs] = useState(0);
  const [notifyNote, setNotifyNote] = useState<string | null>(null);

  useEffect(() => {
    const tick = () => setNowMs(Date.now());
    const first = window.setTimeout(tick, 0);
    const id = window.setInterval(tick, EVAL_INTERVAL_MS);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(id);
    };
  }, [valuations, marketMetrics, feedMeta]);

  const valuationsByTicker = useMemo(() => {
    const out: Record<string, BondValuation> = {};
    for (const v of valuations) out[v.bond.ticker] = v;
    return out;
  }, [valuations]);
  const tickers = useMemo(() => Object.keys(valuationsByTicker).sort(), [valuationsByTicker]);

  const result = useMemo(
    () =>
      nowMs > 0
        ? evaluateAlerts(rules, { valuationsByTicker, marketMetrics, feedMeta, nowMs })
        : null,
    [rules, valuationsByTicker, marketMetrics, feedMeta, nowMs]
  );

  // Persistir disparos (reglas con lastTriggeredAt + historial) y avisar.
  useEffect(() => {
    if (!result || result.newlyTriggered.length === 0) return;
    saveAlertRules(result.updatedRules);
    saveAlertHistory(appendAlertHistory(history, result.newlyTriggered, ALERT_LIMITS.maxHistory));
    if (desktopNotify && notificationSupported() && Notification.permission === "granted") {
      for (const ev of result.newlyTriggered) {
        try {
          new Notification("TURBONOS · Alerta", {
            body: `${ev.ruleSummary}. Ahora: ${fmtValue(ev.observedValue, ev.unit)}`,
            tag: ev.ruleId,
          });
        } catch {
          // Sin soporte en este contexto: degradación silenciosa.
        }
      }
    }
  }, [result, history, desktopNotify]);

  const evalById = useMemo(() => {
    const m = new Map<string, AlertRuleEvaluation>();
    for (const e of result?.evaluations ?? []) m.set(e.ruleId, e);
    return m;
  }, [result]);

  const unread = history.filter((e) => !e.read).length;

  const addRule = (rule: AlertRule) => saveAlertRules([...rules, rule]);
  const toggleRule = (id: string) =>
    saveAlertRules(rules.map((r) => (r.id === id ? { ...r, enabled: !r.enabled } : r)));
  const removeRule = (id: string) => saveAlertRules(rules.filter((r) => r.id !== id));
  const markAllRead = () => saveAlertHistory(history.map((e) => ({ ...e, read: true })));

  const handleDesktopToggle = async (enabled: boolean) => {
    setNotifyNote(null);
    if (!enabled) {
      saveAlertDesktopNotify(false);
      return;
    }
    if (!notificationSupported()) {
      setNotifyNote("Este navegador no soporta notificaciones de escritorio.");
      return;
    }
    try {
      const permission =
        Notification.permission === "default" ? await Notification.requestPermission() : Notification.permission;
      if (permission === "granted") saveAlertDesktopNotify(true);
      else setNotifyNote("El navegador bloqueó las notificaciones: las alertas siguen en este panel.");
    } catch {
      setNotifyNote("No se pudieron activar las notificaciones.");
    }
  };

  return (
    <>
      <button
        type="button"
        onClick={() => onOpenChange(!isOpen)}
        aria-label={unread > 0 ? `Alertas: ${unread} sin leer` : "Alertas"}
        title="Alertas operativas"
        className="relative inline-flex cursor-pointer items-center rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-subtle)] p-1.5 text-[var(--ink-muted)] transition-colors hover:text-[var(--ink-primary)]"
      >
        {unread > 0 ? <BellRing className="h-3.5 w-3.5 text-[var(--brand-accent)]" /> : <Bell className="h-3.5 w-3.5" />}
        {unread > 0 && (
          <span className="accent-solid absolute -right-1.5 -top-1.5 min-w-4 rounded-full px-1 text-center font-mono text-[0.625rem] font-bold leading-4">
            {unread > 9 ? "9+" : unread}
          </span>
        )}
      </button>

      {isOpen && typeof document !== "undefined" && createPortal(
        <div className="fixed inset-0 z-[60] flex justify-end" role="dialog" aria-modal="true" aria-labelledby="alerts-title">
          <button
            type="button"
            aria-label="Cerrar alertas"
            onClick={() => onOpenChange(false)}
            className="absolute inset-0 cursor-default bg-[var(--overlay-scrim)]"
          />
          <aside className="relative flex h-full w-full max-w-[27.5rem] flex-col border-l border-[var(--border-strong)] bg-[var(--surface-panel)] shadow-[var(--shadow-popover)]">
            <div className="flex items-center justify-between gap-2 border-b border-[var(--border-hairline)] px-4 py-3">
              <div>
                <h2 id="alerts-title" className="font-display flex items-center gap-2 text-base font-medium text-[var(--ink-primary)]">
                  <Bell className="h-4 w-4 text-[var(--brand-accent)]" />
                  Alertas
                </h2>
                <p className="text-[0.6875rem] text-[var(--ink-secondary)]">
                  Se evalúan con cada precio nuevo. Sin precio firme o con el feed en caché, no disparan.
                </p>
              </div>
              <button
                type="button"
                onClick={() => onOpenChange(false)}
                aria-label="Cerrar panel de alertas"
                className="cursor-pointer rounded-lg border border-[var(--border-hairline)] p-1.5 text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="flex items-center justify-between gap-2 border-b border-[var(--border-hairline)] px-4 py-2">
              <div role="tablist" aria-label="Secciones de alertas" className="inline-flex rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-subtle)] p-0.5 text-[0.6875rem]">
                {(
                  [
                    { key: "rules", label: `Reglas (${rules.length})` },
                    { key: "history", label: `Historial${unread > 0 ? ` · ${unread}` : ""}` },
                  ] as const
                ).map((t) => (
                  <button
                    key={t.key}
                    type="button"
                    role="tab"
                    aria-selected={tab === t.key}
                    onClick={() => setTab(t.key)}
                    className={`cursor-pointer rounded-md px-2.5 py-1 font-semibold ${
                      tab === t.key ? "accent-solid" : "text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                    }`}
                  >
                    {t.label}
                  </button>
                ))}
              </div>
              <label className="inline-flex cursor-pointer items-center gap-1.5 text-[0.6875rem] text-[var(--ink-secondary)]">
                <input
                  type="checkbox"
                  checked={desktopNotify}
                  onChange={(e) => void handleDesktopToggle(e.target.checked)}
                  className="accent-[var(--brand-accent)]"
                />
                Notificaciones de escritorio
              </label>
            </div>
            {notifyNote && (
              <p className="border-b border-[var(--border-hairline)] px-4 py-1.5 text-[0.6875rem] text-[var(--signal-warn)]">{notifyNote}</p>
            )}

            <div className="flex-1 space-y-3 overflow-y-auto p-4">
              {tab === "rules" ? (
                <>
                  <AlertRuleForm
                    key={prefillNonce}
                    tickers={tickers}
                    prefillTicker={prefillTicker}
                    valuationsByTicker={valuationsByTicker}
                    marketMetrics={marketMetrics}
                    canAdd={rules.length < ALERT_LIMITS.maxRules}
                    onAdd={addRule}
                  />
                  {rules.length === 0 ? (
                    <p className="py-6 text-center text-xs text-[var(--ink-secondary)]">Todavía no creaste alertas.</p>
                  ) : (
                    <ul className="divide-y divide-[var(--border-hairline)] rounded-xl border border-[var(--border-hairline)]">
                      {rules.map((r) => {
                        const ev = evalById.get(r.id);
                        const status: AlertRuleStatus = ev?.status ?? (r.enabled ? "WATCHING" : "DISABLED");
                        const meta = STATUS_META[status];
                        const val = r.ticker ? valuationsByTicker[r.ticker] : undefined;
                        const unit = alertRuleUnit(r, val);
                        return (
                          <li key={r.id} className="space-y-1 px-3 py-2.5">
                            <div className="flex items-start justify-between gap-2">
                              <span className="text-xs font-semibold text-[var(--ink-primary)]">{describeAlertRule(r, val)}</span>
                              <span
                                title={ev?.pauseReason}
                                className={`shrink-0 whitespace-nowrap rounded border px-1.5 py-0.5 text-[0.625rem] font-semibold ${meta.className}`}
                              >
                                {meta.label}
                              </span>
                            </div>
                            <div className="flex items-center justify-between gap-2 text-[0.6875rem] text-[var(--ink-secondary)]">
                              <span className="font-mono tabular-nums">
                                Ahora {fmtValue(ev?.currentValue ?? null, unit)}
                                {ev?.distanceToThreshold !== null && ev?.distanceToThreshold !== undefined && (
                                  <> · a {fmtValue(Math.abs(ev.distanceToThreshold), unit)} del umbral</>
                                )}
                              </span>
                              <span className="flex items-center gap-1">
                                <button
                                  type="button"
                                  onClick={() => toggleRule(r.id)}
                                  className="cursor-pointer rounded px-1.5 py-0.5 text-[0.66rem] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]"
                                >
                                  {r.enabled ? "Pausar" : "Activar"}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => removeRule(r.id)}
                                  aria-label={`Borrar alerta ${describeAlertRule(r, val)}`}
                                  className="cursor-pointer rounded p-1 text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--signal-neg)]"
                                >
                                  <Trash2 className="h-3.5 w-3.5" />
                                </button>
                              </span>
                            </div>
                            {ev?.pauseReason && (
                              <p className="text-[0.66rem] text-[var(--signal-warn)]">{ev.pauseReason}</p>
                            )}
                            <p className="text-[0.625rem] text-[var(--ink-muted)]">
                              Cooldown {formatNumberAR(r.cooldownMinutes, 0)} min
                              {r.onlyFreshQuotes ? " · solo puntas firmes" : ""}
                              {r.lastTriggeredAt
                                ? ` · último disparo ${formatDateAR(r.lastTriggeredAt.slice(0, 10))} ${formatTimeAR(r.lastTriggeredAt)}`
                                : ""}
                            </p>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </>
              ) : (
                <>
                  <div className="flex items-center justify-between">
                    <span className="text-[0.6875rem] text-[var(--ink-secondary)]">
                      Últimos {ALERT_LIMITS.maxHistory} disparos
                    </span>
                    <button
                      type="button"
                      onClick={markAllRead}
                      disabled={unread === 0}
                      className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-[var(--border-hairline)] px-2 py-1 text-[0.6875rem] font-semibold text-[var(--ink-primary)] hover:bg-[var(--surface-subtle)] disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      <Check className="h-3.5 w-3.5" />
                      Marcar leídas
                    </button>
                  </div>
                  {history.length === 0 ? (
                    <p className="py-6 text-center text-xs text-[var(--ink-secondary)]">Sin disparos todavía.</p>
                  ) : (
                    <ul className="divide-y divide-[var(--border-hairline)] rounded-xl border border-[var(--border-hairline)]">
                      {history.map((e) => (
                        <li key={e.id} className={`px-3 py-2 ${e.read ? "" : "bg-[var(--brand-soft)]"}`}>
                          <div className="flex items-start justify-between gap-2">
                            <span className="text-xs font-semibold text-[var(--ink-primary)]">{e.ruleSummary}</span>
                            <span className="shrink-0 font-mono text-[0.66rem] text-[var(--ink-muted)]">
                              {formatDateAR(e.triggeredAt.slice(0, 10))} {formatTimeAR(e.triggeredAt)}
                            </span>
                          </div>
                          <div className="font-mono text-[0.6875rem] tabular-nums text-[var(--ink-secondary)]">
                            Observado {fmtValue(e.observedValue, e.unit)} · umbral {fmtValue(e.threshold, e.unit)}
                          </div>
                          {e.qualityNote && <p className="text-[0.66rem] text-[var(--signal-warn)]">{e.qualityNote}</p>}
                        </li>
                      ))}
                    </ul>
                  )}
                </>
              )}
            </div>
          </aside>
        </div>,
        document.body
      )}
    </>
  );
}
