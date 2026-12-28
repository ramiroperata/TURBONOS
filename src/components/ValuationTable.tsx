"use client";

import { memo, useMemo, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  ChevronRight,
  Download,
  Search,
  Star,
  X,
} from "lucide-react";
import { displayYieldForBond } from "@/engine/yieldDisplay";
import type {
  ArsYieldMetric,
  BondValuation,
  ExecutionCostConfig,
  UsdPriceBasis,
  UsdYieldConvention,
} from "@/types/turbonos";
import { computeNetExecutionMetrics } from "@/engine/executionEngine";
import { atPutHorizon, putHorizonNote } from "@/engine/putHorizon";
import {
  matchesCurveFamily,
  type CurveFamilyKey,
} from "@/engine/curveSimulator";
import { useDetailSelection, type DetailSelection } from "@/lib/detailSelection";
import { buildValuationsCsv, triggerCsvDownload } from "@/lib/exportCsv";
import { emptyPricesText, type PriceStatus } from "@/lib/priceStatus";
import { DEFAULT_EXECUTION_COSTS, type ScreenerSide } from "@/lib/storage";
import {
  formatCompactVolume,
  formatDateAR,
  formatMoney,
  formatNumberAR,
  formatPct,
} from "@/lib/format";
import { BondTypeBadge } from "./Badges";
import { DataTableBox, DESKTOP_CELL, PHONE_CELL, PINNED_CELL, PriceFlash } from "./dataTable";
import { ariaSort } from "./equity/paperTable";
import { CouponCutBadge } from "./CouponCut";
import { QuoteQualityBadge, isDimmedQuote } from "./QuoteQualityBadge";
import { CostProfileSelector } from "./CostProfileSelector";
import { OPTION_ON, SEGMENT_ON } from "./segmented";

type CurrencyFilter = "ALL" | "ARS" | "USD";
type SpreadFilter = null | 1 | 0.5;
type SortKey =
  | "longEdgePct"
  | "upsidePct"
  | "shortEdgePct"
  | "ticker"
  | "daysToMaturity"
  | "ask"
  | "modifiedDuration"
  | "nativeYield"
  | "presentValue"
  | "tradedVolumeMoney";

interface ValuationTableProps {
  valuations: BondValuation[];
  detail: DetailSelection;
  priceStatus: PriceStatus;
  screenerSide?: ScreenerSide;
  onChangeScreenerSide?: (side: ScreenerSide) => void;
  onSelectBond: (ticker: string) => void;
  favorites?: Set<string>;
  onToggleFavorite?: (ticker: string) => void;
  usdPriceBasis?: UsdPriceBasis;
  onChangeUsdPriceBasis?: (basis: UsdPriceBasis) => void;
  usdYieldConvention?: UsdYieldConvention;
  arsYieldMetric?: ArsYieldMetric;
  executionCosts?: ExecutionCostConfig;
  onChangeExecutionCosts?: (next: ExecutionCostConfig) => void;
  familyFilter?: CurveFamilyKey | null;
  familyFilterLabel?: string;
  onClearFamilyFilter?: () => void;
}

interface ValuationRowProps {
  row: BondValuation;
  isSelected: boolean;
  isFav: boolean;
  netExec: ReturnType<typeof computeNetExecutionMetrics> | null;
  useNetCosts: boolean;
  screenerSide: ScreenerSide;
  /** Avisos que valen para toda la tabla: se dicen una vez arriba y la fila no los repite. */
  isCloseShared: boolean;
  isStaleShared: boolean;
  usdYieldConvention: UsdYieldConvention;
  arsYieldMetric: ArsYieldMetric;
  onSelectBond: (ticker: string) => void;
  onToggleFavorite?: (ticker: string) => void;
}

/**
 * Fila de la tabla memoizada: ordenar, filtrar, seleccionar o marcar favoritos
 * solo re-renderiza las filas cuyas props cambiaron.
 */
const ValuationRow = memo(function ValuationRow({
  row,
  isSelected,
  isFav,
  netExec,
  useNetCosts,
  screenerSide,
  isCloseShared,
  isStaleShared,
  usdYieldConvention,
  arsYieldMetric,
  onSelectBond,
  onToggleFavorite,
}: ValuationRowProps) {
  const isLong = useNetCosts
    ? (netExec?.isNetLongExecutable ?? false)
    : row.isExecutableArbitrage;
  const isShort = useNetCosts
    ? (netExec?.isNetRotateExecutable ?? false)
    : row.isExecutableShort;
  const isCustom = row.source === "Custom";
  const isWideSpread =
    row.bidAskSpreadPct !== null && row.bidAskSpreadPct >= 1;
  const nativeYield = displayYieldForBond(row, usdYieldConvention, arsYieldMetric);
  // Un precio sin rueda o poco confiable va en un gris más tenue, que se sigue leyendo; el motivo está en la marca.
  const isWeakPrice = Boolean(row.quote?.isStaleOrIlliquid) || isDimmedQuote(row.quoteQuality);

  const activeEdgePct =
    screenerSide === "sell"
      ? useNetCosts
        ? (netExec?.netRotateEdgePct ?? null)
        : row.shortEdgePct
      : screenerSide === "mid"
        ? row.upsidePct
        : useNetCosts
          ? (netExec?.netLongEdgePct ?? null)
          : row.longEdgePct;

  const activeEdgeMoney =
    screenerSide === "sell"
      ? useNetCosts
        ? (netExec?.netRotateEdge ?? null)
        : row.shortEdge
      : screenerSide === "mid"
        ? row.diffARS
        : useNetCosts
          ? (netExec?.netLongEdge ?? null)
          : row.longEdge;

  const activePositive =
    screenerSide === "sell"
      ? isShort
      : screenerSide === "mid"
        ? (row.upsidePct ?? 0) > 0
        : isLong;

  const accentClass = isLong
    ? "shadow-[inset_3px_0_0_var(--signal-pos)]"
    : isShort
      ? "shadow-[inset_3px_0_0_var(--signal-neg)]"
      : "";

  const yieldCell = (className: string) => (
    <td className={`px-2 py-2.5 text-right font-mono tabular-nums ${className}`}>
      <div className={`text-xs font-bold ${isWeakPrice ? "text-[var(--ink-secondary)]" : "text-[var(--ink-primary)]"}`}>
        <PriceFlash price={row.marketPrice} series={`${row.quoteTicker}-${nativeYield.label}`}>
          {formatPct(nativeYield.value, 2)}
        </PriceFlash>
      </div>
      <div className="text-[0.625rem] uppercase text-[var(--ink-muted)]">
        {nativeYield.label}
        {row.putHorizon ? " al put" : ""}
      </div>
    </td>
  );

  return (
    <tr
      id={`bond-row-${row.bond.ticker}`}
      tabIndex={0}
      onClick={() => onSelectBond(row.bond.ticker)}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onSelectBond(row.bond.ticker);
        }
      }}
      className={`group cursor-pointer transition-colors focus:outline-none focus:bg-[var(--brand-soft)] ${accentClass} ${
        isSelected
          ? "bg-[var(--brand-soft)]"
          : "bg-[var(--surface-panel)] hover:bg-[var(--surface-subtle)]/70"
      }`}
    >
      {/* Favorito */}
      <td className="py-2.5 pl-3 pr-1 text-center">
        <button
          type="button"
          aria-label={
            isFav
              ? `Quitar ${row.bond.ticker} de favoritos`
              : `Marcar ${row.bond.ticker} como favorito`
          }
          aria-pressed={isFav}
          onClick={(e) => {
            e.stopPropagation();
            onToggleFavorite?.(row.bond.ticker);
          }}
          className="rounded p-1 transition-colors hover:bg-[var(--surface-hover)] cursor-pointer disabled:cursor-default"
          disabled={!onToggleFavorite}
        >
          <Star
            className={`h-3.5 w-3.5 ${
              isFav
                ? "fill-[var(--signal-warn)] text-[var(--signal-warn)]"
                : "text-[var(--ink-muted)] group-hover:text-[var(--ink-secondary)]"
            }`}
          />
        </button>
      </td>

      {/* Bono + Badge compacto + indicador ajuste propio */}
      <td className={`py-2.5 pl-1 pr-2 max-md:pl-2 ${PINNED_CELL}`}>
        <div className="flex items-center gap-2 max-md:w-28 max-md:flex-wrap max-md:gap-1">
          <span className="font-mono text-[0.8125rem] font-bold tracking-tight text-[var(--ink-primary)]">
            {row.quoteTicker}
          </span>
          <BondTypeBadge type={row.bond.type} />
          <CouponCutBadge valuation={row} />
          {!isCloseShared && <QuoteQualityBadge quality={row.quoteQuality} />}
          {isCustom && (
            <span
              title="Este bono tiene ajustes puntuales guardados"
              className="h-2 w-2 rounded-full bg-[var(--signal-warn)]"
            />
          )}
          {row.quote?.isDerived && (
            <span
              title="Precio derivado de especie D por canje"
              className="font-mono text-[0.6875rem] font-semibold text-[var(--signal-warn)]"
            >
              ≈
            </span>
          )}
          {row.quote?.isStaleOrIlliquid && !isStaleShared && (
            <span
              title={
                row.quote.stalenessReason === "no_volume_today"
                  ? "Sin volumen ni operaciones registradas hoy: el precio puede estar desactualizado"
                  : "Sin puntas bid/ask activas en el libro"
              }
              className="rounded border border-[var(--signal-warn)]/40 bg-[var(--signal-warn)]/10 px-1 py-0.5 text-[0.625rem] font-semibold uppercase tracking-tight text-[var(--signal-warn)]"
            >
              {row.quote.stalenessReason === "no_volume_today"
                ? "Sin rueda"
                : "Sin puntas"}
            </span>
          )}
        </div>
        <div className="mt-0.5 max-w-[13.125rem] truncate max-md:max-w-28 text-[0.6875rem] text-[var(--ink-muted)]">
          {row.bond.name}
        </div>
      </td>

      {yieldCell(PHONE_CELL)}

      {/* Vencimiento */}
      <td className="px-2 py-2.5 text-right font-mono tabular-nums">
        <div className="text-xs font-medium text-[var(--ink-primary)]">
          {formatDateAR(row.bond.maturityDate)}
        </div>
        <div
          className="text-[0.625rem] text-[var(--ink-muted)]"
          title={putHorizonNote(row, arsYieldMetric) ?? undefined}
        >
          {row.putHorizon ? "put · " : ""}
          {row.daysToMaturity} d
        </div>
      </td>

      {/* Caja Bid / Ask compacta */}
      <td
        className="px-2.5 py-2.5 text-right font-mono tabular-nums"
      >
        <div className={`text-xs font-semibold ${isWeakPrice ? "text-[var(--ink-secondary)]" : "text-[var(--ink-primary)]"}`}>
          <span className="mr-1 text-[0.625rem] font-normal text-[var(--signal-pos)]">A</span>
          <PriceFlash price={row.quote?.ask} series={row.quoteTicker}>
            {formatMoney(row.quote?.ask ?? null, row.displayCurrency)}
          </PriceFlash>
        </div>
        <div className="flex items-center justify-end gap-1.5 text-[0.6875rem] text-[var(--ink-muted)]">
          <span>
            <span className="mr-1 text-[0.625rem] text-[var(--signal-neg)]">B</span>
            <PriceFlash price={row.quote?.bid} series={row.quoteTicker}>
              {formatMoney(row.quote?.bid ?? null, row.displayCurrency)}
            </PriceFlash>
          </span>
          {row.bidAskSpreadPct !== null && (
            <span
              className={
                isWideSpread
                  ? "font-semibold text-[var(--signal-warn)]"
                  : "text-[0.625rem]"
              }
            >
              ({formatPct(row.bidAskSpreadPct, 2)})
            </span>
          )}
        </div>
      </td>

      {/* Modified Duration */}
      <td className="px-2 py-2.5 text-right font-mono text-xs tabular-nums text-[var(--ink-secondary)]">
        {row.modifiedDuration !== null
          ? `${formatNumberAR(row.modifiedDuration, 2)}a`
          : "—"}
      </td>

      {yieldCell(DESKTOP_CELL)}

      {/* Valor Presente */}
      <td className="px-2.5 py-2.5 text-right font-mono text-xs font-semibold tabular-nums text-[var(--ink-primary)]">
        {formatMoney(row.presentValue, row.displayCurrency)}
      </td>

      {/* Columna única contextual de Ventaja (según ASK/MID/BID) + Edge pb */}
      <td className="px-2.5 py-2.5 text-right font-mono tabular-nums">
        <div className="flex flex-col items-end gap-0.5">
          <span
            className={`inline-flex items-center rounded-md px-2 py-0.5 text-xs font-bold ${
              activePositive
                ? screenerSide === "sell"
                  ? "bg-[var(--signal-neg)] text-[var(--signal-ink-on)]"
                  : "bg-[var(--signal-pos)] text-[var(--signal-ink-on)]"
                : "bg-[var(--surface-subtle)] text-[var(--ink-secondary)]"
            }`}
          >
            {activeEdgePct !== null
              ? formatPct(activeEdgePct, 2, true)
              : "—"}
          </span>
          <div className="flex items-center gap-1.5 whitespace-nowrap text-[0.625rem] text-[var(--ink-muted)]">
            {activeEdgeMoney !== null && (
              <span className="whitespace-nowrap">
                {formatMoney(activeEdgeMoney, row.displayCurrency, true)}
              </span>
            )}
            {row.edgeBps !== null && (
              <span className="whitespace-nowrap">
                · {row.edgeBps > 0 ? "+" : ""}
                {Math.round(row.edgeBps)} pb
              </span>
            )}
          </div>
        </div>
      </td>

      {/* Volumen operado */}
      <td className="px-2 py-2.5 text-right font-mono text-xs tabular-nums text-[var(--ink-secondary)]">
        {row.tradedVolumeMoney !== null
          ? formatCompactVolume(row.tradedVolumeMoney)
          : "—"}
      </td>

      {/* Chevron */}
      <td className="pr-3 text-right">
        <ChevronRight className="inline h-4 w-4 text-[var(--ink-muted)] opacity-50 transition-transform group-hover:translate-x-0.5 group-hover:opacity-100" />
      </td>
    </tr>
  );
});

function ValuationTableImpl({
  valuations: contractualValuations,
  detail,
  priceStatus,
  screenerSide: screenerSideProp,
  onChangeScreenerSide,
  onSelectBond,
  favorites,
  onToggleFavorite,
  usdPriceBasis = "ccl",
  onChangeUsdPriceBasis,
  usdYieldConvention = "tea",
  arsYieldMetric = "tna",
  executionCosts = DEFAULT_EXECUTION_COSTS,
  onChangeExecutionCosts,
  familyFilter = null,
  familyFilterLabel,
  onClearFamilyFilter,
}: ValuationTableProps) {
  const selectedTicker = useDetailSelection(detail).ticker;
  const valuations = useMemo(
    () => contractualValuations.map(atPutHorizon),
    [contractualValuations]
  );
  const [currencyFilter, setCurrencyFilter] = useState<CurrencyFilter>("ALL");
  const [localScreenerSide, setLocalScreenerSide] = useState<ScreenerSide>("buy");
  const screenerSide = screenerSideProp ?? localScreenerSide;
  const [onlyExecutable, setOnlyExecutable] = useState(false);
  const [onlyFavorites, setOnlyFavorites] = useState(false);
  const [maxSpreadPct, setMaxSpreadPct] = useState<SpreadFilter>(null);
  const [onlyLiquid, setOnlyLiquid] = useState(false);
  const [useNetCosts, setUseNetCosts] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [sortOverride, setSortOverride] = useState<{
    key: SortKey;
    dir: "asc" | "desc";
  } | null>(null);

  const handleSelectScreenerSide = (next: ScreenerSide) => {
    setSortOverride(null);
    if (onChangeScreenerSide) {
      onChangeScreenerSide(next);
    } else {
      setLocalScreenerSide(next);
    }
  };

  const defaultSortKey: SortKey =
    screenerSide === "sell"
      ? "shortEdgePct"
      : screenerSide === "mid"
        ? "upsidePct"
        : "longEdgePct";
  const activeSortKey: SortKey = sortOverride?.key ?? defaultSortKey;
  const activeSortDir: "asc" | "desc" = sortOverride?.dir ?? "desc";

  const handleSort = (key: SortKey) => {
    if (activeSortKey === key) {
      setSortOverride({ key, dir: activeSortDir === "desc" ? "asc" : "desc" });
    } else {
      setSortOverride({
        key,
        dir: key === "ticker" || key === "modifiedDuration" ? "asc" : "desc",
      });
    }
  };

  const netByTicker = useMemo(() => {
    const map = new Map<string, ReturnType<typeof computeNetExecutionMetrics>>();
    if (!useNetCosts) return map;
    for (const v of valuations) {
      map.set(v.bond.ticker, computeNetExecutionMetrics(v, executionCosts));
    }
    return map;
  }, [valuations, executionCosts, useNetCosts]);

  const baseRows = useMemo(
    () =>
      familyFilter
        ? valuations.filter((v) => matchesCurveFamily(v, familyFilter))
        : valuations,
    [valuations, familyFilter]
  );

  const filteredAndSorted = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const filtered = baseRows.filter((v) => {
      if (!familyFilter) {
        if (currencyFilter === "ARS" && v.displayCurrency !== "ARS") return false;
        if (currencyFilter === "USD" && v.displayCurrency !== "USD") return false;
      }
      if (onlyExecutable) {
        const net = useNetCosts ? netByTicker.get(v.bond.ticker) : undefined;
        if (screenerSide === "buy") {
          if (useNetCosts ? !net?.isNetLongExecutable : !v.isExecutableArbitrage) {
            return false;
          }
        } else if (screenerSide === "sell") {
          if (useNetCosts ? !net?.isNetRotateExecutable : !v.isExecutableShort) {
            return false;
          }
        } else {
          if (v.isAnomalousQuote || (v.upsidePct ?? 0) <= 0) {
            return false;
          }
        }
      }
      if (onlyFavorites && !favorites?.has(v.bond.ticker)) return false;
      if (maxSpreadPct !== null) {
        if (v.bidAskSpreadPct === null || v.bidAskSpreadPct > maxSpreadPct) {
          return false;
        }
      }
      if (onlyLiquid && (v.quote?.volume ?? 0) <= 0) return false;
      if (q) {
        const hay = `${v.bond.ticker} ${v.quoteTicker} ${v.bond.name} ${v.bond.type}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    return [...filtered].sort((a, b) => {
      if (activeSortKey === "ticker") {
        return activeSortDir === "asc"
          ? a.quoteTicker.localeCompare(b.quoteTicker)
          : b.quoteTicker.localeCompare(a.quoteTicker);
      }

      const getVal = (item: BondValuation): number | null => {
        if (activeSortKey === "ask") return item.quote?.ask ?? item.marketPrice ?? null;
        if (activeSortKey === "nativeYield") {
          return displayYieldForBond(item, usdYieldConvention, arsYieldMetric).value;
        }
        if (useNetCosts && activeSortKey === "longEdgePct") {
          return netByTicker.get(item.bond.ticker)?.netLongEdgePct ?? null;
        }
        if (useNetCosts && activeSortKey === "shortEdgePct") {
          return netByTicker.get(item.bond.ticker)?.netRotateEdgePct ?? null;
        }
        return item[activeSortKey];
      };

      const av = getVal(a);
      const bv = getVal(b);

      if (av === null && bv === null) return 0;
      if (av === null) return 1;
      if (bv === null) return -1;

      return activeSortDir === "desc" ? bv - av : av - bv;
    });
  }, [
    baseRows,
    familyFilter,
    currencyFilter,
    onlyExecutable,
    screenerSide,
    onlyFavorites,
    favorites,
    maxSpreadPct,
    onlyLiquid,
    useNetCosts,
    netByTicker,
    searchQuery,
    activeSortKey,
    activeSortDir,
    usdYieldConvention,
  arsYieldMetric,
  ]);

  const arsCount = valuations.filter((v) => v.displayCurrency === "ARS").length;
  const usdCount = valuations.filter((v) => v.displayCurrency === "USD").length;
  const customCount = baseRows.filter((v) => v.source === "Custom").length;
  const longCount = useNetCosts
    ? baseRows.filter((v) => netByTicker.get(v.bond.ticker)?.isNetLongExecutable).length
    : baseRows.filter((v) => v.isExecutableArbitrage).length;
  const shortCount = useNetCosts
    ? baseRows.filter((v) => netByTicker.get(v.bond.ticker)?.isNetRotateExecutable).length
    : baseRows.filter((v) => v.isExecutableShort).length;
  const favCount = favorites
    ? baseRows.filter((v) => favorites.has(v.bond.ticker)).length
    : 0;

  const firstRow = filteredAndSorted.length > 1 ? filteredAndSorted[0] : undefined;
  const isCloseShared = firstRow !== undefined && filteredAndSorted.every((v) => v.quoteQuality?.status === "CLOSED_REF");
  const firstStaleness = firstRow?.quote?.isStaleOrIlliquid ? (firstRow.quote.stalenessReason ?? null) : null;
  const sharedStaleness =
    firstStaleness !== null && filteredAndSorted.every((v) => v.quote?.isStaleOrIlliquid && v.quote.stalenessReason === firstStaleness)
      ? firstStaleness
      : null;
  const sharedNote = [
    isCloseShared ? "precios de cierre" : null,
    sharedStaleness === "no_volume_today" ? "sin operaciones en la rueda" : sharedStaleness ? "sin puntas" : null,
  ].filter(Boolean);

  const sortState = (key: SortKey) => ariaSort(activeSortKey === key, activeSortDir === "desc");
  const renderSortIcon = (key: SortKey) => {
    if (activeSortKey !== key) {
      return <ArrowUpDown className="h-3 w-3 opacity-35" />;
    }
    return activeSortDir === "desc" ? (
      <ArrowDown className="h-3 w-3 text-[var(--brand-accent)]" />
    ) : (
      <ArrowUp className="h-3 w-3 text-[var(--brand-accent)]" />
    );
  };

  const edgeColLabel =
    screenerSide === "sell"
      ? "Short vs Bid"
      : screenerSide === "mid"
        ? "Upside vs Mid"
        : "Long vs Ask";
  const edgeSortKey: SortKey =
    screenerSide === "sell"
      ? "shortEdgePct"
      : screenerSide === "mid"
        ? "upsidePct"
        : "longEdgePct";

  const yieldHeader = (className: string) => (
    <th className={`px-2 py-2.5 text-right ${className}`} aria-sort={sortState("nativeYield")}>
      <button
        type="button"
        onClick={() => handleSort("nativeYield")}
        className="inline-flex items-center gap-1 uppercase tracking-[0.08em] hover:text-[var(--ink-primary)] cursor-pointer"
      >
        TIR Nativa {renderSortIcon("nativeYield")}
      </button>
    </th>
  );

  return (
    <section
      aria-label="Tabla maestra de valuación"
      className="overflow-clip rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-panel)] shadow-[var(--shadow-card)]"
    >
      {/* Barra de control limpia: Moneda + Lado operativo unificado + Buscador + CSV */}
      <div className="flex flex-col gap-2.5 border-b border-[var(--border-hairline)] px-4 py-3 sm:px-5">
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex flex-wrap items-center gap-2">
            {/* Filtro de Moneda (solo si no hay filtro de curva externo) */}
            {familyFilter ? (
              onClearFamilyFilter ? (
                <div
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--brand-accent)]/40 bg-[var(--brand-soft)] px-2.5 py-1 text-[0.6875rem]"
                  role="status"
                  aria-label={`Tabla filtrada por curva ${familyFilterLabel ?? familyFilter}`}
                >
                  <span className="font-semibold text-[var(--brand-accent)]">
                    Curva: {familyFilterLabel ?? familyFilter}
                  </span>
                  <span className="font-mono text-[var(--ink-secondary)]">
                    ({baseRows.length})
                  </span>
                  <button
                    id="btn-clear-table-family-filter"
                    type="button"
                    onClick={onClearFamilyFilter}
                    className="ml-1 rounded px-1.5 py-0.5 font-semibold text-[var(--ink-primary)] hover:bg-[var(--surface-panel)] cursor-pointer"
                  >
                    Ver todos ({valuations.length})
                  </button>
                </div>
              ) : null
            ) : (
              <div
                className="inline-flex items-center rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-subtle)] p-0.5 text-xs"
                role="group"
                aria-label="Filtrar por moneda"
              >
                {(
                  [
                    { value: "ALL" as const, label: `Todos (${valuations.length})` },
                    { value: "ARS" as const, label: `Pesos (${arsCount})` },
                    { value: "USD" as const, label: `USD (${usdCount})` },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.value}
                    id={`filter-ccy-${opt.value.toLowerCase()}`}
                    type="button"
                    onClick={() => setCurrencyFilter(opt.value)}
                    className={`rounded-md px-2.5 py-1 text-[0.6875rem] font-semibold transition-colors cursor-pointer ${
                      currencyFilter === opt.value
                        ? SEGMENT_ON
                        : "text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            )}

            {/* Selector MEP / CCL visible cuando hay bonos USD */}
            {(familyFilter
              ? familyFilter === "SOBERANOS" || familyFilter === "BOPREAL"
              : currencyFilter !== "ARS") &&
              onChangeUsdPriceBasis && (
                <div
                  className="inline-flex items-center rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-subtle)] p-0.5 text-[0.6875rem]"
                  role="group"
                  aria-label="Base de dólar para bonos USD"
                >
                  <button
                    id="table-fx-mep"
                    type="button"
                    aria-pressed={usdPriceBasis === "mep"}
                    title="Dólar MEP (especies D)"
                    onClick={() => onChangeUsdPriceBasis("mep")}
                    className={`rounded-md px-2 py-1 font-mono font-semibold cursor-pointer ${
                      usdPriceBasis === "mep"
                        ? "bg-[var(--surface-panel)] text-[var(--ink-primary)] shadow-xs"
                        : "text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
                    }`}
                  >
                    MEP
                  </button>
                  <button
                    id="table-fx-ccl"
                    type="button"
                    aria-pressed={usdPriceBasis === "ccl"}
                    title="Dólar CCL / Cable (especies C)"
                    onClick={() => onChangeUsdPriceBasis("ccl")}
                    className={`rounded-md px-2 py-1 font-mono font-semibold cursor-pointer ${
                      usdPriceBasis === "ccl"
                        ? "bg-[var(--surface-panel)] text-[var(--ink-primary)] shadow-xs"
                        : "text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
                    }`}
                  >
                    CCL
                  </button>
                </div>
              )}

            {(!familyFilter ||
              Boolean(onClearFamilyFilter) ||
              ((familyFilter === "SOBERANOS" || familyFilter === "BOPREAL") &&
                Boolean(onChangeUsdPriceBasis))) && (
              <span className="hidden h-4 w-px bg-[var(--border-hairline)] sm:inline-block" />
            )}

            {/* Selector unificado de lado operativo del screener */}
            <div
              className="inline-flex items-center rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-subtle)] p-0.5 text-[0.6875rem]"
              role="group"
              aria-label="Lado operativo del screener"
            >
              <button
                id="screener-side-buy"
                type="button"
                aria-pressed={screenerSide === "buy"}
                title="Rankear oportunidades de compra (VP contra Ask)"
                onClick={() => handleSelectScreenerSide("buy")}
                className={`rounded-md px-2.5 py-1 font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                  screenerSide === "buy"
                    ? "bg-[var(--signal-pos)] text-[var(--signal-ink-on)] shadow-xs"
                    : "text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                }`}
              >
                Comprar · Ask{" "}
                <span className="font-mono">{longCount}</span>
              </button>
              <button
                id="screener-side-mid"
                type="button"
                aria-pressed={screenerSide === "mid"}
                title="Rankear valuación teórica pura (VP contra Mid)"
                onClick={() => handleSelectScreenerSide("mid")}
                className={`rounded-md px-2.5 py-1 font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                  screenerSide === "mid"
                    ? "bg-[var(--surface-panel)] text-[var(--ink-primary)] shadow-xs"
                    : "text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                }`}
              >
                Teórico · Mid{" "}
                <span className="font-mono">{baseRows.length}</span>
              </button>
              <button
                id="screener-side-sell"
                type="button"
                aria-pressed={screenerSide === "sell"}
                title="Rankear oportunidades de venta / rotación (Bid contra VP)"
                onClick={() => handleSelectScreenerSide("sell")}
                className={`rounded-md px-2.5 py-1 font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                  screenerSide === "sell"
                    ? "bg-[var(--signal-neg)] text-[var(--signal-ink-on)] shadow-xs"
                    : "text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                }`}
              >
                Vender · Bid{" "}
                <span className="font-mono">{shortCount}</span>
              </button>
            </div>

            {/* Filtros ejecutables */}
            <div className="flex flex-wrap items-center gap-1.5 text-[0.6875rem]">
              <button
                id="filter-only-executable"
                type="button"
                aria-pressed={onlyExecutable}
                onClick={() => setOnlyExecutable((prev) => !prev)}
                className={`rounded-md border px-2 py-1 font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                  onlyExecutable
                    ? screenerSide === "sell"
                      ? "border-[var(--signal-neg)] bg-[var(--signal-neg)] text-[var(--signal-ink-on)]"
                      : "border-[var(--signal-pos)] bg-[var(--signal-pos)] text-[var(--signal-ink-on)]"
                    : "border-[var(--border-hairline)] bg-[var(--surface-panel)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                }`}
              >
                Solo con edge &gt; 0
              </button>
              {favorites && onToggleFavorite && (
                <button
                  id="filter-favorites"
                  type="button"
                  aria-pressed={onlyFavorites}
                  onClick={() => setOnlyFavorites((prev) => !prev)}
                  className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 font-medium transition-colors cursor-pointer ${
                    onlyFavorites
                      ? "border-[var(--signal-warn)] bg-[var(--signal-warn)] text-[var(--signal-ink-on)]"
                      : "border-[var(--border-hairline)] bg-[var(--surface-panel)] text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)]"
                  }`}
                >
                  <Star
                    className={`h-3 w-3 ${onlyFavorites ? "fill-current" : "text-[var(--signal-warn)]"}`}
                  />
                  <span className="font-mono">{favCount}</span>
                </button>
              )}
              <button
                id="filter-liquid"
                type="button"
                aria-pressed={onlyLiquid}
                onClick={() => setOnlyLiquid((prev) => !prev)}
                className={`rounded-md border px-2 py-1 font-medium transition-colors cursor-pointer ${
                  onlyLiquid
                    ? OPTION_ON
                    : "border-[var(--border-hairline)] bg-[var(--surface-panel)] text-[var(--ink-secondary)] hover:bg-[var(--surface-subtle)]"
                }`}
              >
                Líquidos
              </button>
              <button
                id="filter-net-costs"
                type="button"
                aria-pressed={useNetCosts}
                title={`Descuenta comisión broker (${executionCosts.brokerFeeBps} pb${executionCosts.ivaOnBroker ? " + IVA" : ""}) + derechos BYMA (${executionCosts.bymaFeeBps} pb) por punta`}
                onClick={() => setUseNetCosts((prev) => !prev)}
                className={`rounded-md border px-2 py-1 font-medium transition-colors cursor-pointer ${
                  useNetCosts
                    ? "border-[var(--brand-accent)] bg-[var(--brand-soft)] text-[var(--brand-accent)]"
                    : "border-[var(--border-hairline)] bg-[var(--surface-panel)] text-[var(--ink-secondary)] hover:bg-[var(--surface-subtle)]"
                }`}
              >
                Neto costos
              </button>
            </div>
          </div>

          {/* Buscador + CSV */}
          <div className="flex w-full items-center gap-2 sm:w-auto">
            <div className="relative flex-1 sm:w-52 sm:flex-none">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--ink-muted)]" />
              <input
                id="search-bonds"
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Buscar ticker o nombre…"
                className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-subtle)] py-1.5 pl-8 pr-7 text-xs text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] focus:border-[var(--brand-accent)] focus:bg-[var(--surface-panel)] focus:outline-none focus:ring-2 focus:ring-[var(--brand-accent)]/15"
              />
              {searchQuery && (
                <button
                  type="button"
                  aria-label="Limpiar búsqueda"
                  onClick={() => setSearchQuery("")}
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-[var(--ink-muted)] hover:text-[var(--ink-primary)] cursor-pointer"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
            <button
              id="btn-export-csv"
              type="button"
              title="Exportar filas filtradas a CSV"
              onClick={() =>
                triggerCsvDownload(
                  `turbonos-valuacion-${new Date().toISOString().slice(0, 10)}.csv`,
                  buildValuationsCsv(filteredAndSorted)
                )
              }
              className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-panel)] px-2.5 py-1.5 text-xs font-medium text-[var(--ink-secondary)] transition-colors hover:bg-[var(--surface-subtle)] cursor-pointer"
            >
              <Download className="h-3.5 w-3.5" />
              <span className="hidden md:inline">CSV</span>
            </button>
          </div>
        </div>

        {/* Fila meta compacta: Spread + Perfil de Costos + Conteo */}
        <div className="flex flex-wrap items-center justify-between gap-2 text-[0.6875rem] text-[var(--ink-muted)]">
          <div className="flex flex-wrap items-center gap-2">
            <div
              className="inline-flex items-center rounded-md border border-[var(--border-hairline)] bg-[var(--surface-subtle)] p-0.5"
              role="group"
              aria-label="Spread máximo bid-ask"
            >
              {(
                [
                  { value: null, label: "Spread: todos" },
                  { value: 1, label: "≤ 1%" },
                  { value: 0.5, label: "≤ 0,5%" },
                ] as const
              ).map((opt) => (
                <button
                  key={String(opt.value)}
                  id={`filter-spread-${opt.value === null ? "all" : String(opt.value).replace(".", "_")}`}
                  type="button"
                  onClick={() => setMaxSpreadPct(opt.value)}
                  className={`rounded px-1.5 py-0.5 font-mono text-[0.625rem] font-semibold cursor-pointer ${
                    maxSpreadPct === opt.value
                      ? "bg-[var(--surface-panel)] text-[var(--ink-primary)] shadow-xs"
                      : "text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
            {onChangeExecutionCosts && (
              <CostProfileSelector
                costs={executionCosts}
                onChange={onChangeExecutionCosts}
                idPrefix="cost-profile"
              />
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            {sharedNote.length > 0 && <span id="table-shared-note">En toda la tabla: {sharedNote.join(", ")}</span>}
            <span>
              Mostrando{" "}
              <strong className="font-mono text-[var(--ink-primary)]">
                {filteredAndSorted.length}
              </strong>{" "}
              de {valuations.length}
            </span>
            {customCount > 0 && (
              <span className="inline-flex items-center gap-1 rounded bg-[var(--signal-warn-soft)] px-1.5 py-0.5 font-medium text-[var(--signal-warn)]">
                <span className="h-1.5 w-1.5 rounded-full bg-[var(--signal-warn)]" />
                {customCount} ajuste{customCount === 1 ? "" : "s"} propio{customCount === 1 ? "" : "s"}
              </span>
            )}
          </div>
        </div>
      </div>

      {/* Tabla principal: 10 columnas que entran sin correrse de costado desde 1366 px; hasta 1408 px, con menos aire entre ellas */}
      <DataTableBox>
        <table className="w-full min-w-[55rem] border-collapse text-left lg:max-xl:[&_:is(td,th)]:px-1">
          <thead>
            <tr className="border-b border-[var(--border-hairline)] bg-[var(--surface-subtle)] text-[0.625rem] font-semibold uppercase tracking-[0.08em] text-[var(--ink-muted)]">
              <th className="w-8 py-2.5 pl-3 pr-1 text-center">
                <span className="sr-only">Favorito</span>
                <Star className="mx-auto h-3 w-3 opacity-40" />
              </th>
              <th data-corner className="py-2.5 pl-1 pr-2 max-md:left-0 max-md:pl-2" aria-sort={sortState("ticker")}>
                <button
                  type="button"
                  onClick={() => handleSort("ticker")}
                  className="inline-flex items-center gap-1 uppercase tracking-[0.08em] hover:text-[var(--ink-primary)] cursor-pointer"
                >
                  Bono {renderSortIcon("ticker")}
                </button>
              </th>
              {yieldHeader(PHONE_CELL)}
              <th className="px-2 py-2.5 text-right" aria-sort={sortState("daysToMaturity")}>
                <button
                  type="button"
                  onClick={() => handleSort("daysToMaturity")}
                  className="inline-flex items-center gap-1 uppercase tracking-[0.08em] hover:text-[var(--ink-primary)] cursor-pointer"
                >
                  Vto. {renderSortIcon("daysToMaturity")}
                </button>
              </th>
              <th className="px-2.5 py-2.5 text-right" aria-sort={sortState("ask")}>
                <button
                  type="button"
                  onClick={() => handleSort("ask")}
                  className="inline-flex items-center gap-1 uppercase tracking-[0.08em] hover:text-[var(--ink-primary)] cursor-pointer"
                >
                  Bid / Ask {renderSortIcon("ask")}
                </button>
              </th>
              <th className="px-2 py-2.5 text-right" aria-sort={sortState("modifiedDuration")}>
                <button
                  type="button"
                  onClick={() => handleSort("modifiedDuration")}
                  className="inline-flex items-center gap-1 uppercase tracking-[0.08em] hover:text-[var(--ink-primary)] cursor-pointer"
                >
                  MD {renderSortIcon("modifiedDuration")}
                </button>
              </th>
              {yieldHeader(DESKTOP_CELL)}
              <th className="px-2.5 py-2.5 text-right" aria-sort={sortState("presentValue")}>
                <button
                  type="button"
                  onClick={() => handleSort("presentValue")}
                  className="inline-flex items-center gap-1 uppercase tracking-[0.08em] hover:text-[var(--ink-primary)] cursor-pointer"
                >
                  Valor Presente {renderSortIcon("presentValue")}
                </button>
              </th>
              <th className="px-2.5 py-2.5 text-right" aria-sort={sortState(edgeSortKey)}>
                <button
                  type="button"
                  onClick={() => handleSort(edgeSortKey)}
                  className="inline-flex items-center gap-1 uppercase tracking-[0.08em] text-[var(--brand-accent)] hover:opacity-80 cursor-pointer"
                >
                  {edgeColLabel} {renderSortIcon(edgeSortKey)}
                </button>
              </th>
              <th className="px-2 py-2.5 text-right" aria-sort={sortState("tradedVolumeMoney")}>
                <button
                  type="button"
                  onClick={() => handleSort("tradedVolumeMoney")}
                  className="inline-flex items-center gap-1 uppercase tracking-[0.08em] hover:text-[var(--ink-primary)] cursor-pointer"
                >
                  Operado {renderSortIcon("tradedVolumeMoney")}
                </button>
              </th>
              <th className="w-7 pr-3" />
            </tr>
          </thead>

          <tbody className="divide-y divide-[var(--border-hairline)] text-sm">
            {filteredAndSorted.map((row) => (
              <ValuationRow
                key={row.bond.ticker}
                row={row}
                isSelected={selectedTicker === row.bond.ticker}
                isFav={favorites?.has(row.bond.ticker) ?? false}
                netExec={
                  useNetCosts ? (netByTicker.get(row.bond.ticker) ?? null) : null
                }
                useNetCosts={useNetCosts}
                screenerSide={screenerSide}
                isCloseShared={isCloseShared}
                isStaleShared={sharedStaleness !== null}
                usdYieldConvention={usdYieldConvention}
                arsYieldMetric={arsYieldMetric}
                onSelectBond={onSelectBond}
                onToggleFavorite={onToggleFavorite}
              />
            ))}

            {filteredAndSorted.length === 0 && (
              <tr>
                <td
                  colSpan={10}
                  className="px-5 py-12 text-center text-sm text-[var(--ink-muted)]"
                >
                  {emptyPricesText(priceStatus, "No hay bonos que coincidan con los filtros seleccionados.")}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </DataTableBox>
    </section>
  );
}

/** Memoizado: evita re-renderizar toda la tabla cuando cambian partes ajenas de la app. */
export const ValuationTable = memo(ValuationTableImpl);
