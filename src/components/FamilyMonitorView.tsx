"use client";

import dynamic from "next/dynamic";
import { useState } from "react";
import { ArrowRight, Star } from "lucide-react";
import {
  CartesianGrid,
  ResponsiveContainer,
  Scatter,
  ScatterChart,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { ArsMetricToggle } from "./ArsMetricToggle";
import {
  DOLLAR_NAME,
  ARS_METRICS,
  ARS_METRIC_LABEL,
  displayYieldForBond,
  historyDisplayForType,
  teaToUnit,
  usdYieldLabel,
} from "@/engine/yieldDisplay";
import { isDimmedQuote, QuoteQualityBadge } from "./QuoteQualityBadge";
import type { GlobalForwards } from "@/engine/globalForwards";
import type {
  ArsYieldMetric,
  BondValuation,
  CorporateBondRow,
  CorporatePurchase,
  CrossCurveAnalytics,
  DiscountTermStructureSummary,
  ExecutionCostConfig,
  FamilyKey,
  HistoryApiResponse,
  MarketQuote,
  ProvincialBondItem,
  RetiredCorporateBond,
  UsdPriceBasis,
  UsdYieldConvention,
  UstCurve,
} from "@/types/turbonos";
import { PurchaseYieldCell } from "./CorporatePurchase";
import { CostProfileSelector } from "./CostProfileSelector";
import { YieldToWorstCell } from "./YieldToWorst";
import { oneWayCostBps } from "@/engine/executionEngine";
import { atPutHorizon, putHorizonNote } from "@/engine/putHorizon";
import {
  formatCompactVolume,
  formatDateAR,
  formatMoney,
  formatMonthLabel,
  formatNumberAR,
  formatPct,
} from "@/lib/format";
import { YieldCurveChart } from "./YieldCurveChart";
import { HistoricalYieldChart } from "./HistoricalYieldChart";
import { GlobalForwardsPanel } from "./GlobalForwardsPanel";
import { SovereignSignalsPanel } from "./SovereignSignalsPanel";
import { DistressedPanel } from "./RiskPanels";
import { CouponCutBadge } from "./CouponCut";
import { UstCurveNote } from "./UstCurveNote";
import { UsdBasisToggle } from "./UsdBasisToggle";
import { HEATMAP_SUBTITLE, YieldHeatmap } from "./YieldHeatmap";
import { buildFamilyCurveRows, getCurveFamilyMeta } from "@/engine/curveSimulator";

/** Los balances se bajan recién al abrir "Emisores". */
const IssuersTable = dynamic(() => import("./credit/IssuersTable").then((m) => m.IssuersTable), {
  ssr: false,
  loading: () => <p className="p-4 text-xs text-[var(--ink-muted)]">Cargando balances…</p>,
});

interface FamilyMonitorViewProps {
  family: FamilyKey;
  /** Sección abierta en Soberanos. */
  sovSubTab: SovereignSubTab;
  onChangeSovSubTab: (tab: SovereignSubTab) => void;
  valuations: BondValuation[];
  analytics: CrossCurveAnalytics;
  quotes: Record<string, MarketQuote>;
  provinciales: ProvincialBondItem[];
  usdPriceBasis: UsdPriceBasis;
  usdYieldConvention: UsdYieldConvention;
  arsYieldMetric: ArsYieldMetric;
  onChangeUsdPriceBasis: (basis: UsdPriceBasis) => void;
  onChangeUsdYieldConvention: (conv: UsdYieldConvention) => void;
  onChangeArsYieldMetric: (metric: ArsYieldMetric) => void;
  favorites: Set<string>;
  onToggleFavorite: (ticker: string) => void;
  tamarSpotTNA: number;
  caucion1dTna?: number | null;
  ust: UstCurve;
  ustSpreads?: Record<string, { ustYieldPct: number; spreadOverUstBps: number }>;
  /** Z-spread sobre la curva UST cero cupón, en pb. */
  zSpreads?: Record<string, number>;
  corporateRows?: CorporateBondRow[];
  /** Rendimiento de compra de cada ON, por ticker del catálogo. */
  corporatePurchases?: Record<string, CorporatePurchase>;
  /** ONs vencidas o rescatadas: se listan aparte, fuera de la tabla y del gráfico. */
  retiredCorporates?: RetiredCorporateBond[];
  historyData?: HistoryApiResponse | null;
  executionCosts?: ExecutionCostConfig;
  onChangeExecutionCosts?: (next: ExecutionCostConfig) => void;
  /** Canje CCL/MEP en % (para avisar cuando se compara en MEP con canje alto). */
  canjePct?: number | null;
  /** Curva de descuento en pesos para superponer en LECAP/BONCAP (solo market_curve). */
  arsDiscountCurve?: DiscountTermStructureSummary;
  /** De la curva de mercado, aunque el escenario descuente con tasa fija o Fisher. */
  getGlobalForwards?: () => GlobalForwards;
  onOpenAuctions?: () => void;
  onOpenIssuer: (issuerName: string) => void;
  onSelectBond: (ticker: string) => void;
}

const MARGIN_HELP =
  "Margen sobre TAMAR que paga el precio de hoy (TNA), con la última TAMAR publicada constante. En duales, el de la pata TAMAR.";

export type SovereignSubTab = "curve" | "heatmap" | "signals" | "risk" | "history";

/** Con canje por encima de este umbral, comparar TIRs en MEP distorsiona la lectura vs EMBI. */
const CANJE_WARNING_PCT = 2;

function inlineBarWidth(value: number | null, maxVal: number): number {
  if (value === null || !Number.isFinite(value) || maxVal <= 0) return 0;
  return Math.min(100, Math.max(4, (Math.max(0, value) / maxVal) * 100));
}

function shockTone(val: number): string {
  if (val > 0.05) return "text-emerald-700";
  if (val < -0.05) return "text-rose-700";
  return "text-[var(--ink-secondary)]";
}

function forwardHeatClass(val: number, avg: number): string {
  const diff = val - avg;
  if (diff >= 0.35) return "bg-emerald-200/90 text-emerald-950 font-semibold";
  if (diff >= 0.1) return "bg-emerald-100/80 text-emerald-900";
  if (diff <= -0.35) return "bg-rose-200/80 text-rose-950 font-semibold";
  if (diff <= -0.1) return "bg-rose-100/75 text-rose-900";
  return "bg-[var(--surface-subtle)] text-[var(--ink-secondary)]";
}

export function FamilyMonitorView({
  family,
  sovSubTab,
  onChangeSovSubTab,
  valuations,
  analytics,
  quotes,
  provinciales,
  usdPriceBasis,
  usdYieldConvention,
  arsYieldMetric,
  onChangeUsdPriceBasis,
  onChangeUsdYieldConvention,
  onChangeArsYieldMetric,
  favorites,
  onToggleFavorite,
  tamarSpotTNA,
  caucion1dTna,
  ust,
  ustSpreads,
  zSpreads,
  corporateRows,
  corporatePurchases,
  retiredCorporates = [],
  historyData,
  executionCosts,
  onChangeExecutionCosts,
  canjePct = null,
  arsDiscountCurve,
  getGlobalForwards,
  onOpenAuctions,
  onOpenIssuer,
  onSelectBond,
}: FamilyMonitorViewProps) {
  const [cerMode, setCerMode] = useState<"curve" | "vs_fixed">("curve");
  const [dlMode, setDlMode] = useState<"curve" | "vs_fixed">("curve");
  const [floatingMode, setFloatingMode] = useState<"curve" | "margin">("margin");
  const [provMode, setProvMode] = useState<"ars" | "mep">("ars");
  const [corporateMode, setCorporateMode] = useState<"bonds" | "issuers">("bonds");

  const defaultCostPerLegPct = executionCosts
    ? oneWayCostBps(executionCosts) / 100
    : 0.25;

  const headline = analytics.headlinesByFamily[family];

  if (family === "PROVINCIALES") {
    const provRows = provinciales
      .map((item) => {
        const displayTicker =
          provMode === "mep" && item.tickerMEP ? item.tickerMEP : item.ticker;
        const currency: "ARS" | "USD" =
          provMode === "mep" && item.tickerMEP ? "USD" : item.currency;
        const quote = quotes[displayTicker] ?? null;
        const price = quote?.last ?? quote?.mid ?? null;
        const volMoney =
          quote?.volume && price ? (quote.volume * price) / 100 : null;
        const spreadPct =
          quote?.bid && quote?.ask && quote.ask > 0
            ? ((quote.ask - quote.bid) / quote.ask) * 100
            : null;
        return { item, displayTicker, currency, quote, price, volMoney, spreadPct };
      })
      .sort((a, b) => (b.volMoney ?? 0) - (a.volMoney ?? 0));

    return (
      <section className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-panel)] shadow-[0_1px_2px_rgba(15,23,42,0.04)] overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border-hairline)] px-5 py-3.5">
          <div>
            <h2 className="text-sm font-bold text-[var(--ink-primary)]">Bonos Provinciales</h2>
            <p className="mt-0.5 text-xs text-[var(--ink-muted)]">{headline}</p>
          </div>
          <div className="inline-flex rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-subtle)] p-0.5 text-xs">
            <button
              type="button"
              onClick={() => setProvMode("ars")}
              className={`rounded-md px-2.5 py-1 font-mono text-[0.6875rem] font-semibold cursor-pointer ${
                provMode === "ars" ? "bg-[var(--brand-accent)] text-[var(--brand-ink-on)]" : "text-[var(--ink-secondary)]"
              }`}
            >
              ARS
            </button>
            <button
              type="button"
              onClick={() => setProvMode("mep")}
              className={`rounded-md px-2.5 py-1 font-mono text-[0.6875rem] font-semibold cursor-pointer ${
                provMode === "mep" ? "bg-[var(--brand-accent)] text-[var(--brand-ink-on)]" : "text-[var(--ink-secondary)]"
              }`}
            >
              USD MEP
            </button>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full min-w-[47.5rem] border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-[var(--border-hairline)] bg-[var(--surface-subtle)] text-[0.6875rem] font-semibold uppercase tracking-wider text-[var(--ink-muted)]">
                <th className="py-2.5 pl-5 pr-2">Ticker</th>
                <th className="px-2 py-2.5">Provincia</th>
                <th className="px-2 py-2.5 text-right">Precio</th>
                <th className="px-2 py-2.5 text-right">Var. %</th>
                <th className="px-2 py-2.5 text-right">Bid</th>
                <th className="px-2 py-2.5 text-right">Ask</th>
                <th className="px-2 py-2.5 text-right">Spread</th>
                <th className="py-2.5 pl-2 pr-5 text-right">Operado</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border-hairline)]">
              {provRows.map((row) => (
                <tr key={row.item.ticker} className="hover:bg-[var(--surface-hover)]">
                  <td className="py-2.5 pl-5 pr-2">
                    <div className="font-mono font-bold text-[var(--ink-primary)]">
                      {row.displayTicker}
                    </div>
                    <div className="text-[0.6875rem] text-[var(--ink-muted)]">{row.item.name}</div>
                  </td>
                  <td className="px-2 py-2.5 text-[var(--ink-secondary)]">{row.item.province}</td>
                  <td className="px-2 py-2.5 text-right font-mono font-semibold tabular-nums text-[var(--ink-primary)]">
                    {formatMoney(row.price, row.currency)}
                  </td>
                  <td
                    className={`px-2 py-2.5 text-right font-mono font-semibold tabular-nums ${
                      (row.quote?.pctChange ?? 0) > 0
                        ? "text-emerald-700"
                        : (row.quote?.pctChange ?? 0) < 0
                          ? "text-rose-700"
                          : "text-[var(--ink-muted)]"
                    }`}
                  >
                    {row.quote?.pctChange != null
                      ? formatPct(row.quote.pctChange, 2, true)
                      : "—"}
                  </td>
                  <td className="px-2 py-2.5 text-right font-mono tabular-nums text-[var(--ink-secondary)]">
                    {formatMoney(row.quote?.bid ?? null, row.currency)}
                  </td>
                  <td className="px-2 py-2.5 text-right font-mono tabular-nums text-[var(--ink-secondary)]">
                    {formatMoney(row.quote?.ask ?? null, row.currency)}
                  </td>
                  <td className="px-2 py-2.5 text-right font-mono tabular-nums text-[var(--ink-secondary)]">
                    {row.spreadPct !== null ? formatPct(row.spreadPct, 2) : "—"}
                  </td>
                  <td className="py-2.5 pl-2 pr-5 text-right font-mono tabular-nums text-[var(--ink-secondary)]">
                    {row.volMoney !== null
                      ? `${row.currency === "USD" ? "US$" : "$"}${formatCompactVolume(row.volMoney)}`
                      : "—"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    );
  }

  if (family === "CORPORATES") {
    const rows = corporateRows ?? [];
    const unpriced = rows.filter((r) => r.price === null).length;
    const scatterData = rows
      .filter((r) => r.modifiedDuration !== null && (usdYieldConvention === "sa" ? r.impliedTirSaPct : r.impliedTirTeaPct) !== null)
      .map((r) => ({
        ticker: r.displayTicker,
        issuer: r.item.issuer,
        x: Number(r.modifiedDuration!.toFixed(2)),
        y: Number((usdYieldConvention === "sa" ? r.impliedTirSaPct! : r.impliedTirTeaPct!).toFixed(2)),
        ust: r.spreadOverUstBps,
        baseTicker: r.item.ticker,
      }))
      // Una ON en su último pago puede dar TIR negativa y aplastar la escala: queda solo en la tabla.
      .filter((d) => d.y > 0);

    return (
      <section className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-panel)] shadow-[0_1px_2px_rgba(15,23,42,0.04)] overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border-hairline)] px-5 py-3.5">
          <div>
            <h2 className="text-sm font-bold text-[var(--ink-primary)]">Obligaciones Negociables (ONs)</h2>
            {corporateMode === "bonds" ? (
              <>
                <p className="mt-0.5 text-xs text-[var(--ink-muted)]">{headline}</p>
                <UstCurveNote ust={ust} />
              </>
            ) : (
              <p className="mt-0.5 text-xs text-[var(--ink-muted)]">Quién emite: deuda, caja y resultados según el último balance</p>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div
              className="inline-flex rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-subtle)] p-0.5 text-xs"
              role="group"
              aria-label="Qué mostrar de las ONs"
            >
              {(["bonds", "issuers"] as const).map((mode) => (
                <button
                  key={mode}
                  type="button"
                  aria-pressed={corporateMode === mode}
                  onClick={() => setCorporateMode(mode)}
                  className={`rounded-md px-2.5 py-1 text-[0.6875rem] font-semibold cursor-pointer ${
                    corporateMode === mode ? "bg-[var(--brand-accent)] text-[var(--brand-ink-on)]" : "text-[var(--ink-secondary)]"
                  }`}
                >
                  {mode === "bonds" ? "ONs" : "Emisores"}
                </button>
              ))}
            </div>
            {corporateMode === "bonds" && (
              <>
                <div
                  className="inline-flex rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-subtle)] p-0.5 text-xs"
                  role="group"
                  aria-label="Base de dólar para ONs"
                >
                  <button
                    type="button"
                    aria-pressed={usdPriceBasis === "mep"}
                    title="Dólar MEP (especies D)"
                    onClick={() => onChangeUsdPriceBasis("mep")}
                    className={`rounded-md px-2.5 py-1 font-mono text-[0.6875rem] font-semibold cursor-pointer ${
                      usdPriceBasis === "mep" ? "bg-[var(--brand-accent)] text-[var(--brand-ink-on)]" : "text-[var(--ink-secondary)]"
                    }`}
                  >
                    MEP
                  </button>
                  <button
                    type="button"
                    aria-pressed={usdPriceBasis === "ccl"}
                    title="Dólar CCL / Cable (especies C)"
                    onClick={() => onChangeUsdPriceBasis("ccl")}
                    className={`rounded-md px-2.5 py-1 font-mono text-[0.6875rem] font-semibold cursor-pointer ${
                      usdPriceBasis === "ccl" ? "bg-[var(--brand-accent)] text-[var(--brand-ink-on)]" : "text-[var(--ink-secondary)]"
                    }`}
                  >
                    CCL
                  </button>
                </div>
                <div className="inline-flex rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-subtle)] p-0.5 text-xs">
                  <button
                    type="button"
                    onClick={() => onChangeUsdYieldConvention("tea")}
                    className={`rounded-md px-2 py-1 font-mono text-[0.6875rem] font-semibold cursor-pointer ${
                      usdYieldConvention === "tea" ? "bg-[var(--brand-accent)] text-[var(--brand-ink-on)]" : "text-[var(--ink-secondary)]"
                    }`}
                  >
                    TEA
                  </button>
                  <button
                    type="button"
                    onClick={() => onChangeUsdYieldConvention("sa")}
                    className={`rounded-md px-2 py-1 font-mono text-[0.6875rem] font-semibold cursor-pointer ${
                      usdYieldConvention === "sa" ? "bg-[var(--brand-accent)] text-[var(--brand-ink-on)]" : "text-[var(--ink-secondary)]"
                    }`}
                  >
                    Semestral
                  </button>
                </div>
                {executionCosts && onChangeExecutionCosts && (
                  <CostProfileSelector costs={executionCosts} onChange={onChangeExecutionCosts} idPrefix="corporate-table-cost" />
                )}
              </>
            )}
          </div>
        </div>

        {corporateMode === "issuers" ? (
          <IssuersTable onOpenIssuer={onOpenIssuer} />
        ) : (
          <>
            <div className="space-y-4 p-4">
              <div className="h-[16.25rem]">
                {scatterData.length > 0 ? (
                  <ResponsiveContainer width="100%" height="100%">
                    <ScatterChart margin={{ top: 10, right: 16, left: -7, bottom: 8 }}>
                      <CartesianGrid strokeDasharray="3 3" stroke="var(--border-hairline)" />
                      <XAxis
                        type="number"
                        dataKey="x"
                        name="MD"
                        tick={{ fontSize: "0.625rem", fill: "var(--ink-muted)", fontFamily: "var(--font-mono)" }}
                        tickFormatter={(v: number) => `${formatNumberAR(v, 1)}a`}
                      />
                      <YAxis
                        type="number"
                        dataKey="y"
                        name="TIR"
                        tick={{ fontSize: "0.625rem", fill: "var(--ink-muted)", fontFamily: "var(--font-mono)" }}
                        tickFormatter={(v: number) => `${formatNumberAR(v, 1)}%`}
                      />
                      <Tooltip
                        content={({ active, payload }) => {
                          if (!active || !payload || payload.length === 0) return null;
                          const d = payload[0].payload as (typeof scatterData)[number];
                          return (
                            <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-panel)] px-3 py-2 text-xs shadow-md font-mono tabular-nums">
                              <div className="font-bold text-[var(--ink-primary)]">{d.ticker} · {d.issuer}</div>
                              <div>MD {formatNumberAR(d.x, 2)}a · TIR {formatPct(d.y, 2)}</div>
                              {d.ust !== null && <div className="text-[var(--ink-muted)]">vs UST {d.ust > 0 ? "+" : ""}{d.ust} pb</div>}
                            </div>
                          );
                        }}
                      />
                      <Scatter
                        name="ONs"
                        data={scatterData}
                        fill="var(--brand-accent)"
                        isAnimationActive={false}
                        cursor="pointer"
                        onClick={(_, index) => onSelectBond(scatterData[index].baseTicker)}
                      />
                    </ScatterChart>
                  </ResponsiveContainer>
                ) : (
                  <div className="flex h-full items-center justify-center rounded-lg border border-dashed border-[var(--border-hairline)] text-xs text-[var(--ink-muted)]">
                    Sin cotizaciones en vivo de ONs{unpriced < rows.length ? "" : ` en ${DOLLAR_NAME[usdPriceBasis]}`}.
                  </div>
                )}
              </div>

              {unpriced > 0 && unpriced < rows.length && (
                <p id="corporate-unpriced-note" className="text-[0.6875rem] text-[var(--ink-muted)]">
                  Precios y TIR en {DOLLAR_NAME[usdPriceBasis]}. {unpriced} de {rows.length} ONs no tienen precio en{" "}
                  {DOLLAR_NAME[usdPriceBasis]}: van al final de la tabla y no están en el gráfico.
                </p>
              )}

              <div className="overflow-x-auto">
                <table className="w-full min-w-[58rem] border-collapse text-left text-xs">
                  <thead>
                    <tr className="border-b border-[var(--border-hairline)] bg-[var(--surface-subtle)] text-[0.625rem] font-semibold uppercase tracking-wider text-[var(--ink-muted)]">
                      <th className="py-2 pl-2 pr-2">Ticker</th>
                      <th className="px-2 py-2">Emisor</th>
                      <th className="px-1.5 py-2 text-center">Ley</th>
                      <th className="px-1.5 py-2 text-right">Cupón</th>
                      <th className="px-1.5 py-2 text-right">Precio</th>
                      <th className="px-1.5 py-2 text-right">TIR</th>
                      <th
                        className="px-1.5 py-2 text-right"
                        title="La menor entre la TIR a vencimiento y la de cada rescate que el emisor puede ejercer"
                      >
                        Peor TIR
                      </th>
                      <th className="px-1.5 py-2 text-right" title="TIR y peor TIR comprando la especie D a la punta vendedora, con comisión">
                        Compra MEP
                      </th>
                      <th className="px-1.5 py-2 text-right" title="TIR y peor TIR comprando la especie C a la punta vendedora, con comisión">
                        Compra cable
                      </th>
                      <th className="px-1.5 py-2 text-right">MD</th>
                      <th className="px-1.5 py-2 text-right">vs UST</th>
                      <th className="px-2 py-2 text-right">Op. (M)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border-hairline)] font-mono tabular-nums">
                    {rows.map((r) => {
                      const tir = usdYieldConvention === "sa" ? r.impliedTirSaPct : r.impliedTirTeaPct;
                      return (
                        <tr
                          key={r.item.ticker}
                          onClick={() => onSelectBond(r.item.ticker)}
                          className="cursor-pointer hover:bg-[var(--surface-hover)]"
                        >
                          <td className="py-2 pl-2 pr-2 font-bold text-[var(--ink-primary)]">
                            <button type="button" aria-label={`Ver detalle de ${r.displayTicker}`} className="cursor-pointer hover:underline">
                              {r.displayTicker}
                            </button>
                          </td>
                          <td className="px-2 py-2 font-sans text-[var(--ink-secondary)]">
                            <div>{r.item.issuer}</div>
                            <div className="text-[0.625rem] text-[var(--ink-muted)]">{r.item.sector}</div>
                          </td>
                          <td className="px-1.5 py-2 text-center">
                            <span className="whitespace-nowrap rounded bg-[var(--surface-muted)] px-1 py-0.5 text-[0.625rem] font-semibold text-[var(--ink-secondary)]">
                              {r.item.law === "NY" ? "Ley NY" : "Ley AR"}
                            </span>
                          </td>
                          <td className="px-1.5 py-2 text-right text-[var(--ink-secondary)]">{formatPct(r.item.couponTnaPct, 2)}</td>
                          <td className="px-1.5 py-2 text-right font-semibold text-[var(--ink-primary)]">
                            {r.price !== null ? (
                              formatMoney(r.price, "USD")
                            ) : (
                              <span className="whitespace-nowrap font-sans text-[0.625rem] font-normal text-[var(--ink-muted)]">
                                sin precio
                              </span>
                            )}
                            {r.price !== null && r.priceWarning && (
                              <span title={r.priceWarning} aria-label={r.priceWarning} className="ml-1 text-[var(--signal-warn)]">
                                ≈
                              </span>
                            )}
                          </td>
                          <td className="px-1.5 py-2 text-right font-bold text-[var(--brand-accent)]">
                            {tir !== null ? formatPct(tir, 2) : "—"}
                          </td>
                          <td className="px-1.5 py-2 text-right">
                            <YieldToWorstCell row={r} convention={usdYieldConvention} />
                          </td>
                          <td className="px-1.5 py-2 text-right">
                            <PurchaseYieldCell side={corporatePurchases?.[r.item.ticker]?.mep} convention={usdYieldConvention} />
                          </td>
                          <td className="px-1.5 py-2 text-right">
                            <PurchaseYieldCell side={corporatePurchases?.[r.item.ticker]?.cable} convention={usdYieldConvention} />
                          </td>
                          <td className="px-1.5 py-2 text-right text-[var(--ink-secondary)]">
                            {r.modifiedDuration !== null ? formatNumberAR(r.modifiedDuration, 2) : "—"}
                          </td>
                          <td className="whitespace-nowrap px-1.5 py-2 text-right text-[var(--ink-secondary)]">
                            {r.spreadOverUstBps !== null ? `${r.spreadOverUstBps > 0 ? "+" : ""}${r.spreadOverUstBps} pb` : "—"}
                          </td>
                          <td className="px-2 py-2 text-right text-[var(--ink-muted)]">
                            {r.volumeArsM !== null ? formatNumberAR(r.volumeArsM, 1) : "—"}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
            {retiredCorporates.length > 0 && (
              <details id="retired-corporates" className="border-t border-[var(--border-hairline)] px-5 py-3 text-xs">
                <summary className="cursor-pointer font-semibold text-[var(--ink-secondary)]">
                  Vencidas o rescatadas ({retiredCorporates.length})
                </summary>
                <ul className="mt-2 space-y-1 text-[var(--ink-muted)]">
                  {retiredCorporates.map((r) => (
                    <li key={r.ticker}>
                      <span className="font-mono font-semibold text-[var(--ink-secondary)]">{r.ticker}</span> · {r.issuer} ·{" "}
                      {r.status === "REDEEMED" ? "rescatada" : "vencida"}{" "}
                      {r.endedOn.length === 10 ? `el ${formatDateAR(r.endedOn)}` : `en ${formatMonthLabel(r.endedOn)}`} · {r.source}
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </>
        )}
      </section>
    );
  }

  // Familias valuadas por el motor DCF
  const familyRows = valuations
    .filter((v) => {
      if (family === "SOBERANOS") return v.bond.type === "HARD_DOLLAR";
      if (family === "BOPREAL") return v.bond.type === "BOPREAL";
      if (family === "FIXED") return v.bond.type === "FIXED";
      if (family === "TAMAR") return v.bond.type === "TAMAR";
      if (family === "DUAL") {
        return v.bond.type === "DUAL_CER_TAMAR" || v.bond.type === "DUAL_TAMAR_DL";
      }
      if (family === "CER") return v.bond.type === "CER";
      return v.bond.type === "DOLLAR_LINKED";
    })
    .map(atPutHorizon)
    .sort((a, b) => a.daysToMaturity - b.daysToMaturity);

  const primaryYield = (v: BondValuation): number | null =>
    displayYieldForBond(v, usdYieldConvention, arsYieldMetric).value;
  const isPesoRate = family === "FIXED" || family === "TAMAR" || family === "DUAL";
  const secondaryArsMetrics = ARS_METRICS.filter((m) => m !== arsYieldMetric);
  const inUsdUnit = (teaPct: number | null) =>
    teaPct === null ? null : teaToUnit(teaPct, usdYieldConvention);
  const sovMedianTir = inUsdUnit(analytics.sovereignStats.medianTirPct);
  const sovShortTir = inUsdUnit(analytics.sovereignStats.shortLegTirPct);
  const sovLongTir = inUsdUnit(analytics.sovereignStats.longLegTirPct);
  const historyDisplay = historyDisplayForType(
    familyRows[0]?.bond.type ?? "HARD_DOLLAR",
    usdYieldConvention,
    arsYieldMetric
  );

  const maxPrimaryYield = Math.max(
    0.01,
    ...familyRows
      .map((v) => primaryYield(v) ?? 0)
      .filter((x) => Number.isFinite(x) && x > 0)
  );

  // Matriz forward para FIXED
  const forwardTickers = analytics.lecapForwards.orderedTickers;
  const allForwardValues: number[] = [];
  for (const fromTk of forwardTickers) {
    for (const toTk of forwardTickers) {
      const cell = analytics.lecapForwards.matrix[fromTk]?.[toTk];
      if (cell) allForwardValues.push(cell.forwardTemPct);
    }
  }
  const avgForwardTem =
    allForwardValues.length > 0
      ? allForwardValues.reduce((s, x) => s + x, 0) / allForwardValues.length
      : 2;

  // Movers soberanos
  const sovMovers =
    family === "SOBERANOS"
      ? [...familyRows]
          .filter((v) => v.quote?.pctChange != null)
          .sort(
            (a, b) =>
              Math.abs(b.quote?.pctChange ?? 0) - Math.abs(a.quote?.pctChange ?? 0)
          )
          .slice(0, 5)
      : [];

  const titleByFamily: Record<Exclude<FamilyKey, "PROVINCIALES" | "CORPORATES">, string> = {
    SOBERANOS: "Curva Soberana Hard Dollar",
    BOPREAL: "Curva BOPREAL (BCRA) vs Tesoro Ley ARG",
    FIXED: "Tasa Fija en Pesos (LECAP y BONCAP)",
    TAMAR: "Curva TAMAR vs Tasa Fija",
    DUAL: "Bonos Duales (CER / TAMAR y TAMAR / DL)",
    CER: "Curva CER (LECER y BONCER)",
    DL: "Curva Dólar Linked (A3500)",
  };

  // Demasiadas columnas para dos tercios de una pantalla de 1.440 px.
  const wideTable = family === "SOBERANOS" || family === "BOPREAL" || family === "DUAL" || family === "CER";

  const showMepWarning =
    (family === "SOBERANOS" || family === "BOPREAL") &&
    usdPriceBasis === "mep" &&
    canjePct !== null &&
    canjePct > CANJE_WARNING_PCT;

  return (
    <div className="space-y-4">
      {showMepWarning && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-300 bg-amber-50 px-4 py-2.5 text-xs text-amber-900">
          <span>
            Estás viendo precios <strong>MEP</strong> con el canje en{" "}
            <strong className="font-mono">{formatPct(canjePct, 2)}</strong>. Las TIRs del tramo
            corto quedan cientos de pb por debajo de las de CCL (Cable): para comparar con el EMBI o entre
            bonos, usá CCL (Cable).
          </span>
          <button
            type="button"
            onClick={() => onChangeUsdPriceBasis("ccl")}
            className="rounded-md border border-amber-400 bg-[var(--surface-panel)] px-2 py-1 font-semibold text-amber-900 hover:bg-amber-100 cursor-pointer"
          >
            Ver en CCL
          </button>
        </div>
      )}
      {family === "SOBERANOS" && (
        <div
          className="inline-flex flex-wrap items-center gap-1 rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-panel)] p-1 shadow-[var(--shadow-card)]"
          role="tablist"
          aria-label="Secciones de Soberanos Hard Dollar"
        >
          {(
            [
              { id: "curve" as const, label: "Curva y Tabla" },
              { id: "heatmap" as const, label: "Mapa de calor" },
              { id: "signals" as const, label: "Señales de Mesa" },
              { id: "risk" as const, label: "Sensibilidad y Distressed" },
              { id: "history" as const, label: "Histórico" },
            ] as const
          ).map((t) => (
            <button
              key={t.id}
              id={`sov-subtab-${t.id}`}
              type="button"
              role="tab"
              aria-selected={sovSubTab === t.id}
              onClick={() => onChangeSovSubTab(t.id)}
              className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors cursor-pointer ${
                sovSubTab === t.id
                  ? "bg-[var(--brand-accent)] text-[var(--brand-ink-on)] shadow-xs"
                  : "text-[var(--ink-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--ink-primary)]"
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>
      )}

      {(family !== "SOBERANOS" || sovSubTab === "curve") && (
      <section className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-panel)] shadow-[0_1px_2px_rgba(15,23,42,0.04)] overflow-hidden">
        {/* Encabezado con titular editorial y controles nativos */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border-hairline)] px-5 py-3.5">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="font-display text-lg font-medium tracking-tight text-[var(--ink-primary)]">
                {titleByFamily[family]}
              </h2>
              <span
                title="Las curvas teóricas, TIRs de referencia y spreads vs curva/UST se calibran siempre sobre Mid. La columna Long compara VP contra punta Ask ejecutable."
                className="rounded-md border border-[var(--border-hairline)] bg-[var(--surface-subtle)] px-2 py-0.5 font-mono text-[0.625rem] font-medium text-[var(--ink-muted)]"
              >
                Curva Mid · Long vs Ask
              </span>
            </div>
            <p className="mt-0.5 text-xs text-[var(--ink-secondary)]">{headline}</p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {(family === "SOBERANOS" || family === "BOPREAL") && (
              <>
                <UsdBasisToggle value={usdPriceBasis} onChange={onChangeUsdPriceBasis} idPrefix="family-usd" />

                <div className="inline-flex rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-subtle)] p-0.5 text-xs">
                  <button
                    type="button"
                    onClick={() => onChangeUsdYieldConvention("tea")}
                    title="Convención IAMC / BYMA (TEA ACT/365)"
                    className={`rounded-md px-2 py-1 font-mono text-[0.6875rem] font-semibold cursor-pointer ${
                      usdYieldConvention === "tea" ? "bg-[var(--brand-accent)] text-[var(--brand-ink-on)]" : "text-[var(--ink-secondary)]"
                    }`}
                  >
                    TEA
                  </button>
                  <button
                    type="button"
                    onClick={() => onChangeUsdYieldConvention("sa")}
                    title="Convención Bloomberg / NY (Semestral)"
                    className={`rounded-md px-2 py-1 font-mono text-[0.6875rem] font-semibold cursor-pointer ${
                      usdYieldConvention === "sa" ? "bg-[var(--brand-accent)] text-[var(--brand-ink-on)]" : "text-[var(--ink-secondary)]"
                    }`}
                  >
                    Semestral
                  </button>
                </div>
              </>
            )}

            {(family === "TAMAR" || family === "DUAL") && (
              <div
                role="group"
                aria-label="Qué muestra el gráfico"
                className="inline-flex rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-subtle)] p-0.5 text-xs"
              >
                {(
                  [
                    ["margin", "Margen"],
                    ["curve", "Tasa proyectada"],
                  ] as const
                ).map(([k, label]) => (
                  <button
                    key={k}
                    type="button"
                    aria-pressed={floatingMode === k}
                    onClick={() => setFloatingMode(k)}
                    className={`cursor-pointer rounded-md px-2.5 py-1 text-[0.6875rem] font-semibold ${
                      floatingMode === k
                        ? "bg-[var(--brand-accent)] text-[var(--brand-ink-on)]"
                        : "text-[var(--ink-secondary)]"
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            )}

            {isPesoRate && (
              <ArsMetricToggle
                value={arsYieldMetric}
                onChange={onChangeArsYieldMetric}
                idPrefix="family-ars"
              />
            )}

            {family === "CER" && (
              <div className="inline-flex rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-subtle)] p-0.5 text-xs">
                <button
                  type="button"
                  onClick={() => setCerMode("curve")}
                  className={`rounded-md px-2.5 py-1 text-[0.6875rem] font-semibold cursor-pointer ${
                    cerMode === "curve" ? "bg-teal-700 text-white" : "text-[var(--ink-secondary)]"
                  }`}
                >
                  Curva
                </button>
                <button
                  type="button"
                  onClick={() => setCerMode("vs_fixed")}
                  className={`rounded-md px-2.5 py-1 text-[0.6875rem] font-semibold cursor-pointer ${
                    cerMode === "vs_fixed" ? "bg-teal-700 text-white" : "text-[var(--ink-secondary)]"
                  }`}
                >
                  Contra la fija
                </button>
              </div>
            )}

            {family === "DL" && (
              <div className="inline-flex rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-subtle)] p-0.5 text-xs">
                <button
                  type="button"
                  onClick={() => setDlMode("curve")}
                  className={`rounded-md px-2.5 py-1 text-[0.6875rem] font-semibold cursor-pointer ${
                    dlMode === "curve" ? "bg-amber-600 text-white" : "text-[var(--ink-secondary)]"
                  }`}
                >
                  En dólares
                </button>
                <button
                  type="button"
                  onClick={() => setDlMode("vs_fixed")}
                  className={`rounded-md px-2.5 py-1 text-[0.6875rem] font-semibold cursor-pointer ${
                    dlMode === "vs_fixed" ? "bg-amber-600 text-white" : "text-[var(--ink-secondary)]"
                  }`}
                >
                  Contra la fija
                </button>
              </div>
            )}
          </div>
        </div>

        {/* Curva a la izquierda (4) y tabla a la derecha (8); con tablas anchas, recién desde 2xl */}
        <div className={`grid grid-cols-1 gap-4 p-4 xl:p-5 ${wideTable ? "2xl:grid-cols-12" : "xl:grid-cols-12"}`}>
          <div className={`rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-subtle)] p-3 ${wideTable ? "2xl:col-span-4" : "xl:col-span-4"}`}>
            <YieldCurveChart
              family={family}
              valuations={valuations}
              analytics={analytics}
              usdYieldConvention={usdYieldConvention}
              arsYieldMetric={arsYieldMetric}
              cerMode={cerMode}
              dlMode={dlMode}
              floatingMode={floatingMode}
              tamarSpotTNA={tamarSpotTNA}
              caucion1dTna={caucion1dTna}
              arsDiscountCurve={arsDiscountCurve}
              onSelectBond={onSelectBond}
            />
          </div>

          <div className={`overflow-x-auto ${wideTable ? "2xl:col-span-8" : "xl:col-span-8"}`}>
            {(family === "SOBERANOS" || family === "BOPREAL") && <UstCurveNote ust={ust} className="mb-1.5" />}
            <table className={`w-full min-w-[40rem] border-collapse text-left text-xs ${wideTable ? "lg:max-xl:[&_:is(td,th)]:px-1" : "lg:max-2xl:[&_:is(td,th)]:px-1"}`}>
              <thead>
                <tr className="border-b border-[var(--border-hairline)] bg-[var(--surface-subtle)] text-[0.625rem] font-semibold uppercase tracking-wider text-[var(--ink-muted)]">
                  <th className="w-7 py-2 pl-2" />
                  <th className="py-2 pr-2">Bono</th>
                  <th className="px-1.5 py-2 text-right">
                    {family === "SOBERANOS" || family === "BOPREAL" ? "MD" : "Días"}
                  </th>
                  <th className="px-1.5 py-2 text-right">Precio</th>
                  <th className="px-1.5 py-2 text-right">Var.</th>
                  <th className="px-2 py-2 text-right">
                    {isPesoRate
                      ? `${ARS_METRIC_LABEL[arsYieldMetric]}${family === "FIXED" ? "" : " proy."}`
                      : family === "CER"
                        ? "TIR Real"
                        : family === "DL"
                          ? "TIR A3500"
                          : usdYieldLabel(usdYieldConvention)}
                  </th>

                  {family === "FIXED" && (
                    <>
                      {secondaryArsMetrics.map((m) => (
                        <th key={m} className="px-1.5 py-2 text-right">
                          {ARS_METRIC_LABEL[m]}
                        </th>
                      ))}
                      <th className="px-1.5 py-2 text-right" title="Tasa implícita hasta el próximo vencimiento, en TEM">
                        Entre vtos (TEM)
                      </th>
                    </>
                  )}
                  {family === "CER" && (
                    <>
                      <th className="px-1.5 py-2 text-right">Empate</th>
                      <th className="px-1.5 py-2 text-right">Entre vtos</th>
                      <th className="px-1.5 py-2 text-right">Par.</th>
                    </>
                  )}
                  {family === "TAMAR" && (
                    <>
                      <th className="px-1.5 py-2 text-right">Empate</th>
                      <th className="px-1.5 py-2 text-right" title={MARGIN_HELP}>Margen</th>
                      <th className="px-1.5 py-2 text-right" title="Margen fijo sobre TAMAR con el que se emitió">Emisión</th>
                      <th className="px-1.5 py-2 text-right">Vence</th>
                    </>
                  )}
                  {family === "DUAL" && (
                    <>
                      <th className="px-1.5 py-2 text-right" title={MARGIN_HELP}>Margen</th>
                      <th className="px-1.5 py-2 text-right" title="TIR real sobre CER si al vencimiento paga la pata CER">TIR CER</th>
                      <th className="whitespace-nowrap px-2 py-2">Paga por TAMAR salvo que…</th>
                      <th className="px-1.5 py-2 text-right">Vence</th>
                    </>
                  )}
                  {family === "DL" && (
                    <>
                      <th className="px-1.5 py-2 text-right">Empate</th>
                      <th className="px-1.5 py-2 text-right">vs Fija</th>
                      <th className="px-1.5 py-2 text-right">Par.</th>
                    </>
                  )}
                  {(family === "SOBERANOS" || family === "BOPREAL") && (
                    <>
                      <th className="px-1.5 py-2 text-right">Par.</th>
                      <th className="px-1.5 py-2 text-right" title="G-spread: TIR menos el Treasury interpolado a la vida promedio del bono">vs UST</th>
                      <th className="px-1.5 py-2 text-right" title="Spread constante sobre la curva UST cero cupón, flujo por flujo">Z-spread</th>
                      <th className="px-1.5 py-2 text-right" title="TIR del bono menos la que tendría si cada pago se descontara con la curva de su ley. Positivo: rinde más que la curva.">vs Curva</th>
                    </>
                  )}

                  <th className="px-1.5 py-2 text-right">Long</th>
                  <th className="py-2 pl-1.5 pr-2 text-right">Operado</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-hairline)]">
                {familyRows.map((v) => {
                  const m = analytics.metricsByTicker[v.bond.ticker];
                  const py = primaryYield(v);
                  const isFav = favorites.has(v.bond.ticker);
                  const barW = inlineBarWidth(py, maxPrimaryYield);

                  return (
                    <tr
                      key={v.bond.ticker}
                      onClick={() => onSelectBond(v.bond.ticker)}
                      className="hover:bg-sky-50/50 cursor-pointer transition-colors"
                    >
                      <td
                        className="py-2 pl-2"
                        onClick={(e) => {
                          e.stopPropagation();
                          onToggleFavorite(v.bond.ticker);
                        }}
                      >
                        <button
                          type="button"
                          aria-label={`Marcar ${v.bond.ticker} como favorito`}
                          className="text-[var(--ink-muted)] hover:text-amber-500 cursor-pointer"
                        >
                          <Star
                            className={`h-3.5 w-3.5 ${
                              isFav ? "fill-amber-400 text-amber-500" : ""
                            }`}
                          />
                        </button>
                      </td>
                      <td className="py-2 pr-2">
                        <div className="flex items-center gap-1.5">
                          <span className="font-mono font-bold text-[var(--ink-primary)]">
                            {v.quoteTicker}
                          </span>
                          <CouponCutBadge valuation={v} />
                          {v.putHorizon && (
                            <span
                              title={putHorizonNote(v, arsYieldMetric) ?? undefined}
                              className="whitespace-nowrap rounded border border-[var(--border-hairline)] bg-[var(--surface-subtle)] px-1 py-0.5 text-[0.625rem] font-semibold text-[var(--ink-secondary)]"
                            >
                              al put {formatDateAR(v.putHorizon.date).slice(3)}
                            </span>
                          )}
                          {v.bond.law && (family === "SOBERANOS" || family === "BOPREAL") && (
                            <span
                              className={`rounded px-1 py-0.5 font-mono text-[0.625rem] font-semibold ${
                                v.bond.law === "NY"
                                  ? "bg-amber-50 text-amber-800 border border-amber-200"
                                  : "bg-sky-50 text-[var(--brand-accent)] border border-sky-200"
                              }`}
                            >
                              {v.bond.law}
                            </span>
                          )}
                          {v.bond.indenture && family === "SOBERANOS" && (
                            <span
                              title={
                                v.bond.indenture === "2005"
                                  ? "Indenture 2005: CACs más exigentes (85% agregado y 66,67% por serie). Más poder de bloqueo ante una reestructuración."
                                  : "Indenture 2016: CACs estándar (66,67% agregado y 50% por serie)."
                              }
                              className={`rounded px-1 py-0.5 font-mono text-[0.625rem] font-semibold border ${
                                v.bond.indenture === "2005"
                                  ? "bg-violet-50 text-violet-800 border-violet-200"
                                  : "bg-[var(--surface-subtle)] text-[var(--ink-muted)] border-[var(--border-hairline)]"
                              }`}
                            >
                              {`Ind.${v.bond.indenture.slice(2)}`}
                            </span>
                          )}
                          {v.quote?.isDerived && (
                            <span
                              title="Sin cotización propia en el feed: precio derivado de la especie D por el canje."
                              className="font-mono text-[0.625rem] font-semibold text-amber-700"
                            >
                              ≈
                            </span>
                          )}
                          {isDimmedQuote(v.quoteQuality) && <QuoteQualityBadge quality={v.quoteQuality} />}
                        </div>
                      </td>
                      <td className="px-1.5 py-2 text-right font-mono tabular-nums text-[var(--ink-secondary)]">
                        {family === "SOBERANOS" || family === "BOPREAL"
                          ? v.modifiedDuration !== null
                            ? `${formatNumberAR(v.modifiedDuration, 2)}a`
                            : "—"
                          : v.daysToMaturity}
                      </td>
                      <td className="px-1.5 py-2 text-right font-mono tabular-nums text-[var(--ink-primary)]">
                        {formatMoney(v.marketPrice, v.displayCurrency)}
                      </td>
                      <td
                        className={`px-1.5 py-2 text-right font-mono tabular-nums ${
                          (v.quote?.pctChange ?? 0) > 0
                            ? "text-emerald-700"
                            : (v.quote?.pctChange ?? 0) < 0
                              ? "text-rose-700"
                              : "text-[var(--ink-muted)]"
                        }`}
                      >
                        {v.quote?.pctChange != null
                          ? formatPct(v.quote.pctChange, 2, true)
                          : "—"}
                      </td>
                      <td className="px-2 py-2 text-right">
                        <div className="relative ml-auto w-20 overflow-hidden rounded bg-[var(--surface-muted)] px-1.5 py-0.5">
                          <div
                            className="absolute inset-y-0 left-0 bg-sky-200/75"
                            style={{ width: `${barW}%` }}
                          />
                          <span className="relative font-mono font-bold tabular-nums text-[var(--ink-primary)]">
                            {py !== null ? formatPct(py, 2) : "—"}
                          </span>
                        </div>
                      </td>

                      {family === "FIXED" && (
                        <>
                          {secondaryArsMetrics.map((metric) => (
                            <td
                              key={metric}
                              className="px-1.5 py-2 text-right font-mono tabular-nums text-[var(--ink-secondary)]"
                            >
                              {v.impliedTEA !== null
                                ? formatPct(teaToUnit(v.impliedTEA, metric), metric === "tem" ? 2 : 1)
                                : "—"}
                            </td>
                          ))}
                          <td className="px-1.5 py-2 text-right font-mono tabular-nums text-[var(--ink-secondary)]">
                            {m?.forwardToNextPct != null
                              ? formatPct(m.forwardToNextPct, 2)
                              : "—"}
                          </td>
                        </>
                      )}

                      {family === "CER" && (
                        <>
                          <td className="px-1.5 py-2 text-right font-mono tabular-nums text-[var(--ink-secondary)]">
                            {m?.breakevenPct != null ? formatPct(m.breakevenPct, 2) : "—"}
                          </td>
                          <td className="px-1.5 py-2 text-right font-mono tabular-nums text-[var(--ink-secondary)]">
                            {m?.forwardToNextPct != null
                              ? formatPct(m.forwardToNextPct, 2)
                              : "—"}
                          </td>
                          <td className="px-1.5 py-2 text-right font-mono tabular-nums text-[var(--ink-secondary)]">
                            {v.parityPct !== null ? formatPct(v.parityPct, 1) : "—"}
                          </td>
                        </>
                      )}

                      {family === "TAMAR" && (
                        <>
                          <td className="px-1.5 py-2 text-right font-mono tabular-nums font-semibold text-[var(--ink-primary)]">
                            {m?.breakevenPct != null ? formatPct(m.breakevenPct, 1) : "—"}
                          </td>
                          <td className="px-1.5 py-2 text-right font-mono font-semibold tabular-nums text-[var(--ink-primary)]">
                            {m?.marketMarginPct != null ? formatPct(m.marketMarginPct, 2, true) : "—"}
                          </td>
                          <td className="px-1.5 py-2 text-right font-mono tabular-nums text-[var(--ink-muted)]">
                            {formatPct((v.bond.spreadTNA ?? 0) * 100, 2)}
                          </td>
                          <td className="px-1.5 py-2 text-right font-mono tabular-nums text-[var(--ink-muted)]">
                            {formatDateAR(v.bond.maturityDate).slice(0, 5)}/
                            {v.bond.maturityDate.slice(2, 4)}
                          </td>
                        </>
                      )}

                      {family === "DUAL" && (
                        <>
                          <td className="px-1.5 py-2 text-right font-mono font-semibold tabular-nums text-[var(--ink-primary)]">
                            {m?.marketMarginPct != null ? formatPct(m.marketMarginPct, 2, true) : "—"}
                          </td>
                          <td className="px-1.5 py-2 text-right font-mono tabular-nums text-[var(--ink-secondary)]">
                            {m?.cerLegRealPct != null ? formatPct(m.cerLegRealPct, 2) : "—"}
                          </td>
                          <td className="whitespace-nowrap px-2 py-2 text-[0.6875rem] text-[var(--ink-secondary)]">
                            {m?.dualSwitchCondition ?? "—"}
                          </td>
                          <td className="px-1.5 py-2 text-right font-mono tabular-nums text-[var(--ink-muted)]">
                            {formatDateAR(v.bond.maturityDate)}
                          </td>
                        </>
                      )}

                      {family === "DL" && (
                        <>
                          <td className="px-1.5 py-2 text-right font-mono tabular-nums text-[var(--ink-secondary)]">
                            {m?.breakevenPct != null ? formatPct(m.breakevenPct, 2) : "—"}
                          </td>
                          <td
                            className={`px-1.5 py-2 text-right font-mono font-semibold tabular-nums ${
                              (m?.spreadVsFixedPct ?? 0) > 0
                                ? "text-emerald-700"
                                : (m?.spreadVsFixedPct ?? 0) < 0
                                  ? "text-rose-700"
                                  : "text-[var(--ink-muted)]"
                            }`}
                          >
                            {m?.spreadVsFixedPct != null
                              ? `${m.spreadVsFixedPct > 0 ? "+" : ""}${formatNumberAR(m.spreadVsFixedPct, 2)} pp`
                              : "—"}
                          </td>
                          <td className="px-1.5 py-2 text-right font-mono tabular-nums text-[var(--ink-secondary)]">
                            {v.parityPct !== null ? formatPct(v.parityPct, 1) : "—"}
                          </td>
                        </>
                      )}

                      {(family === "SOBERANOS" || family === "BOPREAL") && (
                        <>
                          <td className="px-1.5 py-2 text-right font-mono tabular-nums text-[var(--ink-secondary)]">
                            {v.parityPct !== null ? formatPct(v.parityPct, 1) : "—"}
                          </td>
                          <td className="whitespace-nowrap px-1.5 py-2 text-right font-mono tabular-nums text-[var(--ink-secondary)]">
                            {ustSpreads?.[v.bond.ticker] != null
                              ? `${ustSpreads[v.bond.ticker].spreadOverUstBps > 0 ? "+" : ""}${ustSpreads[v.bond.ticker].spreadOverUstBps} pb`
                              : "—"}
                          </td>
                          <td className="whitespace-nowrap px-1.5 py-2 text-right font-mono tabular-nums text-[var(--ink-secondary)]">
                            {zSpreads?.[v.bond.ticker] != null
                              ? `${zSpreads[v.bond.ticker] > 0 ? "+" : ""}${zSpreads[v.bond.ticker]} pb`
                              : "—"}
                          </td>
                          <td
                            className={`whitespace-nowrap px-1.5 py-2 text-right font-mono tabular-nums ${
                              (m?.spreadVsCurveBps ?? 0) > 25
                                ? "font-semibold text-emerald-700"
                                : (m?.spreadVsCurveBps ?? 0) < -25
                                  ? "font-semibold text-rose-700"
                                  : "text-[var(--ink-secondary)]"
                            }`}
                          >
                            {m?.spreadVsCurveBps != null
                              ? `${m.spreadVsCurveBps > 0 ? "+" : ""}${Math.round(m.spreadVsCurveBps)} pb`
                              : "—"}
                          </td>
                        </>
                      )}

                      <td
                        className={`px-1.5 py-2 text-right font-mono font-semibold tabular-nums ${
                          v.isExecutableArbitrage ? "text-emerald-700" : "text-[var(--ink-muted)]"
                        }`}
                      >
                        {formatPct(v.longEdgePct, 2, true)}
                      </td>
                      <td className="py-2 pl-1.5 pr-2 text-right font-mono tabular-nums text-[var(--ink-secondary)]">
                        {v.tradedVolumeMoney !== null
                          ? formatCompactVolume(v.tradedVolumeMoney)
                          : "—"}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      </section>
      )}

      {/* Bloques específicos inferiores */}
      {family === "SOBERANOS" && sovSubTab === "curve" && (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
          <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-panel)] p-4 shadow-[0_1px_2px_rgba(15,23,42,0.03)] lg:col-span-5">
            <h3 className="mb-3 text-xs font-semibold uppercase tracking-wider text-[var(--ink-muted)]">
              Estadísticas Curva Soberana
            </h3>
            <div className="grid grid-cols-2 gap-2.5 text-xs">
              <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-subtle)] p-2.5">
                <div className="text-[0.625rem] uppercase text-[var(--ink-muted)]">{usdYieldLabel(usdYieldConvention)} mediana</div>
                <div className="mt-0.5 font-mono text-base font-bold text-[var(--ink-primary)]">
                  {formatPct(sovMedianTir, 2)}
                </div>
              </div>
              <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-subtle)] p-2.5">
                <div className="text-[0.625rem] uppercase text-[var(--ink-muted)]">Duration Mediana</div>
                <div className="mt-0.5 font-mono text-base font-bold text-[var(--ink-primary)]">
                  {analytics.sovereignStats.medianDuration !== null
                    ? `${formatNumberAR(analytics.sovereignStats.medianDuration, 2)} a`
                    : "—"}
                </div>
              </div>
              <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-subtle)] p-2.5">
                <div className="text-[0.625rem] uppercase text-[var(--ink-muted)]">Paridad Mediana</div>
                <div className="mt-0.5 font-mono text-base font-bold text-[var(--ink-primary)]">
                  {formatPct(analytics.sovereignStats.medianParityPct, 1)}
                </div>
              </div>
              <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-subtle)] p-2.5">
                <div className="text-[0.625rem] uppercase text-[var(--ink-muted)]">Operado Hoy</div>
                <div className="mt-0.5 font-mono text-base font-bold text-[var(--ink-primary)]">
                  ${formatCompactVolume(analytics.sovereignStats.totalVolumeARS)}
                </div>
              </div>
              <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-subtle)] p-2.5">
                <div className="text-[0.625rem] uppercase text-[var(--ink-muted)]">Tramo Corto (&lt;2,5a)</div>
                <div className="mt-0.5 font-mono text-base font-bold text-[var(--ink-primary)]">
                  {formatPct(sovShortTir, 2)}
                </div>
              </div>
              <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-subtle)] p-2.5">
                <div className="text-[0.625rem] uppercase text-[var(--ink-muted)]">Tramo Largo (≥2,5a)</div>
                <div className="mt-0.5 font-mono text-base font-bold text-[var(--ink-primary)]">
                  {formatPct(sovLongTir, 2)}
                </div>
              </div>
              <div
                className="col-span-2 rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-subtle)] p-2.5"
                title="TIR mediana del tramo largo menos la del tramo corto. Negativa = curva invertida: el roll-down resta."
              >
                <div className="text-[0.625rem] uppercase text-[var(--ink-muted)]">Pendiente (largo − corto)</div>
                <div
                  className={`mt-0.5 font-mono text-base font-bold ${
                    sovLongTir !== null &&
                    sovShortTir !== null &&
                    sovLongTir < sovShortTir
                      ? "text-rose-700"
                      : "text-[var(--ink-primary)]"
                  }`}
                >
                  {sovLongTir !== null && sovShortTir !== null
                    ? `${sovLongTir >= sovShortTir ? "+" : ""}${Math.round(
                        (sovLongTir - sovShortTir) * 100
                      )} pb${sovLongTir < sovShortTir ? " · invertida" : ""}`
                    : "—"}
                </div>
              </div>
            </div>
          </div>

          <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-panel)] p-4 shadow-[0_1px_2px_rgba(15,23,42,0.03)] lg:col-span-7">
            <h3 className="mb-3 text-xs font-semibold uppercase tracking-wider text-[var(--ink-muted)]">
              Más se movieron hoy
            </h3>
            <div className="divide-y divide-[var(--border-hairline)] text-xs">
              {sovMovers.length === 0 ? (
                <div className="py-4 text-center text-[var(--ink-muted)]">
                  Sin datos de variación diaria aún.
                </div>
              ) : (
                sovMovers.map((v) => (
                  <button
                    key={v.bond.ticker}
                    type="button"
                    onClick={() => onSelectBond(v.bond.ticker)}
                    className="flex w-full items-center justify-between py-2 text-left hover:bg-[var(--surface-hover)] px-2 rounded cursor-pointer"
                  >
                    <span className="font-mono font-bold text-[var(--ink-primary)]">
                      {v.quoteTicker}
                    </span>
                    <span className="font-mono tabular-nums text-[var(--ink-secondary)]">
                      {formatPct(
                        usdYieldConvention === "sa" ? v.impliedTirSA : v.impliedTEA,
                        2
                      )}
                    </span>
                    <span
                      className={`font-mono font-bold tabular-nums ${
                        (v.quote?.pctChange ?? 0) >= 0
                          ? "text-emerald-700"
                          : "text-rose-700"
                      }`}
                    >
                      {formatPct(v.quote?.pctChange ?? null, 2, true)}
                    </span>
                  </button>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {family === "SOBERANOS" && sovSubTab === "curve" && (
        <GlobalForwardsPanel
          getForwards={getGlobalForwards}
          usdPriceBasis={usdPriceBasis}
          usdYieldConvention={usdYieldConvention}
        />
      )}

      {family === "FIXED" && forwardTickers.length >= 2 && (
        <section className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-panel)] p-4 shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--ink-secondary)]">
              Tasa entre vencimientos (Matriz Forward TEM %)
            </h3>
            <span className="text-[0.6875rem] text-[var(--ink-muted)]">
              Tasa mensual implícita de extender desde la fila hasta la columna
            </span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[42.5rem] border-collapse text-xs">
              <thead>
                <tr className="border-b border-[var(--border-hairline)] text-[0.625rem] font-semibold text-[var(--ink-muted)]">
                  <th className="py-2 pr-2 text-left">Desde \ Hasta</th>
                  {forwardTickers.slice(1).map((tk) => (
                    <th key={tk} className="px-1.5 py-2 text-center font-mono">
                      {tk}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-hairline)]">
                {forwardTickers.slice(0, -1).map((fromTk) => (
                  <tr key={fromTk}>
                    <td className="py-1.5 pr-2 font-mono font-bold text-[var(--ink-primary)]">
                      {fromTk}
                    </td>
                    {forwardTickers.slice(1).map((toTk) => {
                      const cell = analytics.lecapForwards.matrix[fromTk]?.[toTk];
                      if (!cell) {
                        return <td key={toTk} className="px-1 py-1.5" />;
                      }
                      return (
                        <td
                          key={toTk}
                          title={`${fromTk} → ${toTk} (${cell.daysDiff} días): ${formatPct(cell.forwardTemPct, 2)} TEM`}
                          className={`px-1.5 py-1.5 text-center font-mono text-[0.6875rem] tabular-nums ${forwardHeatClass(
                            cell.forwardTemPct,
                            avgForwardTem
                          )}`}
                        >
                          {formatPct(cell.forwardTemPct, 2)}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {((family === "CER") || (family === "SOBERANOS" && sovSubTab === "risk")) && (
        <section className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-panel)] p-4 shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--ink-secondary)]">
              Si se mueve la tasa (Sensibilidad exacta de precio)
            </h3>
            <span className="text-[0.6875rem] text-[var(--ink-muted)]">
              Variación porcentual DCF incluyendo convexidad
            </span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[47.5rem] border-collapse text-xs">
              <thead>
                <tr className="border-b border-[var(--border-hairline)] bg-[var(--surface-subtle)] text-[0.625rem] font-semibold uppercase tracking-wider text-[var(--ink-muted)]">
                  <th className="py-2 pl-3 pr-2 text-left">Bono</th>
                  <th className="px-2 py-2 text-right">Precio</th>
                  <th className="px-2 py-2 text-right">
                    {family === "CER" ? "TIR Real" : usdYieldLabel(usdYieldConvention)}
                  </th>
                  <th className="px-2 py-2 text-right">Duration</th>
                  <th className="px-2 py-2 text-right">−200 pb</th>
                  <th className="px-2 py-2 text-right">−100 pb</th>
                  <th className="px-2 py-2 text-right">−50 pb</th>
                  <th className="px-2 py-2 text-right">+50 pb</th>
                  <th className="px-2 py-2 text-right">+100 pb</th>
                  <th className="py-2 pl-2 pr-3 text-right">+200 pb</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-hairline)]">
                {familyRows
                  .filter((v) => v.rateShocks !== undefined)
                  .map((v) => (
                    <tr
                      key={v.bond.ticker}
                      onClick={() => onSelectBond(v.bond.ticker)}
                      className="hover:bg-[var(--surface-hover)] cursor-pointer"
                    >
                      <td className="py-2 pl-3 pr-2 font-mono font-bold text-[var(--ink-primary)]">
                        {v.quoteTicker}
                      </td>
                      <td className="px-2 py-2 text-right font-mono tabular-nums text-[var(--ink-secondary)]">
                        {formatMoney(v.marketPrice, v.displayCurrency)}
                      </td>
                      <td className="px-2 py-2 text-right font-mono tabular-nums text-[var(--ink-secondary)]">
                        {formatPct(
                          family === "CER"
                            ? v.realTIR
                            : usdYieldConvention === "sa"
                              ? v.impliedTirSA
                              : v.impliedTEA,
                          2
                        )}
                      </td>
                      <td className="px-2 py-2 text-right font-mono tabular-nums text-[var(--ink-secondary)]">
                        {v.modifiedDuration !== null
                          ? formatNumberAR(v.modifiedDuration, 2)
                          : "—"}
                      </td>
                      <td
                        className={`px-2 py-2 text-right font-mono font-semibold tabular-nums ${shockTone(
                          v.rateShocks!.minus200
                        )}`}
                      >
                        {formatPct(v.rateShocks!.minus200, 1, true)}
                      </td>
                      <td
                        className={`px-2 py-2 text-right font-mono font-semibold tabular-nums ${shockTone(
                          v.rateShocks!.minus100
                        )}`}
                      >
                        {formatPct(v.rateShocks!.minus100, 1, true)}
                      </td>
                      <td
                        className={`px-2 py-2 text-right font-mono font-semibold tabular-nums ${shockTone(
                          v.rateShocks!.minus50
                        )}`}
                      >
                        {formatPct(v.rateShocks!.minus50, 1, true)}
                      </td>
                      <td
                        className={`px-2 py-2 text-right font-mono font-semibold tabular-nums ${shockTone(
                          v.rateShocks!.plus50
                        )}`}
                      >
                        {formatPct(v.rateShocks!.plus50, 1, true)}
                      </td>
                      <td
                        className={`px-2 py-2 text-right font-mono font-semibold tabular-nums ${shockTone(
                          v.rateShocks!.plus100
                        )}`}
                      >
                        {formatPct(v.rateShocks!.plus100, 1, true)}
                      </td>
                      <td
                        className={`py-2 pl-2 pr-3 text-right font-mono font-semibold tabular-nums ${shockTone(
                          v.rateShocks!.plus200
                        )}`}
                      >
                        {formatPct(v.rateShocks!.plus200, 1, true)}
                      </td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {family === "SOBERANOS" && sovSubTab === "heatmap" && (
        <section className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-panel)] p-4 shadow-[var(--shadow-card)]">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="font-display text-lg font-medium tracking-tight text-[var(--ink-primary)]">
                Mapa de calor · {getCurveFamilyMeta("SOBERANOS", undefined, usdPriceBasis).yieldLabel}
              </h2>
              <p className="mt-0.5 text-xs text-[var(--ink-secondary)]">{HEATMAP_SUBTITLE}</p>
            </div>
            <UsdBasisToggle value={usdPriceBasis} onChange={onChangeUsdPriceBasis} idPrefix="sov-heatmap-usd" />
          </div>
          <YieldHeatmap
            rows={buildFamilyCurveRows(valuations, analytics, "SOBERANOS")}
            valuations={valuations}
            usdPriceBasis={usdPriceBasis}
            yieldLabel={getCurveFamilyMeta("SOBERANOS", undefined, usdPriceBasis).yieldShortLabel}
            onSelectBond={onSelectBond}
          />
        </section>
      )}

      {family === "SOBERANOS" && sovSubTab === "signals" && (
        <SovereignSignalsPanel
          valuations={valuations}
          quotes={quotes}
          seriesByTicker={historyData?.seriesByTicker}
          usdYieldConvention={usdYieldConvention}
          defaultCostPerLegPct={defaultCostPerLegPct}
          onSelectBond={onSelectBond}
        />
      )}

      {family === "SOBERANOS" && sovSubTab === "risk" && (
        <DistressedPanel
          valuations={valuations}
          ust={ust}
          sovereignNyCurve={analytics.sovereignNyCurve}
          onSelectBond={onSelectBond}
        />
      )}

      {historyData &&
        familyRows.length > 0 &&
        (family !== "SOBERANOS" || sovSubTab === "history") && (
          <HistoricalYieldChart
            title={`Histórico · ${titleByFamily[family]}`}
            tickers={familyRows.map((v) => v.bond.ticker)}
            defaultSelected={familyRows.slice(0, 2).map((v) => v.bond.ticker)}
            seriesByTicker={historyData.seriesByTicker}
            statsByTicker={historyData.statsByTicker}
            metricLabel={
              family === "TAMAR" || family === "DUAL" ? `${historyDisplay.label} con TAMAR del REM` : historyDisplay.label
            }
            storedUnit={historyDisplay.storedUnit}
            displayUnit={historyDisplay.displayUnit}
            defaultRange="3M"
          />
        )}

      {family === "FIXED" && onOpenAuctions && (
        <div className="flex items-center justify-between rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-panel)] px-4 py-3 text-xs shadow-[var(--shadow-card)]">
          <span className="text-[var(--ink-secondary)]">
            Los resultados de las <strong>licitaciones del Tesoro</strong> y el comparador de la próxima están en Macro.
          </span>
          <button
            type="button"
            onClick={onOpenAuctions}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-subtle)] px-3 py-1.5 font-semibold text-[var(--brand-accent)] hover:bg-[var(--brand-soft)] cursor-pointer"
          >
            Ver licitaciones
            <ArrowRight className="h-3.5 w-3.5" />
          </button>
        </div>
      )}
    </div>
  );
}
