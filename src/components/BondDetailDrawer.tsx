"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import {
  ArrowDownRight,
  ArrowUpRight,
  Calculator,
  Layers,
  Maximize2,
  RotateCcw,
  X,
} from "lucide-react";
import type {
  BondCatalogItem,
  BondValuation,
  ExecutionCostConfig,
  LiveFxSnapshot,
  MarketQuote,
  RemDefaults,
  ScenarioAssumptions,
  TickerOverride,
  UsdPriceBasis,
  UsdYieldConvention,
} from "@/types/turbonos";
import { computeNetExecutionMetrics } from "@/engine/executionEngine";
import { DEFAULT_EXECUTION_COSTS } from "@/lib/storage";
import {
  formatCompactVolume,
  formatDateAR,
  formatMoney,
  formatPct,
} from "@/lib/format";
import { BondTypeBadge, SourceBadge } from "./Badges";
import { BondCalculatorPanel } from "./BondCalculatorPanel";
import { BondOverridesAndFlows } from "./BondOverridesAndFlows";

interface BondDetailDrawerProps {
  valuation: BondValuation | null;
  catalog: BondCatalogItem[];
  rem: RemDefaults;
  globalScenario: ScenarioAssumptions;
  tickerOverride: TickerOverride | undefined;
  quotes: Record<string, MarketQuote>;
  liveFx: LiveFxSnapshot;
  executionCosts?: ExecutionCostConfig;
  spreadVsCurveBps?: number | null;
  usdPriceBasis?: UsdPriceBasis;
  usdYieldConvention?: UsdYieldConvention;
  onChangeUsdYieldConvention?: (conv: UsdYieldConvention) => void;
  onSelectBond: (ticker: string) => void;
  onUpdateOverride: (
    ticker: string,
    nextOverride: TickerOverride | undefined
  ) => void;
  onClearOverride: (ticker: string) => void;
  onClose: () => void;
}

type DrawerTab = "calc" | "overrides";

export function BondDetailDrawer({
  valuation,
  catalog,
  rem,
  globalScenario,
  tickerOverride,
  quotes,
  liveFx,
  executionCosts = DEFAULT_EXECUTION_COSTS,
  spreadVsCurveBps = null,
  usdPriceBasis = "mep",
  usdYieldConvention = "tea",
  onChangeUsdYieldConvention,
  onSelectBond,
  onUpdateOverride,
  onClearOverride,
  onClose,
}: BondDetailDrawerProps) {
  const [activeTab, setActiveTab] = useState<DrawerTab>("calc");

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
  const netExec = computeNetExecutionMetrics(valuation, executionCosts);

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end"
      role="dialog"
      aria-modal="true"
      aria-label={`Detalle y calculadora de ${valuation.quoteTicker}`}
    >
      {/* Backdrop */}
      <div
        className="fixed inset-0 bg-slate-900/30 backdrop-blur-[1px] transition-opacity"
        onClick={onClose}
      />

      {/* Panel lateral */}
      <aside className="relative z-10 flex h-full w-full max-w-3xl flex-col border-l border-slate-200 bg-[#F6F7F9] shadow-2xl">
        {/* Header del Drawer */}
        <div className="flex items-start justify-between gap-3 border-b border-slate-200 bg-white px-5 py-4">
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
              {bond.name} · Vto. {formatDateAR(bond.maturityDate)} (
              {valuation.daysToMaturity} días desde T+1{" "}
              {formatDateAR(valuation.settlementDate)})
              {bond.law ? ` · Ley ${bond.law}` : ""}
            </p>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            <Link
              id="btn-open-fullscreen-bond"
              href={`/bono/${bond.ticker}`}
              title="Abrir vista completa del bono"
              className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg border border-[#0F4C81]/25 bg-sky-50 px-2.5 py-1.5 text-xs font-semibold text-[#0F4C81] transition-colors hover:bg-sky-100"
            >
              <Maximize2 className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Pantalla completa</span>
            </Link>

            <button
              id="btn-clear-override"
              type="button"
              onClick={() => onClearOverride(bond.ticker)}
              disabled={!isCustom}
              title="Limpiar overrides puntuales de este bono"
              className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg border px-2 py-1.5 text-xs font-medium transition-colors ${
                isCustom
                  ? "border-amber-300 bg-amber-50 text-amber-800 hover:bg-amber-100 cursor-pointer"
                  : "border-slate-200 bg-slate-50 text-slate-400 cursor-not-allowed"
              }`}
            >
              <RotateCcw className="h-3.5 w-3.5" />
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

        {/* Sub-tabs del Drawer */}
        <div className="flex items-center gap-1 border-b border-slate-200 bg-white px-5 py-2">
          <button
            id="drawer-tab-calc"
            type="button"
            onClick={() => setActiveTab("calc")}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors cursor-pointer ${
              activeTab === "calc"
                ? "bg-[#0F4C81] text-white shadow-xs"
                : "text-slate-600 hover:bg-slate-100 hover:text-slate-900"
            }`}
          >
            <Calculator className="h-3.5 w-3.5" />
            Calculadora y Riesgo
          </button>
          <button
            id="drawer-tab-overrides"
            type="button"
            onClick={() => setActiveTab("overrides")}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors cursor-pointer ${
              activeTab === "overrides"
                ? "bg-[#0F4C81] text-white shadow-xs"
                : "text-slate-600 hover:bg-slate-100 hover:text-slate-900"
            }`}
          >
            <Layers className="h-3.5 w-3.5" />
            Overrides (Capa 3) y Flujos
            {isCustom && (
              <span
                aria-label="Override activo"
                className="h-1.5 w-1.5 rounded-full bg-amber-400"
              />
            )}
          </button>
        </div>

        {/* Contenido scrolleable */}
        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
          {/* Puntas compactas ejecutables (Shortear @ Bid vs Comprar @ Ask) */}
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            {/* Card Vender / Rotar vs Short c/ Borrow (@ Bid) */}
            <div
              id="drawer-short-card"
              className={`rounded-xl border p-3 ${
                netExec.isNetRotateExecutable || valuation.isExecutableShort
                  ? "border-rose-300 bg-rose-50/75"
                  : "border-slate-200 bg-white"
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1 text-[10px] font-bold uppercase tracking-wider text-rose-700">
                  <ArrowDownRight className="h-3.5 w-3.5" />
                  Vender / Rotar (@ Bid)
                </span>
                {netExec.isNetRotateExecutable ? (
                  <span className="rounded bg-rose-600 px-1.5 py-0.5 font-mono text-[9px] font-bold text-white">
                    NETO EJEC.
                  </span>
                ) : valuation.isExecutableShort ? (
                  <span className="rounded bg-amber-500 px-1.5 py-0.5 font-mono text-[9px] font-bold text-white">
                    BRUTO
                  </span>
                ) : (
                  <span className="font-mono text-[10px] text-slate-400">
                    Prof. {formatCompactVolume(quote?.bidSize)} VN
                  </span>
                )}
              </div>
              <div className="mt-1 flex items-baseline justify-between gap-2">
                <span className="font-mono text-base font-bold tabular-nums text-slate-900">
                  {formatMoney(quote?.bid ?? null, displayCurrency)}
                </span>
                <span
                  className={`font-mono text-xs font-bold tabular-nums ${
                    valuation.isExecutableShort
                      ? "text-rose-700"
                      : "text-slate-500"
                  }`}
                >
                  Bruto {formatPct(valuation.shortEdgePct, 2, true)}
                </span>
              </div>
              <div className="mt-1 flex items-center justify-between font-mono text-[10px] text-slate-500">
                <span>TIR Bid {formatPct(valuation.impliedTeaBid, 2)}</span>
                <span>
                  Rotar neto:{" "}
                  <strong
                    className={
                      netExec.isNetRotateExecutable
                        ? "text-rose-700"
                        : "text-slate-600"
                    }
                  >
                    {formatPct(netExec.netRotateEdgePct, 2, true)}
                  </strong>{" "}
                  ({formatMoney(netExec.effectiveBidRotate, displayCurrency)})
                </span>
              </div>
              <div className="mt-1.5 flex items-center justify-between border-t border-slate-200/70 pt-1.5 font-mono text-[10px] text-slate-500">
                <span>
                  Short c/ Borrow ({executionCosts.shortBorrowTnaPct}% TNA ·{" "}
                  {executionCosts.shortHorizonDays}d)
                </span>
                <span
                  title={`Costo de borrow: ${formatPct(netExec.borrowCostPct, 2)} + 2 puntas (${netExec.totalOneWayBps * 2} pb)`}
                  className={`font-semibold ${
                    netExec.isNetShortExecutable
                      ? "text-rose-700"
                      : "text-slate-600"
                  }`}
                >
                  {formatPct(netExec.netShortWithBorrowPct, 2, true)}
                </span>
              </div>
            </div>

            {/* Card Long (@ Ask) */}
            <div
              id="drawer-long-card"
              className={`rounded-xl border p-3 ${
                netExec.isNetLongExecutable || valuation.isExecutableArbitrage
                  ? "border-emerald-300 bg-emerald-50/75"
                  : "border-slate-200 bg-white"
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1 text-[10px] font-bold uppercase tracking-wider text-emerald-700">
                  <ArrowUpRight className="h-3.5 w-3.5" />
                  Comprar (@ Ask)
                </span>
                {netExec.isNetLongExecutable ? (
                  <span className="rounded bg-emerald-600 px-1.5 py-0.5 font-mono text-[9px] font-bold text-white">
                    NETO EJEC.
                  </span>
                ) : valuation.isExecutableArbitrage ? (
                  <span className="rounded bg-amber-500 px-1.5 py-0.5 font-mono text-[9px] font-bold text-white">
                    BRUTO
                  </span>
                ) : (
                  <span className="font-mono text-[10px] text-slate-400">
                    Prof. {formatCompactVolume(quote?.askSize)} VN
                  </span>
                )}
              </div>
              <div className="mt-1 flex items-baseline justify-between gap-2">
                <span className="font-mono text-base font-bold tabular-nums text-slate-900">
                  {formatMoney(quote?.ask ?? null, displayCurrency)}
                </span>
                <span
                  className={`font-mono text-xs font-bold tabular-nums ${
                    valuation.isExecutableArbitrage
                      ? "text-emerald-700"
                      : "text-slate-500"
                  }`}
                >
                  Bruto {formatPct(valuation.longEdgePct, 2, true)}
                </span>
              </div>
              <div className="mt-1 flex items-center justify-between font-mono text-[10px] text-slate-500">
                <span>TIR Ask {formatPct(valuation.impliedTeaAsk, 2)}</span>
                <span>
                  Edge {formatMoney(valuation.longEdge, displayCurrency, true)}
                </span>
              </div>
              <div className="mt-1.5 flex items-center justify-between border-t border-slate-200/70 pt-1.5 font-mono text-[10px] text-slate-500">
                <span>
                  Neto 1 punta ({netExec.totalOneWayBps} pb ·{" "}
                  {formatMoney(netExec.effectiveAsk, displayCurrency)})
                </span>
                <span
                  className={`font-semibold ${
                    netExec.isNetLongExecutable
                      ? "text-emerald-700"
                      : "text-slate-600"
                  }`}
                >
                  {formatPct(netExec.netLongEdgePct, 2, true)}
                </span>
              </div>
            </div>
          </div>

          {activeTab === "calc" ? (
            <BondCalculatorPanel
              valuation={valuation}
              catalog={catalog}
              rem={rem}
              globalScenario={globalScenario}
              tickerOverride={tickerOverride}
              quotes={quotes}
              liveFx={liveFx}
              usdPriceBasis={usdPriceBasis}
              usdYieldConvention={usdYieldConvention}
              onChangeUsdYieldConvention={onChangeUsdYieldConvention}
              spreadVsCurveBps={spreadVsCurveBps}
              layout="drawer"
              onSelectBond={onSelectBond}
            />
          ) : (
            <BondOverridesAndFlows
              valuation={valuation}
              globalScenario={globalScenario}
              tickerOverride={tickerOverride}
              onUpdateOverride={onUpdateOverride}
              onClearOverride={onClearOverride}
            />
          )}
        </div>
      </aside>
    </div>
  );
}
