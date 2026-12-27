"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import {
  ArrowDownRight,
  ArrowUpRight,
  Calculator,
  ChevronDown,
  ChevronUp,
  Layers,
  BellPlus,
  Maximize2,
  RotateCcw,
  X,
} from "lucide-react";
import { atPutHorizon } from "@/engine/putHorizon";
import { sideYieldForBond } from "@/engine/yieldDisplay";
import provincialesCatalogData from "@/data/provinciales_catalog.json";
import { PROVINCIAL_SUBTYPE } from "@/lib/provincialBonds";
import type {
  BondCatalogItem,
  BondHistoryStats,
  BondValuation,
  ExecutionCostConfig,
  HistoricalPoint,
  LiveFxSnapshot,
  MarketQuote,
  PrimaryOrderBook,
  ProvincialBondItem,
  RemDefaults,
  ScenarioAssumptions,
  TickerOverride,
  UsdPriceBasis,
  ArsYieldMetric,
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
import { isMidFromLast } from "@/lib/quoteMid";
import { BondTypeBadge, SourceBadge } from "./Badges";
import { AfterPaint } from "./AfterPaint";
import { BondCalculatorPanel } from "./BondCalculatorPanel";
import { CouponCutBadge, CouponCutCard } from "./CouponCut";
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
  bondHistoryStats?: BondHistoryStats | null;
  bondHistorySeries?: HistoricalPoint[];
  usdPriceBasis?: UsdPriceBasis;
  usdYieldConvention?: UsdYieldConvention;
  onChangeUsdYieldConvention?: (conv: UsdYieldConvention) => void;
  arsYieldMetric?: ArsYieldMetric;
  onChangeArsYieldMetric?: (metric: ArsYieldMetric) => void;
  onSelectBond: (ticker: string) => void;
  onUpdateOverride: (
    ticker: string,
    nextOverride: TickerOverride | undefined
  ) => void;
  onClearOverride: (ticker: string) => void;
  onClose: () => void;
  /** Abre el drawer de alertas con este ticker precargado. */
  onCreateAlert?: (ticker: string) => void;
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
  bondHistoryStats = null,
  bondHistorySeries,
  usdPriceBasis = "mep",
  usdYieldConvention = "tea",
  onChangeUsdYieldConvention,
  arsYieldMetric = "tna",
  onChangeArsYieldMetric,
  onSelectBond,
  onUpdateOverride,
  onClearOverride,
  onClose,
  onCreateAlert,
}: BondDetailDrawerProps) {
  const [activeTab, setActiveTab] = useState<DrawerTab>("calc");
  const [bookOpen, setBookOpen] = useState(false);
  const [bookSettlement, setBookSettlement] = useState<"24hs" | "CI">("24hs");
  const [bookData, setBookData] = useState<PrimaryOrderBook | null>(null);
  // Solo se aplica la respuesta del último pedido: alternar 24hs/CI rápido no
  // puede dejar en pantalla el libro de la otra liquidación.
  const bookReqSeq = useRef(0);
  const loadBook = (ticker: string, stl: "24hs" | "CI") => {
    const mySeq = ++bookReqSeq.current;
    setBookLoading(true);
    void fetch(
      `/api/primary/book?ticker=${encodeURIComponent(ticker)}&settlement=${stl}`
    )
      .then((r) => (r.ok ? (r.json() as Promise<PrimaryOrderBook>) : null))
      .then((d) => {
        if (mySeq === bookReqSeq.current && d) setBookData(d);
      })
      .catch(() => {})
      .finally(() => {
        if (mySeq === bookReqSeq.current) setBookLoading(false);
      });
  };
  const [bookLoading, setBookLoading] = useState(false);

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
  const rated = atPutHorizon(valuation);
  const sideYield = (teaPct: number | null) => {
    const side = sideYieldForBond(bond.type, teaPct, usdYieldConvention, arsYieldMetric);
    return rated.putHorizon ? { ...side, label: `${side.label} al put` } : side;
  };
  const isCustom = valuation.source === "Custom";
  // El valor teórico descuenta con la tasa de los soberanos: contra un provincial marcaría una oportunidad falsa.
  const isProvincial = bond.subType === PROVINCIAL_SUBTYPE;
  const terms = isProvincial ? (provincialesCatalogData as ProvincialBondItem[]).find((p) => p.ticker === bond.ticker)?.termsSource : undefined;
  const netExec = computeNetExecutionMetrics(valuation, executionCosts);

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end"
      role="dialog"
      aria-modal="true"
      aria-label={`Detalle y calculadora de ${valuation.quoteTicker}`}
    >
      {/* Sin desenfoque: el navegador lo recalcula en cada cuadro y traba el desplazamiento. */}
      <div
        className="fixed inset-0 bg-[var(--overlay-scrim)] transition-opacity"
        onClick={onClose}
      />

      {/* Panel lateral */}
      <aside className="relative z-10 flex h-full w-full max-w-3xl flex-col border-l border-[var(--border-hairline)] bg-[var(--surface-subtle)] shadow-2xl">
        {/* Header del Drawer */}
        <div className="flex items-start justify-between gap-3 border-b border-[var(--border-hairline)] bg-[var(--surface-panel)] px-5 py-4">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="font-mono text-xl font-bold tracking-tight text-[var(--ink-primary)]">
                {valuation.quoteTicker}
              </h2>
              {valuation.quoteTicker !== bond.ticker && (
                <span className="rounded bg-[var(--surface-muted)] px-1.5 py-0.5 font-mono text-[0.6875rem] font-medium text-[var(--ink-secondary)]">
                  Base: {bond.ticker}
                </span>
              )}
              <BondTypeBadge type={bond.type} />
              <CouponCutBadge valuation={valuation} />
              <SourceBadge source={valuation.source} />
            </div>
            <p className="mt-1 text-xs text-[var(--ink-muted)]">
              {bond.name} · Vto. {formatDateAR(bond.maturityDate)} (
              {valuation.daysToMaturity} días desde T+1{" "}
              {formatDateAR(valuation.settlementDate)})
              {rated.putHorizon
                ? ` · Put ${formatDateAR(rated.putHorizon.date)} (${rated.daysToMaturity} días)`
                : ""}
              {bond.law ? ` · Ley ${bond.law}` : ""}
            </p>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            {!isProvincial && (
              <Link
                id="btn-open-fullscreen-bond"
                href={`/bono/${bond.ticker}`}
                title="Abrir vista completa del bono"
                className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg border border-[var(--brand-accent)]/25 bg-sky-50 px-2.5 py-1.5 text-xs font-semibold text-[var(--brand-accent)] transition-colors hover:bg-sky-100"
              >
                <Maximize2 className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">Pantalla completa</span>
              </Link>
            )}

            {onCreateAlert && !isProvincial && (
              <button
                id="btn-create-alert"
                type="button"
                onClick={() => onCreateAlert(bond.ticker)}
                title="Crear una alerta para este bono"
                className="inline-flex cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-lg border border-[var(--border-hairline)] px-2 py-1.5 text-xs font-medium text-[var(--ink-secondary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]"
              >
                <BellPlus className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">Crear alerta</span>
              </button>
            )}

            {!isProvincial && (
              <button
                id="btn-clear-override"
                type="button"
                onClick={() => onClearOverride(bond.ticker)}
                disabled={!isCustom}
                title="Limpiar overrides puntuales de este bono"
                className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg border px-2 py-1.5 text-xs font-medium transition-colors ${
                  isCustom
                    ? "border-amber-300 bg-amber-50 text-amber-800 hover:bg-amber-100 cursor-pointer"
                    : "border-[var(--border-hairline)] bg-[var(--surface-subtle)] text-[var(--ink-muted)] cursor-not-allowed"
                }`}
              >
                <RotateCcw className="h-3.5 w-3.5" />
              </button>
            )}

            <button
              id="btn-close-drawer"
              type="button"
              onClick={onClose}
              aria-label="Cerrar panel lateral"
              className="rounded-lg border border-[var(--border-hairline)] p-1.5 text-[var(--ink-muted)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] cursor-pointer"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Sub-tabs del Drawer. Los ajustes de tasa no se aplican a los provinciales. */}
        {!isProvincial && (
          <div className="flex items-center gap-1 border-b border-[var(--border-hairline)] bg-[var(--surface-panel)] px-5 py-2">
            <button
              id="drawer-tab-calc"
              type="button"
              onClick={() => setActiveTab("calc")}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors cursor-pointer ${
                activeTab === "calc"
                  ? "bg-[var(--brand-accent)] text-[var(--brand-ink-on)] shadow-xs"
                  : "text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]"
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
                  ? "bg-[var(--brand-accent)] text-[var(--brand-ink-on)] shadow-xs"
                  : "text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]"
              }`}
            >
              <Layers className="h-3.5 w-3.5" />
              Ajustes y Flujos
              {isCustom && (
                <span
                  aria-label="Override activo"
                  className="h-1.5 w-1.5 rounded-full bg-amber-400"
                />
              )}
            </button>
          </div>
        )}

        {/* Contenido scrolleable */}
        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
          {/* Referencia Mid y spread Bid-Ask */}
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-panel)] px-3 py-1.5 font-mono text-[0.6875rem] text-[var(--ink-secondary)]">
            <span>
              {isMidFromLast(quote) ? "Ref. cierre" : "Ref. Mid"}:{" "}
              <strong className="text-[var(--ink-primary)]">
                {formatMoney(quote?.mid ?? null, displayCurrency)}
              </strong>
            </span>
            <span>
              Spread Bid-Ask:{" "}
              <strong className="text-[var(--ink-primary)]">
                {valuation.bidAskSpreadPct !== null
                  ? formatPct(valuation.bidAskSpreadPct, 2)
                  : "—"}
              </strong>
            </span>
            {!isProvincial && (
              <span>
                VP (DCF):{" "}
                <strong className="text-[var(--brand-accent)]">
                  {formatMoney(valuation.presentValue, displayCurrency)}
                </strong>
              </span>
            )}
          </div>

          {/* Puntas compactas ejecutables (Shortear @ Bid vs Comprar @ Ask) */}
          {isProvincial ? (
            <div className="grid grid-cols-2 gap-2.5">
              {([
                ["Vender (@ Bid)", quote?.bid, rated.impliedTeaBid],
                ["Comprar (@ Ask)", quote?.ask, rated.impliedTeaAsk],
              ] as const).map(([label, price, tea]) => (
                <div key={label} className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-panel)] p-3">
                  <div className="text-[0.625rem] font-bold uppercase tracking-wider text-[var(--ink-muted)]">{label}</div>
                  <div className="mt-1 font-mono text-base font-bold tabular-nums text-[var(--ink-primary)]">{formatMoney(price ?? null, displayCurrency)}</div>
                  <div className="mt-1 font-mono text-[0.625rem] text-[var(--ink-muted)]">
                    {sideYield(tea).label} {formatPct(sideYield(tea).value, 2)}
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              {/* Card Vender / Rotar vs Short c/ Borrow (@ Bid) */}
              <div
                id="drawer-short-card"
                className={`rounded-xl border p-3 ${
                  netExec.isNetRotateExecutable || valuation.isExecutableShort
                    ? "border-rose-300 bg-rose-50/75"
                    : "border-[var(--border-hairline)] bg-[var(--surface-panel)]"
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1 text-[0.625rem] font-bold uppercase tracking-wider text-rose-700">
                    <ArrowDownRight className="h-3.5 w-3.5" />
                    Vender / Rotar (@ Bid)
                  </span>
                  {netExec.isNetRotateExecutable ? (
                    <span className="rounded bg-rose-600 px-1.5 py-0.5 font-mono text-[0.625rem] font-bold text-white">
                      NETO EJEC.
                    </span>
                  ) : valuation.isExecutableShort ? (
                    <span className="rounded bg-amber-500 px-1.5 py-0.5 font-mono text-[0.625rem] font-bold text-white">
                      BRUTO
                    </span>
                  ) : (
                    <span className="font-mono text-[0.625rem] text-[var(--ink-muted)]">
                      Prof. {formatCompactVolume(quote?.bidSize)} VN
                    </span>
                  )}
                </div>
                <div className="mt-1 flex items-baseline justify-between gap-2">
                  <span className="font-mono text-base font-bold tabular-nums text-[var(--ink-primary)]">
                    {formatMoney(quote?.bid ?? null, displayCurrency)}
                  </span>
                  <span
                    className={`font-mono text-xs font-bold tabular-nums ${
                      valuation.isExecutableShort
                        ? "text-rose-700"
                        : "text-[var(--ink-muted)]"
                    }`}
                  >
                    Bruto {formatPct(valuation.shortEdgePct, 2, true)}
                  </span>
                </div>
                <div className="mt-1 flex items-center justify-between font-mono text-[0.625rem] text-[var(--ink-muted)]">
                  <span>{sideYield(rated.impliedTeaBid).label} Bid {formatPct(sideYield(rated.impliedTeaBid).value, 2)}</span>
                  <span>
                    Rotar neto:{" "}
                    <strong
                      className={
                        netExec.isNetRotateExecutable
                          ? "text-rose-700"
                          : "text-[var(--ink-secondary)]"
                      }
                    >
                      {formatPct(netExec.netRotateEdgePct, 2, true)}
                    </strong>{" "}
                    ({formatMoney(netExec.effectiveBidRotate, displayCurrency)})
                  </span>
                </div>
                <div className="mt-1.5 flex items-center justify-between border-t border-[var(--border-hairline)] pt-1.5 font-mono text-[0.625rem] text-[var(--ink-muted)]">
                  <span>
                    Short c/ Borrow ({executionCosts.shortBorrowTnaPct}% TNA ·{" "}
                    {executionCosts.shortHorizonDays}d)
                  </span>
                  <span
                    title={`Costo de borrow: ${formatPct(netExec.borrowCostPct, 2)} + 2 puntas (${netExec.totalOneWayBps * 2} pb)`}
                    className={`font-semibold ${
                      netExec.isNetShortExecutable
                        ? "text-rose-700"
                        : "text-[var(--ink-secondary)]"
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
                    : "border-[var(--border-hairline)] bg-[var(--surface-panel)]"
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1 text-[0.625rem] font-bold uppercase tracking-wider text-emerald-700">
                    <ArrowUpRight className="h-3.5 w-3.5" />
                    Comprar (@ Ask)
                  </span>
                  {netExec.isNetLongExecutable ? (
                    <span className="rounded bg-emerald-600 px-1.5 py-0.5 font-mono text-[0.625rem] font-bold text-white">
                      NETO EJEC.
                    </span>
                  ) : valuation.isExecutableArbitrage ? (
                    <span className="rounded bg-amber-500 px-1.5 py-0.5 font-mono text-[0.625rem] font-bold text-white">
                      BRUTO
                    </span>
                  ) : (
                    <span className="font-mono text-[0.625rem] text-[var(--ink-muted)]">
                      Prof. {formatCompactVolume(quote?.askSize)} VN
                    </span>
                  )}
                </div>
                <div className="mt-1 flex items-baseline justify-between gap-2">
                  <span className="font-mono text-base font-bold tabular-nums text-[var(--ink-primary)]">
                    {formatMoney(quote?.ask ?? null, displayCurrency)}
                  </span>
                  <span
                    className={`font-mono text-xs font-bold tabular-nums ${
                      valuation.isExecutableArbitrage
                        ? "text-emerald-700"
                        : "text-[var(--ink-muted)]"
                    }`}
                  >
                    Bruto {formatPct(valuation.longEdgePct, 2, true)}
                  </span>
                </div>
                <div className="mt-1 flex items-center justify-between font-mono text-[0.625rem] text-[var(--ink-muted)]">
                  <span>{sideYield(rated.impliedTeaAsk).label} Ask {formatPct(sideYield(rated.impliedTeaAsk).value, 2)}</span>
                  <span>
                    Edge {formatMoney(valuation.longEdge, displayCurrency, true)}
                  </span>
                </div>
                <div className="mt-1.5 flex items-center justify-between border-t border-[var(--border-hairline)] pt-1.5 font-mono text-[0.625rem] text-[var(--ink-muted)]">
                  <span>
                    Neto 1 punta ({netExec.totalOneWayBps} pb ·{" "}
                    {formatMoney(netExec.effectiveAsk, displayCurrency)})
                  </span>
                  <span
                    className={`font-semibold ${
                      netExec.isNetLongExecutable
                        ? "text-emerald-700"
                        : "text-[var(--ink-secondary)]"
                    }`}
                  >
                    {formatPct(netExec.netLongEdgePct, 2, true)}
                  </span>
                </div>
              </div>
            </div>
          )}

          {/* Profundidad 5 Puntas · Primary / pyRofex (bajo demanda) */}
          <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-panel)] overflow-hidden">
            <button
              type="button"
              onClick={() => {
                const nextOpen = !bookOpen;
                setBookOpen(nextOpen);
                if (
                  nextOpen &&
                  (!bookData ||
                    bookData.ticker !== valuation.quoteTicker.toUpperCase() ||
                    bookData.requestedSettlement !== bookSettlement)
                ) {
                  loadBook(valuation.quoteTicker, bookSettlement);
                }
              }}
              className="flex w-full items-center justify-between px-3.5 py-2 text-left text-[0.6875rem] font-semibold uppercase tracking-wider text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] cursor-pointer"
            >
              <span>Profundidad 5 Puntas · {bookSettlement} (Primary / pyRofex)</span>
              {bookOpen ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
            </button>
            {bookOpen && (
              <div className="border-t border-[var(--border-hairline)] p-3 space-y-2.5 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="inline-flex rounded-md border border-[var(--border-hairline)] bg-[var(--surface-subtle)] p-0.5 font-mono text-[0.625rem]">
                    {(["24hs", "CI"] as const).map((stl) => (
                      <button
                        key={stl}
                        type="button"
                        onClick={() => {
                          setBookSettlement(stl);
                          loadBook(valuation.quoteTicker, stl);
                        }}
                        className={`rounded px-2 py-0.5 font-semibold cursor-pointer ${
                          bookSettlement === stl
                            ? "bg-indigo-600 text-white"
                            : "text-[var(--ink-secondary)]"
                        }`}
                      >
                        {stl}
                      </button>
                    ))}
                  </div>
                  {bookData && (
                    <span className="rounded border border-[var(--border-hairline)] bg-[var(--surface-subtle)] px-1.5 py-0.5 font-mono text-[0.625rem] font-semibold text-[var(--ink-secondary)]">
                      {bookData.source === "primary_live"
                        ? "Primary vivo"
                        : bookData.source === "iol_live"
                          ? `IOL vivo · ${bookData.settlement}`
                          : `Data912 L1 · ${bookData.settlement}`}
                    </span>
                  )}
                </div>

                {bookLoading ? (
                  <div className="py-3 text-center text-[0.6875rem] text-[var(--ink-muted)]">
                    Consultando puntas {bookSettlement}…
                  </div>
                ) : bookData ? (
                  <div className="space-y-1.5">
                    <div className="grid grid-cols-2 gap-2 font-mono text-[0.6875rem] tabular-nums">
                      <div>
                        <div className="mb-1 text-[0.625rem] font-sans font-semibold text-emerald-700">
                          Compra (Bid)
                        </div>
                        {bookData.bids.length > 0 ? (
                          bookData.bids.map((lvl, idx) => (
                            <div key={idx} className="flex justify-between rounded bg-emerald-50/60 px-2 py-0.5 mb-0.5">
                              <span>{formatCompactVolume(lvl.size)}</span>
                              <span className="font-bold text-emerald-800">
                                {formatMoney(lvl.price, displayCurrency)}
                              </span>
                            </div>
                          ))
                        ) : (
                          <span className="text-[var(--ink-muted)]">—</span>
                        )}
                      </div>
                      <div>
                        <div className="mb-1 text-[0.625rem] font-sans font-semibold text-rose-700">
                          Venta (Ask)
                        </div>
                        {bookData.asks.length > 0 ? (
                          bookData.asks.map((lvl, idx) => (
                            <div key={idx} className="flex justify-between rounded bg-rose-50/60 px-2 py-0.5 mb-0.5">
                              <span className="font-bold text-rose-800">
                                {formatMoney(lvl.price, displayCurrency)}
                              </span>
                              <span>{formatCompactVolume(lvl.size)}</span>
                            </div>
                          ))
                        ) : (
                          <span className="text-[var(--ink-muted)]">—</span>
                        )}
                      </div>
                    </div>
                    {bookData.settlement !== bookData.requestedSettlement && (
                      <p className="rounded border border-amber-200 bg-amber-50 px-2 py-1 text-[0.625rem] font-semibold text-amber-800">
                        Sin puntas {bookData.requestedSettlement} disponibles: se muestran las de{" "}
                        {bookData.settlement}, no son precios de {bookData.requestedSettlement}.
                      </p>
                    )}
                    <p className="text-[0.625rem] text-[var(--ink-muted)]">{bookData.note}</p>
                  </div>
                ) : null}
              </div>
            )}
          </div>

          <CouponCutCard valuation={valuation} />

          {activeTab === "calc" || isProvincial ? (
            <AfterPaint key={bond.ticker} fallback={<div className="min-h-[145rem] sm:min-h-[95rem]" />}>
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
                arsYieldMetric={arsYieldMetric}
                onChangeArsYieldMetric={onChangeArsYieldMetric}
                spreadVsCurveBps={spreadVsCurveBps}
                bondHistoryStats={bondHistoryStats}
                bondHistorySeries={bondHistorySeries}
                layout="drawer"
                diagnosticCard={
                  isProvincial ? (
                    <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-panel)] p-3.5">
                      <div className="text-[0.625rem] font-semibold uppercase tracking-wider text-[var(--ink-muted)]">Condiciones</div>
                      {terms && (
                        <a href={terms.url} target="_blank" rel="noreferrer" className="mt-1.5 block text-xs text-[var(--ink-primary)] underline underline-offset-4">
                          {terms.label}
                        </a>
                      )}
                      <p className="mt-1.5 text-[0.6875rem] text-[var(--ink-muted)]">No hay curva propia para provinciales: no se compara con un valor teórico.</p>
                    </div>
                  ) : undefined
                }
                onSelectBond={onSelectBond}
              />
            </AfterPaint>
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
