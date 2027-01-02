"use client";

import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { RefreshCw, RotateCcw, Scissors } from "lucide-react";
import type {
  BondCatalogItem,
  BondValuation,
  CaucionRates,
  CouponCutFlow,
  CurveCalibrationReport,
  CostProfileId,
  MarketQuote,
  SignalThresholds,
  SwitchSimulationResult,
} from "@/types/turbonos";
import type { SettlementSpreadResponse } from "@/app/api/settlement-spreads/route";
import { COST_PROFILES, oneWayCostBps } from "@/engine/executionEngine";
import { formatDateAR, formatMoney, formatNumberAR, formatPct } from "@/lib/format";
import {
  computeCouponCut,
  firstBusinessDayOnOrAfter,
  getCouponCutoffStatus,
  legStatusLabel,
} from "@/engine/couponCutEngine";
import { getTodayBuenosAiresISO } from "@/engine/dcfEngine";
import { addArgBusinessDays, isArgBusinessDay, isTradingOnlyDay } from "@/lib/calendarAR";
import {
  buildPreTradeChecklist,
  calendarDaysToNextBusinessDay,
  computeCiVs24,
  computeCiVs24Breakevens,
  resolveCiVs24CutCashflow,
  type ChecklistStatus,
  type SignalStatus,
  type StrategySignal,
} from "@/engine/decisionEngine";
import { CaucionTakerBreakdown, CaucionTakerMarginField, useCaucionTakerMargin } from "./CaucionTakerMargin";
import { NumericInput } from "./NumericInput";
import { CouponCutoffBadge } from "./CouponCut";
import { SignalThresholdsEditor } from "./SignalThresholdsEditor";
import { HeldMark, HeldTextMark, useHeldSuffix } from "./HeldMark";
import { InfoTip } from "./InfoTip";
import { UNTESTED_HELP, UntestedMark } from "./UntestedMark";
import { OPTION_ON } from "./segmented";

const cardClass =
  "rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-panel)] p-4 shadow-[0_1px_2px_rgba(15,23,42,0.03)]";


const SIGNAL_STATUS_STYLE: Record<SignalStatus, { dot: string; label: string; chip: string }> = {
  go: {
    dot: "bg-[var(--signal-pos)]",
    label: "Activa",
    chip: "border-[var(--signal-pos)] bg-[var(--signal-pos-soft)] text-[var(--signal-pos)]",
  },
  watch: {
    dot: "bg-[var(--signal-warn)]",
    label: "Vigilar",
    chip: "border-[var(--signal-warn)] bg-[var(--signal-warn-soft)] text-[var(--signal-warn)]",
  },
  off: {
    dot: "bg-[var(--ink-muted)]",
    label: "No aplica",
    chip: "border-[var(--border-hairline)] bg-[var(--surface-subtle)] text-[var(--ink-secondary)]",
  },
  nodata: {
    dot: "bg-[var(--border-strong)]",
    label: "Sin datos",
    chip: "border-[var(--border-hairline)] bg-[var(--surface-panel)] text-[var(--ink-muted)]",
  },
};

const STATUS_ORDER: Record<SignalStatus, number> = { go: 0, watch: 1, off: 2, nodata: 3 };

// ---------------------------------------------------------------------------
// Semáforo
// ---------------------------------------------------------------------------

export function StrategySignalsBoard({
  signals,
  thresholdOverrides = {},
  evidence = {},
}: {
  signals: StrategySignal[];
  thresholdOverrides?: Partial<SignalThresholds>;
  /** Prueba histórica de la regla, por id de señal. La que no figura acá se marca «Sin probar». */
  evidence?: Record<string, ReactNode>;
}) {
  const sorted = [...signals].sort((a, b) => STATUS_ORDER[a.status] - STATUS_ORDER[b.status]);
  const active = signals.filter((s) => s.status === "go").length;
  const watch = signals.filter((s) => s.status === "watch").length;
  const tested = signals.filter((s) => evidence[s.id]).length;

  return (
    <section className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-panel)] p-4 shadow-[var(--shadow-card)]">
      <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
        <div>
          <div className="flex items-center gap-0.5">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--ink-primary)]">
              Semáforo de estrategias
            </h3>
            <InfoTip label="Semáforo de estrategias">
              Cada estrategia con su ratio gatillo calculado en vivo. Es una guía para decidir qué mirar, no una
              recomendación de inversión.
              <span className="mt-1 block">{UNTESTED_HELP}</span>
            </InfoTip>
          </div>
          <p className="mt-0.5 text-[0.6875rem] text-[var(--ink-secondary)]">
            {active} activas y {watch} para vigilar. Con prueba histórica: {tested} de {signals.length}.
          </p>
        </div>
        <SignalThresholdsEditor overrides={thresholdOverrides} />
      </div>
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        {sorted.map((s) => {
          const st = SIGNAL_STATUS_STYLE[s.status];
          return (
            <article key={s.id} className="rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-subtle)] p-3">
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${st.dot}`} />
                  <h4 className="text-xs font-bold text-[var(--ink-primary)]">{s.name}</h4>
                  <InfoTip label={`Gatillo, horizonte y riesgo de ${s.name}`}>
                    <span className="block"><strong>Gatillo:</strong> {s.trigger}</span>
                    <span className="mt-1 block"><strong>Horizonte:</strong> {s.horizon}</span>
                    <span className="mt-1 block"><strong>Riesgo:</strong> {s.risk}</span>
                  </InfoTip>
                </div>
                <span className={`shrink-0 rounded-md border px-1.5 py-0.5 text-[0.625rem] font-semibold ${st.chip}`}>
                  {st.label}
                </span>
              </div>
              <div className="mt-1.5 font-mono text-[0.6875rem] text-[var(--ink-primary)]">{s.metric}</div>
              <p className="mt-1 text-[0.6875rem] text-[var(--ink-secondary)]">{s.action}</p>
              {s.qualityNote && (
                <p className="mt-1 rounded border border-[var(--signal-warn)] bg-[var(--signal-warn-soft)] px-1.5 py-1 text-[0.6875rem] text-[var(--signal-warn)]">
                  Señal en espera: {s.qualityNote}
                </p>
              )}
              <div className="mt-1.5 flex flex-wrap items-center gap-1.5 font-mono text-[0.625rem] text-[var(--ink-secondary)]">
                <span>Regla: {s.appliedThresholdLabel}</span>
                {s.isCustomThreshold && (
                  <span className="rounded border border-[var(--brand-accent)] px-1 font-sans text-[0.625rem] font-semibold text-[var(--brand-accent)]">
                    Personalizado
                  </span>
                )}
                {!evidence[s.id] && <UntestedMark />}
                <HeldTextMark text={`${s.metric} ${s.action}`} />
              </div>
              {evidence[s.id]}
              <div className="mt-1 text-[0.625rem] uppercase tracking-wider text-[var(--ink-muted)]">{s.family}</div>
            </article>
          );
        })}
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------
// Checklist pre-operación
// ---------------------------------------------------------------------------

const CHECK_STYLE: Record<ChecklistStatus, { icon: string; tone: string }> = {
  ok: { icon: "✓", tone: "text-[var(--signal-pos)] bg-[var(--signal-pos-soft)] border-[var(--border-strong)]" },
  warn: { icon: "!", tone: "text-[var(--signal-warn)] bg-[var(--signal-warn-soft)] border-[var(--border-strong)]" },
  fail: { icon: "✕", tone: "text-[var(--signal-neg)] bg-[var(--signal-neg-soft)] border-[var(--border-strong)]" },
  manual: { icon: "?", tone: "text-[var(--ink-secondary)] bg-[var(--surface-subtle)] border-[var(--border-hairline)]" },
};

export function PreTradeChecklist({
  result,
  sellVal,
  buyVal,
  canjePct,
  fxMep,
  curveCalibration,
}: {
  result: SwitchSimulationResult;
  sellVal: BondValuation;
  buyVal: BondValuation;
  canjePct: number | null;
  fxMep?: number | null;
  /** Calibración de las curvas de descuento (avisa si están degradadas). */
  curveCalibration?: { ars?: CurveCalibrationReport; usd?: CurveCalibrationReport };
}) {
  const [confirmed, setConfirmed] = useState<Record<string, boolean>>({});
  const items = useMemo(
    () =>
      buildPreTradeChecklist({
        result,
        sellVal,
        buyVal,
        canjePct,
        fxMep,
        curveCalibration,
      }),
    [result, sellVal, buyVal, canjePct, fxMep, curveCalibration]
  );

  const fails = items.filter((i) => i.status === "fail").length;
  const warns = items.filter((i) => i.status === "warn").length;
  const pendingManual = items.filter((i) => i.status === "manual" && !confirmed[i.id]).length;

  const verdict =
    fails > 0
      ? { text: `${fails} bloqueante${fails > 1 ? "s" : ""}: no ejecutar así`, tone: "text-[var(--signal-neg)]" }
      : warns > 0 || pendingManual > 0
        ? {
            text: `${warns} advertencia${warns === 1 ? "" : "s"} y ${pendingManual} verificación${pendingManual === 1 ? "" : "es"} pendiente${pendingManual === 1 ? "" : "s"}`,
            tone: "text-[var(--signal-warn)]",
          }
        : { text: "Todo verificado", tone: "text-[var(--signal-pos)]" };

  return (
    <section className={cardClass}>
      <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
        <div>
          <div className="flex items-center gap-0.5">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--ink-secondary)]">
              Checklist pre-operación
            </h3>
            <InfoTip label="Checklist pre-operación">Se revisa solo lo que la app puede medir; lo demás lo confirmás vos.</InfoTip>
          </div>
        </div>
        <span className={`text-xs font-semibold ${verdict.tone}`}>{verdict.text}</span>
      </div>
      <ul className="space-y-2">
        {items.map((it) => {
          const st = CHECK_STYLE[it.status];
          const isConfirmed = it.status === "manual" && confirmed[it.id];
          return (
            <li key={it.id} className="flex items-start gap-2.5 text-xs">
              {it.status === "manual" ? (
                <input
                  type="checkbox"
                  checked={!!confirmed[it.id]}
                  onChange={(e) => setConfirmed((prev) => ({ ...prev, [it.id]: e.target.checked }))}
                  aria-label={it.question}
                  className="mt-0.5 h-4 w-4 shrink-0 cursor-pointer accent-[var(--signal-pos)]"
                />
              ) : (
                <span
                  className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded border font-mono text-[0.625rem] font-bold ${st.tone}`}
                >
                  {st.icon}
                </span>
              )}
              <div>
                <div className={`font-semibold ${isConfirmed ? "text-[var(--ink-muted)] line-through" : "text-[var(--ink-primary)]"}`}>
                  {it.question}
                </div>
                <div className="text-[0.6875rem] text-[var(--ink-muted)]">{it.detail}</div>
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

// ---------------------------------------------------------------------------
// Contado Inmediato vs 24 hs
// ---------------------------------------------------------------------------

const COST_PRESETS: Array<{ id: string; label: string; costPerLegPct: number }> = [
  { id: "inst", label: "Institucional (Simultáneas)", costPerLegPct: 0.02 },
  ...(Object.entries(COST_PROFILES) as Array<[CostProfileId, (typeof COST_PROFILES)[CostProfileId]]>)
    .filter(([id]) => id !== "institucional")
    .map(([id, p]) => ({
      id,
      label: p.label,
      costPerLegPct: oneWayCostBps({ ...p, shortBorrowTnaPct: 0, shortHorizonDays: 1 }) / 100,
    })),
];

/** Costo de referencia de la caución (arancel + derechos), en pp de TNA. Editable en el panel. */
const CI_SOURCE_LABEL: Record<string, string> = {
  primary: "Primary",
  iol: "IOL",
  bymadata: "BYMA",
  data912: "Data912",
};

const DEFAULT_CAUCION_COST_TNA_PCT = 0.5;

function pickLegPrice(
  q: { bid?: number | null; ask?: number | null; last?: number | null; mid?: number | null } | null | undefined,
  side: "bid" | "ask"
): number | null {
  if (!q) return null;
  const order: Array<"bid" | "ask" | "last" | "mid"> =
    side === "ask" ? ["ask", "last", "mid", "bid"] : ["bid", "last", "mid", "ask"];
  for (const key of order) {
    const val = q[key];
    if (typeof val === "number" && Number.isFinite(val) && val > 0) return val;
  }
  return null;
}

function cutoffTooltip(flows: CouponCutFlow[]): string {
  return flows
    .map((f) => {
      const amount =
        f.total !== null && f.currency !== null
          ? `${f.isProjected ? "≈ " : ""}${f.currency === "USD" ? "USD" : "$"} ${formatNumberAR(f.total, 2)} c/100 VN`
          : "monto sin proyectar";
      return `Registro ${formatDateAR(f.recordDate)} · pago ${formatDateAR(f.adjustedPaymentDate)} · excluido ${amount}`;
    })
    .join("\n");
}

export function CiVs24Calculator({
  catalog = [],
  valuations = [],
  quotes = {},
  caucion1dTna,
  caucion7dTna,
  caucionSource = null,
  defaultCostPerLegPct = 0.02,
}: {
  catalog?: BondCatalogItem[];
  /** Valuaciones del catálogo: aportan el flujo cortado proyectado (CER, TAMAR, DL). */
  valuations?: BondValuation[];
  quotes?: Record<string, MarketQuote>;
  caucion1dTna: number | null;
  caucion7dTna: number | null;
  caucionSource?: CaucionRates["source"] | null;
  /** Costo por punta del perfil de costos activo (en %). */
  defaultCostPerLegPct?: number;
}) {
  const todayISO = getTodayBuenosAiresISO();
  const autoDays = calendarDaysToNextBusinessDay(todayISO, isArgBusinessDay);
  const only24 = isTradingOnlyDay(todayISO);

  const selectableBonds = useMemo(() => {
    return catalog
      .filter((b) => {
        const q = quotes[b.ticker];
        return pickLegPrice(q, "bid") !== null;
      })
      .sort((a, b) => a.ticker.localeCompare(b.ticker));
  }, [catalog, quotes]);

  const topLiquidTickers = useMemo(() => {
    const preferred = ["AL30", "GD30", "AE38", "GD35", "AL35", "S29E7"];
    const byVol = [...selectableBonds].sort(
      (a, b) => (quotes[b.ticker]?.volume ?? 0) - (quotes[a.ticker]?.volume ?? 0)
    );
    const ordered: string[] = [];
    for (const tk of preferred) {
      if (selectableBonds.some((b) => b.ticker === tk) && !ordered.includes(tk)) {
        ordered.push(tk);
      }
    }
    for (const b of byVol) {
      if (ordered.length >= 6) break;
      if (!ordered.includes(b.ticker)) ordered.push(b.ticker);
    }
    return ordered;
  }, [selectableBonds, quotes]);

  const defaultTicker = useMemo(() => {
    if (selectableBonds.some((b) => b.ticker === "AL30")) return "AL30";
    return topLiquidTickers[0] ?? selectableBonds[0]?.ticker ?? "AL30";
  }, [selectableBonds, topLiquidTickers]);

  const [selectedTickerOverride, setSelectedTickerOverride] = useState<string | null>(null);
  const selectedTicker =
    selectedTickerOverride &&
    selectableBonds.some((b) => b.ticker === selectedTickerOverride)
      ? selectedTickerOverride
      : defaultTicker;

  const [priceCIOverride, setPriceCIOverride] = useState<number | undefined>(undefined);
  const [price24Override, setPrice24Override] = useState<number | undefined>(undefined);
  const [days, setDays] = useState<number | undefined>(autoDays);
  const [costPerLegPct, setCostPerLegPct] = useState<number>(
    Number(defaultCostPerLegPct.toFixed(4))
  );
  const defaultCaucion = caucion1dTna ?? caucion7dTna ?? null;
  const [caucionOverride, setCaucionOverride] = useState<number | undefined>(undefined);
  const caucionTna = caucionOverride ?? defaultCaucion;
  const takerMarginPct = useCaucionTakerMargin();
  const [caucionCostTna, setCaucionCostTna] = useState<number>(DEFAULT_CAUCION_COST_TNA_PCT);

  const [settlementFeed, setSettlementFeed] = useState<SettlementSpreadResponse | null>(null);
  const [isRefreshingFeed, setIsRefreshingFeed] = useState(false);

  const loadSettlementSpread = useCallback(async (ticker: string) => {
    setIsRefreshingFeed(true);
    try {
      const res = await fetch(
        `/api/settlement-spreads?ticker=${encodeURIComponent(ticker)}`,
        { cache: "no-store" }
      );
      if (!res.ok) return;
      const data = (await res.json()) as SettlementSpreadResponse;
      setSettlementFeed(data);
    } catch {
      // Mantiene el precio de 24 hs de la app + paridad teórica
    } finally {
      setIsRefreshingFeed(false);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    const fetchSpread = async () => {
      try {
        const res = await fetch(
          `/api/settlement-spreads?ticker=${encodeURIComponent(selectedTicker)}`,
          { cache: "no-store" }
        );
        if (!res.ok || cancelled) return;
        const data = (await res.json()) as SettlementSpreadResponse;
        if (!cancelled) setSettlementFeed(data);
      } catch {
        // Mantiene el precio de 24 hs de la app + paridad teórica
      }
    };
    void fetchSpread();
    return () => {
      cancelled = true;
    };
  }, [selectedTicker]);

  const heldSuffix = useHeldSuffix();
  const handleSelectTicker = (ticker: string) => {
    setSelectedTickerOverride(ticker);
    setPriceCIOverride(undefined);
    setPrice24Override(undefined);
  };

  const activeFeed =
    settlementFeed?.ticker === selectedTicker ? settlementFeed : null;
  const liveQuote24 = quotes[selectedTicker] ?? null;
  const source24 = CI_SOURCE_LABEL[liveQuote24?.quoteSource ?? ""];

  const market24Price = useMemo(
    () =>
      pickLegPrice(activeFeed?.t24, "bid") ??
      pickLegPrice(liveQuote24, "bid") ??
      undefined,
    [activeFeed, liveQuote24]
  );

  const marketCIPrice = useMemo(
    () =>
      activeFeed?.hasLiveCI ? (pickLegPrice(activeFeed.ci, "ask") ?? undefined) : undefined,
    [activeFeed]
  );

  const effectivePrice24 = price24Override ?? market24Price;

  // Puntas de la operación inversa (vender CI al bid / recomprar 24 hs al ask).
  // Con precios cargados a mano se usa el mismo par en ambas direcciones.
  const marketCIBid = useMemo(
    () =>
      activeFeed?.hasLiveCI ? (pickLegPrice(activeFeed.ci, "bid") ?? undefined) : undefined,
    [activeFeed]
  );
  const market24Ask = useMemo(
    () =>
      pickLegPrice(activeFeed?.t24, "ask") ?? pickLegPrice(liveQuote24, "ask") ?? undefined,
    [activeFeed, liveQuote24]
  );

  // Corte de cupón: si CI cobra un flujo que 24 hs ya no cobra, C_cut se suma al precio 24 hs.
  const selectedBond = useMemo(
    () => catalog.find((b) => b.ticker === selectedTicker) ?? null,
    [catalog, selectedTicker]
  );
  const selectedValuation = useMemo(
    () => valuations.find((v) => v.bond.ticker === selectedTicker) ?? null,
    [valuations, selectedTicker]
  );
  const couponCut = useMemo(
    () => (selectedBond ? computeCouponCut(selectedBond, todayISO, { projectedFlows: selectedValuation ? [...selectedValuation.projectedFlows, ...(selectedValuation.exCouponFlows ?? [])] : undefined }) : null),
    [selectedBond, selectedValuation, todayISO]
  );
  const cutoff = useMemo(() => {
    if (selectedValuation?.couponCutoff) return selectedValuation.couponCutoff;
    if (!selectedBond) return null;
    const ciDate = firstBusinessDayOnOrAfter(todayISO);
    return getCouponCutoffStatus(selectedBond, ciDate, ciDate, addArgBusinessDays(ciDate, 1));
  }, [selectedValuation, selectedBond, todayISO]);
  const fxArsPerUsd = useMemo(() => {
    const mep = selectedBond?.tickerMEP;
    if (!mep || !effectivePrice24) return null;
    const usd24 = pickLegPrice(quotes[mep], "bid");
    return usd24 && usd24 > 0 ? effectivePrice24 / usd24 : null;
  }, [selectedBond, effectivePrice24, quotes]);
  const cutInfo = useMemo(
    () => resolveCiVs24CutCashflow({ cutoff, priceCurrency: "ARS", fxArsPerUsd }),
    [cutoff, fxArsPerUsd]
  );
  const isSplitDay = cutInfo.hasCouponCutoff;
  const cutAdj = cutInfo.cutCashflow ?? 0;

  const breakevens = useMemo(
    () =>
      effectivePrice24 && days && caucionTna !== null
        ? computeCiVs24Breakevens({
            price24: effectivePrice24,
            days,
            costPerLegPct,
            caucionTnaPct: caucionTna,
            caucionCostTnaPct: caucionCostTna,
            caucionTakerMarginPct: takerMarginPct,
            cutCashflow: cutAdj,
          })
        : null,
    [effectivePrice24, days, costPerLegPct, caucionTna, caucionCostTna, takerMarginPct, cutAdj]
  );

  const effectivePriceCI =
    priceCIOverride ??
    marketCIPrice ??
    (breakevens ? Number(breakevens.parityPriceCI.toFixed(2)) : undefined);

  const hasManualOverride =
    priceCIOverride !== undefined || price24Override !== undefined;
  const reverseCIBid = hasManualOverride ? undefined : marketCIBid;
  const reverse24Ask = hasManualOverride ? undefined : market24Ask;

  const res = useMemo(
    () =>
      effectivePriceCI && effectivePrice24 && days
        ? computeCiVs24({
            priceCI: effectivePriceCI,
            price24: effectivePrice24,
            days,
            costPerLegPct,
            caucionTnaPct: caucionTna,
            caucionCostTnaPct: caucionCostTna,
            caucionTakerMarginPct: takerMarginPct,
            priceCIBid: reverseCIBid,
            price24Ask: reverse24Ask,
            hasCouponCutoff: cutInfo.hasCouponCutoff,
            cutCashflow: cutInfo.cutCashflow,
          })
        : null,
    [effectivePriceCI, effectivePrice24, days, costPerLegPct, caucionTna, caucionCostTna, takerMarginPct, reverseCIBid, reverse24Ask, cutInfo]
  );

  const presetRows = useMemo(
    () =>
      effectivePriceCI && effectivePrice24 && days
        ? COST_PRESETS.map((p) => ({
            ...p,
            r: computeCiVs24({
              priceCI: effectivePriceCI,
              price24: effectivePrice24,
              days,
              costPerLegPct: p.costPerLegPct,
              caucionTnaPct: caucionTna,
              caucionCostTnaPct: caucionCostTna,
              caucionTakerMarginPct: takerMarginPct,
              priceCIBid: reverseCIBid,
              price24Ask: reverse24Ask,
              hasCouponCutoff: cutInfo.hasCouponCutoff,
              cutCashflow: cutInfo.cutCashflow,
            }),
          }))
        : [],
    [effectivePriceCI, effectivePrice24, days, caucionTna, caucionCostTna, takerMarginPct, reverseCIBid, reverse24Ask, cutInfo]
  );

  const hasLiveCI = marketCIPrice !== undefined;

  return (
    <section className={cardClass}>
      <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
        <div>
          <div className="flex items-center gap-0.5">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--ink-secondary)]">
              Arbitraje de plazos: Contado Inmediato vs 24 hs
            </h3>
            <InfoTip label="Arbitraje de plazos">
              <p>
                Elegí un bono para cargar automáticamente su precio de mercado en 24 hs (y CI si el
                libro está abierto en Primary, IOL o BYMA). Comprás CI al ask y vendés 24 hs al bid; CI cierra a las 16 hs.
              </p>
              <p className="mt-1.5">
                El mismo arbitraje que le deja tasa a una mesa institucional puede perder plata con costos
                minoristas. Hoy {autoDays === 1 ? "es 1 día corrido" : `son ${autoDays} días corridos`} hasta T+1.
              </p>
            </InfoTip>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {hasLiveCI ? (
            <span className="rounded-full border border-[var(--border-strong)] bg-[var(--signal-pos-soft)] px-2.5 py-0.5 font-mono text-[0.625rem] font-semibold text-[var(--signal-pos)]">
              CI + 24 hs en vivo ({CI_SOURCE_LABEL[activeFeed?.source ?? ""] ?? "BYMA"})
            </span>
          ) : (
            <span
              title={
                only24
                  ? "Hoy BYMA negocia y no liquida: no hay Contado Inmediato ni caución."
                  : "Ninguna fuente devolvió puntas de CI en este horario (CI opera de 11 a 16 hs)."
              }
              className="rounded-full border border-[var(--border-strong)] bg-[var(--signal-warn-soft)] px-2.5 py-0.5 font-mono text-[0.625rem] font-semibold text-[var(--signal-warn)]"
            >
              24 hs{source24 ? ` (${source24})` : ""} · {only24 ? "hoy no se opera CI" : "CI en paridad teórica"}
            </span>
          )}
          <button
            id="btn-ci24-refresh"
            type="button"
            onClick={() => void loadSettlementSpread(selectedTicker)}
            disabled={isRefreshingFeed}
            title="Reconsultar puntas CI / 24 hs"
            className="inline-flex items-center gap-1 rounded-md border border-[var(--border-hairline)] bg-[var(--surface-panel)] px-2 py-1 text-[0.6875rem] font-medium text-[var(--ink-secondary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`h-3 w-3 ${isRefreshingFeed ? "motion-safe:animate-spin" : ""}`} />
            Actualizar
          </button>
        </div>
      </div>

      {/* Estado de corte de cupón por plazo */}
      {couponCut && (
        <div
          id="ci24-coupon-cut"
          className={`mb-3 rounded-lg border px-3 py-2 text-[0.6875rem] text-[var(--ink-secondary)] ${
            isSplitDay
              ? "border-[var(--signal-neg)] bg-[var(--signal-neg-soft)]"
              : couponCut.phase === "far"
                ? "border-[var(--border-hairline)] bg-[var(--surface-panel)]"
                : "border-[var(--signal-warn)] bg-[var(--signal-warn-soft)]"
          }`}
        >
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            {isSplitDay ? (
              <CouponCutoffBadge kind="cuts_today" title={cutoffTooltip(cutInfo.cutFlows)} />
            ) : cutoff?.status === "EX_COUPON_BOTH" ? (
              <CouponCutoffBadge kind="ex_both" title={cutoffTooltip(cutoff.cutFlows)} />
            ) : null}
            <span className="inline-flex items-center gap-1 font-semibold text-[var(--ink-primary)]">
              <Scissors className="h-3 w-3" aria-hidden />
              {selectedTicker} · pago {formatDateAR(couponCut.paymentDate)} · registro {formatDateAR(couponCut.recordDate)}
            </span>
            <span className="font-mono">
              CI:{" "}
              <strong className={couponCut.ci.status === "cum" ? "text-[var(--signal-pos)]" : "text-[var(--signal-neg)]"}>
                {legStatusLabel(couponCut.ci.status, couponCut.includesAmortization)}
              </strong>
            </span>
            <span className="font-mono">
              24 hs:{" "}
              <strong className={couponCut.h24.status === "cum" ? "text-[var(--signal-pos)]" : "text-[var(--signal-neg)]"}>
                {legStatusLabel(couponCut.h24.status, couponCut.includesAmortization)}
              </strong>
            </span>
            {couponCut.phase !== "far" && couponCut.phase !== "split" && (
              <span>
                Último día con {couponCut.includesAmortization ? "pago" : "cupón"}: 24 hs{" "}
                {formatDateAR(couponCut.h24.lastCumTradeDate)} · CI {formatDateAR(couponCut.ci.lastCumTradeDate)}
              </span>
            )}
          </div>
          {isSplitDay && (
            <div className="mt-1.5 space-y-1">
              <p>
                Hoy CI todavía cobra el {couponCut.includesAmortization ? "pago" : "cupón"} y 24 hs no. La tasa
                implícita suma ese flujo al precio de 24 hs:
              </p>
              <p className="font-mono text-[var(--ink-primary)]">
                TNA = ((P24 + C<sub>corte</sub>) / P<sub>CI</sub> − 1) × 365 / {days ?? autoDays}
                {cutInfo.cutCashflow !== null && (
                  <>
                    {" "}· C<sub>corte</sub> = {formatMoney(cutInfo.cutCashflow, "ARS")} c/100 VN
                    {cutInfo.interest !== null && cutInfo.amortization !== null && cutInfo.amortization > 0
                      ? ` (renta ${formatNumberAR(cutInfo.interest, 2)} + amort. ${formatNumberAR(cutInfo.amortization, 2)})`
                      : ""}
                    {cutInfo.fxApplied !== null ? ` · TC implícito ${formatNumberAR(cutInfo.fxApplied, 2)}` : ""}
                    {cutInfo.isProjected ? " · proyectado" : ""}
                  </>
                )}
              </p>
              <p className="text-[var(--signal-warn)]">
                {cutInfo.cutCashflow !== null
                  ? "El arbitraje incluye cobro de renta/amortización y riesgo de acreditación/tipo de cambio."
                  : "No se pudo proyectar o convertir el flujo cortado: no hay señal de arbitraje de tasa."}
              </p>
            </div>
          )}
        </div>
      )}

      {/* Selector de bono y accesos rápidos */}
      <div className="mb-3 flex flex-col gap-2 rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-subtle)] p-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
          <label htmlFor="ci24-bond-select" className="text-[0.625rem] font-semibold uppercase tracking-wider text-[var(--ink-muted)]">
            Bono (ARS)
          </label>
          <select
            id="ci24-bond-select"
            value={selectedTicker}
            onChange={(e) => handleSelectTicker(e.target.value)}
            className="min-w-[15rem] max-w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-panel)] px-2.5 py-1.5 font-mono text-xs font-semibold text-[var(--ink-primary)] outline-none focus:border-[var(--brand-accent)] cursor-pointer"
          >
            {selectableBonds.length === 0 ? (
              <option value={selectedTicker}>{selectedTicker} (cargando precios…)</option>
            ) : (
              selectableBonds.map((b) => {
                const bid = pickLegPrice(quotes[b.ticker], "bid");
                return (
                  <option key={b.ticker} value={b.ticker}>
                    {b.ticker} · {b.name.slice(0, 34)} ({formatMoney(bid, "ARS")}){heldSuffix(b.ticker, selectedTicker)}
                  </option>
                );
              })
            )}
          </select>
          <HeldMark ticker={selectedTicker} />
          {hasManualOverride && (
            <button
              id="btn-ci24-reset-market"
              type="button"
              onClick={() => {
                setPriceCIOverride(undefined);
                setPrice24Override(undefined);
              }}
              className="inline-flex items-center gap-1 rounded-md border border-[var(--border-hairline)] bg-[var(--surface-panel)] px-2 py-1 text-[0.6875rem] font-medium text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] cursor-pointer"
            >
              <RotateCcw className="h-3 w-3" />
              Usar mercado
            </button>
          )}
        </div>

        {topLiquidTickers.length > 0 && (
          <div className="flex flex-wrap items-center gap-1">
            {topLiquidTickers.map((tk) => {
              const active = tk === selectedTicker;
              return (
                <button
                  key={tk}
                  id={`ci24-chip-${tk}`}
                  type="button"
                  onClick={() => handleSelectTicker(tk)}
                  className={`rounded-md px-2 py-1 font-mono text-[0.6875rem] font-semibold transition-colors cursor-pointer ${
                    active
                      ? OPTION_ON
                      : "border border-[var(--border-hairline)] bg-[var(--surface-panel)] text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]"
                  }`}
                >
                  {tk}
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* Inputs editables */}
      <div className="grid grid-cols-2 gap-3 text-xs sm:grid-cols-4 lg:grid-cols-7">
        <label className="space-y-1">
          <span className="flex items-center justify-between text-[0.625rem] uppercase text-[var(--ink-muted)]">
            <span>Precio CI (ask)</span>
            {priceCIOverride !== undefined && (
              <span className="font-semibold text-[var(--signal-warn)]">Manual</span>
            )}
          </span>
          <NumericInput
            value={effectivePriceCI}
            onChange={setPriceCIOverride}
            ariaLabel="Precio Contado Inmediato"
          />
        </label>
        <label className="space-y-1">
          <span className="flex items-center justify-between text-[0.625rem] uppercase text-[var(--ink-muted)]">
            <span>Precio 24 hs (bid)</span>
            {price24Override !== undefined && (
              <span className="font-semibold text-[var(--signal-warn)]">Manual</span>
            )}
          </span>
          <NumericInput
            value={effectivePrice24}
            onChange={setPrice24Override}
            ariaLabel="Precio 24 horas"
          />
        </label>
        <label className="space-y-1">
          <span className="text-[0.625rem] uppercase text-[var(--ink-muted)]">Días corridos</span>
          <NumericInput value={days} onChange={setDays} decimals={0} min={1} ariaLabel="Días corridos" />
        </label>
        <label className="space-y-1">
          <span className="text-[0.625rem] uppercase text-[var(--ink-muted)]">Colocadora TNA</span>
          <NumericInput
            value={caucionTna ?? undefined}
            onChange={setCaucionOverride}
            decimals={2}
            suffix="%"
            ariaLabel="Caución colocadora TNA"
          />
        </label>
        <CaucionTakerMarginField value={takerMarginPct} />
        <label className="space-y-1">
          <span className="text-[0.625rem] uppercase text-[var(--ink-muted)]">Costo por punta</span>
          <NumericInput
            value={costPerLegPct}
            onChange={(v) => v !== undefined && setCostPerLegPct(v)}
            decimals={3}
            suffix="%"
            ariaLabel="Costo por punta"
          />
        </label>
        <label className="space-y-1" title="Arancel del broker y derechos de mercado de la caución, en puntos de TNA: tomar cuesta tomadora + costo y colocar rinde colocadora − costo.">
          <span className="text-[0.625rem] uppercase text-[var(--ink-muted)]">Costo caución</span>
          <NumericInput
            value={caucionCostTna}
            onChange={(v) => v !== undefined && v >= 0 && setCaucionCostTna(v)}
            decimals={2}
            suffix="pp"
            ariaLabel="Costo caución en puntos de TNA"
          />
        </label>
      </div>

      {caucionTna !== null && (
        <CaucionTakerBreakdown
          placementTnaPct={caucionTna}
          takerMarginPct={takerMarginPct}
          source={caucionOverride === undefined ? caucionSource : null}
        />
      )}

      {/* Puntas de equilibrio CI */}
      {breakevens && (
        <div className="mt-3 grid grid-cols-1 gap-2 rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-subtle)] p-2.5 text-[0.6875rem] sm:grid-cols-3">
          <div className="flex items-baseline justify-between gap-2 sm:flex-col sm:gap-0.5">
            <span className="text-[0.625rem] uppercase tracking-wider text-[var(--ink-muted)]">
              Comprar CI conviene debajo de
            </span>
            <span className="font-mono text-xs font-bold text-[var(--signal-pos)]">
              {formatMoney(breakevens.maxBuyPriceCI, "ARS")}
            </span>
          </div>
          <div className="flex items-baseline justify-between gap-2 sm:flex-col sm:gap-0.5">
            <span className="text-[0.625rem] uppercase tracking-wider text-[var(--ink-muted)]">
              Vender CI conviene arriba de
            </span>
            <span className="font-mono text-xs font-bold text-[var(--signal-neg)]">
              {formatMoney(breakevens.minSellPriceCI, "ARS")}
            </span>
          </div>
          <div className="flex items-baseline justify-between gap-2 sm:flex-col sm:gap-0.5">
            <span className="text-[0.625rem] uppercase tracking-wider text-[var(--ink-muted)]">
              24 hs mercado ({selectedTicker})
            </span>
            <span className="font-mono text-[0.6875rem] font-medium text-[var(--ink-secondary)]">
              B {formatMoney(liveQuote24?.bid ?? null, "ARS")} · A{" "}
              {formatMoney(liveQuote24?.ask ?? null, "ARS")} · Ú{" "}
              {formatMoney(liveQuote24?.last ?? null, "ARS")}
            </span>
          </div>
        </div>
      )}

      {res && (
        <div className="mt-3 grid grid-cols-2 gap-2.5 text-xs sm:grid-cols-4">
          <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-subtle)] p-2.5">
            <div className="text-[0.625rem] uppercase text-[var(--ink-muted)]">TNA bruta</div>
            <div className="mt-0.5 font-mono text-base font-bold text-[var(--ink-primary)]">{formatPct(res.grossTnaPct, 2)}</div>
          </div>
          <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-subtle)] p-2.5">
            <div className="text-[0.625rem] uppercase text-[var(--ink-muted)]">TNA neta</div>
            <div className="mt-0.5 font-mono text-base font-bold text-[var(--ink-primary)]">{formatPct(res.netTnaPct, 2)}</div>
          </div>
          <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-subtle)] p-2.5">
            <div className="text-[0.625rem] uppercase text-[var(--ink-muted)]">vs caución</div>
            <div
              className={`mt-0.5 font-mono text-base font-bold ${(res.spreadVsCaucionBps ?? 0) > 0 ? "text-[var(--signal-pos)]" : "text-[var(--signal-neg)]"}`}
            >
              {res.spreadVsCaucionBps !== null
                ? `${res.spreadVsCaucionBps > 0 ? "+" : ""}${Math.round(res.spreadVsCaucionBps)} pb`
                : "—"}
            </div>
          </div>
          <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-subtle)] p-2.5">
            <div className="text-[0.625rem] uppercase text-[var(--ink-muted)]">Qué hacer</div>
            <div className="mt-0.5 text-[0.6875rem] font-semibold text-[var(--ink-primary)]">
              {res.cutoffUnresolved
                ? "Sin señal: falta el flujo cortado"
                : res.direction === "buy_ci"
                ? "Comprar CI, vender 24 hs y fondear con caución"
                : res.direction === "sell_ci"
                  ? "Vender CI, recomprar 24 hs y colocar en caución"
                  : res.caucionTnaPct === null
                    ? "Cargá la caución"
                    : "No hay arbitraje después de costos"}
            </div>
          </div>
        </div>
      )}

      {presetRows.length > 0 && (
        <div className="mt-4 overflow-x-auto">
          <table className="w-full border-collapse text-xs">
            <thead>
              <tr className="border-b border-[var(--border-hairline)] bg-[var(--surface-subtle)] text-[0.625rem] font-semibold uppercase tracking-wider text-[var(--ink-muted)]">
                <th className="py-2 pl-3 pr-2 text-left">Perfil de costos</th>
                <th className="px-2 py-2 text-right">Costo/punta</th>
                <th className="px-2 py-2 text-right">TNA neta</th>
                <th className="py-2 pl-2 pr-3 text-right">vs caución</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border-hairline)] font-mono tabular-nums">
              {presetRows.map((p) => (
                <tr key={p.id}>
                  <td className="py-2 pl-3 pr-2 font-sans text-[var(--ink-secondary)]">{p.label}</td>
                  <td className="px-2 py-2 text-right text-[var(--ink-muted)]">{formatNumberAR(p.costPerLegPct, 2)}%</td>
                  <td className="px-2 py-2 text-right text-[var(--ink-primary)]">{formatPct(p.r?.netTnaPct ?? null, 2)}</td>
                  <td
                    className={`py-2 pl-2 pr-3 text-right font-semibold ${(p.r?.spreadVsCaucionBps ?? 0) > 0 ? "text-[var(--signal-pos)]" : "text-[var(--signal-neg)]"}`}
                  >
                    {p.r?.spreadVsCaucionBps != null
                      ? `${p.r.spreadVsCaucionBps > 0 ? "+" : ""}${Math.round(p.r.spreadVsCaucionBps)} pb`
                      : "—"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
