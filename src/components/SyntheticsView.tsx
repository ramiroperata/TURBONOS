"use client";

import { useMemo, useState } from "react";
import {
  AlertTriangle,
  BarChart3,
  ChevronDown,
  ChevronUp,
  ClipboardPaste,
  RotateCcw,
  SlidersHorizontal,
} from "lucide-react";
import {
  CartesianGrid,
  ComposedChart,
  Line,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import type {
  BondCatalogItem,
  FutureMatchMode,
  MarketQuote,
  RofexApiResponse,
  SyntheticOpportunityRow,
  SyntheticsMode,
  SyntheticsPriceBasis,
  SyntheticsRateMetric,
  SyntheticsRofexOverrides,
} from "@/types/turbonos";
import {
  applyRofexOverrides,
  MAX_BENCHMARK_GAP_DAYS,
  buildDollarLinkedBenchmarkCurve,
  buildFixedBenchmarkCurve,
  computeSyntheticDollarLinkedOpportunities,
  computeSyntheticFixedOpportunities,
  getSyntheticsSettlementDate,
  parsePastedRofexCurve,
} from "@/engine/syntheticsEngine";
import { buildFuturesCurve, hasFutureBook } from "@/engine/futures/curve";
import { futuresSpotOf } from "@/lib/matbaRofex";
import {
  formatDateAR,
  formatMoney,
  formatNumberAR,
  formatPct,
  formatTimeAR,
} from "@/lib/format";
import { moveTab } from "@/lib/tabKeys";
import { HeldMark } from "./HeldMark";
import { InfoTip } from "./InfoTip";
import { NumericInput } from "./NumericInput";
import { DataTableBox, DESKTOP_CELL, PHONE_CELL, PINNED_CELL } from "./dataTable";
import { Overlay, OverlayClose } from "./Overlay";
import { SyntheticsTradeDrawer } from "./SyntheticsTradeDrawer";
import { SEGMENT_ON } from "./segmented";

interface SyntheticsViewProps {
  catalog: BondCatalogItem[];
  quotes: Record<string, MarketQuote>;
  rofexData: RofexApiResponse;
  overrides: SyntheticsRofexOverrides;
  valuationDateISO: string;
  defaultCommissionBps?: number;
  defaultPriceBasis?: SyntheticsPriceBasis;
  /** Caución de referencia (TNA %): costo de oportunidad de la garantía en efectivo. */
  caucionTnaPct?: number | null;
  onUpdateOverrides: (next: SyntheticsRofexOverrides) => void;
  onResetOverrides: () => void;
  onOpenBondDetail: (ticker: string) => void;
}

/**
 * Garantía por contrato sobre su valor: $150.000 el primer mes, contra $1.665.000 de ENE27 al 23/12/2026.
 * Argentina Clearing, Com. 523 del 30/4/2026. Hay comunicaciones posteriores: se edita en la barra.
 */
const SYNTH_DEFAULT_MARGIN_PCT = 9;

interface UnifiedChartPoint {
  days: number;
  directRate: number | null;
  directLabel: string | null;
  syntheticRate: number | null;
  syntheticLabel: string | null;
  spreadBps: number | null;
}

export function SyntheticsView({
  catalog,
  quotes,
  rofexData,
  overrides,
  valuationDateISO,
  defaultCommissionBps = 20,
  defaultPriceBasis = "executable",
  caucionTnaPct = null,
  onUpdateOverrides,
  onResetOverrides,
  onOpenBondDetail,
}: SyntheticsViewProps) {
  const [isCurveOpen, setIsCurveOpen] = useState(false);
  const [mode, setMode] = useState<SyntheticsMode>("SYNTHETIC_FIXED");
  const changeMode = (next: SyntheticsMode) => {
    setMode(next);
    setSelectedRowKey(null);
  };
  const [matchMode, setMatchMode] = useState<FutureMatchMode>("interpolated");
  const [priceBasisOverride, setPriceBasisOverride] =
    useState<SyntheticsPriceBasis | null>(null);
  const priceBasis = priceBasisOverride ?? defaultPriceBasis;
  const setPriceBasis = (next: SyntheticsPriceBasis) => setPriceBasisOverride(next);
  const [rateMetric, setRateMetric] = useState<SyntheticsRateMetric>("tem");
  const [commissionOverrideBps, setCommissionOverrideBps] = useState<number | null>(null);
  const commissionBps = commissionOverrideBps ?? defaultCommissionBps;
  const setCommissionBps = (v: number) => setCommissionOverrideBps(v);
  // Garantía ROFEX y su costo de oportunidad (0 si se afora el mismo bono comprado).
  const [marginPct, setMarginPct] = useState<number>(SYNTH_DEFAULT_MARGIN_PCT);
  const [collateralOverride, setCollateralOverride] = useState<number | null>(null);
  const collateralTnaPct = collateralOverride ?? caucionTnaPct ?? 0;
  const [selectedRowKey, setSelectedRowKey] = useState<string | null>(null);

  // Modal de pegado rápido desde Excel / Matriz
  const [isPasteOpen, setIsPasteOpen] = useState(false);
  const [pasteText, setPasteText] = useState("");

  const settlementDateISO = useMemo(
    () => getSyntheticsSettlementDate(valuationDateISO),
    [valuationDateISO]
  );

  const appliedRofex = useMemo(
    () =>
      applyRofexOverrides(
        rofexData.futures,
        rofexData.spotA3500.value,
        overrides
      ),
    [rofexData.futures, rofexData.spotA3500.value, overrides]
  );

  const sessionSpot = futuresSpotOf(rofexData);
  const curveSpot = appliedRofex.isSpotOverridden ? appliedRofex.spotA3500 : sessionSpot.value;
  const curve = useMemo(() => {
    const spot = appliedRofex.isSpotOverridden ? appliedRofex.spotA3500 : futuresSpotOf(rofexData).value;
    return buildFuturesCurve({ futures: appliedRofex.futures, spot, priceDateISO: rofexData.futuresDate });
  }, [appliedRofex, rofexData]);
  const curvePoints = curve?.points ?? [];
  // Sin puntas de futuros no hay resultado ejecutable: el futuro entra al ajuste y la pantalla lo dice.
  const hasBook = hasFutureBook(appliedRofex.futures);
  const futurePriceBasis: SyntheticsPriceBasis = hasBook ? priceBasis : "mid";
  const isExecutable = priceBasis === "executable" && hasBook;

  const fixedBenchmark = useMemo(
    () =>
      buildFixedBenchmarkCurve({
        catalog,
        quotes,
        settlementDateISO,
        priceBasis,
      }),
    [catalog, quotes, settlementDateISO, priceBasis]
  );

  const dlBenchmark = useMemo(
    () =>
      buildDollarLinkedBenchmarkCurve({
        catalog,
        quotes,
        curve,
        spotA3500: appliedRofex.spotA3500,
        settlementDateISO,
        priceBasis,
      }),
    [catalog, quotes, curve, appliedRofex.spotA3500, settlementDateISO, priceBasis]
  );

  const rows: SyntheticOpportunityRow[] = useMemo(() => {
    if (mode === "SYNTHETIC_FIXED") {
      return computeSyntheticFixedOpportunities({
        catalog,
        quotes,
        curve,
        fixedBenchmark,
        spotA3500: appliedRofex.spotA3500,
        settlementDateISO,
        matchMode,
        priceBasis,
        futurePriceBasis,
        commissionBps,
        marginPct,
        collateralTnaPct,
      });
    }
    return computeSyntheticDollarLinkedOpportunities({
      catalog,
      quotes,
      curve,
      dlBenchmark,
      spotA3500: appliedRofex.spotA3500,
      settlementDateISO,
      matchMode,
      priceBasis,
      futurePriceBasis,
      commissionBps,
      marginPct,
      collateralTnaPct,
    });
  }, [
    marginPct,
    collateralTnaPct,
    mode,
    catalog,
    quotes,
    curve,
    futurePriceBasis,
    fixedBenchmark,
    dlBenchmark,
    appliedRofex.spotA3500,
    settlementDateISO,
    matchMode,
    priceBasis,
    commissionBps,
  ]);

  const activeMetric: SyntheticsRateMetric =
    mode === "SYNTHETIC_FIXED" ? rateMetric : "tea";

  const chartData: UnifiedChartPoint[] = useMemo(() => {
    const byDays = new Map<number, UnifiedChartPoint>();

    const directCurve = mode === "SYNTHETIC_FIXED" ? fixedBenchmark : dlBenchmark;
    for (const pt of directCurve) {
      const rate = activeMetric === "tem" ? pt.temPct : pt.teaPct;
      byDays.set(pt.days, {
        days: pt.days,
        directRate: Number(rate.toFixed(3)),
        directLabel: pt.ticker,
        syntheticRate: null,
        syntheticLabel: null,
        spreadBps: null,
      });
    }

    for (const r of rows) {
      const rate = activeMetric === "tem" ? r.temNetPct : r.teaNetPct;
      const existing = byDays.get(r.days);
      if (existing) {
        existing.syntheticRate = Number(rate.toFixed(3));
        existing.syntheticLabel = `${r.bondTicker} (sint.)`;
        existing.spreadBps = r.spreadBps;
      } else {
        byDays.set(r.days, {
          days: r.days,
          directRate: null,
          directLabel: null,
          syntheticRate: Number(rate.toFixed(3)),
          syntheticLabel: `${r.bondTicker} (sint.)`,
          spreadBps: r.spreadBps,
        });
      }
    }

    return Array.from(byDays.values()).sort((a, b) => a.days - b.days);
  }, [mode, fixedBenchmark, dlBenchmark, rows, activeMetric]);

  const selectedRow = useMemo(() => {
    if (!selectedRowKey) return null;
    return (
      rows.find((r) => `${r.mode}:${r.bondTicker}` === selectedRowKey) ?? null
    );
  }, [rows, selectedRowKey]);

  const parsedPreview = useMemo(() => {
    const refYear = Number(valuationDateISO.slice(0, 4)) + 1 || 2027;
    return parsePastedRofexCurve(pasteText, refYear);
  }, [pasteText, valuationDateISO]);

  const handleApplyPastedCurve = () => {
    if (parsedPreview.length === 0) return;
    const baseSymbols = new Set(
      rofexData.futures.map((f) => f.symbol.trim().toUpperCase())
    );
    const nextPrices = { ...(overrides.pricesBySymbol ?? {}) };
    const nextExtrasMap = new Map(
      (overrides.extraFutures ?? []).map((f) => [f.symbol.toUpperCase(), f])
    );

    for (const f of parsedPreview) {
      const sym = f.symbol.toUpperCase();
      if (baseSymbols.has(sym)) {
        nextPrices[sym] = f.settlement;
      } else {
        nextExtrasMap.set(sym, f);
      }
    }

    onUpdateOverrides({
      ...overrides,
      pricesBySymbol: nextPrices,
      extraFutures:
        nextExtrasMap.size > 0 ? Array.from(nextExtrasMap.values()) : undefined,
    });
    setIsPasteOpen(false);
    setPasteText("");
  };

  const positiveCount = rows.filter((r) => (r.spreadBps ?? 0) > 0).length;
  // El primero al que se le puede medir una tasa: con pocos días, un peso mueve varios puntos.
  const frontFuture = curvePoints.find((p) => p.impliedTeaPct !== null) ?? curvePoints[0] ?? null;

  const spreadTitle = (
    <span className="inline-flex items-center gap-1">
      Spread (bps)
      <InfoTip label="Contra comprar directo">
        Tasa neta del sintético menos la del bono directo, en TEA. Si el último bono directo vence más de {MAX_BENCHMARK_GAP_DAYS} días
        antes, restar las tasas mezclaría plazos. En ese caso va la tasa que habría que conseguir al reinvertirlo, desde que vence hasta que
        vence el sintético, para terminar con lo mismo.
      </InfoTip>
    </span>
  );

  return (
    <div className="space-y-4">
      {/* 1. Bloque superior colapsable — Curva ROFEX y Spot A3500 */}
      <section
        aria-label="Curva de futuros ROFEX DLR y tipo de cambio Spot A3500"
        className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-panel)] shadow-[0_1px_2px_rgba(15,23,42,0.04)]"
      >
        <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-5">
          <button
            id="toggle-rofex-curve"
            type="button"
            aria-expanded={isCurveOpen}
            onClick={() => setIsCurveOpen((prev) => !prev)}
            className="group flex flex-1 items-center gap-3 text-left cursor-pointer focus:outline-none"
          >
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-subtle)] text-[var(--ink-secondary)] transition-colors group-hover:text-[var(--brand-accent)]">
              <SlidersHorizontal className="h-4 w-4" />
            </span>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-sm font-semibold tracking-tight text-[var(--ink-primary)]">
                  Curva ROFEX (DLR) y Spot A3500
                </h2>
                {rofexData.source === "matbarofex" ? (
                  <span className="rounded-md border border-[var(--border-hairline)] bg-[var(--surface-muted)] px-2 py-0.5 font-mono text-[0.625rem] font-semibold text-[var(--ink-secondary)]">
                    Matba Rofex · ajuste {formatDateAR(rofexData.futuresDate)}
                  </span>
                ) : (
                  <span
                    title="No se pudo traer el cierre de Matba Rofex. Estos precios se cargaron a mano y pueden estar viejos."
                    className="rounded-md border border-[var(--border-strong)] bg-[var(--signal-warn-soft)] px-2 py-0.5 text-[0.625rem] font-semibold text-[var(--signal-warn)]"
                  >
                    Curva de respaldo del {formatDateAR(rofexData.futuresDate)}, no es de mercado
                  </span>
                )}
                {appliedRofex.hasAnyOverride && (
                  <span className="rounded-md border border-[var(--border-strong)] bg-[var(--signal-warn-soft)] px-2 py-0.5 text-[0.625rem] font-semibold text-[var(--signal-warn)]">
                    Editada (localStorage)
                  </span>
                )}
              </div>

              <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[var(--ink-muted)]">
                <span>
                  A3500{" "}
                  <strong className="font-mono font-semibold tabular-nums text-[var(--ink-primary)]">
                    ${formatNumberAR(appliedRofex.spotA3500, 2)}
                  </strong>{" "}
                  <span className="font-mono text-[0.625rem] text-[var(--ink-muted)]">
                    ({formatDateAR(rofexData.spotA3500.date)})
                  </span>
                </span>
                <span className="text-[var(--ink-muted)]">|</span>
                <span>
                  Contratos{" "}
                  <strong className="font-mono font-semibold text-[var(--ink-primary)]">
                    {curvePoints.length}
                  </strong>
                </span>
                {frontFuture && (
                  <>
                    <span className="text-[var(--ink-muted)]">|</span>
                    <span>
                      Front {frontFuture.symbol}{" "}
                      <strong className="font-mono font-semibold text-[var(--ink-primary)]">
                        ${formatNumberAR(frontFuture.midPrice, 2)}
                      </strong>{" "}
                      <span className="font-mono text-[0.6875rem] text-[var(--ink-primary)]">
                        (TNA {formatPct(frontFuture.impliedTnaPct, 1)})
                      </span>
                    </span>
                  </>
                )}
                <span className="text-[var(--ink-muted)]">|</span>
                <span className="font-mono text-[0.6875rem] text-[var(--ink-muted)]">
                  Act. {formatTimeAR(rofexData.updatedAt)}
                </span>
                {sessionSpot.date < rofexData.futuresDate && !appliedRofex.isSpotOverridden && (
                  <>
                    <span className="text-[var(--ink-muted)]">|</span>
                    <span>
                      Sin A3500 del {formatDateAR(rofexData.futuresDate)}: se usa el del {formatDateAR(sessionSpot.date)}
                    </span>
                  </>
                )}
              </div>
            </div>
          </button>

          <div className="flex items-center gap-2">
            <button
              id="btn-paste-rofex"
              type="button"
              onClick={() => setIsPasteOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-panel)] px-2.5 py-1.5 text-xs font-medium text-[var(--ink-secondary)] transition-colors hover:bg-[var(--surface-hover)] cursor-pointer"
            >
              <ClipboardPaste className="h-3.5 w-3.5 text-[var(--brand-accent)]" />
              Pegar desde Excel
            </button>

            <button
              id="btn-reset-rofex"
              type="button"
              onClick={onResetOverrides}
              disabled={!appliedRofex.hasAnyOverride}
              className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors ${
                appliedRofex.hasAnyOverride
                  ? "border-[var(--border-strong)] bg-[var(--signal-warn-soft)] text-[var(--signal-warn)] hover:bg-[var(--surface-hover)] cursor-pointer"
                  : "border-[var(--border-hairline)] bg-[var(--surface-subtle)] text-[var(--ink-muted)] cursor-not-allowed"
              }`}
            >
              <RotateCcw className="h-3.5 w-3.5" />
              Restaurar defaults
            </button>

            <button
              type="button"
              onClick={() => setIsCurveOpen((prev) => !prev)}
              className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-subtle)] px-2.5 py-1.5 text-xs font-medium text-[var(--ink-secondary)] transition-colors hover:bg-[var(--surface-hover)] cursor-pointer"
            >
              {isCurveOpen ? (
                <>
                  Ocultar
                  <ChevronUp className="h-3.5 w-3.5" />
                </>
              ) : (
                <>
                  Editar curva
                  <ChevronDown className="h-3.5 w-3.5" />
                </>
              )}
            </button>
          </div>
        </div>

        {isCurveOpen && (
          <div className="border-t border-[var(--border-hairline)] px-4 py-4 sm:px-5 space-y-4">
            <div className="flex flex-wrap items-end justify-between gap-3">
              <div className="w-full max-w-xs rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-subtle)] p-3">
                <div className="flex items-center justify-between">
                  <label
                    htmlFor="synth-spot-a3500"
                    className="text-[0.6875rem] font-semibold uppercase tracking-wider text-[var(--ink-secondary)]"
                  >
                    Spot Mayorista A3500 ($)
                  </label>
                  <span className="font-mono text-[0.625rem] text-[var(--ink-muted)]">
                    BCRA {formatDateAR(rofexData.spotA3500.date)}
                  </span>
                </div>
                <div className="mt-1.5">
                  <NumericInput
                    id="synth-spot-a3500"
                    value={appliedRofex.spotA3500}
                    min={100}
                    max={100_000}
                    highlighted={appliedRofex.isSpotOverridden}
                    highlightTone="custom"
                    onChange={(val) => {
                      if (val !== undefined && val > 0) {
                        onUpdateOverrides({ ...overrides, spotA3500: val });
                      }
                    }}
                    className="px-2.5 py-1.5 text-sm font-semibold"
                  />
                </div>
              </div>

              <p className="text-[0.6875rem] text-[var(--ink-muted)]">
                Futuros: días desde el <strong className="font-mono">{formatDateAR(rofexData.futuresDate)}</strong>, contra el A3500 del{" "}
                <strong className="font-mono">{formatDateAR(sessionSpot.date)}</strong> (${formatNumberAR(curveSpot, 2)}). Bonos: desde la liquidación,{" "}
                <strong className="font-mono">{formatDateAR(settlementDateISO)}</strong>. TNA simple sobre 365 días. Los cambios se guardan en este
                navegador.
              </p>
            </div>

            <div className="overflow-x-auto rounded-lg border border-[var(--border-hairline)]">
              <table className="w-full min-w-[47.5rem] border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-[var(--border-hairline)] bg-[var(--surface-subtle)] text-[0.625rem] font-semibold uppercase tracking-wider text-[var(--ink-muted)]">
                    <th className="px-3 py-2">Contrato</th>
                    <th className="px-2 py-2 text-right">Vencimiento</th>
                    <th className="px-2 py-2 text-right">Días</th>
                    <th className="px-2 py-2 text-right">Precio ($)</th>
                    <th className="px-2 py-2 text-right">Deval. %</th>
                    <th className="px-2 py-2 text-right">TNA</th>
                    <th className="px-2 py-2 text-right">TEA</th>
                    <th className="px-2 py-2 text-right">TEM</th>
                    <th className="px-3 py-2 text-right">Pase Forward Mens.</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-hairline)] font-mono tabular-nums">
                  {curvePoints.map((pt) => (
                    <tr key={pt.symbol} className="hover:bg-[var(--surface-hover)]">
                      <td className="px-3 py-1.5 font-bold text-[var(--ink-primary)]">
                        {pt.symbol}
                      </td>
                      <td className="px-2 py-1.5 text-right text-[var(--ink-muted)]">
                        {formatDateAR(pt.maturityDate)}
                      </td>
                      <td className="px-2 py-1.5 text-right text-[var(--ink-muted)]">
                        {pt.days}
                      </td>
                      <td className="px-2 py-1.5 w-28 text-right">
                        <NumericInput
                          id={`rofex-price-${pt.symbol.replace("/", "-")}`}
                          value={pt.midPrice}
                          decimals={2}
                          min={100}
                          max={1_000_000}
                          highlighted={pt.isOverridden}
                          highlightTone="custom"
                          ariaLabel={`Precio ${pt.symbol}`}
                          onChange={(val) => {
                            if (val !== undefined && val > 0) {
                              onUpdateOverrides({
                                ...overrides,
                                pricesBySymbol: {
                                  ...(overrides.pricesBySymbol ?? {}),
                                  [pt.symbol]: val,
                                },
                              });
                            }
                          }}
                          className="px-1.5 py-0.5 text-right text-xs font-semibold"
                        />
                      </td>
                      <td className="px-2 py-1.5 text-right text-[var(--ink-secondary)]">
                        {formatPct(pt.directDevalPct, 2)}
                      </td>
                      <td className="px-2 py-1.5 text-right text-[var(--ink-secondary)]">
                        {formatPct(pt.impliedTnaPct, 2)}
                      </td>
                      <td className="px-2 py-1.5 text-right font-semibold text-[var(--ink-primary)]">
                        {formatPct(pt.impliedTeaPct, 2)}
                      </td>
                      <td className="px-2 py-1.5 text-right text-[var(--ink-secondary)]">
                        {formatPct(pt.impliedTemPct, 2)}
                      </td>
                      <td className="px-3 py-1.5 text-right font-semibold text-[var(--brand-accent)]">
                        {formatPct(pt.monthlyForwardPassPct, 2)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </section>

      {/* 2. Barra de controles de estrategia */}
      <section
        aria-label="Controles de estrategia sintética"
        className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-panel)] px-4 py-3 shadow-[0_1px_2px_rgba(15,23,42,0.04)] sm:px-5"
      >
        <div
          className="inline-flex flex-wrap items-center rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-subtle)] p-0.5 text-xs"
          role="tablist"
          aria-label="Modo de sintético"
          onKeyDown={(e) => moveTab(e, ["SYNTHETIC_FIXED", "SYNTHETIC_DL"] as const, mode, changeMode)}
        >
          <button
            id="synth-mode-fixed"
            type="button"
            role="tab"
            aria-selected={mode === "SYNTHETIC_FIXED"}
            tabIndex={mode === "SYNTHETIC_FIXED" ? 0 : -1}
            onClick={() => changeMode("SYNTHETIC_FIXED")}
            className={`rounded-md px-3 py-1.5 font-semibold transition-colors cursor-pointer ${
              mode === "SYNTHETIC_FIXED"
                ? "bg-[var(--brand-accent)] text-[var(--brand-ink-on)] shadow-xs"
                : "text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
            }`}
          >
            Sintético Tasa Fija (Long DL + Short DLR)
          </button>
          <button
            id="synth-mode-dl"
            type="button"
            role="tab"
            aria-selected={mode === "SYNTHETIC_DL"}
            tabIndex={mode === "SYNTHETIC_DL" ? 0 : -1}
            onClick={() => changeMode("SYNTHETIC_DL")}
            className={`rounded-md px-3 py-1.5 font-semibold transition-colors cursor-pointer ${
              mode === "SYNTHETIC_DL"
                ? "bg-[var(--brand-accent)] text-[var(--brand-ink-on)] shadow-xs"
                : "text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
            }`}
          >
            Sintético Dollar-Linked (Long LECAP + Long DLR)
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 text-xs">
          {/* Toggle Interpolado vs Contrato cercano */}
          <div
            className="inline-flex items-center rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-subtle)] p-0.5"
            role="group"
            aria-label="Emparejamiento de futuro DLR"
          >
            <button
              id="synth-match-interpolated"
              type="button"
              onClick={() => setMatchMode("interpolated")}
              className={`rounded-md px-2 py-1 text-[0.6875rem] font-semibold transition-colors cursor-pointer ${
                matchMode === "interpolated"
                  ? "bg-[var(--surface-panel)] text-[var(--ink-primary)] shadow-xs"
                  : "text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
              }`}
            >
              Interpolado
            </button>
            <button
              id="synth-match-nearest"
              type="button"
              onClick={() => setMatchMode("nearest")}
              className={`rounded-md px-2 py-1 text-[0.6875rem] font-semibold transition-colors cursor-pointer ${
                matchMode === "nearest"
                  ? "bg-[var(--surface-panel)] text-[var(--ink-primary)] shadow-xs"
                  : "text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
              }`}
            >
              Contrato más cercano
            </button>
          </div>

          {/* Toggle Ejecutables vs Mid */}
          <div
            className="inline-flex items-center rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-subtle)] p-0.5"
            role="group"
            aria-label="Base de precios"
          >
            <button
              id="synth-basis-executable"
              type="button"
              onClick={() => setPriceBasis("executable")}
              className={`rounded-md px-2 py-1 text-[0.6875rem] font-semibold transition-colors cursor-pointer ${
                priceBasis === "executable"
                  ? SEGMENT_ON
                  : "text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
              }`}
            >
              Puntas Ejecutables
            </button>
            <button
              id="synth-basis-mid"
              type="button"
              onClick={() => setPriceBasis("mid")}
              className={`rounded-md px-2 py-1 text-[0.6875rem] font-semibold transition-colors cursor-pointer ${
                priceBasis === "mid"
                  ? "bg-[var(--surface-panel)] text-[var(--ink-primary)] shadow-xs"
                  : "text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
              }`}
            >
              Mid
            </button>
          </div>

          {/* Comisiones (bps) */}
          <div className="flex items-center gap-1.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-subtle)] px-2 py-1">
            <label
              htmlFor="synth-commission-bps"
              className="text-[0.6875rem] font-medium text-[var(--ink-secondary)] whitespace-nowrap"
            >
              Comisión
            </label>
            <div className="w-16">
              <NumericInput
                id="synth-commission-bps"
                value={commissionBps}
                min={0}
                max={300}
                decimals={0}
                onChange={(val) => {
                  if (val !== undefined && val >= 0) setCommissionBps(val);
                }}
                className="px-1.5 py-0.5 text-right text-xs font-semibold"
              />
            </div>
            <span className="font-mono text-[0.625rem] text-[var(--ink-muted)]">bps</span>
          </div>

          {/* Costo de la garantía ROFEX */}
          <div
            className="flex items-center gap-1.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-subtle)] px-2 py-1"
            title="9% sale de la Com. 523 de Argentina Clearing (30/4/2026) para el primer mes: confirmá la vigente con tu bróker. La garantía en efectivo resigna su rendimiento hasta el vencimiento. Poné 0% de costo si la integrás aforando el mismo bono comprado."
          >
            <label htmlFor="synth-margin-pct" className="text-[0.6875rem] font-medium text-[var(--ink-secondary)] whitespace-nowrap">
              Garantía
            </label>
            <div className="w-12">
              <NumericInput
                id="synth-margin-pct"
                value={marginPct}
                min={0}
                max={100}
                decimals={0}
                onChange={(val) => {
                  if (val !== undefined && val >= 0 && val <= 100) setMarginPct(val);
                }}
                className="px-1.5 py-0.5 text-right text-xs font-semibold"
              />
            </div>
            <span className="font-mono text-[0.625rem] text-[var(--ink-muted)]">% a</span>
            <div className="w-14">
              <NumericInput
                id="synth-collateral-tna"
                value={collateralTnaPct}
                min={0}
                max={300}
                decimals={1}
                onChange={(val) => {
                  if (val !== undefined && val >= 0) setCollateralOverride(val);
                }}
                className="px-1.5 py-0.5 text-right text-xs font-semibold"
                ariaLabel="Costo de oportunidad de la garantía (TNA)"
              />
            </div>
            <span className="font-mono text-[0.625rem] text-[var(--ink-muted)]">% TNA</span>
          </div>
        </div>
      </section>

      {/* 3. Gráfico comparativo */}
      <section
        aria-label="Gráfico comparativo de curva directa vs sintética"
        className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-panel)] p-4 shadow-[0_1px_2px_rgba(15,23,42,0.04)] sm:p-5 space-y-3"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <BarChart3 className="h-4 w-4 text-[var(--brand-accent)]" />
            <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--ink-secondary)]">
              {mode === "SYNTHETIC_FIXED"
                ? "Curva LECAP / BONCAP directa vs. Sintético Tasa Fija"
                : "Curva Dollar-Linked directa vs. Sintético Dollar-Linked"}
            </h3>
          </div>

          <div className="flex flex-wrap items-center gap-3 text-[0.6875rem] text-[var(--ink-muted)]">
            <span className="inline-flex items-center gap-1.5">
              <span
                className={`h-0.5 w-4 ${
                  mode === "SYNTHETIC_FIXED" ? "bg-[var(--ink-muted)]" : "bg-[var(--signal-warn)]"
                }`}
              />
              {mode === "SYNTHETIC_FIXED"
                ? "Curva LECAP/BONCAP"
                : "Curva DL directa"}
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-full bg-[var(--signal-pos)]" />
              {mode === "SYNTHETIC_FIXED"
                ? "Sintético Tasa Fija (Neto)"
                : "Sintético DL (Neto)"}
            </span>

            {mode === "SYNTHETIC_FIXED" && (
              <div className="inline-flex items-center rounded-md border border-[var(--border-hairline)] bg-[var(--surface-subtle)] p-0.5">
                <button
                  id="synth-chart-tem"
                  type="button"
                  onClick={() => setRateMetric("tem")}
                  className={`rounded px-2 py-0.5 font-mono text-[0.625rem] font-semibold cursor-pointer ${
                    rateMetric === "tem"
                      ? "bg-[var(--surface-panel)] text-[var(--ink-primary)] shadow-xs"
                      : "text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
                  }`}
                >
                  TEM %
                </button>
                <button
                  id="synth-chart-tea"
                  type="button"
                  onClick={() => setRateMetric("tea")}
                  className={`rounded px-2 py-0.5 font-mono text-[0.625rem] font-semibold cursor-pointer ${
                    rateMetric === "tea"
                      ? "bg-[var(--surface-panel)] text-[var(--ink-primary)] shadow-xs"
                      : "text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
                  }`}
                >
                  TEA %
                </button>
              </div>
            )}
          </div>
        </div>

        {chartData.length > 0 ? (
          <div className="h-[16.25rem] w-full">
            <ResponsiveContainer width="100%" height="100%">
              <ComposedChart
                data={chartData}
                margin={{ top: 10, right: 20, left: -3, bottom: 8 }}
              >
                <CartesianGrid
                  strokeDasharray="3 3"
                  vertical={false}
                  stroke="var(--border-hairline)"
                />
                <XAxis
                  type="number"
                  dataKey="days"
                  domain={["dataMin - 15", "dataMax + 15"]}
                  tick={{
                    fontSize: "0.6875rem",
                    fill: "var(--ink-muted)",
                    fontFamily: "var(--font-mono)",
                  }}
                  tickLine={false}
                  axisLine={{ stroke: "var(--border-strong)" }}
                  tickFormatter={(v: number) => `${v}d`}
                />
                <YAxis
                  tick={{
                    fontSize: "0.6875rem",
                    fill: "var(--ink-muted)",
                    fontFamily: "var(--font-mono)",
                  }}
                  tickLine={false}
                  axisLine={false}
                  tickFormatter={(v: number) => `${formatNumberAR(v, 1)}%`}
                />
                <Tooltip
                  content={({ active, payload }) => {
                    if (!active || !payload || payload.length === 0) return null;
                    const p = payload[0].payload as UnifiedChartPoint;
                    return (
                      <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-panel)] px-3 py-2 text-xs shadow-md font-mono tabular-nums space-y-1">
                        <div className="font-bold text-[var(--ink-primary)]">
                          Plazo: {p.days} días
                        </div>
                        {p.directRate !== null && (
                          <div className="flex justify-between gap-4 text-[var(--ink-secondary)]">
                            <span>{p.directLabel ?? "Directo"}</span>
                            <span className="font-semibold">
                              {formatPct(p.directRate, 2)}{" "}
                              {activeMetric.toUpperCase()}
                            </span>
                          </div>
                        )}
                        {p.syntheticRate !== null && (
                          <div className="flex justify-between gap-4 text-[var(--signal-pos)]">
                            <span>{p.syntheticLabel ?? "Sintético"}</span>
                            <span className="font-semibold">
                              {formatPct(p.syntheticRate, 2)}{" "}
                              {activeMetric.toUpperCase()}
                            </span>
                          </div>
                        )}
                        {p.spreadBps !== null && (
                          <div className="flex justify-between gap-4 border-t border-[var(--border-hairline)] pt-1 text-[var(--brand-accent)]">
                            <span>Spread neto</span>
                            <span className="font-bold">
                              {p.spreadBps > 0 ? "+" : ""}
                              {p.spreadBps} bps
                            </span>
                          </div>
                        )}
                      </div>
                    );
                  }}
                />
                <Line
                  type="monotone"
                  dataKey="directRate"
                  name={
                    mode === "SYNTHETIC_FIXED"
                      ? "Curva LECAP/BONCAP"
                      : "Curva DL directa"
                  }
                  stroke={mode === "SYNTHETIC_FIXED" ? "var(--ink-secondary)" : "var(--signal-warn)"}
                  strokeWidth={2}
                  dot={{ r: 3.5 }}
                  connectNulls
                  isAnimationActive={false}
                />
                <Line
                  type="linear"
                  dataKey="syntheticRate"
                  name="Sintético neto"
                  stroke="var(--signal-pos)"
                  strokeWidth={0}
                  dot={{ r: 5.5, fill: "var(--signal-pos)", stroke: "var(--surface-panel)", strokeWidth: 1.5 }}
                  activeDot={{ r: 7, fill: "var(--signal-pos)" }}
                  connectNulls={false}
                  isAnimationActive={false}
                />
              </ComposedChart>
            </ResponsiveContainer>
          </div>
        ) : (
          <div className="flex h-[12.5rem] items-center justify-center text-xs text-[var(--ink-muted)]">
            No hay suficientes cotizaciones para graficar la curva en este modo.
          </div>
        )}
      </section>

      {/* 4. Tabla principal de oportunidades */}
      <section
        aria-label="Tabla de oportunidades sintéticas"
        className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-panel)] shadow-[0_1px_2px_rgba(15,23,42,0.04)] overflow-clip"
      >
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-hairline)] px-4 py-3 text-xs sm:px-5">
          <div className="flex items-center gap-2">
            <span className="font-semibold text-[var(--ink-primary)]">
              {rows.length} oportunidades evaluadas
            </span>
            <span className="text-[var(--ink-muted)]">|</span>
            <span className="font-medium text-[var(--signal-pos)]">
              {positiveCount} {isExecutable ? "con arbitraje neto positivo" : "con diferencia neta positiva"}
            </span>
          </div>
          <span className="text-[0.6875rem] text-[var(--ink-muted)]">
            Ordenado por Spread (bps) ↓ · Clic en una fila para calcular armado
          </span>
        </div>
        {!hasBook && (
          <p id="synth-sin-puntas" className="border-b border-[var(--border-hairline)] px-4 py-2 text-xs text-[var(--ink-secondary)] sm:px-5">
            Los futuros no tienen puntas: entran al precio de ajuste. Estas tasas son de referencia, no ejecutables.
          </p>
        )}

        <DataTableBox>
          <table className="w-full min-w-[61.25rem] border-collapse text-left text-xs lg:min-w-[55rem]">
            <thead>
              <tr className="border-b border-[var(--border-hairline)] bg-[var(--surface-subtle)] text-[0.625rem] font-semibold uppercase tracking-wider text-[var(--ink-muted)]">
                <th data-corner className="py-2.5 pl-4 pr-2 sm:pl-5 max-md:left-0">Bono</th>
                <th className={`px-2 py-2.5 text-right ${PHONE_CELL}`}>Tasa neta (TEA)</th>
                <th className={`px-2 py-2.5 text-right ${PHONE_CELL}`}>{spreadTitle}</th>
                <th className="px-2 py-2.5 text-right">Vto</th>
                <th className="px-2 py-2.5">Futuro DLR</th>
                <th className="px-2 py-2.5 text-center">Descalce (días)</th>
                <th className="px-2 py-2.5 text-right">Precio Bono</th>
                <th className="px-2 py-2.5 text-right">Precio Futuro</th>
                <th className={`px-2 py-2.5 text-right ${DESKTOP_CELL}`}>
                  Tasa Sintética Neta (TEM / TEA)
                </th>
                <th className="px-2 py-2.5 text-right">Benchmark Directo</th>
                <th className={`py-2.5 pl-2 pr-4 text-right sm:pr-5 ${DESKTOP_CELL}`}>
                  {spreadTitle}
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border-hairline)] font-mono tabular-nums">
              {rows.map((r) => {
                const isPositive = (r.spreadBps ?? 0) > 0;
                const hasMismatch = r.mismatchDays !== 0;
                const rowKey = `${r.mode}:${r.bondTicker}`;
                const spread =
                  r.spreadBps !== null ? (
                    <span
                      className={`inline-flex items-center whitespace-nowrap rounded-md px-2 py-1 text-xs font-bold ${
                        isPositive
                          ? "bg-[var(--signal-pos)] text-[var(--signal-ink-on)] shadow-xs"
                          : "bg-[var(--surface-muted)] text-[var(--ink-secondary)]"
                      }`}
                    >
                      {r.spreadBps > 0 ? "+" : ""}
                      {r.spreadBps} bps
                    </span>
                  ) : r.reinvestment ? (
                    <>
                      <div className="font-semibold text-[var(--ink-primary)]">{formatPct(r.reinvestment.temPct, 2)} TEM</div>
                      <div className="text-[0.625rem] text-[var(--ink-muted)]">para empatar, desde {formatDateAR(r.reinvestment.fromISO)}</div>
                    </>
                  ) : (
                    <span className="text-[var(--ink-muted)]">sin dato</span>
                  );

                return (
                  <tr
                    key={rowKey}
                    id={`synth-row-${r.bondTicker}`}
                    tabIndex={0}
                    onClick={() => setSelectedRowKey(rowKey)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        setSelectedRowKey(rowKey);
                      }
                    }}
                    className={`group cursor-pointer transition-colors focus:outline-none focus:bg-[var(--brand-soft)] ${
                      isPositive
                        ? "bg-[var(--signal-pos-soft)] hover:bg-[var(--surface-hover)] shadow-[inset_3px_0_0_var(--signal-pos)]"
                        : "bg-[var(--surface-panel)] hover:bg-[var(--surface-hover)]"
                    }`}
                  >
                    <td className={`py-3 pl-4 pr-2 sm:pl-5 font-sans ${PINNED_CELL}`}>
                      <div className="font-mono text-sm font-bold text-[var(--ink-primary)]">
                        {r.bondTicker}
                      </div>
                      <div className="max-w-[11.25rem] truncate max-md:max-w-28 text-[0.625rem] text-[var(--ink-muted)]">
                        {r.bondName}
                      </div>
                      <HeldMark ticker={r.bondTicker} />
                    </td>
                    <td className={`px-2 py-3 text-right font-bold text-[var(--ink-primary)] ${PHONE_CELL}`}>{formatPct(r.teaNetPct, 2)}</td>
                    <td className={`px-2 py-3 text-right ${PHONE_CELL}`}>{spread}</td>

                    <td className="px-2 py-3 text-right">
                      <div className="text-[var(--ink-primary)] font-medium">
                        {formatDateAR(r.maturityDate)}
                      </div>
                      <div className="text-[0.625rem] text-[var(--ink-muted)]">
                        {r.days} d{r.fxFixDate && ` · fija ${formatDateAR(r.fxFixDate)}`}
                      </div>
                    </td>

                    <td className="px-2 py-3">
                      <div className="font-semibold text-[var(--ink-primary)]">
                        {r.futureLabel}
                      </div>
                      <div className="text-[0.625rem] text-[var(--ink-muted)]">
                        {r.isInterpolated
                          ? `Ref: ${r.futureSymbol}`
                          : formatDateAR(r.futureMaturityDate)}
                      </div>
                    </td>

                    <td className="px-2 py-3 text-center">
                      {hasMismatch ? (
                        <span
                          id={`synth-mismatch-${r.bondTicker}`}
                          title={
                            r.fxFixDate
                              ? "Días entre la fecha en que el bono fija su A3500 y el vencimiento del futuro: en ese lapso queda abierto lo que rinde el futuro"
                              : "Días entre el vencimiento del bono y el del futuro (riesgo de basis)"
                          }
                          className="inline-flex items-center gap-1 rounded border border-[var(--border-strong)] bg-[var(--signal-warn-soft)] px-1.5 py-0.5 text-[0.6875rem] font-bold text-[var(--signal-warn)]"
                        >
                          <AlertTriangle className="h-3 w-3 text-[var(--signal-warn)]" />
                          {r.mismatchDays > 0 ? `+${r.mismatchDays}` : r.mismatchDays}d
                        </span>
                      ) : (
                        <span className="rounded bg-[var(--surface-muted)] px-1.5 py-0.5 text-[0.6875rem] font-semibold text-[var(--ink-muted)]">
                          0d
                        </span>
                      )}
                    </td>

                    <td className="px-2 py-3 text-right">
                      <div
                        className="font-semibold text-[var(--ink-primary)]"
                        title={
                          r.bondPriceWasNormalized
                            ? `Cotización cruda ${formatMoney(r.bondPriceRaw, "ARS")} ÷ 100 → ${formatMoney(r.bondPriceUnit, "ARS")} por USD 1 VN`
                            : `Cotización al ${r.bondPriceField}`
                        }
                      >
                        ${formatNumberAR(r.bondPriceUnit, 2)}
                      </div>
                      <div className="text-[0.625rem] text-[var(--ink-muted)]">
                        {r.bondPriceWasNormalized
                          ? "norm. ÷100"
                          : r.mode === "SYNTHETIC_FIXED"
                            ? "x USD 1"
                            : "c/ 100 VN"}{" "}
                        · {r.bondPriceField}
                      </div>
                    </td>

                    <td className="px-2 py-3 text-right">
                      <div className="font-semibold text-[var(--ink-primary)]">
                        ${formatNumberAR(r.futurePrice, 2)}
                      </div>
                      <div className="text-[0.625rem] text-[var(--ink-muted)]">
                        {r.isInterpolated ? "interp." : r.futurePriceField}
                      </div>
                    </td>

                    <td className={`px-2 py-3 text-right ${DESKTOP_CELL}`}>
                      <div className="font-bold text-[var(--ink-primary)]">
                        {formatPct(r.temNetPct, 2)}{" "}
                        <span className="text-[var(--ink-muted)] font-normal">/</span>{" "}
                        {formatPct(r.teaNetPct, 2)}
                      </div>
                      <div className="text-[0.625rem] text-[var(--ink-muted)]">
                        Bruta TEA {formatPct(r.teaGrossPct, 2)}
                      </div>
                    </td>

                    <td className="px-2 py-3 text-right">
                      <div className="font-semibold text-[var(--ink-primary)]">
                        {r.benchmarkTeaPct === null ? "sin dato" : formatPct(r.benchmarkTeaPct, 2)}
                      </div>
                      <div className="text-[0.625rem] text-[var(--ink-muted)]">
                        {r.benchmarkLabel}
                        {r.benchmarkDaysDiff !== null && r.benchmarkDaysDiff !== 0
                          ? ` (${r.benchmarkDaysDiff > 0 ? "+" : ""}${r.benchmarkDaysDiff}d)`
                          : ""}
                      </div>
                    </td>

                    <td className={`py-3 pl-2 pr-4 text-right sm:pr-5 ${DESKTOP_CELL}`}>
                      {spread}
                    </td>
                  </tr>
                );
              })}

              {rows.length === 0 && (
                <tr>
                  <td
                    colSpan={9}
                    className="px-5 py-10 text-center font-sans text-sm text-[var(--ink-muted)]"
                  >
                    {isExecutable
                      ? "No hay bonos con precio y con la punta del futuro que les corresponde."
                      : "No hay bonos con precio que venzan antes del último futuro."}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </DataTableBox>
      </section>

      {/* Modal "Pegar desde Excel / Matriz" */}
      {isPasteOpen && (
        <Overlay
          kind="modal"
          id="modal-paste-rofex"
          label="Pegar curva ROFEX desde Excel o Matriz"
          onClose={() => setIsPasteOpen(false)}
          closeOnBackdrop={false}
          widthClass="max-w-lg"
          className="gap-4 overflow-y-auto p-5"
        >
          <div className="flex items-start justify-between gap-2">
            <div>
              <h3 className="text-sm font-bold text-[var(--ink-primary)]">
                Pegar curva DLR desde Excel o Matriz
              </h3>
              <p className="mt-0.5 text-xs text-[var(--ink-muted)]">
                Pegá líneas con formato <strong>contrato/mes</strong> + <strong>precio</strong> (tabulaciones, coma o punto decimal).
              </p>
            </div>
            <OverlayClose label="Cerrar" />
          </div>

          <textarea
            id="textarea-paste-rofex"
            rows={7}
            value={pasteText}
            onChange={(e) => setPasteText(e.target.value)}
            placeholder={"DLR/ENE27\t1.670,50\nDLR/FEB27\t1.705,00\nMAR27\t1742.50"}
            className="w-full rounded-lg border border-[var(--border-strong)] bg-[var(--surface-subtle)] p-3 font-mono text-xs text-[var(--ink-primary)] focus:border-[var(--brand-accent)] focus:bg-[var(--surface-panel)] focus:outline-none focus:ring-2 focus:ring-[var(--brand-accent)]/15"
          />

          <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-subtle)] p-2.5 text-xs">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-[var(--ink-secondary)]">
                Vista previa detectada
              </span>
              <span className="font-mono text-[0.6875rem] font-bold text-[var(--brand-accent)]">
                {parsedPreview.length}{" "}
                {parsedPreview.length === 1 ? "contrato" : "contratos"}
              </span>
            </div>
            {parsedPreview.length > 0 ? (
              <div className="mt-2 flex flex-wrap gap-1.5">
                {parsedPreview.map((p) => (
                  <span
                    key={p.symbol}
                    className="rounded border border-[var(--border-hairline)] bg-[var(--surface-panel)] px-1.5 py-0.5 font-mono text-[0.625rem] text-[var(--ink-secondary)]"
                  >
                    {p.symbol}: <strong>${formatNumberAR(p.settlement, 2)}</strong>
                  </span>
                ))}
              </div>
            ) : (
              <p className="mt-1 text-[0.6875rem] text-[var(--ink-muted)]">
                Esperando datos válidos…
              </p>
            )}
          </div>

          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setIsPasteOpen(false)}
              className="rounded-lg border border-[var(--border-hairline)] px-3 py-1.5 text-xs font-medium text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] cursor-pointer"
            >
              Cancelar
            </button>
            <button
              id="btn-apply-pasted-rofex"
              type="button"
              disabled={parsedPreview.length === 0}
              onClick={handleApplyPastedCurve}
              className="rounded-lg bg-[var(--brand-accent)] px-3 py-1.5 text-xs font-semibold text-[var(--brand-ink-on)] transition-colors hover:bg-[var(--brand-accent-hover)] disabled:opacity-40 cursor-pointer"
            >
              Aplicar curva ({parsedPreview.length})
            </button>
          </div>
        </Overlay>
      )}

      {/* Drawer / Calculadora de armado */}
      <SyntheticsTradeDrawer
        row={selectedRow}
        commissionBps={commissionBps}
        marginPct={marginPct}
        onChangeMarginPct={setMarginPct}
        collateralTnaPct={collateralTnaPct}
        onClose={() => setSelectedRowKey(null)}
        onOpenBondDetail={onOpenBondDetail}
      />
    </div>
  );
}
