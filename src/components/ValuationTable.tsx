"use client";

import { useMemo, useState } from "react";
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
import type {
  BondValuation,
  ExecutionCostConfig,
  PriceMode,
  UsdYieldConvention,
} from "@/types/turbonos";
import { computeNetExecutionMetrics } from "@/engine/executionEngine";
import { buildValuationsCsv, triggerCsvDownload } from "@/lib/exportCsv";
import { DEFAULT_EXECUTION_COSTS } from "@/lib/storage";
import {
  formatCompactVolume,
  formatDateAR,
  formatMoney,
  formatNumberAR,
  formatPct,
} from "@/lib/format";
import { BondTypeBadge, SourceBadge } from "./Badges";

type CategoryFilter =
  | "ALL"
  | "FIXED"
  | "CER"
  | "TAMAR"
  | "DUAL"
  | "DL"
  | "USD"
  | "BOPREAL";
type SideFilter = "ALL" | "LONG" | "SHORT";
type SpreadFilter = null | 1 | 0.5;
type SortKey =
  | "longEdgePct"
  | "upsidePct"
  | "shortEdgePct"
  | "ticker"
  | "daysToMaturity"
  | "bid"
  | "ask"
  | "bidAskSpreadPct"
  | "presentValue"
  | "modifiedDuration"
  | "nativeYield"
  | "edgeBps";

interface ValuationTableProps {
  valuations: BondValuation[];
  selectedTicker: string | null;
  priceMode: PriceMode;
  isLoadingQuotes: boolean;
  onSelectBond: (ticker: string) => void;
  favorites?: Set<string>;
  onToggleFavorite?: (ticker: string) => void;
  usdYieldConvention?: UsdYieldConvention;
  executionCosts?: ExecutionCostConfig;
  onChangeExecutionCosts?: (next: ExecutionCostConfig) => void;
}

function getNativeYield(
  v: BondValuation,
  usdYieldConvention: UsdYieldConvention
): { value: number | null; label: string } {
  switch (v.bond.type) {
    case "FIXED":
      return { value: v.impliedTEM, label: "TEM" };
    case "CER":
      return { value: v.realTIR, label: "Real" };
    case "DOLLAR_LINKED":
      return { value: v.usdOfficialTIR, label: "USD" };
    case "HARD_DOLLAR":
    case "BOPREAL":
      return usdYieldConvention === "sa"
        ? { value: v.impliedTirSA, label: "S.A." }
        : { value: v.impliedTEA, label: "TEA" };
    case "TAMAR":
    case "DUAL_CER_TAMAR":
    case "DUAL_TAMAR_DL":
    default:
      return { value: v.impliedTEA, label: "TEA" };
  }
}

function matchesCategory(v: BondValuation, filter: CategoryFilter): boolean {
  if (filter === "ALL") return true;
  if (filter === "DUAL") {
    return v.bond.type === "DUAL_CER_TAMAR" || v.bond.type === "DUAL_TAMAR_DL";
  }
  if (filter === "DL") return v.bond.type === "DOLLAR_LINKED";
  if (filter === "USD") return v.bond.type === "HARD_DOLLAR";
  return v.bond.type === filter;
}

export function ValuationTable({
  valuations,
  selectedTicker,
  priceMode,
  isLoadingQuotes,
  onSelectBond,
  favorites,
  onToggleFavorite,
  usdYieldConvention = "tea",
  executionCosts = DEFAULT_EXECUTION_COSTS,
  onChangeExecutionCosts,
}: ValuationTableProps) {
  const [categoryFilter, setCategoryFilter] = useState<CategoryFilter>("ALL");
  const [sideFilter, setSideFilter] = useState<SideFilter>("ALL");
  const [onlyFavorites, setOnlyFavorites] = useState(false);
  const [maxSpreadPct, setMaxSpreadPct] = useState<SpreadFilter>(null);
  const [onlyLiquid, setOnlyLiquid] = useState(false);
  const [useNetCosts, setUseNetCosts] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [sortOverride, setSortOverride] = useState<{
    key: SortKey;
    dir: "asc" | "desc";
  } | null>(null);

  // Cuando no hay orden manual fijado, sigue el modo de precio del header
  const activeSortKey: SortKey =
    sortOverride?.key ??
    (priceMode === "bid"
      ? "shortEdgePct"
      : priceMode === "mid"
        ? "upsidePct"
        : "longEdgePct");
  const activeSortDir: "asc" | "desc" = sortOverride?.dir ?? "desc";

  const handleSort = (key: SortKey) => {
    if (activeSortKey === key) {
      setSortOverride({
        key,
        dir: activeSortDir === "desc" ? "asc" : "desc",
      });
    } else {
      setSortOverride({
        key,
        dir:
          key === "ticker" ||
          key === "bidAskSpreadPct" ||
          key === "modifiedDuration"
            ? "asc"
            : "desc",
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

  const filteredAndSorted = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const filtered = valuations.filter((v) => {
      if (!matchesCategory(v, categoryFilter)) return false;
      const net = useNetCosts ? netByTicker.get(v.bond.ticker) : undefined;
      if (sideFilter === "LONG") {
        if (useNetCosts ? !net?.isNetLongExecutable : !v.isExecutableArbitrage) {
          return false;
        }
      }
      if (sideFilter === "SHORT") {
        if (useNetCosts ? !net?.isNetRotateExecutable : !v.isExecutableShort) {
          return false;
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
        const hay = `${v.bond.ticker} ${v.quoteTicker} ${v.bond.name}`.toLowerCase();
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
        if (activeSortKey === "bid") return item.quote?.bid ?? null;
        if (activeSortKey === "ask") return item.quote?.ask ?? null;
        if (activeSortKey === "nativeYield") {
          return getNativeYield(item, usdYieldConvention).value;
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
    valuations,
    categoryFilter,
    sideFilter,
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
  ]);

  const customCount = valuations.filter((v) => v.source === "Custom").length;
  const longCount = useNetCosts
    ? valuations.filter((v) => netByTicker.get(v.bond.ticker)?.isNetLongExecutable)
        .length
    : valuations.filter((v) => v.isExecutableArbitrage).length;
  const shortCount = useNetCosts
    ? valuations.filter(
        (v) => netByTicker.get(v.bond.ticker)?.isNetRotateExecutable
      ).length
    : valuations.filter((v) => v.isExecutableShort).length;
  const favCount = favorites
    ? valuations.filter((v) => favorites.has(v.bond.ticker)).length
    : 0;

  const renderSortIcon = (key: SortKey) => {
    if (activeSortKey !== key) {
      return <ArrowUpDown className="h-3 w-3 text-slate-300" />;
    }
    return activeSortDir === "desc" ? (
      <ArrowDown className="h-3 w-3 text-[#0F4C81]" />
    ) : (
      <ArrowUp className="h-3 w-3 text-[#0F4C81]" />
    );
  };

  const categoryOptions: Array<{ value: CategoryFilter; label: string }> = [
    { value: "ALL", label: "Todos" },
    { value: "FIXED", label: "FIXED" },
    { value: "CER", label: "CER" },
    { value: "TAMAR", label: "TAMAR" },
    { value: "DUAL", label: "DUAL" },
    { value: "DL", label: "DL" },
    { value: "USD", label: "USD" },
    { value: "BOPREAL", label: "BOPREAL" },
  ];

  return (
    <section
      aria-label="Tabla de valuación DCF Nominal"
      className="rounded-xl border border-slate-200/90 bg-white shadow-[0_1px_2px_rgba(15,23,42,0.04)] overflow-hidden"
    >
      {/* Barra superior: categorías + búsqueda + filtros Long/Short */}
      <div className="flex flex-col gap-3 border-b border-slate-200/80 px-4 py-3 sm:px-5">
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          {/* Tabs por categoría */}
          <div
            className="flex flex-wrap items-center gap-1"
            role="tablist"
            aria-label="Filtrar por tipo de bono"
          >
            {categoryOptions.map((opt) => {
              const active = categoryFilter === opt.value;
              const count = valuations.filter((v) =>
                matchesCategory(v, opt.value)
              ).length;
              return (
                <button
                  key={opt.value}
                  id={`filter-type-${opt.value.toLowerCase()}`}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setCategoryFilter(opt.value)}
                  className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer ${
                    active
                      ? "bg-[#0F4C81] text-white"
                      : "text-slate-600 hover:bg-slate-100 hover:text-slate-900"
                  }`}
                >
                  <span>{opt.label}</span>
                  <span
                    className={`font-mono text-[10px] ${
                      active ? "text-sky-100" : "text-slate-400"
                    }`}
                  >
                    {count}
                  </span>
                </button>
              );
            })}
          </div>

          {/* Buscador + Exportar Excel/CSV */}
          <div className="flex w-full items-center gap-2 sm:w-auto">
            <div className="relative flex-1 sm:w-56 sm:flex-none">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
              <input
                id="search-bonds"
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Buscar ticker o nombre…"
                className="w-full rounded-lg border border-slate-200 bg-slate-50/60 py-1.5 pl-8 pr-7 text-xs text-slate-900 placeholder:text-slate-400 focus:border-[#0F4C81] focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#0F4C81]/15"
              />
              {searchQuery && (
                <button
                  type="button"
                  aria-label="Limpiar búsqueda"
                  onClick={() => setSearchQuery("")}
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 cursor-pointer"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
            <button
              id="btn-export-csv"
              type="button"
              title="Exportar filas filtradas en formato CSV compatible con Excel"
              onClick={() =>
                triggerCsvDownload(
                  `turbonos-valuacion-${new Date().toISOString().slice(0, 10)}.csv`,
                  buildValuationsCsv(filteredAndSorted)
                )
              }
              className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 cursor-pointer"
            >
              <Download className="h-3.5 w-3.5" />
              <span className="hidden md:inline">CSV</span>
            </button>
          </div>
        </div>

        {/* Segunda fila: filtros de señal Long / Short, favoritos, spread, liquidez y contadores */}
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Filtrar por ejecutabilidad y liquidez">
            <button
              id="filter-side-all"
              type="button"
              onClick={() => setSideFilter("ALL")}
              className={`rounded-md border px-2 py-0.5 font-medium transition-colors cursor-pointer ${
                sideFilter === "ALL"
                  ? "border-slate-800 bg-slate-800 text-white"
                  : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50"
              }`}
            >
              Todos ({valuations.length})
            </button>
            <button
              id="filter-side-long"
              type="button"
              onClick={() => setSideFilter("LONG")}
              className={`rounded-md border px-2 py-0.5 font-medium transition-colors cursor-pointer ${
                sideFilter === "LONG"
                  ? "border-emerald-600 bg-emerald-600 text-white"
                  : "border-emerald-200 bg-emerald-50/70 text-emerald-800 hover:bg-emerald-100/80"
              }`}
            >
              Long (VP &gt; Ask){" "}
              <span className="font-mono font-semibold">{longCount}</span>
            </button>
            <button
              id="filter-side-short"
              type="button"
              onClick={() => setSideFilter("SHORT")}
              className={`rounded-md border px-2 py-0.5 font-medium transition-colors cursor-pointer ${
                sideFilter === "SHORT"
                  ? "border-rose-600 bg-rose-600 text-white"
                  : "border-rose-200 bg-rose-50/70 text-rose-800 hover:bg-rose-100/80"
              }`}
            >
              Short (Bid &gt; VP){" "}
              <span className="font-mono font-semibold">{shortCount}</span>
            </button>

            <span className="mx-0.5 hidden h-4 w-px bg-slate-200 sm:inline-block" />

            {favorites && onToggleFavorite && (
              <button
                id="filter-favorites"
                type="button"
                aria-pressed={onlyFavorites}
                onClick={() => setOnlyFavorites((prev) => !prev)}
                className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 font-medium transition-colors cursor-pointer ${
                  onlyFavorites
                    ? "border-amber-500 bg-amber-500 text-white"
                    : "border-slate-200 bg-white text-slate-600 hover:bg-amber-50 hover:text-amber-800"
                }`}
              >
                <Star
                  className={`h-3 w-3 ${onlyFavorites ? "fill-white" : "text-amber-500"}`}
                />
                Favoritos{" "}
                <span className="font-mono font-semibold">{favCount}</span>
              </button>
            )}

            <div
              className="inline-flex items-center rounded-md border border-slate-200 bg-slate-50 p-0.5"
              role="group"
              aria-label="Filtrar por spread máximo"
            >
              {(
                [
                  { value: null, label: "Spread: Todos" },
                  { value: 1, label: "≤ 1%" },
                  { value: 0.5, label: "≤ 0,5%" },
                ] as const
              ).map((opt) => (
                <button
                  key={String(opt.value)}
                  id={`filter-spread-${opt.value === null ? "all" : String(opt.value).replace(".", "_")}`}
                  type="button"
                  onClick={() => setMaxSpreadPct(opt.value)}
                  className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold transition-colors cursor-pointer ${
                    maxSpreadPct === opt.value
                      ? "bg-white text-slate-900 shadow-xs"
                      : "text-slate-500 hover:text-slate-800"
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            <button
              id="filter-liquid"
              type="button"
              aria-pressed={onlyLiquid}
              onClick={() => setOnlyLiquid((prev) => !prev)}
              className={`rounded-md border px-2 py-0.5 font-medium transition-colors cursor-pointer ${
                onlyLiquid
                  ? "border-[#0F4C81] bg-[#0F4C81] text-white"
                  : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50"
              }`}
            >
              Con liquidez
            </button>

            <span className="mx-0.5 hidden h-4 w-px bg-slate-200 sm:inline-block" />

            <button
              id="filter-net-costs"
              type="button"
              aria-pressed={useNetCosts}
              title={`Descuenta comisión broker (${executionCosts.brokerFeeBps} pb) + derechos BYMA (${executionCosts.bymaFeeBps} pb) por punta`}
              onClick={() => setUseNetCosts((prev) => !prev)}
              className={`rounded-md border px-2 py-0.5 font-medium transition-colors cursor-pointer ${
                useNetCosts
                  ? "border-indigo-600 bg-indigo-600 text-white"
                  : "border-slate-200 bg-white text-slate-600 hover:bg-indigo-50 hover:text-indigo-800"
              }`}
            >
              Neto costos
            </button>

            {onChangeExecutionCosts && (
              <div
                className="inline-flex items-center rounded-md border border-slate-200 bg-slate-50 p-0.5"
                role="group"
                aria-label="Comisión broker en puntos básicos"
                title={`Comisión broker + ${executionCosts.bymaFeeBps} pb derechos BYMA por punta`}
              >
                <span className="px-1 font-mono text-[10px] text-slate-400">
                  Broker
                </span>
                {([2, 10, 25] as const).map((bps) => (
                  <button
                    key={bps}
                    id={`cost-broker-${bps}`}
                    type="button"
                    onClick={() =>
                      onChangeExecutionCosts({
                        ...executionCosts,
                        brokerFeeBps: bps,
                      })
                    }
                    className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold transition-colors cursor-pointer ${
                      executionCosts.brokerFeeBps === bps
                        ? "bg-white text-indigo-700 shadow-xs"
                        : "text-slate-500 hover:text-slate-800"
                    }`}
                  >
                    {bps}pb
                  </button>
                ))}
                <span className="px-1 font-mono text-[10px] text-slate-400">
                  +{executionCosts.bymaFeeBps}
                </span>
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-3 text-slate-500">
            <span>
              Mostrando{" "}
              <strong className="font-mono text-slate-800">
                {filteredAndSorted.length}
              </strong>{" "}
              de {valuations.length}
            </span>
            {customCount > 0 && (
              <>
                <span className="text-slate-300">|</span>
                <span className="font-medium text-amber-700">
                  {customCount} {customCount === 1 ? "override" : "overrides"}
                </span>
              </>
            )}
          </div>
        </div>
      </div>

      {/* Tabla principal */}
      <div className="overflow-x-auto">
        <table className="w-full min-w-[1260px] border-collapse text-left">
          <thead>
            <tr className="border-b border-slate-200 bg-slate-50/80 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
              <th className="w-8 py-2.5 pl-3 pr-1 text-center sm:pl-4">
                <span className="sr-only">Favorito</span>
                <Star className="mx-auto h-3 w-3 text-slate-300" />
              </th>
              <th className="py-2.5 pl-2 pr-2">
                <button
                  type="button"
                  onClick={() => handleSort("ticker")}
                  className="inline-flex items-center gap-1 uppercase tracking-wider hover:text-slate-800 cursor-pointer"
                >
                  Ticker
                  {renderSortIcon("ticker")}
                </button>
              </th>
              <th className="px-2 py-2.5">Tipo</th>
              <th className="px-2 py-2.5 text-right">
                <button
                  type="button"
                  onClick={() => handleSort("daysToMaturity")}
                  className="inline-flex items-center gap-1 uppercase tracking-wider hover:text-slate-800 cursor-pointer"
                >
                  Vto.
                  {renderSortIcon("daysToMaturity")}
                </button>
              </th>
              <th className="px-2.5 py-2.5 text-right">
                <button
                  type="button"
                  onClick={() => handleSort("bid")}
                  className="inline-flex items-center gap-1 uppercase tracking-wider text-rose-700 hover:text-rose-900 cursor-pointer"
                >
                  Bid (Short)
                  {renderSortIcon("bid")}
                </button>
              </th>
              <th className="px-2.5 py-2.5 text-right">
                <button
                  type="button"
                  onClick={() => handleSort("ask")}
                  className="inline-flex items-center gap-1 uppercase tracking-wider text-emerald-700 hover:text-emerald-900 cursor-pointer"
                >
                  Ask (Long)
                  {renderSortIcon("ask")}
                </button>
              </th>
              <th className="px-2 py-2.5 text-right">
                <button
                  type="button"
                  onClick={() => handleSort("bidAskSpreadPct")}
                  className="inline-flex items-center gap-1 uppercase tracking-wider hover:text-slate-800 cursor-pointer"
                >
                  Spread
                  {renderSortIcon("bidAskSpreadPct")}
                </button>
              </th>
              <th className="px-2 py-2.5 text-right">
                <button
                  type="button"
                  onClick={() => handleSort("modifiedDuration")}
                  className="inline-flex items-center gap-1 uppercase tracking-wider hover:text-slate-800 cursor-pointer"
                >
                  MD
                  {renderSortIcon("modifiedDuration")}
                </button>
              </th>
              <th className="px-2 py-2.5 text-right">
                <button
                  type="button"
                  onClick={() => handleSort("nativeYield")}
                  className="inline-flex items-center gap-1 uppercase tracking-wider hover:text-slate-800 cursor-pointer"
                >
                  TIR Nativa
                  {renderSortIcon("nativeYield")}
                </button>
              </th>
              <th className="px-2.5 py-2.5 text-right">
                <button
                  type="button"
                  onClick={() => handleSort("presentValue")}
                  className="inline-flex items-center gap-1 uppercase tracking-wider hover:text-slate-800 cursor-pointer"
                >
                  Valor Presente
                  {renderSortIcon("presentValue")}
                </button>
              </th>
              <th className="px-2.5 py-2.5 text-right">
                <button
                  type="button"
                  onClick={() => handleSort("longEdgePct")}
                  className="inline-flex items-center gap-1 uppercase tracking-wider hover:text-slate-800 cursor-pointer"
                >
                  Long (Ask)
                  {renderSortIcon("longEdgePct")}
                </button>
              </th>
              <th className="px-2.5 py-2.5 text-right">
                <button
                  type="button"
                  onClick={() => handleSort("shortEdgePct")}
                  className="inline-flex items-center gap-1 uppercase tracking-wider hover:text-slate-800 cursor-pointer"
                >
                  Short (Bid)
                  {renderSortIcon("shortEdgePct")}
                </button>
              </th>
              <th className="px-2 py-2.5 text-right">
                <button
                  type="button"
                  onClick={() => handleSort("edgeBps")}
                  className="inline-flex items-center gap-1 uppercase tracking-wider hover:text-slate-800 cursor-pointer"
                >
                  Edge (pb)
                  {renderSortIcon("edgeBps")}
                </button>
              </th>
              <th className="px-2 py-2.5 text-center">Capa</th>
              <th className="w-7 pr-3 sm:pr-4" />
            </tr>
          </thead>

          <tbody className="divide-y divide-slate-200/75 text-sm">
            {filteredAndSorted.map((row) => {
              const isSelected = selectedTicker === row.bond.ticker;
              const isFav = favorites?.has(row.bond.ticker) ?? false;
              const netExec = useNetCosts
                ? (netByTicker.get(row.bond.ticker) ?? null)
                : null;
              const isLong = useNetCosts
                ? (netExec?.isNetLongExecutable ?? false)
                : row.isExecutableArbitrage;
              const isShort = useNetCosts
                ? (netExec?.isNetRotateExecutable ?? false)
                : row.isExecutableShort;
              const isWideSpread =
                row.bidAskSpreadPct !== null && row.bidAskSpreadPct >= 1;
              const hasBid = row.quote?.bid !== null && row.quote?.bid !== undefined;
              const hasAsk = row.quote?.ask !== null && row.quote?.ask !== undefined;
              const nativeYield = getNativeYield(row, usdYieldConvention);

              const accentClass = isLong
                ? "shadow-[inset_3px_0_0_#059669]"
                : isShort
                  ? "shadow-[inset_3px_0_0_#E11D48]"
                  : "";

              return (
                <tr
                  key={row.bond.ticker}
                  id={`bond-row-${row.bond.ticker}`}
                  tabIndex={0}
                  onClick={() => onSelectBond(row.bond.ticker)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      onSelectBond(row.bond.ticker);
                    }
                  }}
                  className={`group transition-colors cursor-pointer focus:outline-none focus:bg-sky-50/70 ${accentClass} ${
                    isSelected
                      ? "bg-sky-50/70"
                      : isLong
                        ? "bg-emerald-50/15 hover:bg-emerald-50/40"
                        : isShort
                          ? "bg-rose-50/15 hover:bg-rose-50/40"
                          : "bg-white hover:bg-slate-50/90"
                  }`}
                >
                  {/* Favorito */}
                  <td className="py-3 pl-3 pr-1 text-center sm:pl-4">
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
                      className="rounded p-1 transition-colors hover:bg-amber-50 cursor-pointer disabled:cursor-default"
                      disabled={!onToggleFavorite}
                    >
                      <Star
                        className={`h-3.5 w-3.5 ${
                          isFav
                            ? "fill-amber-400 text-amber-500"
                            : "text-slate-300 group-hover:text-slate-400"
                        }`}
                      />
                    </button>
                  </td>

                  {/* Ticker + Nombre */}
                  <td className="py-3 pl-2 pr-2">
                    <div className="flex items-center gap-1.5">
                      <span className="font-mono text-sm font-bold tracking-tight text-slate-900 group-hover:text-[#0F4C81]">
                        {row.quoteTicker}
                      </span>
                      {row.quoteTicker !== row.bond.ticker && (
                        <span className="rounded bg-slate-100 px-1 py-0.5 font-mono text-[9px] text-slate-500">
                          {row.bond.ticker}
                        </span>
                      )}
                      {row.bond.embeddedPut && (
                        <span
                          title={`Opción PUT ${formatDateAR(row.bond.embeddedPut.date)} @ ${row.bond.embeddedPut.strikePrice}`}
                          className="rounded border border-indigo-200 bg-indigo-50 px-1 py-0.5 font-mono text-[9px] font-bold text-indigo-700"
                        >
                          PUT
                        </span>
                      )}
                      {row.isAnomalousQuote && (
                        <span
                          title="Posible error de escala en la cotización recibida del feed respecto al Valor Presente"
                          className="rounded border border-amber-300 bg-amber-50 px-1 py-0.5 font-mono text-[9px] font-semibold text-amber-800"
                        >
                          Escala
                        </span>
                      )}
                    </div>
                    <div className="max-w-[195px] truncate text-[11px] text-slate-500" title={row.bond.name}>
                      {row.bond.name}
                    </div>
                  </td>

                  {/* Tipo */}
                  <td className="px-2 py-3">
                    <div className="flex flex-col items-start gap-1">
                      <BondTypeBadge type={row.bond.type} />
                      {row.dualPayoff && (
                        <span
                          id={`dual-winner-${row.bond.ticker}`}
                          title={`${row.dualPayoff.legA.title}: ${formatMoney(row.dualPayoff.legA.nominalAmount, row.displayCurrency)} (VP ${formatMoney(row.dualPayoff.legA.presentValue, row.displayCurrency)}) vs ${row.dualPayoff.legB.title}: ${formatMoney(row.dualPayoff.legB.nominalAmount, row.displayCurrency)} (VP ${formatMoney(row.dualPayoff.legB.presentValue, row.displayCurrency)})`}
                          className={`inline-flex items-center whitespace-nowrap rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold tabular-nums ${
                            row.dualPayoff.winnerShortLabel === "CER"
                              ? "border border-teal-200 bg-teal-50 text-teal-800"
                              : row.dualPayoff.winnerShortLabel === "DL A3500"
                                ? "border border-amber-200 bg-amber-50 text-amber-800"
                                : "border border-sky-200 bg-sky-50 text-[#0F4C81]"
                          }`}
                        >
                          →{" "}
                          {row.dualPayoff.winnerShortLabel === "DL A3500"
                            ? "DL"
                            : row.dualPayoff.winnerShortLabel}{" "}
                          ({formatPct(row.dualPayoff.advantagePct, 1, true)})
                        </span>
                      )}
                    </div>
                  </td>

                  {/* Vencimiento + Plazo */}
                  <td className="px-2 py-3 text-right">
                    <div className="font-mono text-xs font-medium tabular-nums text-slate-700">
                      {formatDateAR(row.bond.maturityDate)}
                    </div>
                    <div className="font-mono text-[10px] tabular-nums text-slate-400">
                      {row.daysToMaturity} d
                    </div>
                  </td>

                  {/* Bid (Short) + profundidad q_bid */}
                  <td className="px-2.5 py-3 text-right">
                    {isLoadingQuotes && !row.quote ? (
                      <div className="ml-auto h-5 w-16 animate-pulse rounded bg-slate-100" />
                    ) : hasBid ? (
                      <div>
                        <div className="font-mono text-xs font-semibold tabular-nums text-slate-900">
                          {formatMoney(row.quote?.bid ?? null, row.displayCurrency)}
                        </div>
                        <div className="font-mono text-[10px] tabular-nums text-slate-400">
                          Vol {formatCompactVolume(row.quote?.bidSize)}
                        </div>
                      </div>
                    ) : (
                      <span className="font-mono text-[11px] text-slate-400">—</span>
                    )}
                  </td>

                  {/* Ask (Long) + profundidad q_ask */}
                  <td className="px-2.5 py-3 text-right">
                    {isLoadingQuotes && !row.quote ? (
                      <div className="ml-auto h-5 w-16 animate-pulse rounded bg-slate-100" />
                    ) : hasAsk ? (
                      <div>
                        <div className="font-mono text-xs font-semibold tabular-nums text-slate-900">
                          {formatMoney(row.quote?.ask ?? null, row.displayCurrency)}
                        </div>
                        <div className="font-mono text-[10px] tabular-nums text-slate-400">
                          Vol {formatCompactVolume(row.quote?.askSize)}
                        </div>
                      </div>
                    ) : (
                      <span className="font-mono text-[11px] text-slate-400">—</span>
                    )}
                  </td>

                  {/* Bid-Ask Spread (%) */}
                  <td className="px-2 py-3 text-right">
                    {row.bidAskSpreadPct !== null ? (
                      <span
                        title={
                          isWideSpread
                            ? "Spread amplio (≥ 1%): mayor costo al cruzar la punta"
                            : "Spread porcentual entre punta vendedora (Ask) y compradora (Bid)"
                        }
                        className={`font-mono text-xs tabular-nums ${
                          isWideSpread
                            ? "rounded border border-amber-200 bg-amber-50 px-1.5 py-0.5 font-semibold text-amber-800"
                            : "font-medium text-slate-600"
                        }`}
                      >
                        {formatPct(row.bidAskSpreadPct, 2)}
                      </span>
                    ) : (
                      <span className="font-mono text-xs text-slate-400">—</span>
                    )}
                  </td>

                  {/* Modified Duration */}
                  <td className="px-2 py-3 text-right">
                    {row.modifiedDuration !== null ? (
                      <span className="font-mono text-xs font-medium tabular-nums text-slate-700">
                        {formatNumberAR(row.modifiedDuration, 2)}
                      </span>
                    ) : (
                      <span className="font-mono text-xs text-slate-400">—</span>
                    )}
                  </td>

                  {/* TIR Nativa */}
                  <td className="px-2 py-3 text-right">
                    {nativeYield.value !== null ? (
                      <div>
                        <div className="font-mono text-xs font-semibold tabular-nums text-slate-900">
                          {formatPct(nativeYield.value, 2)}
                        </div>
                        <div className="font-mono text-[10px] text-slate-400">
                          {nativeYield.label}
                        </div>
                      </div>
                    ) : (
                      <span className="font-mono text-xs text-slate-400">—</span>
                    )}
                  </td>

                  {/* Valor Presente */}
                  <td className="px-2.5 py-3 text-right">
                    <div className="font-mono text-xs font-bold tabular-nums text-slate-900">
                      {formatMoney(row.presentValue, row.displayCurrency)}
                    </div>
                    <div className="font-mono text-[10px] tabular-nums text-slate-400">
                      {row.displayCurrency === "USD"
                        ? `${formatPct(row.effectiveDiscountRateTEA, 1)} TEA`
                        : `${formatPct(row.effectiveDiscountRateTNA, 1)} TNA`}
                    </div>
                  </td>

                  {/* Long (vs Ask): verde fuerte solo si VP - Ask (neto si está activo) > 0 */}
                  <td className="px-2.5 py-3 text-right">
                    {(() => {
                      const edgePct = useNetCosts
                        ? (netExec?.netLongEdgePct ?? null)
                        : row.longEdgePct;
                      const edgeVal = useNetCosts
                        ? (netExec?.netLongEdge ?? null)
                        : row.longEdge;
                      if (edgePct === null) {
                        return <span className="font-mono text-xs text-slate-400">—</span>;
                      }
                      const title = useNetCosts && netExec
                        ? `Long neto @ Ask (${netExec.totalOneWayBps} pb): VP - ${formatMoney(netExec.effectiveAsk, row.displayCurrency)} · Bruto: ${formatPct(row.longEdgePct, 2, true)}`
                        : `Long @ Ask: VP - Ask = ${formatMoney(row.longEdge, row.displayCurrency, true)}`;
                      return (
                        <div className="flex flex-col items-end gap-0.5">
                          <span
                            title={title}
                            className={`inline-flex items-center rounded-md px-1.5 py-0.5 font-mono text-[11px] font-bold tabular-nums ${
                              isLong
                                ? "bg-emerald-600 text-white shadow-xs"
                                : "bg-slate-100 text-slate-500"
                            }`}
                          >
                            {formatPct(edgePct, 2, true)}
                          </span>
                          <span
                            className={`font-mono text-[10px] tabular-nums ${
                              isLong ? "font-semibold text-emerald-700" : "text-slate-400"
                            }`}
                          >
                            {formatMoney(edgeVal, row.displayCurrency, true)}
                          </span>
                        </div>
                      );
                    })()}
                  </td>

                  {/* Short / Rotar (vs Bid): rojo fuerte solo si Bid - VP (neto si está activo) > 0 */}
                  <td className="px-2.5 py-3 text-right">
                    {(() => {
                      const edgePct = useNetCosts
                        ? (netExec?.netRotateEdgePct ?? null)
                        : row.shortEdgePct;
                      const edgeVal = useNetCosts
                        ? (netExec?.netRotateEdge ?? null)
                        : row.shortEdge;
                      if (edgePct === null) {
                        return <span className="font-mono text-xs text-slate-400">—</span>;
                      }
                      const title = useNetCosts && netExec
                        ? `Rotar neto @ Bid (${netExec.totalOneWayBps} pb): ${formatMoney(netExec.effectiveBidRotate, row.displayCurrency)} - VP · Short c/ borrow (${executionCosts.shortBorrowTnaPct}% TNA/${executionCosts.shortHorizonDays}d): ${formatPct(netExec.netShortWithBorrowPct, 2, true)}`
                        : `Short @ Bid: Bid - VP = ${formatMoney(row.shortEdge, row.displayCurrency, true)}`;
                      return (
                        <div className="flex flex-col items-end gap-0.5">
                          <span
                            title={title}
                            className={`inline-flex items-center rounded-md px-1.5 py-0.5 font-mono text-[11px] font-bold tabular-nums ${
                              isShort
                                ? "bg-rose-600 text-white shadow-xs"
                                : "bg-slate-100 text-slate-500"
                            }`}
                          >
                            {formatPct(edgePct, 2, true)}
                          </span>
                          <span
                            className={`font-mono text-[10px] tabular-nums ${
                              isShort ? "font-semibold text-rose-700" : "text-slate-400"
                            }`}
                          >
                            {formatMoney(edgeVal, row.displayCurrency, true)}
                          </span>
                        </div>
                      );
                    })()}
                  </td>

                  {/* Edge (pb) */}
                  <td className="px-2 py-3 text-right">
                    {row.edgeBps !== null ? (
                      <span
                        title={
                          row.edgePerDuration !== null
                            ? `Edge / MD: ${row.edgePerDuration > 0 ? "+" : ""}${formatNumberAR(row.edgePerDuration, 1)} pb`
                            : "Edge en puntos básicos respecto a la tasa de descuento DCF"
                        }
                        className={`font-mono text-xs font-semibold tabular-nums ${
                          row.edgeBps > 10
                            ? "text-emerald-700"
                            : row.edgeBps < -10
                              ? "text-rose-700"
                              : "text-slate-500"
                        }`}
                      >
                        {row.edgeBps > 0 ? "+" : ""}
                        {Math.round(row.edgeBps)} pb
                      </span>
                    ) : (
                      <span className="font-mono text-xs text-slate-400">—</span>
                    )}
                  </td>

                  {/* Badge Capa (REM / Global / Custom) */}
                  <td className="px-2 py-3 text-center">
                    <SourceBadge source={row.source} />
                  </td>

                  {/* Chevron */}
                  <td className="py-3 pr-3 text-right sm:pr-4">
                    <ChevronRight className="ml-auto h-4 w-4 text-slate-300 transition-transform group-hover:translate-x-0.5 group-hover:text-slate-600" />
                  </td>
                </tr>
              );
            })}

            {filteredAndSorted.length === 0 && (
              <tr>
                <td
                  colSpan={15}
                  className="px-5 py-10 text-center text-sm text-slate-500"
                >
                  No hay instrumentos para los filtros seleccionados.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {/* Pie de tabla operativo */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 bg-slate-50/50 px-4 py-2.5 text-[11px] text-slate-500 sm:px-5">
        <span>
          Valores cada 100 VN (ARS para pesos/DL, US$ MEP para Hard Dollar).{" "}
          <strong className="text-emerald-700">Long</strong> = VP − Ask ·{" "}
          <strong className="text-rose-700">Short</strong> = Bid − VP ·{" "}
          <strong>Vol</strong> = nominales en la mejor punta.
        </span>
        <span className="font-mono text-slate-400">
          Motor DCF Nominal · 0 ms cliente
        </span>
      </div>
    </section>
  );
}
