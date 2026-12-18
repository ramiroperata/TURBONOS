"use client";

import { useState } from "react";
import {
  ChevronDown,
  ChevronUp,
  RotateCcw,
  SlidersHorizontal,
  TrendingUp,
} from "lucide-react";
import type { RemDefaults, ScenarioAssumptions } from "@/types/turbonos";
import {
  computeAverageTamar,
  computeCumulative12mInflation,
  countGlobalDifferences,
  tnaToTea,
} from "@/engine/dcfEngine";
import { formatMonthLabel, formatNumberAR, formatPct } from "@/lib/format";
import { NumericInput } from "./NumericInput";
import { MacroCurveChart } from "./Charts";

interface GlobalScenarioPanelProps {
  rem: RemDefaults;
  globalScenario: ScenarioAssumptions;
  onUpdateGlobal: (next: ScenarioAssumptions) => void;
  onRestoreRem: () => void;
}

const EPS = 1e-6;

export function GlobalScenarioPanel({
  rem,
  globalScenario,
  onUpdateGlobal,
  onRestoreRem,
}: GlobalScenarioPanelProps) {
  const [isOpen, setIsOpen] = useState(false);

  const diffCount = countGlobalDifferences(globalScenario, rem);
  const isModified = diffCount > 0;
  const inf12m = computeCumulative12mInflation(globalScenario.monthly);
  const avgTamar = computeAverageTamar(globalScenario.monthly);
  const discountTEA = tnaToTea(globalScenario.discountRateTNA);

  const remMonthlyMap = new Map(rem.monthly.map((m) => [m.month, m]));

  const updateMonthField = (
    month: string,
    field: "inflationMonthlyPct" | "tamarTNA",
    nextVal: number | undefined
  ) => {
    if (nextVal === undefined) return;
    onUpdateGlobal({
      ...globalScenario,
      monthly: globalScenario.monthly.map((pt) =>
        pt.month === month ? { ...pt, [field]: nextVal } : pt
      ),
    });
  };

  return (
    <section
      aria-label="Editor del Escenario Global"
      className="rounded-xl border border-slate-200/90 bg-white shadow-[0_1px_2px_rgba(15,23,42,0.04)]"
    >
      {/* Barra superior colapsable */}
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-5">
        <button
          id="toggle-global-scenario"
          type="button"
          onClick={() => setIsOpen((prev) => !prev)}
          aria-expanded={isOpen}
          className="group flex flex-1 items-center gap-3 text-left focus:outline-none"
        >
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-slate-200 bg-slate-50 text-slate-600 transition-colors group-hover:border-slate-300 group-hover:text-[#0F4C81]">
            <SlidersHorizontal className="h-4 w-4" />
          </span>

          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-sm font-semibold tracking-tight text-slate-900">
                Escenario Global
              </h2>
              {isModified ? (
                <span className="inline-flex items-center gap-1 rounded-md border border-sky-200 bg-sky-50 px-2 py-0.5 text-[11px] font-semibold text-[#0F4C81]">
                  Global · {diffCount} {diffCount === 1 ? "cambio" : "cambios"}
                </span>
              ) : (
                <span className="inline-flex items-center rounded-md border border-slate-200 bg-slate-100/80 px-2 py-0.5 text-[11px] font-medium text-slate-600">
                  {rem.referenceLabel}
                </span>
              )}
            </div>

            {/* Resumen compacto visible incluso colapsado */}
            <div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-500">
              <span>
                Desc.{" "}
                <strong className="font-mono font-semibold tabular-nums text-slate-800">
                  {formatPct(globalScenario.discountRateTNA)} TNA
                </strong>{" "}
                <span className="font-mono text-[11px] text-slate-400">
                  ({formatPct(discountTEA)} TEA)
                </span>
              </span>
              <span className="text-slate-300">|</span>
              <span>
                CER{" "}
                <strong className="font-mono font-semibold tabular-nums text-slate-800">
                  {formatNumberAR(globalScenario.cerCurrent, 2)}
                </strong>
              </span>
              <span className="text-slate-300">|</span>
              <span>
                IPC 12m{" "}
                <strong className="font-mono font-semibold tabular-nums text-slate-800">
                  {formatPct(inf12m, 1)}
                </strong>
              </span>
              <span className="text-slate-300">|</span>
              <span>
                TAMAR prom.{" "}
                <strong className="font-mono font-semibold tabular-nums text-slate-800">
                  {formatPct(avgTamar, 1)} TNA
                </strong>
              </span>
            </div>
          </div>
        </button>

        <div className="flex items-center gap-2">
          <button
            id="btn-restore-rem"
            type="button"
            onClick={onRestoreRem}
            disabled={!isModified}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors ${
              isModified
                ? "border-slate-300 bg-white text-slate-700 hover:border-slate-400 hover:bg-slate-50 hover:text-slate-900 cursor-pointer"
                : "border-slate-200/70 bg-slate-50 text-slate-400 cursor-not-allowed"
            }`}
          >
            <RotateCcw className="h-3.5 w-3.5" />
            Restaurar REM
          </button>

          <button
            type="button"
            onClick={() => setIsOpen((prev) => !prev)}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:border-slate-300 hover:bg-slate-100 cursor-pointer"
          >
            {isOpen ? (
              <>
                Ocultar
                <ChevronUp className="h-3.5 w-3.5" />
              </>
            ) : (
              <>
                Editar curvas
                <ChevronDown className="h-3.5 w-3.5" />
              </>
            )}
          </button>
        </div>
      </div>

      {/* Cuerpo expandible: parámetros globales + grilla mensual de 12 meses */}
      {isOpen && (
        <div className="border-t border-slate-200/80 px-4 py-4 sm:px-5">
          {/* Fila de parámetros generales */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <div className="rounded-lg border border-slate-200/80 bg-slate-50/50 p-3">
              <div className="flex items-center justify-between">
                <label
                  htmlFor="global-discount-tna"
                  className="text-[11px] font-semibold uppercase tracking-wider text-slate-500"
                >
                  Tasa de Descuento (TNA)
                </label>
                <span className="font-mono text-[11px] text-slate-400">
                  REM {rem.defaultDiscountRateTNA.toFixed(1)}%
                </span>
              </div>
              <div className="mt-1.5">
                <NumericInput
                  id="global-discount-tna"
                  value={globalScenario.discountRateTNA}
                  onChange={(val) => {
                    if (val !== undefined) {
                      onUpdateGlobal({ ...globalScenario, discountRateTNA: val });
                    }
                  }}
                  min={0}
                  max={300}
                  suffix="%"
                  highlighted={
                    Math.abs(
                      globalScenario.discountRateTNA - rem.defaultDiscountRateTNA
                    ) > EPS
                  }
                  className="px-2.5 py-1.5 text-sm font-semibold"
                />
              </div>
              <p className="mt-1 font-mono text-[11px] text-slate-500">
                TEA equivalente: {formatPct(discountTEA)}
              </p>
            </div>

            <div className="rounded-lg border border-slate-200/80 bg-slate-50/50 p-3">
              <div className="flex items-center justify-between">
                <label
                  htmlFor="global-cer-current"
                  className="text-[11px] font-semibold uppercase tracking-wider text-slate-500"
                >
                  CER Vigente
                </label>
                <span className="font-mono text-[11px] text-slate-400">
                  REM {rem.cerCurrent.toFixed(2)}
                </span>
              </div>
              <div className="mt-1.5">
                <NumericInput
                  id="global-cer-current"
                  value={globalScenario.cerCurrent}
                  onChange={(val) => {
                    if (val !== undefined && val > 0) {
                      onUpdateGlobal({ ...globalScenario, cerCurrent: val });
                    }
                  }}
                  min={1}
                  highlighted={
                    Math.abs(globalScenario.cerCurrent - rem.cerCurrent) > EPS
                  }
                  className="px-2.5 py-1.5 text-sm font-semibold"
                />
              </div>
              <p className="mt-1 text-[11px] text-slate-500">
                Base para proyectar flujos CER
              </p>
            </div>

            <div className="rounded-lg border border-slate-200/80 bg-slate-50/50 p-3">
              <div className="flex items-center justify-between">
                <label
                  htmlFor="global-lt-inflation"
                  className="text-[11px] font-semibold uppercase tracking-wider text-slate-500"
                >
                  IPC Largo Plazo (mensual)
                </label>
                <span className="font-mono text-[11px] text-slate-400">
                  REM {rem.longTerm.inflationMonthlyPct.toFixed(1)}%
                </span>
              </div>
              <div className="mt-1.5">
                <NumericInput
                  id="global-lt-inflation"
                  value={globalScenario.longTerm.inflationMonthlyPct}
                  onChange={(val) => {
                    if (val !== undefined) {
                      onUpdateGlobal({
                        ...globalScenario,
                        longTerm: {
                          ...globalScenario.longTerm,
                          inflationMonthlyPct: val,
                        },
                      });
                    }
                  }}
                  min={-5}
                  max={50}
                  suffix="%"
                  highlighted={
                    Math.abs(
                      globalScenario.longTerm.inflationMonthlyPct -
                        rem.longTerm.inflationMonthlyPct
                    ) > EPS
                  }
                  className="px-2.5 py-1.5 text-sm font-semibold"
                />
              </div>
              <p className="mt-1 text-[11px] text-slate-500">
                Aplica luego del mes 12
              </p>
            </div>

            <div className="rounded-lg border border-slate-200/80 bg-slate-50/50 p-3">
              <div className="flex items-center justify-between">
                <label
                  htmlFor="global-lt-tamar"
                  className="text-[11px] font-semibold uppercase tracking-wider text-slate-500"
                >
                  TAMAR Largo Plazo (TNA)
                </label>
                <span className="font-mono text-[11px] text-slate-400">
                  REM {rem.longTerm.tamarTNA.toFixed(1)}%
                </span>
              </div>
              <div className="mt-1.5">
                <NumericInput
                  id="global-lt-tamar"
                  value={globalScenario.longTerm.tamarTNA}
                  onChange={(val) => {
                    if (val !== undefined) {
                      onUpdateGlobal({
                        ...globalScenario,
                        longTerm: { ...globalScenario.longTerm, tamarTNA: val },
                      });
                    }
                  }}
                  min={0}
                  max={300}
                  suffix="%"
                  highlighted={
                    Math.abs(
                      globalScenario.longTerm.tamarTNA - rem.longTerm.tamarTNA
                    ) > EPS
                  }
                  className="px-2.5 py-1.5 text-sm font-semibold"
                />
              </div>
              <p className="mt-1 text-[11px] text-slate-500">
                Aplica luego del mes 12
              </p>
            </div>
          </div>

          {/* Atajos de shift paralelo */}
          <div className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200/80 bg-slate-50/70 px-3.5 py-2.5">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
              Atajos de Shift Paralelo
            </span>
            <div className="flex flex-wrap items-center gap-2">
              <div className="inline-flex items-center gap-1 rounded-md border border-teal-200/80 bg-white px-2 py-1 text-xs">
                <span className="mr-1 font-medium text-teal-800">IPC</span>
                <button
                  id="btn-shift-inf-down"
                  type="button"
                  onClick={() => {
                    const delta = -0.5;
                    const clampInf = (v: number) =>
                      Math.min(50, Math.max(-5, Math.round((v + delta) * 100) / 100));
                    onUpdateGlobal({
                      ...globalScenario,
                      monthly: globalScenario.monthly.map((pt) => ({
                        ...pt,
                        inflationMonthlyPct: clampInf(pt.inflationMonthlyPct),
                      })),
                      longTerm: {
                        ...globalScenario.longTerm,
                        inflationMonthlyPct: clampInf(
                          globalScenario.longTerm.inflationMonthlyPct
                        ),
                      },
                    });
                  }}
                  className="rounded border border-slate-200 bg-slate-50 px-2 py-0.5 font-mono text-[11px] font-semibold text-slate-700 transition-colors hover:border-teal-300 hover:bg-teal-50 hover:text-teal-800 cursor-pointer"
                >
                  -0,5%
                </button>
                <button
                  id="btn-shift-inf-up"
                  type="button"
                  onClick={() => {
                    const delta = 0.5;
                    const clampInf = (v: number) =>
                      Math.min(50, Math.max(-5, Math.round((v + delta) * 100) / 100));
                    onUpdateGlobal({
                      ...globalScenario,
                      monthly: globalScenario.monthly.map((pt) => ({
                        ...pt,
                        inflationMonthlyPct: clampInf(pt.inflationMonthlyPct),
                      })),
                      longTerm: {
                        ...globalScenario.longTerm,
                        inflationMonthlyPct: clampInf(
                          globalScenario.longTerm.inflationMonthlyPct
                        ),
                      },
                    });
                  }}
                  className="rounded border border-slate-200 bg-slate-50 px-2 py-0.5 font-mono text-[11px] font-semibold text-slate-700 transition-colors hover:border-teal-300 hover:bg-teal-50 hover:text-teal-800 cursor-pointer"
                >
                  +0,5%
                </button>
              </div>

              <div className="inline-flex items-center gap-1 rounded-md border border-sky-200/80 bg-white px-2 py-1 text-xs">
                <span className="mr-1 font-medium text-[#0F4C81]">TAMAR</span>
                <button
                  id="btn-shift-tamar-down"
                  type="button"
                  onClick={() => {
                    const delta = -2.0;
                    const clampTamar = (v: number) =>
                      Math.min(300, Math.max(0, Math.round((v + delta) * 100) / 100));
                    onUpdateGlobal({
                      ...globalScenario,
                      monthly: globalScenario.monthly.map((pt) => ({
                        ...pt,
                        tamarTNA: clampTamar(pt.tamarTNA),
                      })),
                      longTerm: {
                        ...globalScenario.longTerm,
                        tamarTNA: clampTamar(globalScenario.longTerm.tamarTNA),
                      },
                    });
                  }}
                  className="rounded border border-slate-200 bg-slate-50 px-2 py-0.5 font-mono text-[11px] font-semibold text-slate-700 transition-colors hover:border-sky-300 hover:bg-sky-50 hover:text-[#0F4C81] cursor-pointer"
                >
                  -200 bps
                </button>
                <button
                  id="btn-shift-tamar-up"
                  type="button"
                  onClick={() => {
                    const delta = 2.0;
                    const clampTamar = (v: number) =>
                      Math.min(300, Math.max(0, Math.round((v + delta) * 100) / 100));
                    onUpdateGlobal({
                      ...globalScenario,
                      monthly: globalScenario.monthly.map((pt) => ({
                        ...pt,
                        tamarTNA: clampTamar(pt.tamarTNA),
                      })),
                      longTerm: {
                        ...globalScenario.longTerm,
                        tamarTNA: clampTamar(globalScenario.longTerm.tamarTNA),
                      },
                    });
                  }}
                  className="rounded border border-slate-200 bg-slate-50 px-2 py-0.5 font-mono text-[11px] font-semibold text-slate-700 transition-colors hover:border-sky-300 hover:bg-sky-50 hover:text-[#0F4C81] cursor-pointer"
                >
                  +200 bps
                </button>
              </div>
            </div>
          </div>

          {/* Gráfico interactivo de curva macro (Recharts) */}
          <div className="mt-4 rounded-lg border border-slate-200/80 bg-slate-50/40 p-3.5">
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <TrendingUp className="h-3.5 w-3.5 text-[#0F4C81]" />
                <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-600">
                  Curva Macro Proyectada (12 meses)
                </h3>
              </div>
              <div className="flex flex-wrap items-center gap-3 text-[11px] text-slate-500">
                <span className="inline-flex items-center gap-1.5">
                  <span className="h-2.5 w-2.5 rounded-xs border border-teal-600 bg-teal-500/30" />
                  IPC mens. (%)
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="h-0.5 w-3.5 bg-[#0F4C81]" />
                  TAMAR (TNA %)
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="h-0.5 w-3.5 border-t-2 border-dashed border-amber-600" />
                  Desc. {formatPct(globalScenario.discountRateTNA, 1)}
                </span>
              </div>
            </div>
            <MacroCurveChart
              monthly={globalScenario.monthly}
              discountRateTNA={globalScenario.discountRateTNA}
            />
          </div>

          {/* Grilla mensual de 12 meses */}
          <div className="mt-4">
            <div className="mb-2 flex items-center justify-between">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                Sendero Mensual Proyectado (12 meses)
              </h3>
              <span className="text-[11px] text-slate-400">
                Cualquier edición recalcula la tabla en tiempo real y se guarda en este navegador
              </span>
            </div>

            <div className="macro-scroll overflow-x-auto rounded-lg border border-slate-200">
              <table className="w-full min-w-[920px] border-collapse text-xs">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/90">
                    <th className="sticky left-0 z-10 w-36 border-r border-slate-200 bg-slate-50 px-3 py-2 text-left text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                      Variable
                    </th>
                    {globalScenario.monthly.map((pt) => (
                      <th
                        key={pt.month}
                        className="px-1.5 py-2 text-center font-mono text-[11px] font-semibold text-slate-600"
                      >
                        {formatMonthLabel(pt.month)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200/80 bg-white">
                  <tr>
                    <td className="sticky left-0 z-10 border-r border-slate-200 bg-white px-3 py-2.5 font-medium text-slate-700">
                      Inflación mens. (%)
                    </td>
                    {globalScenario.monthly.map((pt) => {
                      const remPt = remMonthlyMap.get(pt.month);
                      const isDiff =
                        remPt !== undefined &&
                        Math.abs(pt.inflationMonthlyPct - remPt.inflationMonthlyPct) >
                          EPS;
                      return (
                        <td key={pt.month} className="px-1 py-2">
                          <NumericInput
                            id={`global-inf-${pt.month}`}
                            value={pt.inflationMonthlyPct}
                            onChange={(val) =>
                              updateMonthField(pt.month, "inflationMonthlyPct", val)
                            }
                            min={-5}
                            max={50}
                            highlighted={isDiff}
                            ariaLabel={`Inflación ${formatMonthLabel(pt.month)}`}
                            title={
                              remPt
                                ? `REM base: ${remPt.inflationMonthlyPct.toFixed(1)}%`
                                : undefined
                            }
                            className="px-1.5 py-1 text-center text-xs"
                          />
                        </td>
                      );
                    })}
                  </tr>

                  <tr>
                    <td className="sticky left-0 z-10 border-r border-slate-200 bg-white px-3 py-2.5 font-medium text-slate-700">
                      TAMAR (TNA %)
                    </td>
                    {globalScenario.monthly.map((pt) => {
                      const remPt = remMonthlyMap.get(pt.month);
                      const isDiff =
                        remPt !== undefined &&
                        Math.abs(pt.tamarTNA - remPt.tamarTNA) > EPS;
                      return (
                        <td key={pt.month} className="px-1 py-2">
                          <NumericInput
                            id={`global-tamar-${pt.month}`}
                            value={pt.tamarTNA}
                            onChange={(val) =>
                              updateMonthField(pt.month, "tamarTNA", val)
                            }
                            min={0}
                            max={300}
                            highlighted={isDiff}
                            ariaLabel={`TAMAR ${formatMonthLabel(pt.month)}`}
                            title={
                              remPt
                                ? `REM base: ${remPt.tamarTNA.toFixed(1)}% TNA`
                                : undefined
                            }
                            className="px-1.5 py-1 text-center text-xs"
                          />
                        </td>
                      );
                    })}
                  </tr>
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
