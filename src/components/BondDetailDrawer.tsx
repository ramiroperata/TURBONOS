"use client";

import { useEffect } from "react";
import {
  ArrowDownRight,
  ArrowUpRight,
  CalendarClock,
  CheckCircle2,
  Info,
  Layers,
  RotateCcw,
  Scale,
  X,
} from "lucide-react";
import type {
  BondValuation,
  ScenarioAssumptions,
  TickerOverride,
} from "@/types/turbonos";
import { pruneTickerOverride, tnaToTea } from "@/engine/dcfEngine";
import {
  formatCompactVolume,
  formatDateAR,
  formatMoney,
  formatMonthLabel,
  formatNumberAR,
  formatPct,
} from "@/lib/format";
import { BondTypeBadge, SourceBadge } from "./Badges";
import { NumericInput } from "./NumericInput";
import { BondFlowsChart } from "./Charts";

interface BondDetailDrawerProps {
  valuation: BondValuation | null;
  globalScenario: ScenarioAssumptions;
  tickerOverride: TickerOverride | undefined;
  onUpdateOverride: (ticker: string, nextOverride: TickerOverride | undefined) => void;
  onClearOverride: (ticker: string) => void;
  onClose: () => void;
}

export function BondDetailDrawer({
  valuation,
  globalScenario,
  tickerOverride,
  onUpdateOverride,
  onClearOverride,
  onClose,
}: BondDetailDrawerProps) {
  useEffect(() => {
    if (!valuation) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [valuation, onClose]);

  if (!valuation) return null;

  const { bond, displayCurrency, quote } = valuation;
  const isCustom = valuation.source === "Custom";
  const isHardDollar = bond.type === "HARD_DOLLAR";
  const usesCer = bond.type === "CER" || bond.type === "DUAL_CER_TAMAR";
  const usesTamar =
    bond.type === "TAMAR" ||
    bond.type === "DUAL_CER_TAMAR" ||
    bond.type === "DUAL_TAMAR_DL";
  const usesFx = bond.type === "DOLLAR_LINKED" || bond.type === "DUAL_TAMAR_DL";

  const currentOverride: TickerOverride = tickerOverride ?? {};
  const globalMonthMap = new Map(globalScenario.monthly.map((m) => [m.month, m]));
  const editableMonths = valuation.relevantMonths.filter((m) =>
    globalMonthMap.has(m)
  );
  const usesLongTerm = valuation.relevantMonths.some(
    (m) => !globalMonthMap.has(m)
  );

  const patchOverride = (updater: (draft: TickerOverride) => TickerOverride) => {
    const updated = updater({
      ...currentOverride,
      monthlyOverrides: currentOverride.monthlyOverrides
        ? { ...currentOverride.monthlyOverrides }
        : undefined,
      longTerm: currentOverride.longTerm
        ? { ...currentOverride.longTerm }
        : undefined,
    });
    onUpdateOverride(bond.ticker, pruneTickerOverride(updated));
  };

  const setMonthlyOverrideField = (
    month: string,
    field: "inflationMonthlyPct" | "tamarTNA" | "devalMonthlyPct",
    val: number | undefined
  ) => {
    patchOverride((draft) => {
      const nextMonthly = { ...(draft.monthlyOverrides ?? {}) };
      const existing = { ...(nextMonthly[month] ?? {}) };
      if (val === undefined) {
        delete existing[field];
      } else {
        existing[field] = val;
      }
      if (Object.keys(existing).length === 0) {
        delete nextMonthly[month];
      } else {
        nextMonthly[month] = existing;
      }
      return { ...draft, monthlyOverrides: nextMonthly };
    });
  };

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end"
      role="dialog"
      aria-modal="true"
      aria-label={`Detalle y flujos proyectados de ${valuation.quoteTicker}`}
    >
      {/* Backdrop */}
      <div
        className="fixed inset-0 bg-slate-900/30 backdrop-blur-[1px] transition-opacity"
        onClick={onClose}
      />

      {/* Panel lateral */}
      <aside className="relative z-10 flex h-full w-full max-w-2xl flex-col border-l border-slate-200 bg-white shadow-2xl">
        {/* Header del Drawer */}
        <div className="flex items-start justify-between gap-4 border-b border-slate-200 px-5 py-4">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="font-mono text-xl font-bold tracking-tight text-slate-900">
                {valuation.quoteTicker}
              </h2>
              {valuation.quoteTicker !== bond.ticker && (
                <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[11px] font-medium text-slate-600">
                  Base: {bond.ticker}
                </span>
              )}
              <BondTypeBadge type={bond.type} />
              <SourceBadge source={valuation.source} />
            </div>
            <p className="mt-1 text-xs text-slate-500">
              {bond.name} · Vto. {formatDateAR(bond.maturityDate)} ({valuation.daysToMaturity} días desde T+1 {formatDateAR(valuation.settlementDate)})
              {bond.law ? ` · Ley ${bond.law}` : ""}
            </p>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            <button
              id="btn-clear-override"
              type="button"
              onClick={() => onClearOverride(bond.ticker)}
              disabled={!isCustom}
              className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors ${
                isCustom
                  ? "border-amber-300 bg-amber-50 text-amber-800 hover:bg-amber-100 cursor-pointer"
                  : "border-slate-200 bg-slate-50 text-slate-400 cursor-not-allowed"
              }`}
            >
              <RotateCcw className="h-3.5 w-3.5" />
              Limpiar override
            </button>

            <button
              id="btn-close-drawer"
              type="button"
              onClick={onClose}
              aria-label="Cerrar panel lateral"
              className="rounded-lg border border-slate-200 p-1.5 text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-900 cursor-pointer"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Contenido scrolleable */}
        <div className="flex-1 overflow-y-auto px-5 py-5 space-y-5">
          {/* Puntas & Ejecutabilidad (Shortear @ Bid vs Comprar @ Ask) */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {/* Card Short (@ Bid) */}
            <div
              id="drawer-short-card"
              className={`rounded-xl border p-3.5 ${
                valuation.isExecutableShort
                  ? "border-rose-300 bg-rose-50/55"
                  : "border-slate-200 bg-slate-50/50"
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1 text-[11px] font-bold uppercase tracking-wider text-rose-700">
                  <ArrowDownRight className="h-3.5 w-3.5" />
                  Shortear (@ Bid)
                </span>
                {valuation.isExecutableShort ? (
                  <span className="rounded bg-rose-600 px-1.5 py-0.5 font-mono text-[10px] font-bold text-white">
                    EJECUTABLE
                  </span>
                ) : (
                  <span className="font-mono text-[10px] text-slate-400">
                    Bid ≤ VP
                  </span>
                )}
              </div>

              <div className="mt-2 flex items-baseline justify-between gap-2">
                <span className="font-mono text-lg font-bold tabular-nums text-slate-900">
                  {formatMoney(quote?.bid ?? null, displayCurrency)}
                </span>
                <span
                  className={`font-mono text-sm font-bold tabular-nums ${
                    valuation.isExecutableShort
                      ? "text-rose-700"
                      : "text-slate-500"
                  }`}
                >
                  {formatPct(valuation.shortEdgePct, 2, true)}
                </span>
              </div>

              <div className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1 border-t border-slate-200/70 pt-2 text-[11px]">
                <div className="flex justify-between text-slate-500">
                  <span>Prof. Bid:</span>
                  <strong className="font-mono text-slate-800">
                    {formatCompactVolume(quote?.bidSize)} VN
                  </strong>
                </div>
                <div className="flex justify-between text-slate-500">
                  <span>Edge Bid−VP:</span>
                  <strong
                    className={`font-mono ${
                      valuation.isExecutableShort
                        ? "text-rose-700"
                        : "text-slate-700"
                    }`}
                  >
                    {formatMoney(valuation.shortEdge, displayCurrency, true)}
                  </strong>
                </div>
                <div className="col-span-2 flex justify-between text-slate-500">
                  <span>TIR implícita al Bid (costo short):</span>
                  <strong className="font-mono text-slate-800">
                    {formatPct(valuation.impliedTeaBid)} TEA
                  </strong>
                </div>
              </div>
            </div>

            {/* Card Long (@ Ask) */}
            <div
              id="drawer-long-card"
              className={`rounded-xl border p-3.5 ${
                valuation.isExecutableArbitrage
                  ? "border-emerald-300 bg-emerald-50/55"
                  : "border-slate-200 bg-slate-50/50"
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1 text-[11px] font-bold uppercase tracking-wider text-emerald-700">
                  <ArrowUpRight className="h-3.5 w-3.5" />
                  Comprar (@ Ask)
                </span>
                {valuation.isExecutableArbitrage ? (
                  <span className="rounded bg-emerald-600 px-1.5 py-0.5 font-mono text-[10px] font-bold text-white">
                    EJECUTABLE
                  </span>
                ) : (
                  <span className="font-mono text-[10px] text-slate-400">
                    VP ≤ Ask
                  </span>
                )}
              </div>

              <div className="mt-2 flex items-baseline justify-between gap-2">
                <span className="font-mono text-lg font-bold tabular-nums text-slate-900">
                  {formatMoney(quote?.ask ?? null, displayCurrency)}
                </span>
                <span
                  className={`font-mono text-sm font-bold tabular-nums ${
                    valuation.isExecutableArbitrage
                      ? "text-emerald-700"
                      : "text-slate-500"
                  }`}
                >
                  {formatPct(valuation.longEdgePct, 2, true)}
                </span>
              </div>

              <div className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1 border-t border-slate-200/70 pt-2 text-[11px]">
                <div className="flex justify-between text-slate-500">
                  <span>Prof. Ask:</span>
                  <strong className="font-mono text-slate-800">
                    {formatCompactVolume(quote?.askSize)} VN
                  </strong>
                </div>
                <div className="flex justify-between text-slate-500">
                  <span>Edge VP−Ask:</span>
                  <strong
                    className={`font-mono ${
                      valuation.isExecutableArbitrage
                        ? "text-emerald-700"
                        : "text-slate-700"
                    }`}
                  >
                    {formatMoney(valuation.longEdge, displayCurrency, true)}
                  </strong>
                </div>
                <div className="col-span-2 flex justify-between text-slate-500">
                  <span>TIR implícita al Ask (retorno long):</span>
                  <strong className="font-mono text-slate-800">
                    {formatPct(valuation.impliedTeaAsk)} TEA
                  </strong>
                </div>
              </div>
            </div>
          </div>

          {/* Tira compacta de Valor Presente, Spread y Liquidez */}
          <div className="grid grid-cols-3 gap-2.5">
            <div className="rounded-lg border border-slate-200/80 bg-white px-3 py-2">
              <div className="text-[10px] font-medium uppercase tracking-wider text-slate-400">
                Valor Presente DCF
              </div>
              <div className="mt-0.5 font-mono text-sm font-bold tabular-nums text-slate-900">
                {formatMoney(valuation.presentValue, displayCurrency)}
              </div>
              <div className="font-mono text-[10px] text-slate-400">
                Desc. {formatPct(valuation.effectiveDiscountRateTEA, 2)} TEA
              </div>
            </div>

            <div className="rounded-lg border border-slate-200/80 bg-white px-3 py-2">
              <div className="text-[10px] font-medium uppercase tracking-wider text-slate-400">
                Spread Bid/Ask
              </div>
              <div
                className={`mt-0.5 font-mono text-sm font-bold tabular-nums ${
                  valuation.bidAskSpreadPct !== null &&
                  valuation.bidAskSpreadPct >= 1
                    ? "text-amber-700"
                    : "text-slate-900"
                }`}
              >
                {formatPct(valuation.bidAskSpreadPct, 2)}
              </div>
              <div className="font-mono text-[10px] text-slate-400">
                Mid {formatMoney(quote?.mid ?? null, displayCurrency)}
              </div>
            </div>

            <div className="rounded-lg border border-slate-200/80 bg-white px-3 py-2">
              <div className="text-[10px] font-medium uppercase tracking-wider text-slate-400">
                Volumen Rueda
              </div>
              <div className="mt-0.5 font-mono text-sm font-bold tabular-nums text-slate-900">
                {formatCompactVolume(quote?.volume)}
              </div>
              <div className="font-mono text-[10px] text-slate-400">
                Últ. {formatMoney(quote?.last ?? null, displayCurrency)}
              </div>
            </div>
          </div>

          {valuation.dualPayoff && (
            <div
              id="drawer-dual-payoff"
              className="rounded-xl border border-slate-200 bg-slate-50/50 p-4 space-y-3"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-slate-700">
                  <Scale className="h-3.5 w-3.5 text-[#0F4C81]" />
                  Payoff Dual · Mejor de 2 Opciones (max)
                </h3>
                <span className="rounded-md bg-white px-2 py-0.5 font-mono text-[11px] font-semibold tabular-nums text-slate-700 ring-1 ring-slate-200">
                  Gana{" "}
                  <strong className="text-[#0F4C81]">
                    {valuation.dualPayoff.winnerShortLabel}
                  </strong>{" "}
                  · +{formatPct(valuation.dualPayoff.advantagePct, 2)} (+
                  {formatMoney(valuation.dualPayoff.advantagePV, displayCurrency)} VP)
                </span>
              </div>

              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                {(
                  [
                    { key: "A" as const, leg: valuation.dualPayoff.legA },
                    { key: "B" as const, leg: valuation.dualPayoff.legB },
                  ] as const
                ).map(({ key, leg }) => {
                  const isWinner = valuation.dualPayoff?.winner === key;
                  const winnerTone =
                    leg.shortLabel === "CER"
                      ? "border-teal-300 bg-teal-50/70"
                      : leg.shortLabel === "DL A3500"
                        ? "border-amber-300 bg-amber-50/70"
                        : "border-sky-300 bg-sky-50/70";
                  const badgeTone =
                    leg.shortLabel === "CER"
                      ? "bg-teal-700 text-white"
                      : leg.shortLabel === "DL A3500"
                        ? "bg-amber-600 text-white"
                        : "bg-[#0F4C81] text-white";

                  return (
                    <div
                      key={key}
                      id={`dual-leg-${key.toLowerCase()}`}
                      className={`rounded-lg border p-3 transition-colors ${
                        isWinner
                          ? winnerTone
                          : "border-slate-200/80 bg-white/80 opacity-85"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-bold text-slate-900">
                          {leg.title}
                        </span>
                        {isWinner ? (
                          <span
                            className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-mono text-[10px] font-bold ${badgeTone}`}
                          >
                            <CheckCircle2 className="h-3 w-3" />
                            PAGA ESTA
                          </span>
                        ) : (
                          <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] font-medium text-slate-500">
                            Respaldo
                          </span>
                        )}
                      </div>

                      <div className="mt-2 flex items-baseline justify-between gap-2">
                        <div>
                          <div className="text-[10px] uppercase tracking-wider text-slate-500">
                            Flujo al vto.
                          </div>
                          <div className="font-mono text-sm font-bold tabular-nums text-slate-900">
                            {formatMoney(leg.nominalAmount, displayCurrency)}
                          </div>
                        </div>
                        <div className="text-right">
                          <div className="text-[10px] uppercase tracking-wider text-slate-500">
                            VP (T+1)
                          </div>
                          <div className="font-mono text-sm font-semibold tabular-nums text-slate-800">
                            {formatMoney(leg.presentValue, displayCurrency)}
                          </div>
                        </div>
                      </div>

                      <p className="mt-2 border-t border-slate-200/70 pt-1.5 font-mono text-[10px] leading-relaxed text-slate-600">
                        {leg.detail}
                      </p>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {bond.notes && (
            <div className="flex items-start gap-2 rounded-lg border border-sky-200/80 bg-sky-50/50 px-3 py-2.5 text-xs text-slate-700">
              <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#0F4C81]" />
              <span>{bond.notes}</span>
            </div>
          )}

          {/* Controles de Override por Ticker (Capa 3) */}
          <div className="rounded-xl border border-slate-200 bg-slate-50/40 p-4 space-y-4">
            <div>
              <h3 className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-slate-700">
                <Layers className="h-3.5 w-3.5 text-[#0F4C81]" />
                Overrides Puntuales · {bond.ticker} (Capa 3)
              </h3>
              <p className="mt-0.5 text-xs text-slate-500">
                Dejá un campo vacío para heredar automáticamente del Escenario Global.
              </p>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {/* Tasa de descuento: USD TEA para Hard Dollar, ARS TNA para el resto */}
              {isHardDollar ? (
                <div className="rounded-lg border border-slate-200/80 bg-white p-3">
                  <div className="flex items-center justify-between">
                    <label
                      htmlFor="override-discount-usd"
                      className="text-[11px] font-semibold uppercase tracking-wider text-slate-500"
                    >
                      Tasa Desc. USD (TEA)
                    </label>
                    <span className="font-mono text-[11px] text-slate-400">
                      Global {formatNumberAR(globalScenario.discountRateUSD, 1)}%
                    </span>
                  </div>
                  <div className="mt-1.5">
                    <NumericInput
                      id="override-discount-usd"
                      value={currentOverride.discountRateUSD}
                      placeholder={`${globalScenario.discountRateUSD.toFixed(1)} (heredada)`}
                      allowEmpty
                      min={0}
                      max={100}
                      suffix="%"
                      highlighted={currentOverride.discountRateUSD !== undefined}
                      highlightTone="custom"
                      onChange={(val) =>
                        patchOverride((draft) => ({
                          ...draft,
                          discountRateUSD: val,
                        }))
                      }
                      className="px-2.5 py-1.5 text-sm"
                    />
                  </div>
                </div>
              ) : (
                <div className="rounded-lg border border-slate-200/80 bg-white p-3">
                  <div className="flex items-center justify-between">
                    <label
                      htmlFor="override-discount-tna"
                      className="text-[11px] font-semibold uppercase tracking-wider text-slate-500"
                    >
                      Tasa Descuento (TNA)
                    </label>
                    <span className="font-mono text-[11px] text-slate-400">
                      Global {formatNumberAR(globalScenario.discountRateTNA, 1)}%
                    </span>
                  </div>
                  <div className="mt-1.5">
                    <NumericInput
                      id="override-discount-tna"
                      value={currentOverride.discountRateTNA}
                      placeholder={`${globalScenario.discountRateTNA.toFixed(1)} (heredada)`}
                      allowEmpty
                      min={0}
                      max={300}
                      suffix="%"
                      highlighted={currentOverride.discountRateTNA !== undefined}
                      highlightTone="custom"
                      onChange={(val) =>
                        patchOverride((draft) => ({
                          ...draft,
                          discountRateTNA: val,
                        }))
                      }
                      className="px-2.5 py-1.5 text-sm"
                    />
                  </div>
                  <p className="mt-1 font-mono text-[11px] text-slate-400">
                    Efectiva: {formatPct(valuation.effectiveDiscountRateTNA)} TNA (
                    {formatPct(tnaToTea(valuation.effectiveDiscountRateTNA))} TEA)
                  </p>
                </div>
              )}

              {usesCer && (
                <div className="rounded-lg border border-slate-200/80 bg-white p-3">
                  <div className="flex items-center justify-between">
                    <label
                      htmlFor="override-cer-current"
                      className="text-[11px] font-semibold uppercase tracking-wider text-slate-500"
                    >
                      CER Vigente (override)
                    </label>
                    <span className="font-mono text-[11px] text-slate-400">
                      Base {bond.cerBase ? formatNumberAR(bond.cerBase, 4) : "—"}
                    </span>
                  </div>
                  <div className="mt-1.5">
                    <NumericInput
                      id="override-cer-current"
                      value={currentOverride.cerCurrent}
                      placeholder={`${globalScenario.cerCurrent.toFixed(2)} (heredado)`}
                      allowEmpty
                      min={1}
                      highlighted={currentOverride.cerCurrent !== undefined}
                      highlightTone="custom"
                      onChange={(val) =>
                        patchOverride((draft) => ({
                          ...draft,
                          cerCurrent: val,
                        }))
                      }
                      className="px-2.5 py-1.5 text-sm"
                    />
                  </div>
                  <p className="mt-1 font-mono text-[11px] text-slate-400">
                    Global: {formatNumberAR(globalScenario.cerCurrent, 4)}
                  </p>
                </div>
              )}

              {usesFx && (
                <div className="rounded-lg border border-slate-200/80 bg-white p-3">
                  <div className="flex items-center justify-between">
                    <label
                      htmlFor="override-fx-current"
                      className="text-[11px] font-semibold uppercase tracking-wider text-slate-500"
                    >
                      TC A3500 Vigente (override)
                    </label>
                    <span className="font-mono text-[11px] text-slate-400">
                      Global ${formatNumberAR(globalScenario.fxA3500Current, 2)}
                    </span>
                  </div>
                  <div className="mt-1.5">
                    <NumericInput
                      id="override-fx-current"
                      value={currentOverride.fxA3500Current}
                      placeholder={`${globalScenario.fxA3500Current.toFixed(2)} (heredado)`}
                      allowEmpty
                      min={1}
                      highlighted={currentOverride.fxA3500Current !== undefined}
                      highlightTone="custom"
                      onChange={(val) =>
                        patchOverride((draft) => ({
                          ...draft,
                          fxA3500Current: val,
                        }))
                      }
                      className="px-2.5 py-1.5 text-sm"
                    />
                  </div>
                </div>
              )}

              {usesTamar && (
                <div className="rounded-lg border border-slate-200/80 bg-white p-3">
                  <div className="flex items-center justify-between">
                    <label
                      htmlFor="override-spread-tna"
                      className="text-[11px] font-semibold uppercase tracking-wider text-slate-500"
                    >
                      Spread s/ TAMAR (TNA %)
                    </label>
                    <span className="font-mono text-[11px] text-slate-400">
                      Catálogo +{formatNumberAR((bond.spreadTNA ?? 0) * 100, 2)}%
                    </span>
                  </div>
                  <div className="mt-1.5">
                    <NumericInput
                      id="override-spread-tna"
                      value={currentOverride.spreadTNA}
                      placeholder={`${((bond.spreadTNA ?? 0) * 100).toFixed(2)} (catálogo)`}
                      allowEmpty
                      min={-20}
                      max={100}
                      suffix="%"
                      highlighted={currentOverride.spreadTNA !== undefined}
                      highlightTone="custom"
                      onChange={(val) =>
                        patchOverride((draft) => ({
                          ...draft,
                          spreadTNA: val,
                        }))
                      }
                      className="px-2.5 py-1.5 text-sm"
                    />
                  </div>
                  {bond.historicalTamarAvgTNA !== undefined &&
                  bond.historicalTamarObsDays !== undefined ? (
                    <p className="mt-1 font-mono text-[11px] text-slate-400">
                      TAMAR hist. BCRA:{" "}
                      {formatNumberAR(bond.historicalTamarAvgTNA, 2)}% (
                      {bond.historicalTamarObsDays}d háb.
                      {bond.historicalTamarAsOf
                        ? ` al ${formatDateAR(bond.historicalTamarAsOf)}`
                        : ""}
                      )
                    </p>
                  ) : (
                    bond.accruedValueAtAsOf !== undefined && (
                      <p className="mt-1 font-mono text-[11px] text-slate-400">
                        Factor deveng. base: {formatNumberAR(bond.accruedValueAtAsOf, 2)}
                      </p>
                    )
                  )}
                </div>
              )}

              {bond.type === "FIXED" && (
                <div className="flex flex-col justify-center rounded-lg border border-slate-200/70 bg-white/70 p-3 text-xs text-slate-500">
                  <span className="font-semibold text-slate-700">
                    Instrumento a Tasa Fija ARS
                  </span>
                  <span className="mt-1">
                    Flujos nominales fijos según emisión. Solo la tasa de descuento modifica su Valor Presente.
                  </span>
                </div>
              )}

              {isHardDollar && (
                <div className="flex flex-col justify-center rounded-lg border border-slate-200/70 bg-white/70 p-3 text-xs text-slate-500">
                  <span className="font-semibold text-slate-700">
                    Soberano Hard Dollar (MEP)
                  </span>
                  <span className="mt-1">
                    Flujos en dólares valuados contra {valuation.quoteTicker} usando la tasa de descuento USD (TEA).
                  </span>
                </div>
              )}
            </div>

            {/* Overrides mensuales puntuales */}
            {editableMonths.length > 0 && (usesCer || usesTamar || usesFx) && (
              <div className="space-y-3">
                {usesCer && (
                  <div>
                    <span className="mb-1.5 block text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                      Override Inflación Mensual (%)
                    </span>
                    <div className="grid grid-cols-3 gap-2 sm:grid-cols-4 md:grid-cols-6">
                      {editableMonths.map((month) => {
                        const globalPt = globalMonthMap.get(month);
                        const customVal =
                          currentOverride.monthlyOverrides?.[month]
                            ?.inflationMonthlyPct;
                        return (
                          <div
                            key={`inf-${month}`}
                            className="rounded-md border border-slate-200/80 bg-white p-1.5"
                          >
                            <label
                              htmlFor={`drawer-inf-${month}`}
                              className="block font-mono text-[10px] font-semibold text-slate-500"
                            >
                              {formatMonthLabel(month)}
                            </label>
                            <div className="mt-1">
                              <NumericInput
                                id={`drawer-inf-${month}`}
                                value={customVal}
                                placeholder={globalPt?.inflationMonthlyPct.toFixed(1)}
                                allowEmpty
                                min={-5}
                                max={50}
                                highlighted={customVal !== undefined}
                                highlightTone="custom"
                                onChange={(val) =>
                                  setMonthlyOverrideField(
                                    month,
                                    "inflationMonthlyPct",
                                    val
                                  )
                                }
                                className="px-1 py-0.5 text-center text-xs"
                              />
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}

                {usesTamar && (
                  <div>
                    <span className="mb-1.5 block text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                      Override TAMAR (TNA %)
                    </span>
                    <div className="grid grid-cols-3 gap-2 sm:grid-cols-4 md:grid-cols-6">
                      {editableMonths.map((month) => {
                        const globalPt = globalMonthMap.get(month);
                        const customVal =
                          currentOverride.monthlyOverrides?.[month]?.tamarTNA;
                        return (
                          <div
                            key={`tamar-${month}`}
                            className="rounded-md border border-slate-200/80 bg-white p-1.5"
                          >
                            <label
                              htmlFor={`drawer-tamar-${month}`}
                              className="block font-mono text-[10px] font-semibold text-slate-500"
                            >
                              {formatMonthLabel(month)}
                            </label>
                            <div className="mt-1">
                              <NumericInput
                                id={`drawer-tamar-${month}`}
                                value={customVal}
                                placeholder={globalPt?.tamarTNA.toFixed(1)}
                                allowEmpty
                                min={0}
                                max={300}
                                highlighted={customVal !== undefined}
                                highlightTone="custom"
                                onChange={(val) =>
                                  setMonthlyOverrideField(month, "tamarTNA", val)
                                }
                                className="px-1 py-0.5 text-center text-xs"
                              />
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}

                {usesFx && (
                  <div>
                    <span className="mb-1.5 block text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                      Override Deval. A3500 Mensual (%)
                    </span>
                    <div className="grid grid-cols-3 gap-2 sm:grid-cols-4 md:grid-cols-6">
                      {editableMonths.map((month) => {
                        const globalPt = globalMonthMap.get(month);
                        const customVal =
                          currentOverride.monthlyOverrides?.[month]
                            ?.devalMonthlyPct;
                        return (
                          <div
                            key={`deval-${month}`}
                            className="rounded-md border border-slate-200/80 bg-white p-1.5"
                          >
                            <label
                              htmlFor={`drawer-deval-${month}`}
                              className="block font-mono text-[10px] font-semibold text-slate-500"
                            >
                              {formatMonthLabel(month)}
                            </label>
                            <div className="mt-1">
                              <NumericInput
                                id={`drawer-deval-${month}`}
                                value={customVal}
                                placeholder={globalPt?.devalMonthlyPct.toFixed(1)}
                                allowEmpty
                                min={-5}
                                max={50}
                                highlighted={customVal !== undefined}
                                highlightTone="custom"
                                onChange={(val) =>
                                  setMonthlyOverrideField(
                                    month,
                                    "devalMonthlyPct",
                                    val
                                  )
                                }
                                className="px-1 py-0.5 text-center text-xs"
                              />
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* Overrides Largo Plazo (>12m) — crítico para bonos 2028/2029 */}
            {usesLongTerm && (usesCer || usesTamar || usesFx) && (
              <div
                id="drawer-long-term-overrides"
                className="border-t border-slate-200/80 pt-3 space-y-2"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-600">
                    Override Largo Plazo (&gt;12m)
                  </span>
                  <span className="text-[11px] text-slate-400">
                    Aplica desde dic-27 hasta el vencimiento
                  </span>
                </div>
                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                  {usesCer && (
                    <div className="rounded-lg border border-slate-200/80 bg-white p-2.5">
                      <div className="flex items-center justify-between gap-1">
                        <label
                          htmlFor="override-lt-inflation"
                          className="text-[10px] font-semibold uppercase tracking-wider text-slate-500"
                        >
                          IPC LP (%/mes)
                        </label>
                        <span className="font-mono text-[10px] text-slate-400">
                          Global{" "}
                          {formatNumberAR(
                            globalScenario.longTerm.inflationMonthlyPct,
                            1
                          )}
                          %
                        </span>
                      </div>
                      <div className="mt-1">
                        <NumericInput
                          id="override-lt-inflation"
                          value={currentOverride.longTerm?.inflationMonthlyPct}
                          placeholder={`${globalScenario.longTerm.inflationMonthlyPct.toFixed(1)} (global)`}
                          allowEmpty
                          min={-5}
                          max={50}
                          suffix="%"
                          highlighted={
                            currentOverride.longTerm?.inflationMonthlyPct !==
                            undefined
                          }
                          highlightTone="custom"
                          onChange={(val) =>
                            patchOverride((draft) => {
                              const nextLt = { ...(draft.longTerm ?? {}) };
                              if (val === undefined) {
                                delete nextLt.inflationMonthlyPct;
                              } else {
                                nextLt.inflationMonthlyPct = val;
                              }
                              return { ...draft, longTerm: nextLt };
                            })
                          }
                          className="px-2 py-1 text-xs font-semibold"
                        />
                      </div>
                    </div>
                  )}

                  {usesTamar && (
                    <div className="rounded-lg border border-slate-200/80 bg-white p-2.5">
                      <div className="flex items-center justify-between gap-1">
                        <label
                          htmlFor="override-lt-tamar"
                          className="text-[10px] font-semibold uppercase tracking-wider text-slate-500"
                        >
                          TAMAR LP (TNA)
                        </label>
                        <span className="font-mono text-[10px] text-slate-400">
                          Global{" "}
                          {formatNumberAR(globalScenario.longTerm.tamarTNA, 1)}%
                        </span>
                      </div>
                      <div className="mt-1">
                        <NumericInput
                          id="override-lt-tamar"
                          value={currentOverride.longTerm?.tamarTNA}
                          placeholder={`${globalScenario.longTerm.tamarTNA.toFixed(1)} (global)`}
                          allowEmpty
                          min={0}
                          max={300}
                          suffix="%"
                          highlighted={
                            currentOverride.longTerm?.tamarTNA !== undefined
                          }
                          highlightTone="custom"
                          onChange={(val) =>
                            patchOverride((draft) => {
                              const nextLt = { ...(draft.longTerm ?? {}) };
                              if (val === undefined) {
                                delete nextLt.tamarTNA;
                              } else {
                                nextLt.tamarTNA = val;
                              }
                              return { ...draft, longTerm: nextLt };
                            })
                          }
                          className="px-2 py-1 text-xs font-semibold"
                        />
                      </div>
                    </div>
                  )}

                  {usesFx && (
                    <div className="rounded-lg border border-slate-200/80 bg-white p-2.5">
                      <div className="flex items-center justify-between gap-1">
                        <label
                          htmlFor="override-lt-deval"
                          className="text-[10px] font-semibold uppercase tracking-wider text-slate-500"
                        >
                          Deval A3500 LP
                        </label>
                        <span className="font-mono text-[10px] text-slate-400">
                          Global{" "}
                          {formatNumberAR(
                            globalScenario.longTerm.devalMonthlyPct,
                            1
                          )}
                          %
                        </span>
                      </div>
                      <div className="mt-1">
                        <NumericInput
                          id="override-lt-deval"
                          value={currentOverride.longTerm?.devalMonthlyPct}
                          placeholder={`${globalScenario.longTerm.devalMonthlyPct.toFixed(1)} (global)`}
                          allowEmpty
                          min={-5}
                          max={50}
                          suffix="%"
                          highlighted={
                            currentOverride.longTerm?.devalMonthlyPct !==
                            undefined
                          }
                          highlightTone="custom"
                          onChange={(val) =>
                            patchOverride((draft) => {
                              const nextLt = { ...(draft.longTerm ?? {}) };
                              if (val === undefined) {
                                delete nextLt.devalMonthlyPct;
                              } else {
                                nextLt.devalMonthlyPct = val;
                              }
                              return { ...draft, longTerm: nextLt };
                            })
                          }
                          className="px-2 py-1 text-xs font-semibold"
                        />
                      </div>
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>

          {/* Gráfico y tabla de Flujos Proyectados fecha por fecha */}
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-slate-700">
                <CalendarClock className="h-3.5 w-3.5 text-[#0F4C81]" />
                Flujos Proyectados (fecha por fecha · {displayCurrency})
              </h3>
              <span className="font-mono text-[11px] text-slate-400">
                T+1: {formatDateAR(valuation.settlementDate)}
              </span>
            </div>

            {valuation.projectedFlows.length > 0 && (
              <div className="rounded-xl border border-slate-200/80 bg-slate-50/40 p-3">
                <BondFlowsChart valuation={valuation} />
              </div>
            )}

            <div className="overflow-x-auto rounded-xl border border-slate-200">
              <table className="w-full min-w-[540px] border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                    <th className="px-3 py-2.5">Fecha</th>
                    <th className="px-3 py-2.5 text-right">Días (T+1)</th>
                    <th className="px-3 py-2.5">Proyección</th>
                    <th className="px-3 py-2.5 text-right">Flujo Proyectado</th>
                    <th className="px-3 py-2.5 text-right">Factor Desc.</th>
                    <th className="px-3 py-2.5 text-right">Valor Presente</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200/75 bg-white">
                  {valuation.projectedFlows.map((flow) => (
                    <tr key={`${flow.date}-${flow.label}`}>
                      <td className="px-3 py-3 align-top">
                        <div className="font-mono font-semibold text-slate-900">
                          {formatDateAR(flow.date)}
                        </div>
                        <div className="mt-0.5 text-[11px] text-slate-500">
                          {flow.label}
                        </div>
                      </td>
                      <td className="px-3 py-3 text-right align-top font-mono tabular-nums text-slate-600">
                        {flow.daysFromSettlement}
                      </td>
                      <td className="px-3 py-3 align-top font-mono text-[11px] text-slate-600">
                        {flow.projectionDetail}
                      </td>
                      <td className="px-3 py-3 text-right align-top">
                        <div className="font-mono font-semibold tabular-nums text-slate-900">
                          {formatMoney(flow.nominalAmount, displayCurrency)}
                        </div>
                        {flow.nominalPrincipal > 0.005 &&
                          flow.nominalCoupon > 0.005 && (
                            <div className="mt-0.5 whitespace-nowrap font-mono text-[10px] tabular-nums text-slate-400">
                              A {formatMoney(flow.nominalPrincipal, displayCurrency)} · C{" "}
                              {formatMoney(flow.nominalCoupon, displayCurrency)}
                            </div>
                          )}
                      </td>
                      <td className="px-3 py-3 text-right align-top font-mono tabular-nums text-slate-500">
                        {flow.discountFactor.toFixed(4)}
                      </td>
                      <td className="px-3 py-3 text-right align-top font-mono font-bold tabular-nums text-[#0F4C81]">
                        {formatMoney(flow.presentValue, displayCurrency)}
                      </td>
                    </tr>
                  ))}

                  {valuation.projectedFlows.length === 0 && (
                    <tr>
                      <td
                        colSpan={6}
                        className="px-3 py-6 text-center text-slate-500"
                      >
                        Sin flujos futuros posteriores a la fecha de liquidación T+1.
                      </td>
                    </tr>
                  )}
                </tbody>
                {valuation.projectedFlows.length > 0 && (
                  <tfoot>
                    <tr className="border-t border-slate-200 bg-slate-50/90 font-semibold">
                      <td colSpan={3} className="px-3 py-2.5 text-slate-700">
                        Total proyectado
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono tabular-nums text-slate-900">
                        {formatMoney(valuation.totalNominalFlow, displayCurrency)}
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono text-slate-400">
                        —
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono font-bold tabular-nums text-slate-900">
                        {formatMoney(valuation.presentValue, displayCurrency)}
                      </td>
                    </tr>
                  </tfoot>
                )}
              </table>
            </div>
          </div>
        </div>
      </aside>
    </div>
  );
}
