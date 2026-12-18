"use client";

import { useMemo, useState } from "react";
import { ArrowDown, ArrowUp, ArrowUpDown, ChevronRight } from "lucide-react";
import type { BondType, BondValuation, PriceMode } from "@/types/turbonos";
import { formatARS, formatDateAR, formatNumberAR, formatPct } from "@/lib/format";
import { BondTypeBadge, SourceBadge } from "./Badges";

type FilterType = "ALL" | BondType;
type SortKey =
  | "upsidePct"
  | "ticker"
  | "daysToMaturity"
  | "marketPrice"
  | "bidAskSpreadPct"
  | "presentValue"
  | "diffARS";

interface ValuationTableProps {
  valuations: BondValuation[];
  selectedTicker: string | null;
  priceMode: PriceMode;
  isLoadingQuotes: boolean;
  onSelectBond: (ticker: string) => void;
}

export function ValuationTable({
  valuations,
  selectedTicker,
  priceMode,
  isLoadingQuotes,
  onSelectBond,
}: ValuationTableProps) {
  const [filterType, setFilterType] = useState<FilterType>("ALL");
  const [sortKey, setSortKey] = useState<SortKey>("upsidePct");
  const [sortDir, setSortDir] = useState<"asc" | "desc">("desc");

  const handleSort = (key: SortKey) => {
    if (sortKey === key) {
      setSortDir((prev) => (prev === "desc" ? "asc" : "desc"));
    } else {
      setSortKey(key);
      setSortDir(key === "ticker" || key === "bidAskSpreadPct" ? "asc" : "desc");
    }
  };

  const filteredAndSorted = useMemo(() => {
    const filtered =
      filterType === "ALL"
        ? valuations
        : valuations.filter((v) => v.bond.type === filterType);

    return [...filtered].sort((a, b) => {
      if (sortKey === "ticker") {
        return sortDir === "asc"
          ? a.bond.ticker.localeCompare(b.bond.ticker)
          : b.bond.ticker.localeCompare(a.bond.ticker);
      }

      const av = a[sortKey];
      const bv = b[sortKey];

      if (av === null && bv === null) return 0;
      if (av === null) return 1;
      if (bv === null) return -1;

      return sortDir === "desc" ? bv - av : av - bv;
    });
  }, [valuations, filterType, sortKey, sortDir]);

  const customCount = valuations.filter((v) => v.source === "Custom").length;
  const executableCount = valuations.filter((v) => v.isExecutableArbitrage).length;
  const bestValuation = valuations.find((v) => v.upsidePct !== null);

  const renderSortIcon = (key: SortKey) => {
    if (sortKey !== key) {
      return <ArrowUpDown className="h-3 w-3 text-slate-300" />;
    }
    return sortDir === "desc" ? (
      <ArrowDown className="h-3 w-3 text-[#0F4C81]" />
    ) : (
      <ArrowUp className="h-3 w-3 text-[#0F4C81]" />
    );
  };

  const filterOptions: Array<{ value: FilterType; label: string }> = [
    { value: "ALL", label: "Todos" },
    { value: "FIXED", label: "FIXED" },
    { value: "CER", label: "CER" },
    { value: "TAMAR", label: "TAMAR" },
  ];

  return (
    <section
      aria-label="Tabla de valuación DCF Nominal"
      className="rounded-xl border border-slate-200/90 bg-white shadow-[0_1px_2px_rgba(15,23,42,0.04)] overflow-hidden"
    >
      {/* Barra superior de filtros y métricas resumen */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200/80 px-4 py-3 sm:px-5">
        <div className="flex items-center gap-1.5" role="tablist" aria-label="Filtrar por tipo de bono">
          {filterOptions.map((opt) => {
            const active = filterType === opt.value;
            const count =
              opt.value === "ALL"
                ? valuations.length
                : valuations.filter((v) => v.bond.type === opt.value).length;
            return (
              <button
                key={opt.value}
                id={`filter-type-${opt.value.toLowerCase()}`}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setFilterType(opt.value)}
                className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer ${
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

        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-500">
          <span>
            Net Edge &gt; 0:{" "}
            <strong
              className={`font-mono font-semibold tabular-nums ${
                executableCount > 0 ? "text-emerald-700" : "text-slate-600"
              }`}
            >
              {executableCount}/{valuations.length}
            </strong>
          </span>
          {bestValuation && bestValuation.upsidePct !== null && (
            <>
              <span className="text-slate-300">|</span>
              <span>
                Mayor upside:{" "}
                <strong className="font-mono font-semibold text-slate-800">
                  {bestValuation.bond.ticker}
                </strong>{" "}
                <span
                  className={`font-mono font-semibold tabular-nums ${
                    bestValuation.isExecutableArbitrage
                      ? "text-emerald-700"
                      : bestValuation.upsidePct >= 0
                        ? "text-slate-600"
                        : "text-rose-700"
                  }`}
                >
                  ({formatPct(bestValuation.upsidePct, 2, true)})
                </span>
              </span>
            </>
          )}
          {customCount > 0 && (
            <>
              <span className="text-slate-300">|</span>
              <span className="text-amber-700 font-medium">
                {customCount}{" "}
                {customCount === 1 ? "override custom" : "overrides custom"}
              </span>
            </>
          )}
        </div>
      </div>

      {/* Tabla principal */}
      <div className="overflow-x-auto">
        <table className="w-full min-w-[880px] border-collapse text-left">
          <thead>
            <tr className="border-b border-slate-200 bg-slate-50/80 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
              <th className="py-2.5 pl-4 pr-3 sm:pl-5">
                <button
                  type="button"
                  onClick={() => handleSort("ticker")}
                  className="inline-flex items-center gap-1 uppercase tracking-wider hover:text-slate-800 cursor-pointer"
                >
                  Ticker
                  {renderSortIcon("ticker")}
                </button>
              </th>
              <th className="px-3 py-2.5">Tipo</th>
              <th className="px-3 py-2.5 text-right">
                <button
                  type="button"
                  onClick={() => handleSort("daysToMaturity")}
                  className="inline-flex items-center gap-1 uppercase tracking-wider hover:text-slate-800 cursor-pointer"
                >
                  Vencimiento
                  {renderSortIcon("daysToMaturity")}
                </button>
              </th>
              <th className="px-3 py-2.5 text-right">
                <button
                  type="button"
                  onClick={() => handleSort("marketPrice")}
                  className="inline-flex items-center gap-1 uppercase tracking-wider hover:text-slate-800 cursor-pointer"
                >
                  Precio ({priceMode.toUpperCase()})
                  {renderSortIcon("marketPrice")}
                </button>
              </th>
              <th className="px-3 py-2.5 text-right">
                <button
                  type="button"
                  onClick={() => handleSort("bidAskSpreadPct")}
                  className="inline-flex items-center gap-1 uppercase tracking-wider hover:text-slate-800 cursor-pointer"
                >
                  Spread B/A
                  {renderSortIcon("bidAskSpreadPct")}
                </button>
              </th>
              <th className="px-3 py-2.5 text-right">
                <button
                  type="button"
                  onClick={() => handleSort("presentValue")}
                  className="inline-flex items-center gap-1 uppercase tracking-wider hover:text-slate-800 cursor-pointer"
                >
                  Valor Presente
                  {renderSortIcon("presentValue")}
                </button>
              </th>
              <th className="px-3 py-2.5 text-right">
                <button
                  type="button"
                  onClick={() => handleSort("diffARS")}
                  className="inline-flex items-center gap-1 uppercase tracking-wider hover:text-slate-800 cursor-pointer"
                >
                  Dif. ($)
                  {renderSortIcon("diffARS")}
                </button>
              </th>
              <th className="px-3 py-2.5 text-right">
                <button
                  type="button"
                  onClick={() => handleSort("upsidePct")}
                  className="inline-flex items-center gap-1 uppercase tracking-wider hover:text-slate-800 cursor-pointer"
                >
                  Upside %
                  {renderSortIcon("upsidePct")}
                </button>
              </th>
              <th className="px-3 py-2.5 text-center">Capa</th>
              <th className="w-8 pr-4 sm:pr-5" />
            </tr>
          </thead>

          <tbody className="divide-y divide-slate-200/75 text-sm">
            {filteredAndSorted.map((row) => {
              const isSelected = selectedTicker === row.bond.ticker;
              const isExecutable = row.isExecutableArbitrage;
              const isMidOnlyPositive =
                row.upsidePct !== null && row.upsidePct > 0 && !isExecutable;
              const isWideSpread =
                row.bidAskSpreadPct !== null && row.bidAskSpreadPct >= 1;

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
                  className={`group transition-colors cursor-pointer focus:outline-none focus:bg-sky-50/70 ${
                    isExecutable
                      ? "shadow-[inset_3px_0_0_#059669]"
                      : ""
                  } ${
                    isSelected
                      ? "bg-sky-50/70"
                      : isExecutable
                        ? "bg-emerald-50/20 hover:bg-emerald-50/45"
                        : "bg-white hover:bg-slate-50/90"
                  }`}
                >
                  {/* Ticker + Nombre */}
                  <td className="py-3.5 pl-4 pr-3 sm:pl-5">
                    <div className="flex flex-col">
                      <span className="font-mono text-sm font-bold tracking-tight text-slate-900 group-hover:text-[#0F4C81]">
                        {row.bond.ticker}
                      </span>
                      <span className="text-xs text-slate-500">
                        {row.bond.name}
                      </span>
                    </div>
                  </td>

                  {/* Tipo */}
                  <td className="px-3 py-3.5">
                    <BondTypeBadge type={row.bond.type} />
                  </td>

                  {/* Vencimiento + Plazo */}
                  <td className="px-3 py-3.5 text-right">
                    <div className="font-mono text-xs font-medium tabular-nums text-slate-700">
                      {formatDateAR(row.bond.maturityDate)}
                    </div>
                    <div className="font-mono text-[11px] tabular-nums text-slate-400">
                      {row.daysToMaturity} d
                    </div>
                  </td>

                  {/* Precio de Mercado */}
                  <td className="px-3 py-3.5 text-right">
                    {isLoadingQuotes && row.marketPrice === null ? (
                      <div className="ml-auto h-5 w-20 animate-pulse rounded bg-slate-100" />
                    ) : row.marketPrice !== null ? (
                      <div>
                        <div className="font-mono text-sm font-semibold tabular-nums text-slate-900">
                          {formatARS(row.marketPrice)}
                        </div>
                        <div className="font-mono text-[10px] tabular-nums text-slate-400">
                          {row.quote?.bid !== null && row.quote?.ask !== null
                            ? `B ${formatNumberAR(row.quote?.bid ?? null, 2)} · A ${formatNumberAR(row.quote?.ask ?? null, 2)}`
                            : row.marketPriceField
                              ? `ref: ${row.marketPriceField}`
                              : ""}
                        </div>
                      </div>
                    ) : (
                      <span className="font-mono text-xs text-slate-400">
                        Sin punta
                      </span>
                    )}
                  </td>

                  {/* Bid-Ask Spread (%) */}
                  <td className="px-3 py-3.5 text-right">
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
                  <td className="px-3 py-3.5 text-right">
                    <div className="font-mono text-sm font-bold tabular-nums text-slate-900">
                      {formatARS(row.presentValue)}
                    </div>
                    <div className="font-mono text-[10px] tabular-nums text-slate-400">
                      desc. {formatPct(row.effectiveDiscountRateTNA, 1)} TNA
                    </div>
                  </td>

                  {/* Diferencia en pesos */}
                  <td className="px-3 py-3.5 text-right">
                    {row.diffARS !== null ? (
                      <div className="flex flex-col items-end">
                        <span
                          className={`font-mono text-xs tabular-nums ${
                            isExecutable
                              ? "font-bold text-emerald-700"
                              : isMidOnlyPositive
                                ? "font-medium text-slate-600"
                                : "font-semibold text-rose-700"
                          }`}
                        >
                          {formatARS(row.diffARS, true)}
                        </span>
                        {priceMode === "mid" && row.netEdgeARS !== null && (
                          <span className="font-mono text-[10px] tabular-nums text-slate-400">
                            vs Ask {formatARS(row.netEdgeARS, true)}
                          </span>
                        )}
                      </div>
                    ) : (
                      <span className="font-mono text-xs text-slate-400">—</span>
                    )}
                  </td>

                  {/* Upside % con filtro de ejecutabilidad (Net Edge: VP - Ask > 0) */}
                  <td className="px-3 py-3.5 text-right">
                    {row.upsidePct !== null ? (
                      <span
                        title={
                          isExecutable
                            ? `Ejecutable: VP - Ask = ${formatARS(row.netEdgeARS, true)}`
                            : isMidOnlyPositive
                              ? "Positivo en MID pero VP ≤ Ask (no sobrevive al spread)"
                              : undefined
                        }
                        className={`inline-flex items-center rounded-md px-2 py-1 font-mono text-xs font-bold tabular-nums ${
                          isExecutable
                            ? "bg-emerald-600 text-white shadow-xs"
                            : isMidOnlyPositive
                              ? "border border-slate-200 bg-slate-100 text-slate-600"
                              : "bg-rose-50 text-rose-700"
                        }`}
                      >
                        {formatPct(row.upsidePct, 2, true)}
                      </span>
                    ) : (
                      <span className="font-mono text-xs text-slate-400">—</span>
                    )}
                  </td>

                  {/* Badge Capa (REM / Global / Custom) */}
                  <td className="px-3 py-3.5 text-center">
                    <SourceBadge source={row.source} />
                  </td>

                  {/* Chevron indicador de Drawer */}
                  <td className="py-3.5 pr-4 text-right sm:pr-5">
                    <ChevronRight className="ml-auto h-4 w-4 text-slate-300 transition-transform group-hover:translate-x-0.5 group-hover:text-slate-600" />
                  </td>
                </tr>
              );
            })}

            {filteredAndSorted.length === 0 && (
              <tr>
                <td
                  colSpan={10}
                  className="px-5 py-10 text-center text-sm text-slate-500"
                >
                  No hay instrumentos para el filtro seleccionado.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {/* Pie de tabla operativo */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 bg-slate-50/50 px-4 py-2.5 text-[11px] text-slate-500 sm:px-5">
        <span>
          Precios y valores expresados en ARS por cada 100 VN. Hacé clic en cualquier bono para ver sus flujos proyectados y editar overrides puntuales.
        </span>
        <span className="font-mono text-slate-400">
          Motor DCF Nominal · 0 ms cliente
        </span>
      </div>
    </section>
  );
}
