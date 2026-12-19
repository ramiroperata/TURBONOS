"use client";

import { useMemo, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  ChevronRight,
  Search,
  X,
} from "lucide-react";
import type { BondValuation, PriceMode } from "@/types/turbonos";
import {
  formatCompactVolume,
  formatDateAR,
  formatMoney,
  formatPct,
} from "@/lib/format";
import { BondTypeBadge, SourceBadge } from "./Badges";

type CategoryFilter = "ALL" | "FIXED" | "CER" | "TAMAR" | "DUAL" | "DL" | "USD";
type SideFilter = "ALL" | "LONG" | "SHORT";
type SortKey =
  | "longEdgePct"
  | "shortEdgePct"
  | "ticker"
  | "daysToMaturity"
  | "bid"
  | "ask"
  | "bidAskSpreadPct"
  | "presentValue";

interface ValuationTableProps {
  valuations: BondValuation[];
  selectedTicker: string | null;
  priceMode: PriceMode;
  isLoadingQuotes: boolean;
  onSelectBond: (ticker: string) => void;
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
}: ValuationTableProps) {
  const [categoryFilter, setCategoryFilter] = useState<CategoryFilter>("ALL");
  const [sideFilter, setSideFilter] = useState<SideFilter>("ALL");
  const [searchQuery, setSearchQuery] = useState("");
  const [sortOverride, setSortOverride] = useState<{
    key: SortKey;
    dir: "asc" | "desc";
  } | null>(null);

  // Cuando no hay orden manual fijado, sigue el modo de precio del header
  const activeSortKey: SortKey =
    sortOverride?.key ?? (priceMode === "bid" ? "shortEdgePct" : "longEdgePct");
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
        dir: key === "ticker" || key === "bidAskSpreadPct" ? "asc" : "desc",
      });
    }
  };

  const filteredAndSorted = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const filtered = valuations.filter((v) => {
      if (!matchesCategory(v, categoryFilter)) return false;
      if (sideFilter === "LONG" && !v.isExecutableArbitrage) return false;
      if (sideFilter === "SHORT" && !v.isExecutableShort) return false;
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

      const av =
        activeSortKey === "bid"
          ? a.quote?.bid ?? null
          : activeSortKey === "ask"
            ? a.quote?.ask ?? null
            : a[activeSortKey];
      const bv =
        activeSortKey === "bid"
          ? b.quote?.bid ?? null
          : activeSortKey === "ask"
            ? b.quote?.ask ?? null
            : b[activeSortKey];

      if (av === null && bv === null) return 0;
      if (av === null) return 1;
      if (bv === null) return -1;

      return activeSortDir === "desc" ? bv - av : av - bv;
    });
  }, [valuations, categoryFilter, sideFilter, searchQuery, activeSortKey, activeSortDir]);

  const customCount = valuations.filter((v) => v.source === "Custom").length;
  const longCount = valuations.filter((v) => v.isExecutableArbitrage).length;
  const shortCount = valuations.filter((v) => v.isExecutableShort).length;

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

          {/* Buscador */}
          <div className="relative w-full sm:w-56">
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
        </div>

        {/* Segunda fila: filtros de señal Long / Short y contadores */}
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Filtrar por ejecutabilidad">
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
        <table className="w-full min-w-[1040px] border-collapse text-left">
          <thead>
            <tr className="border-b border-slate-200 bg-slate-50/80 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
              <th className="py-2.5 pl-4 pr-2 sm:pl-5">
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
              <th className="px-2 py-2.5 text-center">Capa</th>
              <th className="w-7 pr-3 sm:pr-4" />
            </tr>
          </thead>

          <tbody className="divide-y divide-slate-200/75 text-sm">
            {filteredAndSorted.map((row) => {
              const isSelected = selectedTicker === row.bond.ticker;
              const isLong = row.isExecutableArbitrage;
              const isShort = row.isExecutableShort;
              const isWideSpread =
                row.bidAskSpreadPct !== null && row.bidAskSpreadPct >= 1;
              const hasBid = row.quote?.bid !== null && row.quote?.bid !== undefined;
              const hasAsk = row.quote?.ask !== null && row.quote?.ask !== undefined;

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
                  {/* Ticker + Nombre */}
                  <td className="py-3 pl-4 pr-2 sm:pl-5">
                    <div className="flex items-center gap-1.5">
                      <span className="font-mono text-sm font-bold tracking-tight text-slate-900 group-hover:text-[#0F4C81]">
                        {row.quoteTicker}
                      </span>
                      {row.quoteTicker !== row.bond.ticker && (
                        <span className="rounded bg-slate-100 px-1 py-0.5 font-mono text-[9px] text-slate-500">
                          {row.bond.ticker}
                        </span>
                      )}
                    </div>
                    <div className="max-w-[205px] truncate text-[11px] text-slate-500" title={row.bond.name}>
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

                  {/* Long (vs Ask): verde fuerte solo si VP - Ask > 0 */}
                  <td className="px-2.5 py-3 text-right">
                    {row.longEdgePct !== null ? (
                      <div className="flex flex-col items-end gap-0.5">
                        <span
                          title={`Long @ Ask: VP - Ask = ${formatMoney(row.longEdge, row.displayCurrency, true)}`}
                          className={`inline-flex items-center rounded-md px-1.5 py-0.5 font-mono text-[11px] font-bold tabular-nums ${
                            isLong
                              ? "bg-emerald-600 text-white shadow-xs"
                              : "bg-slate-100 text-slate-500"
                          }`}
                        >
                          {formatPct(row.longEdgePct, 2, true)}
                        </span>
                        <span
                          className={`font-mono text-[10px] tabular-nums ${
                            isLong ? "font-semibold text-emerald-700" : "text-slate-400"
                          }`}
                        >
                          {formatMoney(row.longEdge, row.displayCurrency, true)}
                        </span>
                      </div>
                    ) : (
                      <span className="font-mono text-xs text-slate-400">—</span>
                    )}
                  </td>

                  {/* Short (vs Bid): rojo fuerte solo si Bid - VP > 0 */}
                  <td className="px-2.5 py-3 text-right">
                    {row.shortEdgePct !== null ? (
                      <div className="flex flex-col items-end gap-0.5">
                        <span
                          title={`Short @ Bid: Bid - VP = ${formatMoney(row.shortEdge, row.displayCurrency, true)}`}
                          className={`inline-flex items-center rounded-md px-1.5 py-0.5 font-mono text-[11px] font-bold tabular-nums ${
                            isShort
                              ? "bg-rose-600 text-white shadow-xs"
                              : "bg-slate-100 text-slate-500"
                          }`}
                        >
                          {formatPct(row.shortEdgePct, 2, true)}
                        </span>
                        <span
                          className={`font-mono text-[10px] tabular-nums ${
                            isShort ? "font-semibold text-rose-700" : "text-slate-400"
                          }`}
                        >
                          {formatMoney(row.shortEdge, row.displayCurrency, true)}
                        </span>
                      </div>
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
                  colSpan={11}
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
