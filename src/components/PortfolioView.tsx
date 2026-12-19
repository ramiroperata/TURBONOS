"use client";

import { useMemo, useState } from "react";
import {
  Download,
  Plug,
  Plus,
  Trash2,
  Wallet,
} from "lucide-react";
import type {
  BondCatalogItem,
  BondValuation,
  CalculatorSpecies,
  LiveFxSnapshot,
  MarketQuote,
  PortfolioPosition,
} from "@/types/turbonos";
import { computePortfolioAnalytics } from "@/engine/portfolioEngine";
import { buildPortfolioCsv, triggerCsvDownload } from "@/lib/exportCsv";
import {
  formatDateAR,
  formatMoney,
  formatNumberAR,
  formatPct,
  formatShortDateAR,
} from "@/lib/format";
import { NumericInput } from "./NumericInput";

interface PortfolioViewProps {
  positions: PortfolioPosition[];
  catalog: BondCatalogItem[];
  valuations: BondValuation[];
  quotes: Record<string, MarketQuote>;
  liveFx: LiveFxSnapshot;
  valuationDateISO: string;
  onUpsertPosition: (pos: PortfolioPosition) => void;
  onRemovePosition: (id: string) => void;
  onOpenSettings?: () => void;
  onSelectBond: (ticker: string) => void;
}

export function PortfolioView({
  positions,
  catalog,
  valuations,
  quotes,
  liveFx,
  valuationDateISO,
  onUpsertPosition,
  onRemovePosition,
  onOpenSettings,
  onSelectBond,
}: PortfolioViewProps) {
  const [ticker, setTicker] = useState("AL30");
  const [species, setSpecies] = useState<CalculatorSpecies>("mep");
  const [nominalVN, setNominalVN] = useState(10_000);
  const [avgCostPrice, setAvgCostPrice] = useState<number | undefined>(undefined);

  const sortedCatalog = useMemo(
    () => [...catalog].sort((a, b) => a.ticker.localeCompare(b.ticker)),
    [catalog]
  );

  const analytics = useMemo(
    () =>
      computePortfolioAnalytics({
        positions,
        valuations,
        quotes,
        liveFx,
        valuationDateISO,
      }),
    [positions, valuations, quotes, liveFx, valuationDateISO]
  );

  const handleAdd = () => {
    if (!ticker || nominalVN <= 0) return;
    onUpsertPosition({
      id: `${ticker}-${species}-${Date.now()}`,
      ticker,
      species,
      nominalVN,
      avgCostPrice,
    });
    setAvgCostPrice(undefined);
  };

  return (
    <section aria-label="Cartera personal" className="space-y-4">
      {/* Formulario de carga */}
      <div className="rounded-xl border border-slate-200/90 bg-white p-4 shadow-[0_1px_2px_rgba(15,23,42,0.03)] sm:p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="font-display flex items-center gap-2 text-lg font-medium tracking-tight text-slate-900">
              <Wallet className="h-4 w-4 text-[#0F4C81]" />
              Mi Cartera
            </h2>
            <p className="text-xs text-slate-500">
              Seguimiento de tenencias, duration ponderada, DV01, P&amp;L y calendario de cobros (guardado en este navegador).
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {onOpenSettings && (
              <button
                type="button"
                onClick={onOpenSettings}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50 cursor-pointer"
              >
                <Plug className="h-3.5 w-3.5 text-[#0F4C81]" />
                Conector Primary
              </button>
            )}
            {analytics.holdings.length > 0 && (
              <button
                type="button"
                onClick={() =>
                  triggerCsvDownload(
                    `turbonos-cartera-${valuationDateISO}.csv`,
                    buildPortfolioCsv(analytics)
                  )
                }
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                <Download className="h-3.5 w-3.5" />
                Exportar CSV
              </button>
            )}
          </div>
        </div>

        <div className="grid grid-cols-1 gap-2.5 border-t border-slate-100 pt-3 sm:grid-cols-2 lg:grid-cols-5">
          <div>
            <label htmlFor="pf-ticker" className="mb-1 block text-[10px] font-semibold uppercase text-slate-500">
              Bono
            </label>
            <select
              id="pf-ticker"
              value={ticker}
              onChange={(e) => setTicker(e.target.value)}
              className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-xs font-semibold text-slate-900"
            >
              {sortedCatalog.map((b) => (
                <option key={b.ticker} value={b.ticker}>
                  {b.ticker} — {b.type === "HARD_DOLLAR" ? "USD" : b.type}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor="pf-species" className="mb-1 block text-[10px] font-semibold uppercase text-slate-500">
              Especie
            </label>
            <select
              id="pf-species"
              value={species}
              onChange={(e) => setSpecies(e.target.value as CalculatorSpecies)}
              className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-xs font-semibold text-slate-900"
            >
              <option value="ars">ARS</option>
              <option value="mep">MEP (USD)</option>
              <option value="ccl">CCL (USD)</option>
            </select>
          </div>

          <div>
            <label htmlFor="pf-nominal" className="mb-1 block text-[10px] font-semibold uppercase text-slate-500">
              Nominales (VN)
            </label>
            <NumericInput
              id="pf-nominal"
              value={nominalVN}
              decimals={0}
              min={1}
              onChange={(val) => {
                if (val !== undefined && val > 0) setNominalVN(Math.round(val));
              }}
              className="w-full px-2.5 py-1.5 text-xs font-semibold"
              ariaLabel="Nominales VN"
            />
          </div>

          <div>
            <label htmlFor="pf-cost" className="mb-1 block text-[10px] font-semibold uppercase text-slate-500">
              Precio compra opc. (c/100)
            </label>
            <NumericInput
              id="pf-cost"
              value={avgCostPrice}
              placeholder="Ej: 62,50"
              allowEmpty
              decimals={2}
              min={0.01}
              onChange={setAvgCostPrice}
              className="w-full px-2.5 py-1.5 text-xs font-semibold"
              ariaLabel="Precio de compra promedio"
            />
          </div>

          <div className="flex items-end">
            <button
              id="pf-add-btn"
              type="button"
              onClick={handleAdd}
              className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-[#0F4C81] px-3 py-1.5 text-xs font-bold text-white shadow-xs hover:bg-[#0c3f6b] cursor-pointer"
            >
              <Plus className="h-3.5 w-3.5" />
              Agregar posición
            </button>
          </div>
        </div>
      </div>

      {/* 5 KPIs */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-5 font-mono tabular-nums">
        <div className="rounded-xl border border-slate-200/90 bg-white p-3.5">
          <div className="font-sans text-[10px] font-semibold uppercase tracking-wider text-slate-400">
            Valuación ARS
          </div>
          <div className="mt-1 text-lg font-bold text-slate-900">
            ${formatNumberAR(analytics.totalValueArs, 0)}
          </div>
        </div>
        <div className="rounded-xl border border-slate-200/90 bg-white p-3.5">
          <div className="font-sans text-[10px] font-semibold uppercase tracking-wider text-slate-400">
            Valuación USD MEP
          </div>
          <div className="mt-1 text-lg font-bold text-[#0F4C81]">
            US${formatNumberAR(analytics.totalValueUsd, 0)}
          </div>
        </div>
        <div className="rounded-xl border border-slate-200/90 bg-white p-3.5">
          <div className="font-sans text-[10px] font-semibold uppercase tracking-wider text-slate-400">
            Duration Mod. Pond.
          </div>
          <div className="mt-1 text-lg font-bold text-slate-900">
            {analytics.weightedModDuration !== null
              ? `${formatNumberAR(analytics.weightedModDuration, 2)}a`
              : "—"}
          </div>
        </div>
        <div className="rounded-xl border border-slate-200/90 bg-white p-3.5">
          <div className="font-sans text-[10px] font-semibold uppercase tracking-wider text-slate-400">
            DV01 Total
          </div>
          <div className="mt-1 text-lg font-bold text-slate-900">
            US${formatNumberAR(analytics.totalDv01Usd, 2)}
          </div>
          <div className="text-[10px] text-slate-400">
            ${formatNumberAR(analytics.totalDv01Ars, 0)} ARS
          </div>
        </div>
        <div className="rounded-xl border border-slate-200/90 bg-white p-3.5">
          <div className="font-sans text-[10px] font-semibold uppercase tracking-wider text-slate-400">
            P&amp;L No Realizado
          </div>
          <div
            className={`mt-1 text-lg font-bold ${
              analytics.totalPnlArs === null
                ? "text-slate-400"
                : analytics.totalPnlArs >= 0
                  ? "text-emerald-700"
                  : "text-rose-700"
            }`}
          >
            {analytics.totalPnlPct !== null
              ? formatPct(analytics.totalPnlPct, 2, true)
              : "—"}
          </div>
          <div className="text-[10px] text-slate-500">
            {analytics.totalPnlArs !== null
              ? formatMoney(analytics.totalPnlArs, "ARS", true, 0)
              : "Cargá precio de compra"}
          </div>
        </div>
      </div>

      {/* Tabla de tenencias */}
      <div className="overflow-x-auto rounded-xl border border-slate-200/90 bg-white shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
        <table className="w-full min-w-[820px] border-collapse text-left text-xs">
          <thead>
            <tr className="border-b border-slate-200 bg-slate-50/80 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
              <th className="px-4 py-2.5">Bono</th>
              <th className="px-2 py-2.5 text-right">VN</th>
              <th className="px-2 py-2.5 text-right">Precio</th>
              <th className="px-2 py-2.5 text-right">Valor ARS</th>
              <th className="px-2 py-2.5 text-right">Valor USD</th>
              <th className="px-2 py-2.5 text-right">Peso</th>
              <th className="px-2 py-2.5 text-right">MD</th>
              <th className="px-2 py-2.5 text-right">TIR</th>
              <th className="px-2 py-2.5 text-right">P&amp;L</th>
              <th className="px-3 py-2.5 text-center">Acción</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 font-mono tabular-nums">
            {analytics.holdings.length > 0 ? (
              analytics.holdings.map((h) => (
                <tr key={h.position.id} className="hover:bg-slate-50">
                  <td className="px-4 py-2.5">
                    <button
                      type="button"
                      onClick={() => onSelectBond(h.position.ticker)}
                      className="font-bold text-[#0F4C81] hover:underline cursor-pointer"
                    >
                      {h.position.ticker}
                    </button>
                    <span className="ml-1.5 rounded bg-slate-100 px-1 py-0.5 text-[9px] uppercase text-slate-500">
                      {h.position.species}
                    </span>
                  </td>
                  <td className="px-2 py-2.5 text-right">
                    {new Intl.NumberFormat("es-AR").format(h.position.nominalVN)}
                  </td>
                  <td className="px-2 py-2.5 text-right">
                    {formatMoney(h.pricePer100, h.currency)}
                  </td>
                  <td className="px-2 py-2.5 text-right font-semibold">
                    ${formatNumberAR(h.marketValueArs, 0)}
                  </td>
                  <td className="px-2 py-2.5 text-right text-slate-600">
                    US${formatNumberAR(h.marketValueUsd, 0)}
                  </td>
                  <td className="px-2 py-2.5 text-right text-slate-600">
                    {formatPct(h.weightPct, 1)}
                  </td>
                  <td className="px-2 py-2.5 text-right text-slate-600">
                    {h.modifiedDuration !== null
                      ? formatNumberAR(h.modifiedDuration, 2)
                      : "—"}
                  </td>
                  <td className="px-2 py-2.5 text-right text-slate-700">
                    {h.nativeYieldPct !== null
                      ? `${formatPct(h.nativeYieldPct, 1)} ${h.nativeYieldLabel}`
                      : "—"}
                  </td>
                  <td
                    className={`px-2 py-2.5 text-right font-semibold ${
                      h.unrealizedPnlPct === null
                        ? "text-slate-400"
                        : h.unrealizedPnlPct >= 0
                          ? "text-emerald-700"
                          : "text-rose-700"
                    }`}
                  >
                    {h.unrealizedPnlPct !== null
                      ? formatPct(h.unrealizedPnlPct, 1, true)
                      : "—"}
                  </td>
                  <td className="px-3 py-2.5 text-center">
                    <button
                      type="button"
                      aria-label={`Eliminar ${h.position.ticker}`}
                      onClick={() => onRemovePosition(h.position.id)}
                      className="rounded p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600 cursor-pointer"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </td>
                </tr>
              ))
            ) : (
              <tr>
                <td colSpan={10} className="px-4 py-8 text-center font-sans text-slate-400">
                  Todavía no cargaste posiciones. Agregá tu primer bono arriba para ver métricas agregadas y calendario de cobros.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {/* Allocation + Calendario Personal */}
      {analytics.holdings.length > 0 && (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
          <div className="rounded-xl border border-slate-200/90 bg-white p-4 space-y-4 lg:col-span-5">
            <div>
              <h3 className="text-xs font-bold uppercase tracking-wider text-slate-700">
                Exposición por Familia
              </h3>
              <div className="mt-2.5 space-y-2">
                {analytics.allocationByFamily.map((f) => (
                  <div key={f.label} className="space-y-1 text-xs">
                    <div className="flex justify-between font-mono tabular-nums">
                      <span className="font-sans font-medium text-slate-700">
                        {f.label}
                      </span>
                      <span className="text-slate-900 font-semibold">
                        {formatPct(f.sharePct, 1)}
                      </span>
                    </div>
                    <div className="h-2 w-full rounded-full bg-slate-100 overflow-hidden">
                      <div
                        className="h-full rounded-full"
                        style={{ width: `${f.sharePct}%`, backgroundColor: f.color }}
                      />
                    </div>
                  </div>
                ))}
              </div>
            </div>

            <div className="border-t border-slate-100 pt-3">
              <h3 className="text-xs font-bold uppercase tracking-wider text-slate-700">
                Exposición por Moneda
              </h3>
              <div className="mt-2 space-y-1.5 text-xs font-mono tabular-nums">
                {analytics.allocationByCurrency.map((c) => (
                  <div key={c.label} className="flex justify-between">
                    <span className="font-sans text-slate-600">{c.label}</span>
                    <span className="font-semibold text-slate-900">
                      {formatPct(c.sharePct, 1)}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          </div>

          <div className="rounded-xl border border-slate-200/90 bg-white p-4 lg:col-span-7">
            <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-slate-100">
              <h3 className="text-xs font-bold uppercase tracking-wider text-slate-700">
                Calendario Personal de Cobros
              </h3>
              <span className="font-mono text-[11px] text-slate-500">
                Próx. 12m:{" "}
                <strong className="text-slate-900">
                  US${formatNumberAR(analytics.next12mUsd, 0)}
                </strong>{" "}
                ·{" "}
                <strong className="text-slate-900">
                  ${formatNumberAR(analytics.next12mArs, 0)} ARS
                </strong>
              </span>
            </div>
            <div className="mt-2 max-h-[260px] overflow-y-auto divide-y divide-slate-100 font-mono text-xs tabular-nums">
              {analytics.upcomingCashflows.slice(0, 20).map((cf, i) => (
                <div
                  key={`${cf.date}-${cf.ticker}-${i}`}
                  className="flex items-center justify-between py-2"
                >
                  <div>
                    <span className="font-semibold text-slate-900">
                      {formatShortDateAR(cf.date)}
                    </span>
                    <span className="ml-2 font-bold text-[#0F4C81]">{cf.ticker}</span>
                    <span
                      title={`Fecha ${formatDateAR(cf.date)}`}
                      className="ml-2 font-sans text-[10px] text-slate-400"
                    >
                      {cf.principalAmount > 0 ? "Renta + Amort." : "Renta"}
                    </span>
                  </div>
                  <span className="font-bold text-slate-900">
                    {formatMoney(cf.totalAmount, cf.currency, false, 2)}
                  </span>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
