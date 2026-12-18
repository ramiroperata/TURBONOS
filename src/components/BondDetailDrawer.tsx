"use client";

import { useEffect } from "react";
import { CalendarClock, Layers, RotateCcw, X } from "lucide-react";
import type {
  BondValuation,
  ScenarioAssumptions,
  TickerOverride,
} from "@/types/turbonos";
import { pruneTickerOverride, tnaToTea } from "@/engine/dcfEngine";
import {
  formatARS,
  formatDateAR,
  formatMonthLabel,
  formatPct,
} from "@/lib/format";
import { BondTypeBadge, SourceBadge } from "./Badges";
import { NumericInput } from "./NumericInput";
import { BondFlowsChart } from "./Charts";

interface BondDetailDrawerProps {
  valuation: BondValuation | null;
  globalScenario: ScenarioAssumptions;
  tickerOverride: TickerOverride | undefined;
  onUpdateOverride: (ticker: string, nextOverride: TickerOverride | undefined) => void;
  onClearOverride: (ticker: string) => void;
  onClose: () => void;
}

export function BondDetailDrawer({
  valuation,
  globalScenario,
  tickerOverride,
  onUpdateOverride,
  onClearOverride,
  onClose,
}: BondDetailDrawerProps) {
  useEffect(() => {
    if (!valuation) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [valuation, onClose]);

  if (!valuation) return null;

  const { bond } = valuation;
  const isCustom = valuation.source === "Custom";
  const currentOverride: TickerOverride = tickerOverride ?? {};
  const globalMonthMap = new Map(globalScenario.monthly.map((m) => [m.month, m]));

  // Meses editables para este bono (los relevantes dentro del horizonte mensual)
  const editableMonths = valuation.relevantMonths.filter((m) =>
    globalMonthMap.has(m)
  );

  const patchOverride = (updater: (draft: TickerOverride) => TickerOverride) => {
    const updated = updater({
      ...currentOverride,
      monthlyOverrides: currentOverride.monthlyOverrides
        ? { ...currentOverride.monthlyOverrides }
        : undefined,
      longTerm: currentOverride.longTerm
        ? { ...currentOverride.longTerm }
        : undefined,
    });
    onUpdateOverride(bond.ticker, pruneTickerOverride(updated));
  };

  const setMonthlyOverrideField = (
    month: string,
    field: "inflationMonthlyPct" | "tamarTNA",
    val: number | undefined
  ) => {
    patchOverride((draft) => {
      const nextMonthly = { ...(draft.monthlyOverrides ?? {}) };
      const existing = { ...(nextMonthly[month] ?? {}) };
      if (val === undefined) {
        delete existing[field];
      } else {
        existing[field] = val;
      }
      if (Object.keys(existing).length === 0) {
        delete nextMonthly[month];
      } else {
        nextMonthly[month] = existing;
      }
      return { ...draft, monthlyOverrides: nextMonthly };
    });
  };

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end"
      role="dialog"
      aria-modal="true"
      aria-label={`Detalle y flujos proyectados de ${bond.ticker}`}
    >
      {/* Backdrop */}
      <div
        className="fixed inset-0 bg-slate-900/30 backdrop-blur-[1px] transition-opacity"
        onClick={onClose}
      />

      {/* Panel lateral */}
      <aside className="relative z-10 flex h-full w-full max-w-2xl flex-col border-l border-slate-200 bg-white shadow-2xl">
        {/* Header del Drawer */}
        <div className="flex items-start justify-between gap-4 border-b border-slate-200 px-5 py-4">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="font-mono text-xl font-bold tracking-tight text-slate-900">
                {bond.ticker}
              </h2>
              <BondTypeBadge type={bond.type} />
              <SourceBadge source={valuation.source} />
            </div>
            <p className="mt-1 text-xs text-slate-500">
              {bond.name} · Vto. {formatDateAR(bond.maturityDate)} ({valuation.daysToMaturity} días desde T+1 {formatDateAR(valuation.settlementDate)})
            </p>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            <button
              id="btn-clear-override"
              type="button"
              onClick={() => onClearOverride(bond.ticker)}
              disabled={!isCustom}
              className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors ${
                isCustom
                  ? "border-amber-300 bg-amber-50 text-amber-800 hover:bg-amber-100 cursor-pointer"
                  : "border-slate-200 bg-slate-50 text-slate-400 cursor-not-allowed"
              }`}
            >
              <RotateCcw className="h-3.5 w-3.5" />
              Limpiar override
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

        {/* Contenido scrolleable */}
        <div className="flex-1 overflow-y-auto px-5 py-5 space-y-6">
          {/* Resumen de valuación */}
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <div className="rounded-lg border border-slate-200/80 bg-slate-50/60 p-3">
              <div className="text-[11px] font-medium text-slate-500">
                Precio Mercado
              </div>
              <div className="mt-1 font-mono text-base font-bold tabular-nums text-slate-900">
                {formatARS(valuation.marketPrice)}
              </div>
              <div className="mt-0.5 font-mono text-[10px] text-slate-400">
                {valuation.marketPriceField
                  ? `Punta ${valuation.marketPriceField.toUpperCase()}`
                  : "Sin cotización"}
              </div>
            </div>

            <div className="rounded-lg border border-slate-200/80 bg-slate-50/60 p-3">
              <div className="text-[11px] font-medium text-slate-500">
                Valor Presente
              </div>
              <div className="mt-1 font-mono text-base font-bold tabular-nums text-slate-900">
                {formatARS(valuation.presentValue)}
              </div>
              <div className="mt-0.5 font-mono text-[10px] text-slate-400">
                cada {bond.quoteUnit} VN
              </div>
            </div>

            <div className="rounded-lg border border-slate-200/80 bg-slate-50/60 p-3">
              <div className="text-[11px] font-medium text-slate-500">
                Upside / Net Edge
              </div>
              <div
                className={`mt-1 font-mono text-base font-bold tabular-nums ${
                  valuation.upsidePct === null
                    ? "text-slate-400"
                    : valuation.isExecutableArbitrage
                      ? "text-emerald-700"
                      : valuation.upsidePct > 0
                        ? "text-slate-600"
                        : "text-rose-700"
                }`}
              >
                {formatPct(valuation.upsidePct, 2, true)}
              </div>
              <div className="mt-0.5 font-mono text-[10px] tabular-nums text-slate-500">
                {valuation.netEdgeARS !== null
                  ? `vs Ask ${formatARS(valuation.netEdgeARS, true)}`
                  : formatARS(valuation.diffARS, true)}
                {valuation.bidAskSpreadPct !== null
                  ? ` · Spr ${formatPct(valuation.bidAskSpreadPct, 2)}`
                  : ""}
              </div>
            </div>

            <div className="rounded-lg border border-slate-200/80 bg-slate-50/60 p-3">
              <div className="text-[11px] font-medium text-slate-500">
                TIR Nominal (TEA)
              </div>
              <div className="mt-1 font-mono text-base font-bold tabular-nums text-slate-900">
                {formatPct(valuation.impliedTEA)}
              </div>
              <div className="mt-0.5 font-mono text-[10px] text-slate-400">
                Desc. {formatPct(valuation.effectiveDiscountRateTEA)} TEA
              </div>
            </div>
          </div>

          {/* Controles de Override por Ticker (Capa 3) */}
          <div className="rounded-xl border border-slate-200 bg-slate-50/40 p-4 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-slate-700">
                  <Layers className="h-3.5 w-3.5 text-[#0F4C81]" />
                  Overrides Puntuales · {bond.ticker} (Capa 3)
                </h3>
                <p className="mt-0.5 text-xs text-slate-500">
                  Dejá un campo vacío para heredar automáticamente del Escenario Global.
                </p>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {/* Tasa de descuento TNA */}
              <div className="rounded-lg border border-slate-200/80 bg-white p-3">
                <div className="flex items-center justify-between">
                  <label
                    htmlFor="override-discount-tna"
                    className="text-[11px] font-semibold uppercase tracking-wider text-slate-500"
                  >
                    Tasa Descuento (TNA)
                  </label>
                  <span className="font-mono text-[11px] text-slate-400">
                    Global {globalScenario.discountRateTNA.toFixed(1)}%
                  </span>
                </div>
                <div className="mt-1.5">
                  <NumericInput
                    id="override-discount-tna"
                    value={currentOverride.discountRateTNA}
                    placeholder={`${globalScenario.discountRateTNA.toFixed(1)} (heredada)`}
                    allowEmpty
                    min={0}
                    max={300}
                    suffix="%"
                    highlighted={currentOverride.discountRateTNA !== undefined}
                    highlightTone="custom"
                    onChange={(val) =>
                      patchOverride((draft) => ({
                        ...draft,
                        discountRateTNA: val,
                      }))
                    }
                    className="px-2.5 py-1.5 text-sm"
                  />
                </div>
                <p className="mt-1 font-mono text-[11px] text-slate-400">
                  Efectiva: {formatPct(valuation.effectiveDiscountRateTNA)} TNA (
                  {formatPct(tnaToTea(valuation.effectiveDiscountRateTNA))} TEA)
                </p>
              </div>

              {/* Control específico por tipo de bono */}
              {bond.type === "CER" && (
                <div className="rounded-lg border border-slate-200/80 bg-white p-3">
                  <div className="flex items-center justify-between">
                    <label
                      htmlFor="override-cer-current"
                      className="text-[11px] font-semibold uppercase tracking-wider text-slate-500"
                    >
                      CER Vigente (override)
                    </label>
                    <span className="font-mono text-[11px] text-slate-400">
                      Base emisión {bond.cerBase?.toFixed(4)}
                    </span>
                  </div>
                  <div className="mt-1.5">
                    <NumericInput
                      id="override-cer-current"
                      value={currentOverride.cerCurrent}
                      placeholder={`${globalScenario.cerCurrent.toFixed(2)} (heredado)`}
                      allowEmpty
                      min={1}
                      highlighted={currentOverride.cerCurrent !== undefined}
                      highlightTone="custom"
                      onChange={(val) =>
                        patchOverride((draft) => ({
                          ...draft,
                          cerCurrent: val,
                        }))
                      }
                      className="px-2.5 py-1.5 text-sm"
                    />
                  </div>
                  <p className="mt-1 font-mono text-[11px] text-slate-400">
                    Global: {globalScenario.cerCurrent.toFixed(4)}
                  </p>
                </div>
              )}

              {bond.type === "TAMAR" && (
                <div className="rounded-lg border border-slate-200/80 bg-white p-3">
                  <div className="flex items-center justify-between">
                    <label
                      htmlFor="override-spread-tna"
                      className="text-[11px] font-semibold uppercase tracking-wider text-slate-500"
                    >
                      Spread sobre TAMAR (TNA)
                    </label>
                    <span className="font-mono text-[11px] text-slate-400">
                      Catálogo +{(bond.spreadTNA ?? 0).toFixed(2)}%
                    </span>
                  </div>
                  <div className="mt-1.5">
                    <NumericInput
                      id="override-spread-tna"
                      value={currentOverride.spreadTNA}
                      placeholder={`${(bond.spreadTNA ?? 0).toFixed(2)} (catálogo)`}
                      allowEmpty
                      min={-20}
                      max={100}
                      suffix="%"
                      highlighted={currentOverride.spreadTNA !== undefined}
                      highlightTone="custom"
                      onChange={(val) =>
                        patchOverride((draft) => ({
                          ...draft,
                          spreadTNA: val,
                        }))
                      }
                      className="px-2.5 py-1.5 text-sm"
                    />
                  </div>
                  <p className="mt-1 font-mono text-[11px] text-slate-400">
                    Valor técnico base: {formatARS(bond.accruedValueAtAsOf ?? 100)}
                  </p>
                </div>
              )}

              {bond.type === "FIXED" && (
                <div className="flex flex-col justify-center rounded-lg border border-slate-200/70 bg-white/70 p-3 text-xs text-slate-500">
                  <span className="font-semibold text-slate-700">
                    Instrumento a Tasa Fija
                  </span>
                  <span className="mt-1">
                    Sus flujos nominales en pesos están fijos en las condiciones de emisión. Solo la tasa de descuento modifica su Valor Presente.
                  </span>
                </div>
              )}
            </div>

            {/* Overrides mensuales puntuales para bonos CER o TAMAR */}
            {(bond.type === "CER" || bond.type === "TAMAR") &&
              editableMonths.length > 0 && (
                <div>
                  <div className="mb-2 flex items-center justify-between">
                    <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                      {bond.type === "CER"
                        ? "Override Inflación Mensual (%) — Meses que impactan este bono"
                        : "Override TAMAR (TNA %) — Meses que impactan este bono"}
                    </span>
                  </div>
                  <div className="grid grid-cols-3 gap-2 sm:grid-cols-4 md:grid-cols-5">
                    {editableMonths.map((month) => {
                      const globalPt = globalMonthMap.get(month);
                      const field =
                        bond.type === "CER"
                          ? "inflationMonthlyPct"
                          : "tamarTNA";
                      const inheritedVal =
                        field === "inflationMonthlyPct"
                          ? globalPt?.inflationMonthlyPct
                          : globalPt?.tamarTNA;
                      const customVal =
                        currentOverride.monthlyOverrides?.[month]?.[field];

                      return (
                        <div
                          key={month}
                          className="rounded-md border border-slate-200/80 bg-white p-2"
                        >
                          <label
                            htmlFor={`drawer-month-${month}`}
                            className="block font-mono text-[10px] font-semibold text-slate-500"
                          >
                            {formatMonthLabel(month)}
                          </label>
                          <div className="mt-1">
                            <NumericInput
                              id={`drawer-month-${month}`}
                              value={customVal}
                              placeholder={
                                inheritedVal !== undefined
                                  ? inheritedVal.toFixed(1)
                                  : ""
                              }
                              allowEmpty
                              min={field === "inflationMonthlyPct" ? -5 : 0}
                              max={field === "inflationMonthlyPct" ? 50 : 300}
                              highlighted={customVal !== undefined}
                              highlightTone="custom"
                              onChange={(val) =>
                                setMonthlyOverrideField(month, field, val)
                              }
                              className="px-1.5 py-1 text-center text-xs"
                            />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
          </div>

          {/* Tabla y gráfico de Flujos Proyectados fecha por fecha */}
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-slate-700">
                <CalendarClock className="h-3.5 w-3.5 text-[#0F4C81]" />
                Flujos Proyectados (fecha por fecha · c/ 100 VN)
              </h3>
              <span className="font-mono text-[11px] text-slate-400">
                Liquidación T+1: {formatDateAR(valuation.settlementDate)}
              </span>
            </div>

            {valuation.projectedFlows.length > 0 && (
              <div className="rounded-xl border border-slate-200/80 bg-slate-50/40 p-3">
                <BondFlowsChart valuation={valuation} />
              </div>
            )}

            <div className="overflow-x-auto rounded-xl border border-slate-200">
              <table className="w-full min-w-[540px] border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                    <th className="px-3 py-2.5">Fecha</th>
                    <th className="px-3 py-2.5 text-right">Días (T+1)</th>
                    <th className="px-3 py-2.5">Proyección</th>
                    <th className="px-3 py-2.5 text-right">Flujo Proyectado</th>
                    <th className="px-3 py-2.5 text-right">Factor Desc.</th>
                    <th className="px-3 py-2.5 text-right">Valor Presente</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200/75 bg-white">
                  {valuation.projectedFlows.map((flow) => (
                    <tr key={`${flow.date}-${flow.label}`}>
                      <td className="px-3 py-3 align-top">
                        <div className="font-mono font-semibold text-slate-900">
                          {formatDateAR(flow.date)}
                        </div>
                        <div className="mt-0.5 text-[11px] text-slate-500">
                          {flow.label}
                        </div>
                      </td>
                      <td className="px-3 py-3 text-right align-top font-mono tabular-nums text-slate-600">
                        {flow.daysFromSettlement}
                      </td>
                      <td className="px-3 py-3 align-top font-mono text-[11px] text-slate-600">
                        {flow.projectionDetail}
                      </td>
                      <td className="px-3 py-3 text-right align-top">
                        <div className="font-mono font-semibold tabular-nums text-slate-900">
                          {formatARS(flow.nominalAmount)}
                        </div>
                        {flow.nominalPrincipal > 0.005 &&
                          flow.nominalCoupon > 0.005 && (
                            <div className="mt-0.5 font-mono text-[10px] tabular-nums text-slate-400">
                              A {formatARS(flow.nominalPrincipal)} · C{" "}
                              {formatARS(flow.nominalCoupon)}
                            </div>
                          )}
                      </td>
                      <td className="px-3 py-3 text-right align-top font-mono tabular-nums text-slate-500">
                        {flow.discountFactor.toFixed(4)}
                      </td>
                      <td className="px-3 py-3 text-right align-top font-mono font-bold tabular-nums text-[#0F4C81]">
                        {formatARS(flow.presentValue)}
                      </td>
                    </tr>
                  ))}

                  {valuation.projectedFlows.length === 0 && (
                    <tr>
                      <td
                        colSpan={6}
                        className="px-3 py-6 text-center text-slate-500"
                      >
                        Sin flujos futuros posteriores a la fecha de liquidación T+1.
                      </td>
                    </tr>
                  )}
                </tbody>
                {valuation.projectedFlows.length > 0 && (
                  <tfoot>
                    <tr className="border-t border-slate-200 bg-slate-50/90 font-semibold">
                      <td colSpan={3} className="px-3 py-2.5 text-slate-700">
                        Total proyectado
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono tabular-nums text-slate-900">
                        {formatARS(valuation.totalNominalFlow)}
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono text-slate-400">
                        —
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono font-bold tabular-nums text-slate-900">
                        {formatARS(valuation.presentValue)}
                      </td>
                    </tr>
                  </tfoot>
                )}
              </table>
            </div>
          </div>
        </div>
      </aside>
    </div>
  );
}
