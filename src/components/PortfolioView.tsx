"use client";

import { useMemo, useState } from "react";
import {
  Activity,
  CalendarDays,
  Download,
  ListOrdered,
  Plug,
  Plus,
  ShieldAlert,
  Trash2,
  Wallet,
} from "lucide-react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import type {
  BondCatalogItem,
  BondValuation,
  CalculatorSpecies,
  LiveFxSnapshot,
  MarketQuote,
  PortfolioPosition,
  PortfolioTrade,
  RemDefaults,
  RofexApiResponse,
  ScenarioAssumptions,
  TradeSettlementTerm,
} from "@/types/turbonos";
import {
  computePortfolioLedgerAnalytics,
} from "@/engine/portfolioEngine";
import { tradeSettlementDate } from "@/engine/tradeSettlement";
import { PutCashflowNote } from "./PutCashflowNote";
import { computePortfolioRiskAnalysis } from "@/engine/portfolioRiskEngine";
import { buildPortfolioCsv, triggerCsvDownload } from "@/lib/exportCsv";
import { formatDateAR, formatMoney, formatNumberAR, formatPct, formatShortDateAR, formatAxisCompact } from "@/lib/format";
import { NumericInput } from "./NumericInput";
import { PortfolioBackupControls } from "./PortfolioBackupControls";
import { PortfolioCashflowPanel } from "./PortfolioCashflowPanel";

interface PortfolioViewProps {
  positions: PortfolioPosition[];
  trades: PortfolioTrade[];
  catalog: BondCatalogItem[];
  valuations: BondValuation[];
  quotes: Record<string, MarketQuote>;
  liveFx: LiveFxSnapshot;
  valuationDateISO: string;
  rem?: RemDefaults;
  globalScenario?: ScenarioAssumptions;
  rofexData?: RofexApiResponse | null;
  onUpsertPosition: (pos: PortfolioPosition) => void;
  onRemovePosition: (id: string) => void;
  onAddTrade: (trade: PortfolioTrade) => void;
  onRemoveTrade: (id: string) => void;
  onOpenSettings?: () => void;
  onSelectBond: (ticker: string) => void;
  /** En Macro: cuánto mueve cada dato a los bonos y a esta cartera. */
  onOpenImpact: () => void;
}

type PortfolioTab = "summary" | "cashflows" | "trades" | "risk";

const CARD =
  "rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-panel)] shadow-[var(--shadow-card)]";
const POS_COLOR = "var(--signal-pos)";
const NEG_COLOR = "var(--signal-neg)";

function pnlColor(val: number | null): string {
  if (val === null || Math.abs(val) < 0.01) return "var(--ink-primary)";
  return val > 0 ? POS_COLOR : NEG_COLOR;
}

export function PortfolioView({
  positions,
  trades,
  catalog,
  valuations,
  quotes,
  liveFx,
  valuationDateISO,
  rem,
  globalScenario,
  rofexData,
  onUpsertPosition,
  onRemovePosition,
  onAddTrade,
  onRemoveTrade,
  onOpenSettings,
  onSelectBond,
  onOpenImpact,
}: PortfolioViewProps) {
  const [activeTab, setActiveTab] = useState<PortfolioTab>("summary");

  // Estado formulario de operación
  const [tradeSide, setTradeSide] = useState<"BUY" | "SELL">("BUY");
  const [tradeDate, setTradeDate] = useState<string>(valuationDateISO);
  const [tradeTerm, setTradeTerm] = useState<TradeSettlementTerm>("24H");
  const [ticker, setTicker] = useState("AL30");
  const [species, setSpecies] = useState<CalculatorSpecies>("mep");
  const [nominalVN, setNominalVN] = useState(10_000);
  const [tradePrice, setTradePrice] = useState<number | undefined>(undefined);
  const [tradeFeePct, setTradeFeePct] = useState<number>(0.25);
  const [tradeFxMep, setTradeFxMep] = useState<number | undefined>(undefined);

  const sortedCatalog = useMemo(
    () => [...catalog].sort((a, b) => a.ticker.localeCompare(b.ticker)),
    [catalog]
  );

  const ledger = useMemo(
    () =>
      computePortfolioLedgerAnalytics({
        trades,
        legacyPositions: positions,
        valuations,
        quotes,
        liveFx,
        valuationDateISO,
        indexHistory: {
          cerByDate: rem?.cerByDate,
          tamarHistory: rem?.tamarHistory,
          fxA3500ByDate: rem?.fxA3500ByDate,
        },
      }),
    [trades, positions, valuations, quotes, liveFx, valuationDateISO, rem]
  );

  const risk = useMemo(
    () =>
      computePortfolioRiskAnalysis({
        holdings: ledger.holdings,
        valuations,
        liveFx,
        rem,
        globalScenario,
        valuationDateISO,
        rofexData,
      }),
    [ledger.holdings, valuations, liveFx, rem, globalScenario, valuationDateISO, rofexData]
  );
  const maxBucketDv01 = Math.max(0, ...risk.dv01Buckets.map((b) => b.dv01Usd));
  const dv01TickDecimals = maxBucketDv01 < 10 ? 2 : maxBucketDv01 < 100 ? 1 : 0;

  const selectedVal = valuations.find((v) => v.bond.ticker === ticker);
  const defaultFxMep = tradeFxMep ?? (liveFx.mep ? Number(liveFx.mep.toFixed(2)) : 1500);

  const effectiveTradeDate = /^\d{4}-\d{2}-\d{2}$/.test(tradeDate) ? tradeDate : valuationDateISO;
  const tradeSettlesOn = tradeSettlementDate({ date: effectiveTradeDate, settlementTerm: tradeTerm });

  const handleAddTrade = () => {
    if (!ticker || nominalVN <= 0) return;
    const px = tradePrice ?? selectedVal?.marketPrice ?? 100;
    if (!(px > 0)) return;
    const uid =
      typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
        ? crypto.randomUUID().slice(0, 8)
        : `${trades.length + 1}`;
    onAddTrade({
      id: `${ticker}-${tradeSide}-${uid}`,
      date: effectiveTradeDate,
      side: tradeSide,
      ticker,
      species,
      nominalVN,
      pricePer100: px,
      feePct: Math.max(0, tradeFeePct),
      fxMepAtTrade: defaultFxMep > 0 ? defaultFxMep : 1500,
      settlementTerm: tradeTerm,
    });
    setTradePrice(undefined);
  };

  // Mantener handler legacy silencioso si un usuario borra una posición sin trades
  const handleDeleteHolding = (holding: (typeof ledger.holdings)[number]) => {
    if (!holding.isFromTrades) {
      onRemovePosition(holding.position.id);
    } else {
      setActiveTab("trades");
    }
  };

  const handleQuickAddLegacy = () => {
    if (!ticker || nominalVN <= 0) return;
    const uid =
      typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
        ? crypto.randomUUID().slice(0, 8)
        : `${positions.length + 1}`;
    onUpsertPosition({
      id: `${ticker}-${species}-${uid}`,
      ticker,
      species,
      nominalVN,
      avgCostPrice: tradePrice,
    });
    setTradePrice(undefined);
  };

  const hasCollected = ledger.collectedCashflows.length > 0;
  const hasPendingIndex = ledger.pendingIndexCashflows.length > 0;
  const totalCollectedUsd = ledger.collectedCouponsUsd + ledger.collectedAmortUsd;

  return (
    <section aria-label="Cartera personal y riesgo" className="space-y-4">
      {/* Header + tabs */}
      <div className={`${CARD} flex flex-wrap items-center justify-between gap-3 px-4 py-3.5 sm:px-5`}>
        <div>
          <h2 className="font-display flex items-center gap-2 text-lg font-medium tracking-tight text-[var(--ink-primary)]">
            <Wallet className="h-4 w-4 text-[var(--brand-accent)]" />
            Mi Cartera
          </h2>
          <p className="text-xs text-[var(--ink-secondary)]">
            Libro de operaciones con FX histórico, P&amp;L realizado/no realizado, cupones cobrados, DV01 por tramo y estrés macro.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div
            className="inline-flex rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-subtle)] p-0.5 text-xs"
            role="tablist"
            aria-label="Secciones de cartera"
          >
            {(
              [
                { key: "summary", label: "Resumen", icon: Wallet },
                { key: "cashflows", label: "Mis cobros", icon: CalendarDays },
                { key: "trades", label: `Operaciones (${trades.length})`, icon: ListOrdered },
                { key: "risk", label: "Riesgo y Estrés", icon: ShieldAlert },
              ] as const
            ).map((t) => {
              const Icon = t.icon;
              const isAct = activeTab === t.key;
              return (
                <button
                  key={t.key}
                  id={`pf-tab-${t.key}`}
                  type="button"
                  role="tab"
                  aria-selected={isAct}
                  onClick={() => setActiveTab(t.key)}
                  className={`inline-flex cursor-pointer items-center gap-1.5 rounded-md px-2.5 py-1.5 text-[0.6875rem] font-semibold transition-colors ${
                    isAct
                      ? "accent-solid shadow-xs"
                      : "text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                  }`}
                >
                  <Icon className="h-3.5 w-3.5" />
                  {t.label}
                </button>
              );
            })}
          </div>

          {onOpenSettings && (
            <button
              type="button"
              onClick={onOpenSettings}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-[var(--border-hairline)] px-2.5 py-1.5 text-xs font-medium text-[var(--ink-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--ink-primary)]"
            >
              <Plug className="h-3.5 w-3.5 text-[var(--brand-accent)]" />
              Primary
            </button>
          )}

          {ledger.holdings.length > 0 && (
            <button
              type="button"
              onClick={() =>
                triggerCsvDownload(
                  `turbonos-cartera-${valuationDateISO}.csv`,
                  buildPortfolioCsv(ledger)
                )
              }
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-[var(--border-hairline)] px-2.5 py-1.5 text-xs font-semibold text-[var(--ink-primary)] hover:bg-[var(--surface-subtle)]"
            >
              <Download className="h-3.5 w-3.5" />
              CSV
            </button>
          )}

          <PortfolioBackupControls trades={trades} />
        </div>
      </div>

      {ledger.oversoldTrades.length > 0 && (
        <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-[0.6875rem] text-amber-900">
          <strong>Ventas por más de lo que tenías:</strong>{" "}
          {ledger.oversoldTrades
            .slice(0, 4)
            .map((o) => `${o.ticker} ${o.date} (+${formatNumberAR(o.excessVN, 0)} VN)`)
            .join(" · ")}
          {ledger.oversoldTrades.length > 4 ? ` y ${ledger.oversoldTrades.length - 4} más` : ""}. El
          excedente no se contabiliza: revisá si falta cargar una compra.
        </div>
      )}

      {/* KPIs principales */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-3 xl:grid-cols-6 font-mono tabular-nums">
        <div className={`${CARD} p-3.5`}>
          <div className="font-sans text-[0.625rem] font-semibold uppercase tracking-wider text-[var(--ink-rail-muted)]">
            Valuación ARS
          </div>
          <div className="mt-1 text-lg font-bold text-[var(--ink-primary)]">
            ${formatNumberAR(ledger.totalValueArs, 0)}
          </div>
        </div>
        <div className={`${CARD} p-3.5`}>
          <div className="font-sans text-[0.625rem] font-semibold uppercase tracking-wider text-[var(--ink-rail-muted)]">
            Valuación USD MEP
          </div>
          <div className="mt-1 text-lg font-bold text-[var(--brand-accent)]">
            US${formatNumberAR(ledger.totalValueUsd, 0)}
          </div>
        </div>
        <div className={`${CARD} p-3.5`}>
          <div className="font-sans text-[0.625rem] font-semibold uppercase tracking-wider text-[var(--ink-rail-muted)]">
            P&amp;L Total (USD MEP)
          </div>
          <div className="mt-1 text-lg font-bold" style={{ color: pnlColor(ledger.totalPnlUsd) }}>
            {ledger.openCostUsd > 0 || ledger.realizedPnlUsd !== 0 || totalCollectedUsd > 0
              ? formatMoney(ledger.totalPnlUsd, "USD", true, 0)
              : "—"}
          </div>
          <div className="font-sans text-[0.625rem] text-[var(--ink-secondary)]">
            {ledger.totalReturnUsdPct !== null ? formatPct(ledger.totalReturnUsdPct, 1, true) : "Sin costo cargado"}
          </div>
        </div>
        <div className={`${CARD} p-3.5`}>
          <div className="font-sans text-[0.625rem] font-semibold uppercase tracking-wider text-[var(--ink-rail-muted)]">
            Realizado / Cupones
          </div>
          <div
            className="mt-1 text-sm font-bold"
            style={{ color: pnlColor(ledger.realizedPnlUsd) }}
            title="Ventas y amortizaciones cobradas contra su costo proporcional"
          >
            Real. {formatMoney(ledger.realizedPnlUsd, "USD", true, 0)}
          </div>
          <div className="text-[0.66rem] text-[var(--ink-secondary)]">
            Cup. US${formatNumberAR(ledger.collectedCouponsUsd, 0)}
            {ledger.collectedAmortUsd > 0 && (
              <span title="Capital devuelto: ya computado en el realizado contra costo, no suma aparte al P&L">
                {" "}· Amort. US${formatNumberAR(ledger.collectedAmortUsd, 0)}
              </span>
            )}
          </div>
        </div>
        <div className={`${CARD} p-3.5`}>
          <div className="font-sans text-[0.625rem] font-semibold uppercase tracking-wider text-[var(--ink-rail-muted)]">
            Duration Mod. Pond.
          </div>
          <div className="mt-1 text-lg font-bold text-[var(--ink-primary)]">
            {ledger.weightedModDuration !== null ? `${formatNumberAR(ledger.weightedModDuration, 2)}a` : "—"}
          </div>
        </div>
        <div className={`${CARD} p-3.5`}>
          <div className="font-sans text-[0.625rem] font-semibold uppercase tracking-wider text-[var(--ink-rail-muted)]">
            DV01 Total
          </div>
          <div className="mt-1 text-lg font-bold text-[var(--ink-primary)]">
            US${formatNumberAR(ledger.totalDv01Usd, 2)}
          </div>
          <div className="text-[0.625rem] text-[var(--ink-secondary)]">
            ${formatNumberAR(ledger.totalDv01Ars, 0)} ARS
          </div>
        </div>
      </div>

      {/* TAB 1: Resumen y Posiciones */}
      {activeTab === "summary" && (
        <div className="grid grid-cols-1 gap-4 xl:grid-cols-12">
          <div className={`${CARD} overflow-hidden xl:col-span-9`}>
            <div className="flex items-center justify-between border-b border-[var(--border-hairline)] px-4 py-3">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--ink-primary)]">
                Posiciones abiertas ({ledger.holdings.length})
              </h3>
              <button
                type="button"
                onClick={() => setActiveTab("trades")}
                className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-[var(--border-hairline)] px-2 py-1 text-[0.6875rem] font-semibold text-[var(--brand-accent)] hover:bg-[var(--surface-subtle)]"
              >
                <Plus className="h-3 w-3" />
                Cargar operación
              </button>
            </div>
            {ledger.holdings.length === 0 ? (
              <div className="px-4 py-10 text-center text-xs text-[var(--ink-secondary)]">
                No tenés posiciones cargadas todavía. Cargá tu primera compra en la pestaña{" "}
                <button
                  type="button"
                  onClick={() => setActiveTab("trades")}
                  className="cursor-pointer font-semibold text-[var(--brand-accent)] underline"
                >
                  Operaciones
                </button>
                .
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[33.75rem] border-collapse text-[0.6875rem]">
                  <thead>
                    <tr className="border-b border-[var(--border-hairline)] bg-[var(--surface-subtle)] text-[0.625rem] font-semibold uppercase tracking-wider text-[var(--ink-secondary)]">
                      <th className="py-2 pl-2.5 pr-1.5 text-left">Bono</th>
                      <th className="px-1.5 py-2 text-right">VN</th>
                      <th className="px-1.5 py-2 text-right">PPP / FX</th>
                      <th className="px-1.5 py-2 text-right">Precio</th>
                      <th className="px-1.5 py-2 text-right">Val. USD</th>
                      <th className="px-1.5 py-2 text-right">P&amp;L ARS</th>
                      <th className="px-1.5 py-2 text-right">P&amp;L USD</th>
                      <th className="px-1.5 py-2 text-right">Peso</th>
                      <th className="px-1.5 py-2 text-right">MD</th>
                      <th className="w-7 pr-2" />
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border-hairline)] font-mono tabular-nums">
                    {ledger.holdings.map((h) => (
                      <tr
                        key={`${h.position.ticker}-${h.position.species}`}
                        className="hover:bg-[var(--surface-subtle)]"
                      >
                        <td className="py-2 pl-2.5 pr-1.5">
                          <button
                            type="button"
                            onClick={() => onSelectBond(h.position.ticker)}
                            className="cursor-pointer text-left"
                          >
                            <span className="font-bold text-[var(--ink-primary)] hover:text-[var(--brand-accent)]">
                              {h.position.ticker}
                            </span>
                            <span className="ml-1.5 text-[0.625rem] uppercase text-[var(--ink-rail-muted)]">
                              {h.position.species}
                            </span>
                            <span className="block font-sans text-[0.66rem] text-[var(--ink-secondary)]">
                              {h.familyLabel}
                            </span>
                          </button>
                        </td>
                        <td className="px-1.5 py-2 text-right text-[var(--ink-primary)]">
                          {formatNumberAR(h.position.nominalVN, 0)}
                        </td>
                        <td className="px-1.5 py-2 text-right text-[0.66rem] text-[var(--ink-secondary)]">
                          {h.avgCostPriceNative !== null
                            ? formatMoney(h.avgCostPriceNative, h.currency)
                            : "—"}
                          {h.avgFxMep !== null && (
                            <span className="block text-[0.625rem] text-[var(--ink-rail-muted)]">
                              MEP ${formatNumberAR(h.avgFxMep, 0)}
                            </span>
                          )}
                        </td>
                        <td className="px-1.5 py-2 text-right text-[var(--ink-primary)]">
                          {formatMoney(h.pricePer100, h.currency)}
                        </td>
                        <td className="px-1.5 py-2 text-right font-semibold text-[var(--ink-primary)]">
                          US${formatNumberAR(h.marketValueUsd, 0)}
                        </td>
                        <td className="px-1.5 py-2 text-right" style={{ color: pnlColor(h.unrealizedPnlArs) }}>
                          {h.unrealizedPnlArs !== null
                            ? formatMoney(h.unrealizedPnlArs, "ARS", true, 0)
                            : "—"}
                        </td>
                        <td className="px-1.5 py-2 text-right font-semibold" style={{ color: pnlColor(h.unrealizedPnlUsd) }}>
                          {h.unrealizedPnlUsd !== null
                            ? formatMoney(h.unrealizedPnlUsd, "USD", true, 0)
                            : "—"}
                          {h.unrealizedPnlUsdPct !== null && (
                            <span className="block text-[0.625rem]">
                              {formatPct(h.unrealizedPnlUsdPct, 1, true)}
                            </span>
                          )}
                        </td>
                        <td className="px-1.5 py-2 text-right text-[var(--ink-secondary)]">
                          {formatPct(h.weightPct, 1)}
                        </td>
                        <td className="px-1.5 py-2 text-right text-[var(--ink-secondary)]">
                          {h.modifiedDuration !== null ? `${formatNumberAR(h.modifiedDuration, 2)}a` : "—"}
                        </td>
                        <td className="pr-2 text-right">
                          <button
                            type="button"
                            onClick={() => handleDeleteHolding(h)}
                            title={h.isFromTrades ? "Editar operaciones" : "Eliminar posición"}
                            className="cursor-pointer rounded p-1 text-[var(--ink-rail-muted)] hover:bg-[var(--surface-elevated)] hover:text-[var(--signal-neg)]"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          <div className={`${CARD} flex flex-col gap-3 p-4 xl:col-span-3`}>
            <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--ink-primary)]">
              Próximos cobros (12m)
            </h3>
            <div className="grid grid-cols-[repeat(auto-fit,minmax(8.5rem,1fr))] gap-2 font-mono text-xs tabular-nums">
              <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-elevated)] p-2.5">
                <div className="font-sans text-[0.625rem] uppercase text-[var(--ink-rail-muted)]">En dólares</div>
                <div className="mt-0.5 text-sm font-bold text-[var(--signal-pos)]">
                  US${formatNumberAR(ledger.next12mUsd, 0)}
                </div>
              </div>
              <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-elevated)] p-2.5">
                <div className="font-sans text-[0.625rem] uppercase text-[var(--ink-rail-muted)]">En pesos</div>
                <div className="mt-0.5 text-sm font-bold text-[var(--ink-primary)]">
                  ${formatNumberAR(ledger.next12mArs, 0)}
                </div>
              </div>
            </div>
            <PutCashflowNote tickers={ledger.holdings.map((h) => h.position.ticker)} valuations={valuations} />
            <div className="max-h-[17.5rem] overflow-y-auto divide-y divide-[var(--border-hairline)] text-xs">
              {ledger.upcomingCashflows.slice(0, 14).map((cf) => (
                <div key={`${cf.date}-${cf.ticker}-${cf.currency}`} className="flex items-center justify-between py-2">
                  <div>
                    <span className="font-mono font-semibold text-[var(--ink-primary)]">{cf.ticker}</span>
                    <span className="ml-2 text-[0.6875rem] text-[var(--ink-secondary)]">
                      {formatShortDateAR(cf.date)}
                    </span>
                  </div>
                  <span className="font-mono font-semibold tabular-nums text-[var(--ink-primary)]">
                    {formatMoney(cf.totalAmount, cf.currency)}
                  </span>
                </div>
              ))}
              {ledger.upcomingCashflows.length === 0 && (
                <p className="py-6 text-center text-[var(--ink-rail-muted)]">Sin cobros proyectados.</p>
              )}
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: Operaciones y Cobros */}
      {activeTab === "trades" && (
        <div className="space-y-4">
          <div className={`${CARD} space-y-3 p-4 sm:p-5`}>
            <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--ink-primary)]">
              Registrar operación (compra / venta)
            </h3>
            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-9">
              <div>
                <label htmlFor="pf-trade-side" className="mb-1 block text-[0.625rem] font-semibold uppercase text-[var(--ink-rail-muted)]">
                  Lado
                </label>
                <select
                  id="pf-trade-side"
                  value={tradeSide}
                  onChange={(e) => setTradeSide(e.target.value as "BUY" | "SELL")}
                  className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-elevated)] px-2 py-1.5 text-xs font-semibold text-[var(--ink-primary)]"
                >
                  <option value="BUY">COMPRA</option>
                  <option value="SELL">VENTA</option>
                </select>
              </div>
              <div>
                <label htmlFor="pf-trade-date" className="mb-1 block text-[0.625rem] font-semibold uppercase text-[var(--ink-rail-muted)]">
                  Fecha
                </label>
                <input
                  id="pf-trade-date"
                  type="date"
                  value={tradeDate}
                  onChange={(e) => setTradeDate(e.target.value)}
                  className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-elevated)] px-2 py-1.5 font-mono text-xs text-[var(--ink-primary)]"
                />
              </div>
              <div>
                <label htmlFor="pf-trade-term" className="mb-1 block text-[0.625rem] font-semibold uppercase text-[var(--ink-rail-muted)]">
                  Plazo
                </label>
                <select
                  id="pf-trade-term"
                  value={tradeTerm}
                  onChange={(e) => setTradeTerm(e.target.value as TradeSettlementTerm)}
                  aria-describedby="pf-trade-settles"
                  className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-elevated)] px-2 py-1.5 text-xs text-[var(--ink-primary)]"
                >
                  <option value="24H">24 hs</option>
                  <option value="CI">CI</option>
                </select>
                <span id="pf-trade-settles" className="mt-1 block whitespace-nowrap text-[0.625rem] text-[var(--ink-secondary)]">
                  Liquida: <span className="font-mono">{formatDateAR(tradeSettlesOn)}</span>
                </span>
              </div>
              <div>
                <label htmlFor="pf-ticker" className="mb-1 block text-[0.625rem] font-semibold uppercase text-[var(--ink-rail-muted)]">
                  Bono
                </label>
                <select
                  id="pf-ticker"
                  value={ticker}
                  onChange={(e) => setTicker(e.target.value)}
                  className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-elevated)] px-2 py-1.5 font-mono text-xs font-semibold text-[var(--ink-primary)]"
                >
                  {sortedCatalog.map((b) => (
                    <option key={b.ticker} value={b.ticker}>
                      {b.ticker}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor="pf-species" className="mb-1 block text-[0.625rem] font-semibold uppercase text-[var(--ink-rail-muted)]">
                  Especie
                </label>
                <select
                  id="pf-species"
                  value={species}
                  onChange={(e) => setSpecies(e.target.value as CalculatorSpecies)}
                  className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-elevated)] px-2 py-1.5 font-mono text-xs text-[var(--ink-primary)]"
                >
                  <option value="ars">ARS</option>
                  <option value="mep">MEP (USD)</option>
                  <option value="ccl">CCL (USD)</option>
                </select>
              </div>
              <div>
                <label htmlFor="pf-nominal" className="mb-1 block text-[0.625rem] font-semibold uppercase text-[var(--ink-rail-muted)]">
                  Nominales (VN)
                </label>
                <NumericInput
                  id="pf-nominal"
                  value={nominalVN}
                  decimals={0}
                  min={1}
                  onChange={(val) => val !== undefined && val > 0 && setNominalVN(Math.round(val))}
                  className="w-full px-2 py-1.5 text-xs font-semibold"
                  ariaLabel="Nominales VN"
                />
              </div>
              <div>
                <label htmlFor="pf-cost" className="mb-1 block text-[0.625rem] font-semibold uppercase text-[var(--ink-rail-muted)]">
                  Precio c/100
                </label>
                <NumericInput
                  id="pf-cost"
                  value={tradePrice}
                  placeholder={selectedVal?.marketPrice ? formatNumberAR(selectedVal.marketPrice, 2) : "Precio"}
                  allowEmpty
                  decimals={2}
                  min={0.01}
                  onChange={setTradePrice}
                  className="w-full px-2 py-1.5 text-xs font-semibold"
                  ariaLabel="Precio de operación"
                />
              </div>
              <div>
                <label htmlFor="pf-fee" className="mb-1 block text-[0.625rem] font-semibold uppercase text-[var(--ink-rail-muted)]">
                  Comis. % / MEP
                </label>
                <div className="flex gap-1">
                  <NumericInput
                    id="pf-fee"
                    value={tradeFeePct}
                    decimals={2}
                    min={0}
                    onChange={(v) => v !== undefined && setTradeFeePct(v)}
                    className="w-16 px-1.5 py-1.5 text-xs"
                    ariaLabel="Comisión %"
                  />
                  <NumericInput
                    id="pf-fx-mep"
                    value={tradeFxMep ?? (liveFx.mep ? Number(liveFx.mep.toFixed(0)) : 1500)}
                    decimals={0}
                    min={1}
                    onChange={setTradeFxMep}
                    className="w-full px-1.5 py-1.5 text-xs"
                    ariaLabel="Dólar MEP histórico"
                  />
                </div>
              </div>
              <div className="flex items-start gap-1 pt-[1.1875rem]">
                <button
                  id="pf-add-btn"
                  type="button"
                  onClick={handleAddTrade}
                  className="accent-solid inline-flex w-full cursor-pointer items-center justify-center gap-1 rounded-lg px-3 py-1.5 text-xs font-bold shadow-xs"
                >
                  <Plus className="h-3.5 w-3.5" />
                  Registrar
                </button>
              </div>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 text-[0.6875rem] text-[var(--ink-secondary)]">
              <span>
                Comisiones acumuladas: <strong className="font-mono text-[var(--ink-primary)]">US${formatNumberAR(ledger.totalFeesUsd, 2)}</strong> (${formatNumberAR(ledger.totalFeesArs, 0)} ARS). El FX MEP histórico separa la ganancia del bono del movimiento del dólar.
              </span>
              <button
                type="button"
                onClick={handleQuickAddLegacy}
                className="cursor-pointer text-[0.66rem] font-medium text-[var(--ink-rail-muted)] underline hover:text-[var(--ink-primary)]"
              >
                Carga rápida sin fecha
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 xl:grid-cols-12">
            <div className={`${CARD} overflow-hidden xl:col-span-7`}>
              <div className="border-b border-[var(--border-hairline)] px-4 py-3 text-xs font-semibold uppercase tracking-wider text-[var(--ink-primary)]">
                Historial de operaciones ({trades.length})
              </div>
              {trades.length === 0 ? (
                <p className="px-4 py-8 text-center text-xs text-[var(--ink-secondary)]">
                  Sin operaciones registradas todavía.
                </p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[33.75rem] border-collapse text-xs">
                    <thead>
                      <tr className="border-b border-[var(--border-hairline)] bg-[var(--surface-subtle)] text-[0.625rem] font-semibold uppercase tracking-wider text-[var(--ink-secondary)]">
                        <th className="py-2 pl-3 pr-2 text-left">Fecha</th>
                        <th className="px-2 py-2 text-left">Plazo</th>
                        <th className="px-2 py-2 text-left">Lado</th>
                        <th className="px-2 py-2 text-left">Bono</th>
                        <th className="px-2 py-2 text-right">VN</th>
                        <th className="px-2 py-2 text-right">Precio</th>
                        <th className="px-2 py-2 text-right">Comis.</th>
                        <th className="px-2 py-2 text-right">MEP</th>
                        <th className="w-8 pr-2" />
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--border-hairline)] font-mono tabular-nums">
                      {[...trades].reverse().map((tr) => (
                        <tr key={tr.id} className="hover:bg-[var(--surface-subtle)]">
                          <td className="py-1.5 pl-3 pr-2 text-[var(--ink-secondary)]">{formatDateAR(tr.date)}</td>
                          <td
                            className="px-2 py-1.5 text-[var(--ink-secondary)]"
                            title={`Liquida: ${formatDateAR(tradeSettlementDate(tr))}`}
                          >
                            {tr.settlementTerm === "24H" ? "24 hs" : "CI"}
                          </td>
                          <td className="px-2 py-1.5">
                            <span
                              className={`rounded px-1.5 py-0.5 text-[0.625rem] font-bold ${
                                tr.side === "BUY"
                                  ? "bg-emerald-500/15 text-[var(--signal-pos)]"
                                  : "bg-rose-500/15 text-[var(--signal-neg)]"
                              }`}
                            >
                              {tr.side === "BUY" ? "COMPRA" : "VENTA"}
                            </span>
                          </td>
                          <td className="px-2 py-1.5 font-bold text-[var(--ink-primary)]">
                            {tr.ticker} <span className="text-[0.625rem] font-normal text-[var(--ink-rail-muted)]">{tr.species}</span>
                          </td>
                          <td className="px-2 py-1.5 text-right text-[var(--ink-primary)]">{formatNumberAR(tr.nominalVN, 0)}</td>
                          <td className="px-2 py-1.5 text-right text-[var(--ink-primary)]">{formatNumberAR(tr.pricePer100, 2)}</td>
                          <td className="px-2 py-1.5 text-right text-[var(--ink-secondary)]">{formatPct(tr.feePct, 2)}</td>
                          <td className="px-2 py-1.5 text-right text-[var(--ink-secondary)]">${formatNumberAR(tr.fxMepAtTrade, 0)}</td>
                          <td className="pr-2 text-right">
                            <button
                              type="button"
                              onClick={() => onRemoveTrade(tr.id)}
                              className="cursor-pointer rounded p-1 text-[var(--ink-rail-muted)] hover:text-[var(--signal-neg)]"
                              aria-label="Eliminar operación"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            <div className={`${CARD} overflow-hidden xl:col-span-5`}>
              <div className="border-b border-[var(--border-hairline)] px-4 py-3 text-xs font-semibold uppercase tracking-wider text-[var(--ink-primary)]">
                Cupones y amortizaciones cobrados
              </div>
              {hasPendingIndex && (
                <div className="border-b border-[var(--border-hairline)] bg-[var(--surface-subtle)] px-4 py-2 text-[0.6875rem] text-[var(--ink-secondary)]">
                  {ledger.pendingIndexCashflows.length === 1
                    ? "1 pago vencido todavía no se puede liquidar"
                    : `${ledger.pendingIndexCashflows.length} pagos vencidos todavía no se pueden liquidar`}{" "}
                  (falta el índice publicado):{" "}
                  {ledger.pendingIndexCashflows
                    .map((p) => `${p.ticker} ${formatShortDateAR(p.date)}`)
                    .join(", ")}
                  . No se suman al P&amp;L hasta tener el dato del BCRA.
                </div>
              )}
              {!hasCollected ? (
                <p className="px-4 py-8 text-center text-xs text-[var(--ink-secondary)]">
                  No se detectan pagos vencidos desde la fecha de tus compras.
                </p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full border-collapse text-xs">
                    <thead>
                      <tr className="border-b border-[var(--border-hairline)] bg-[var(--surface-subtle)] text-[0.625rem] font-semibold uppercase tracking-wider text-[var(--ink-secondary)]">
                        <th className="py-2 pl-3 pr-2 text-left">Fecha</th>
                        <th className="px-2 py-2 text-left">Bono</th>
                        <th className="px-2 py-2 text-right">Monto</th>
                        <th className="py-2 pl-2 pr-3 text-right">Eq. USD</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--border-hairline)] font-mono tabular-nums">
                      {ledger.collectedCashflows.map((cf, i) => (
                        <tr key={`${cf.date}-${cf.ticker}-${i}`}>
                          <td className="py-1.5 pl-3 pr-2 text-[var(--ink-secondary)]">{formatShortDateAR(cf.date)}</td>
                          <td className="px-2 py-1.5 font-semibold text-[var(--ink-primary)]" title={cf.detail}>{cf.ticker}</td>
                          <td className="px-2 py-1.5 text-right text-[var(--signal-pos)]">{formatMoney(cf.totalAmount, cf.currency)}</td>
                          <td className="py-1.5 pl-2 pr-3 text-right text-[var(--ink-primary)]">US${formatNumberAR(cf.amountUsd, 0)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {activeTab === "cashflows" && (
        <PortfolioCashflowPanel
          trades={trades}
          positions={positions}
          valuations={valuations}
          valuationDateISO={valuationDateISO}
          mepRate={liveFx.mep}
          onSelectBond={onSelectBond}
        />
      )}

      {/* TAB 3: Riesgo y Estrés */}
      {activeTab === "risk" && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 gap-4 xl:grid-cols-12">
            {/* DV01 por tramo */}
            <div className={`${CARD} p-4 xl:col-span-6`}>
              <h3 className="mb-1 flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-[var(--ink-primary)]">
                <Activity className="h-4 w-4 text-[var(--brand-accent)]" />
                DV01 por tramo de duración (USD MEP)
              </h3>
              <p className="mb-3 text-[0.6875rem] text-[var(--ink-secondary)]">
                Cuánto pierde la cartera por cada +1 pb en cada tramo. En TAMAR y duales es +1 pb de margen: si sube la tasa, su pago sube con ella.
              </p>
              <div className="h-[13.75rem] w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={risk.dv01Buckets} margin={{ top: 8, right: 12, bottom: 4, left: 0 }}>
                    <CartesianGrid stroke="var(--border-hairline)" strokeDasharray="3 3" vertical={false} />
                    <XAxis dataKey="label" tick={{ fill: "var(--ink-rail-muted)", fontSize: "0.6875rem" }} stroke="var(--border-strong)" />
                    <YAxis width={60} tick={{ fill: "var(--ink-rail-muted)", fontSize: "0.6875rem" }} stroke="var(--border-strong)" tickFormatter={(v: number) => maxBucketDv01 >= 1_000 ? formatAxisCompact(v, { prefix: "US$" }) : `US$${formatNumberAR(v, dv01TickDecimals)}`} />
                    <Tooltip
                      contentStyle={{
                        background: "var(--surface-elevated)",
                        border: "1px solid var(--border-hairline)",
                        borderRadius: 8,
                        fontSize: "0.75rem",
                      }}
                      formatter={(val) => [`US$${formatNumberAR(Number(val), 2)}`, "DV01"]}
                    />
                    <Bar dataKey="dv01Usd" fill="var(--brand-accent)" radius={[4, 4, 0, 0]} isAnimationActive={false} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>

            {/* Exposición por factor */}
            <div className={`${CARD} p-4 xl:col-span-6`}>
              <h3 className="mb-1 text-xs font-semibold uppercase tracking-wider text-[var(--ink-primary)]">
                Exposición y DV01 por factor
              </h3>
              <p className="mb-3 text-[0.6875rem] text-[var(--ink-secondary)]">
                Distribución real del riesgo entre Hard Dollar, BOPREAL, Tasa Fija, CER, TAMAR/Dual y DL.
              </p>
              {risk.dv01Factors.length === 0 ? (
                <p className="py-10 text-center text-xs text-[var(--ink-secondary)]">Sin tenencias abiertas.</p>
              ) : (
                <div className="space-y-2.5">
                  {risk.dv01Factors.map((f) => (
                    <div key={f.factor} className="space-y-1">
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-semibold text-[var(--ink-primary)]">{f.factor}</span>
                        <span className="font-mono tabular-nums text-[var(--ink-secondary)]">
                          {formatPct(f.sharePct, 1)} · DV01 {f.dv01Measures === "margin" ? "de margen " : ""}US${formatNumberAR(f.dv01Usd, 2)}
                        </span>
                      </div>
                      <div className="h-2 w-full overflow-hidden rounded-full bg-[var(--surface-subtle)]">
                        <div
                          className="h-full rounded-full"
                          style={{ width: `${Math.max(2, f.sharePct)}%`, backgroundColor: f.color }}
                        />
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* Estrés de 5 escenarios */}
          <div className={`${CARD} p-4`}>
            <h3 className="mb-1 text-xs font-semibold uppercase tracking-wider text-[var(--ink-primary)]">
              Estrés de escenarios sobre la cartera real
            </h3>
            <p className="mb-3 text-[0.6875rem] text-[var(--ink-secondary)]">
              Revaluación flujo por flujo de cada tenencia frente a shocks macro típicos de Argentina.{" "}
              <button type="button" onClick={onOpenImpact} className="cursor-pointer underline underline-offset-4 hover:text-[var(--ink-primary)]">
                Con tus propios movimientos, en Macro
              </button>
            </p>
            <div className="grid grid-cols-1 gap-4 xl:grid-cols-12">
              <div className="h-[13.75rem] xl:col-span-5">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={risk.stressScenarios} layout="vertical" margin={{ top: 4, right: 20, bottom: 4, left: 20 }}>
                    <CartesianGrid stroke="var(--border-hairline)" strokeDasharray="3 3" horizontal={false} />
                    <XAxis type="number" tick={{ fill: "var(--ink-rail-muted)", fontSize: "0.625rem" }} stroke="var(--border-strong)" tickFormatter={(v: number) => `${formatNumberAR(v, 0)}%`} />
                    <YAxis type="category" dataKey="label" width={160} tick={{ fill: "var(--ink-primary)", fontSize: "0.66rem" }} stroke="var(--border-strong)" />
                    <ReferenceLine x={0} stroke="var(--ink-rail-muted)" />
                    <Tooltip
                      contentStyle={{
                        background: "var(--surface-elevated)",
                        border: "1px solid var(--border-hairline)",
                        borderRadius: 8,
                        fontSize: "0.75rem",
                      }}
                      formatter={(val) => [formatPct(Number(val), 2, true), "Impacto"]}
                    />
                    <Bar dataKey="pnlPct" radius={[3, 3, 3, 3]} isAnimationActive={false}>
                      {risk.stressScenarios.map((sc) => (
                        <Cell key={sc.id} fill={sc.pnlArs >= 0 ? POS_COLOR : NEG_COLOR} />
                      ))}
                    </Bar>
                  </BarChart>
                </ResponsiveContainer>
              </div>
              <div className="overflow-x-auto xl:col-span-7">
                <table className="w-full min-w-[33.75rem] border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-[var(--border-hairline)] bg-[var(--surface-subtle)] text-[0.625rem] font-semibold uppercase tracking-wider text-[var(--ink-secondary)]">
                      <th className="py-2 pl-3 pr-2 text-left">Escenario</th>
                      <th className="px-2 py-2 text-right">Impacto ARS</th>
                      <th className="px-2 py-2 text-right">Impacto USD</th>
                      <th className="px-2 py-2 text-right">% Cartera</th>
                      <th className="py-2 pl-2 pr-3 text-right">Mayor impacto</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border-hairline)] font-mono tabular-nums">
                    {risk.stressScenarios.map((sc) => (
                      <tr key={sc.id} title={sc.description}>
                        <td className="py-2 pl-3 pr-2 font-sans font-semibold text-[var(--ink-primary)]">{sc.label}</td>
                        <td className="px-2 py-2 text-right" style={{ color: pnlColor(sc.pnlArs) }}>
                          {formatMoney(sc.pnlArs, "ARS", true, 0)}
                        </td>
                        <td className="px-2 py-2 text-right" style={{ color: pnlColor(sc.pnlUsd) }}>
                          {formatMoney(sc.pnlUsd, "USD", true, 0)}
                        </td>
                        <td className="px-2 py-2 text-right font-bold" style={{ color: pnlColor(sc.pnlPct) }}>
                          {formatPct(sc.pnlPct, 2, true)}
                        </td>
                        <td className="py-2 pl-2 pr-3 text-right text-[0.6875rem] text-[var(--ink-secondary)]">
                          {sc.pnlArs < 0 && sc.worstTicker
                            ? `${sc.worstTicker} (${formatPct(sc.worstPnlPct, 1, true)})`
                            : sc.bestTicker
                              ? `${sc.bestTicker} (${formatPct(sc.bestPnlPct, 1, true)})`
                              : "—"}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>

          {/* Cobertura FX (DLR ROFEX) y Rebalanceo DV01 */}
          <div className={`${CARD} p-4`}>
            <h3 className="mb-2 text-xs font-semibold uppercase tracking-wider text-[var(--ink-primary)]">
              Cobertura FX (DLR ROFEX) y referencia neutral de DV01
            </h3>
            <div className="grid grid-cols-1 gap-3 md:grid-cols-3 text-xs">
              <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-elevated)] p-3">
                <div className="text-[0.625rem] font-semibold uppercase tracking-wider text-[var(--ink-rail-muted)]">
                  Cobertura cambiaria (pesos → USD)
                </div>
                <div className="mt-1 font-mono text-lg font-bold text-[var(--brand-accent)]">
                  {risk.hedges.recommendedDlrContracts > 0
                    ? `${formatNumberAR(risk.hedges.recommendedDlrContracts, 0)} contratos DLR`
                    : "Sin pata en pesos"}
                </div>
                <p className="mt-1 text-[0.6875rem] text-[var(--ink-secondary)]">
                  Exposición en pesos que no acompaña al dólar (de los duales con pata dólar, solo la
                  parte sin cubrir): US${formatNumberAR(risk.hedges.arsExposureUsdEq, 0)} eq.
                  {risk.hedges.dlrSymbol && risk.hedges.dlrPrice
                    ? ` vía ${risk.hedges.dlrSymbol} ($${formatNumberAR(risk.hedges.dlrPrice, 1)}).`
                    : "."}
                </p>
              </div>
              <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-elevated)] p-3">
                <div className="text-[0.625rem] font-semibold uppercase tracking-wider text-[var(--ink-rail-muted)]">
                  Referencia neutral DV01 (USD)
                </div>
                <div className="mt-1 font-mono text-base font-bold text-[var(--ink-primary)]">
                  {risk.hedges.usdDv01RefTicker && risk.hedges.usdDv01RefNominalVN
                    ? `${formatNumberAR(risk.hedges.usdDv01RefNominalVN, 0)} VN de ${risk.hedges.usdDv01RefTicker}`
                    : "—"}
                </div>
                <p className="mt-1 text-[0.6875rem] text-[var(--ink-secondary)]">
                  Bono líquido de duration parecida que neutraliza la tuya (el short local es ilíquido; preferí rotación interna).
                </p>
              </div>
              <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-elevated)] p-3">
                <div className="text-[0.625rem] font-semibold uppercase tracking-wider text-[var(--ink-rail-muted)]">
                  Referencia neutral DV01 (ARS) / Rotación
                </div>
                <div className="mt-1 font-mono text-sm font-bold text-[var(--ink-primary)]">
                  Tasa fija:{" "}
                  {risk.hedges.arsDv01RefTicker && risk.hedges.arsDv01RefNominalVN
                    ? `${formatNumberAR(risk.hedges.arsDv01RefNominalVN, 0)} VN de ${risk.hedges.arsDv01RefTicker}`
                    : "—"}
                </div>
                <div className="font-mono text-sm font-bold text-[var(--ink-primary)]">
                  CER:{" "}
                  {risk.hedges.cerDv01RefTicker && risk.hedges.cerDv01RefNominalVN
                    ? `${formatNumberAR(risk.hedges.cerDv01RefNominalVN, 0)} VN de ${risk.hedges.cerDv01RefTicker}`
                    : "—"}
                </div>
                <p className="mt-1 text-[0.6875rem] text-[var(--ink-secondary)]">
                  Tasa nominal y tasa real son factores distintos: cada uno se neutraliza con su
                  familia. TAMAR, duales y DL no suman DV01 de tasa fija.
                </p>
                <p className="mt-1 text-[0.6875rem] text-[var(--ink-secondary)]">
                  {risk.hedges.rotationHint ?? "Duration controlada: sin concentración larga ≥ 3a."}
                </p>
              </div>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
