"use client";

import { memo, useState } from "react";
import { ChevronDown, ChevronUp, ArrowRight } from "lucide-react";
import type {
  BondValuation,
  CaucionRates,
  LiveFxSnapshot,
  UsdYieldConvention,
} from "@/types/turbonos";
import {
  formatCompactVolume,
  formatDateAR,
  formatMoney,
  formatNumberAR,
  formatPct,
} from "@/lib/format";

interface MarketPulseBarProps {
  fx: LiveFxSnapshot;
  cerValue: number;
  cerDate: string;
  isCerStale: boolean;
  tamarValue: number;
  tamarDate: string;
  isTamarStale: boolean;
  fxA3500Value: number;
  fxA3500Date: string;
  isFxStale: boolean;
  medianLegislationSpreadBps: number | null;
  caucion?: CaucionRates | null;
  embiBps?: number | null;
  embiSource?: string;
  valuations: BondValuation[];
  usdYieldConvention: UsdYieldConvention;
  onOpenDetail: (ticker: string) => void;
}

const HEATMAP_SOV_ORDER = [
  "AL30",
  "GD30",
  "AL35",
  "GD35",
  "AE38",
  "GD38",
  "AO27",
  "AO28",
  "GD41",
  "GD46",
];

function tileTone(pct: number | null | undefined): string {
  if (pct === null || pct === undefined || !Number.isFinite(pct) || Math.abs(pct) < 0.05) {
    return "border-slate-200 bg-slate-50 text-slate-700";
  }
  if (pct >= 1.5) return "border-emerald-400 bg-emerald-100/90 text-emerald-950";
  if (pct > 0) return "border-emerald-200 bg-emerald-50/80 text-emerald-900";
  if (pct <= -1.5) return "border-rose-400 bg-rose-100/90 text-rose-950";
  return "border-rose-200 bg-rose-50/80 text-rose-900";
}

function MarketPulseBarImpl({
  fx,
  cerValue,
  cerDate,
  isCerStale,
  tamarValue,
  tamarDate,
  isTamarStale,
  fxA3500Value,
  fxA3500Date,
  isFxStale,
  medianLegislationSpreadBps,
  caucion,
  embiBps,
  embiSource,
  valuations,
  usdYieldConvention,
  onOpenDetail,
}: MarketPulseBarProps) {
  const [heatmapOpen, setHeatmapOpen] = useState(true);
  const [selectedTicker, setSelectedTicker] = useState<string>("AL30");

  const byTicker = new Map(valuations.map((v) => [v.bond.ticker, v]));
  const sovTiles = HEATMAP_SOV_ORDER.map((tk) => byTicker.get(tk)).filter(
    (v): v is BondValuation => v !== undefined
  );
  const fixedTiles = valuations
    .filter((v) => v.bond.type === "FIXED" && v.bond.cashflows.length === 1)
    .sort((a, b) => a.daysToMaturity - b.daysToMaturity)
    .slice(0, 10);

  const activeBond =
    byTicker.get(selectedTicker) ?? sovTiles[0] ?? fixedTiles[0] ?? null;

  const displayYieldFor = (v: BondValuation): { label: string; value: number | null } => {
    if (v.bond.type === "HARD_DOLLAR" || v.bond.type === "BOPREAL") {
      return usdYieldConvention === "sa"
        ? { label: "TIR S.A.", value: v.impliedTirSA }
        : { label: "TIR TEA", value: v.impliedTEA };
    }
    if (v.bond.type === "FIXED") {
      return { label: "TEM", value: v.impliedTEM };
    }
    if (v.bond.type === "CER") {
      return { label: "TIR Real", value: v.realTIR };
    }
    return { label: "TEA", value: v.impliedTEA };
  };

  return (
    <section aria-label="Pulso macro, cambiario y heatmap diario" className="space-y-3">
      {/* 8 KPI cards limpias */}
      <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4 lg:grid-cols-8">
        <div className="rounded-xl border border-slate-200/90 bg-white px-3.5 py-2.5 shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
          <div className="flex items-center justify-between text-[11px] font-medium text-slate-500">
            <span>MEP</span>
            <span className="font-mono text-[10px] text-slate-400">
              {fx.sourceTicker ?? "—"}
            </span>
          </div>
          <div className="mt-1 font-mono text-base font-bold tabular-nums text-slate-900">
            {fx.mep !== null ? `$${formatNumberAR(fx.mep, 2)}` : "—"}
          </div>
          <div
            className={`font-mono text-[11px] tabular-nums ${
              (fx.mepPctChange ?? 0) > 0
                ? "text-rose-600"
                : (fx.mepPctChange ?? 0) < 0
                  ? "text-emerald-600"
                  : "text-slate-400"
            }`}
          >
            {fx.mepPctChange !== null
              ? `${formatPct(fx.mepPctChange, 2, true)} hoy`
              : "Implícito en vivo"}
          </div>
        </div>

        <div className="rounded-xl border border-slate-200/90 bg-white px-3.5 py-2.5 shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
          <div className="flex items-center justify-between text-[11px] font-medium text-slate-500">
            <span>CCL</span>
            <span className="font-mono text-[10px] text-slate-400">
              {fx.sourceTicker ?? "—"}
            </span>
          </div>
          <div className="mt-1 font-mono text-base font-bold tabular-nums text-slate-900">
            {fx.ccl !== null ? `$${formatNumberAR(fx.ccl, 2)}` : "—"}
          </div>
          <div className="font-mono text-[11px] tabular-nums text-slate-500">
            Canje{" "}
            <strong className="text-slate-700">
              {fx.canjePct !== null ? formatPct(fx.canjePct, 2, true) : "—"}
            </strong>
          </div>
        </div>

        <div className="rounded-xl border border-amber-200/80 bg-white px-3.5 py-2.5 shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
          <div className="flex items-center justify-between text-[11px] font-medium text-amber-800">
            <span className="inline-flex items-center gap-1">
              {isFxStale && <span className="h-1.5 w-1.5 rounded-full bg-amber-400" />}
              A3500
            </span>
            <span className="font-mono text-[10px] text-slate-400">
              {formatDateAR(fxA3500Date).slice(0, 5)}
            </span>
          </div>
          <div className="mt-1 font-mono text-base font-bold tabular-nums text-slate-900">
            ${formatNumberAR(fxA3500Value, 2)}
          </div>
          <div className="font-mono text-[11px] tabular-nums text-slate-500">
            Brecha{" "}
            <strong className="text-amber-800">
              {fx.brechaMepPct !== null ? formatPct(fx.brechaMepPct, 1, true) : "—"}
            </strong>
          </div>
        </div>

        <div className="rounded-xl border border-sky-200/80 bg-white px-3.5 py-2.5 shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
          <div className="flex items-center justify-between text-[11px] font-medium text-[#0F4C81]">
            <span className="inline-flex items-center gap-1">
              {isTamarStale && <span className="h-1.5 w-1.5 rounded-full bg-amber-400" />}
              TAMAR
            </span>
            <span className="font-mono text-[10px] text-slate-400">
              {formatDateAR(tamarDate).slice(0, 5)}
            </span>
          </div>
          <div className="mt-1 font-mono text-base font-bold tabular-nums text-slate-900">
            {formatPct(tamarValue, 2)}
          </div>
          <div className="font-mono text-[11px] text-slate-500">TNA bcos. priv.</div>
        </div>

        <div className="rounded-xl border border-violet-200/80 bg-white px-3.5 py-2.5 shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
          <div className="flex items-center justify-between text-[11px] font-medium text-violet-800">
            <span>Caución 1d</span>
            <span className="font-mono text-[10px] text-slate-400">
              {caucion?.source === "data912" ? "Live" : "Est."}
            </span>
          </div>
          <div className="mt-1 font-mono text-base font-bold tabular-nums text-slate-900">
            {caucion?.d1Tna != null ? formatPct(caucion.d1Tna, 2) : "—"}
          </div>
          <div className="font-mono text-[11px] text-slate-500">
            {caucion?.d7Tna != null ? `7d ${formatPct(caucion.d7Tna, 1)}` : "TNA pesos"}
          </div>
        </div>

        <div className="rounded-xl border border-teal-200/80 bg-white px-3.5 py-2.5 shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
          <div className="flex items-center justify-between text-[11px] font-medium text-teal-800">
            <span className="inline-flex items-center gap-1">
              {isCerStale && <span className="h-1.5 w-1.5 rounded-full bg-amber-400" />}
              CER
            </span>
            <span className="font-mono text-[10px] text-slate-400">
              {formatDateAR(cerDate).slice(0, 5)}
            </span>
          </div>
          <div className="mt-1 font-mono text-base font-bold tabular-nums text-slate-900">
            {formatNumberAR(cerValue, 2)}
          </div>
          <div className="font-mono text-[11px] text-slate-500">Índice BCRA</div>
        </div>

        <div className="rounded-xl border border-rose-200/80 bg-white px-3.5 py-2.5 shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
          <div className="flex items-center justify-between text-[11px] font-medium text-rose-800">
            <span>Riesgo País</span>
            <span className="font-mono text-[10px] text-slate-400">
              {embiSource === "argentinadatos" ? "EMBI" : "Ref."}
            </span>
          </div>
          <div className="mt-1 font-mono text-base font-bold tabular-nums text-slate-900">
            {embiBps != null ? `${Math.round(embiBps)} pb` : "—"}
          </div>
          <div className="font-mono text-[11px] text-slate-500">JP Morgan EMBI</div>
        </div>

        <div className="rounded-xl border border-slate-200/90 bg-white px-3.5 py-2.5 shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
          <div className="flex items-center justify-between text-[11px] font-medium text-slate-500">
            <span>Spread ARG/NY</span>
            <span className="font-mono text-[10px] text-slate-400">Med.</span>
          </div>
          <div className="mt-1 font-mono text-base font-bold tabular-nums text-slate-900">
            {medianLegislationSpreadBps !== null
              ? `${medianLegislationSpreadBps > 0 ? "+" : ""}${Math.round(medianLegislationSpreadBps)} pb`
              : "—"}
          </div>
          <div className="font-mono text-[11px] text-slate-500">
            AL/AE vs GD ({usdYieldConvention.toUpperCase()})
          </div>
        </div>
      </div>

      {/* Heatmap táctico diario + tarjeta lateral */}
      <div className="rounded-xl border border-slate-200/90 bg-white shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
        <button
          type="button"
          onClick={() => setHeatmapOpen((p) => !p)}
          className="flex w-full items-center justify-between px-4 py-2 text-left text-xs font-semibold uppercase tracking-wider text-slate-500 hover:text-slate-800 cursor-pointer"
        >
          <span>Heatmap táctico diario · Soberanos USD y LECAP / BONCAP</span>
          {heatmapOpen ? (
            <ChevronUp className="h-3.5 w-3.5" />
          ) : (
            <ChevronDown className="h-3.5 w-3.5" />
          )}
        </button>

        {heatmapOpen && (
          <div className="grid grid-cols-1 gap-3 border-t border-slate-100 px-4 py-3 lg:grid-cols-12">
            <div className="space-y-2.5 lg:col-span-9">
              {/* Fila Soberanos */}
              <div>
                <div className="mb-1 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                  Soberanos en dólares ({usdYieldConvention === "sa" ? "S.A." : "TEA"})
                </div>
                <div className="grid grid-cols-5 gap-1.5 sm:grid-cols-10">
                  {sovTiles.map((v) => {
                    const y = displayYieldFor(v);
                    const pct = v.quote?.pctChange ?? null;
                    const active = activeBond?.bond.ticker === v.bond.ticker;
                    return (
                      <button
                        key={v.bond.ticker}
                        type="button"
                        onClick={() => setSelectedTicker(v.bond.ticker)}
                        className={`rounded-lg border px-2 py-1.5 text-left transition-all cursor-pointer ${tileTone(pct)} ${
                          active ? "ring-2 ring-[#0F4C81] ring-offset-1" : "hover:brightness-95"
                        }`}
                      >
                        <div className="font-mono text-[11px] font-bold leading-tight">
                          {v.bond.ticker}
                        </div>
                        <div className="mt-0.5 font-mono text-[10px] tabular-nums opacity-85">
                          {y.value !== null ? `${formatNumberAR(y.value, 1)}%` : "—"}
                        </div>
                        <div className="font-mono text-[9px] font-semibold tabular-nums">
                          {pct !== null ? formatPct(pct, 1, true) : "—"}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Fila LECAP / BONCAP */}
              <div>
                <div className="mb-1 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                  LECAP y BONCAP (TEM)
                </div>
                <div className="grid grid-cols-5 gap-1.5 sm:grid-cols-10">
                  {fixedTiles.map((v) => {
                    const pct = v.quote?.pctChange ?? null;
                    const active = activeBond?.bond.ticker === v.bond.ticker;
                    return (
                      <button
                        key={v.bond.ticker}
                        type="button"
                        onClick={() => setSelectedTicker(v.bond.ticker)}
                        className={`rounded-lg border px-2 py-1.5 text-left transition-all cursor-pointer ${tileTone(pct)} ${
                          active ? "ring-2 ring-[#0F4C81] ring-offset-1" : "hover:brightness-95"
                        }`}
                      >
                        <div className="font-mono text-[11px] font-bold leading-tight">
                          {v.bond.ticker}
                        </div>
                        <div className="mt-0.5 font-mono text-[10px] tabular-nums opacity-85">
                          {v.impliedTEM !== null ? `${formatNumberAR(v.impliedTEM, 2)}%` : `${v.daysToMaturity}d`}
                        </div>
                        <div className="font-mono text-[9px] font-semibold tabular-nums">
                          {pct !== null ? formatPct(pct, 2, true) : `${v.daysToMaturity}d`}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>

            {/* Tarjeta lateral contextual */}
            {activeBond && (
              <div className="flex flex-col justify-between rounded-xl border border-slate-200 bg-slate-50/70 p-3 lg:col-span-3">
                <div>
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <span className="font-mono text-sm font-bold text-slate-900">
                        {activeBond.quoteTicker}
                      </span>
                      <span className="ml-1.5 text-[11px] text-slate-500">
                        {activeBond.bond.law ? `Ley ${activeBond.bond.law}` : activeBond.bond.subType}
                      </span>
                    </div>
                    {activeBond.quote?.pctChange != null && (
                      <span
                        className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold tabular-nums ${
                          activeBond.quote.pctChange >= 0
                            ? "bg-emerald-100 text-emerald-800"
                            : "bg-rose-100 text-rose-800"
                        }`}
                      >
                        {formatPct(activeBond.quote.pctChange, 2, true)}
                      </span>
                    )}
                  </div>
                  <div className="mt-0.5 truncate text-[11px] text-slate-500">
                    {activeBond.bond.name}
                  </div>

                  <div className="mt-2.5 flex items-baseline gap-2">
                    <span className="font-mono text-xl font-bold tabular-nums text-slate-900">
                      {displayYieldFor(activeBond).value !== null
                        ? formatPct(displayYieldFor(activeBond).value, 2)
                        : "—"}
                    </span>
                    <span className="text-[11px] font-medium text-slate-500">
                      {displayYieldFor(activeBond).label}
                    </span>
                  </div>

                  <div className="mt-2 grid grid-cols-2 gap-x-2 gap-y-1 text-[11px] text-slate-600">
                    <span>
                      MD:{" "}
                      <strong className="font-mono text-slate-800">
                        {activeBond.modifiedDuration !== null
                          ? `${formatNumberAR(activeBond.modifiedDuration, 2)}a`
                          : "—"}
                      </strong>
                    </span>
                    <span>
                      Par.:{" "}
                      <strong className="font-mono text-slate-800">
                        {activeBond.parityPct !== null
                          ? formatPct(activeBond.parityPct, 1)
                          : "—"}
                      </strong>
                    </span>
                    <span>
                      Long:{" "}
                      <strong
                        className={`font-mono ${
                          activeBond.isExecutableArbitrage ? "text-emerald-700" : "text-slate-700"
                        }`}
                      >
                        {formatPct(activeBond.longEdgePct, 2, true)}
                      </strong>
                    </span>
                    <span>
                      Vol.:{" "}
                      <strong className="font-mono text-slate-800">
                        {formatCompactVolume(activeBond.tradedVolumeMoney)}
                      </strong>
                    </span>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => onOpenDetail(activeBond.bond.ticker)}
                  className="mt-2.5 inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-[#0F4C81] transition-colors hover:border-[#0F4C81]/40 hover:bg-sky-50 cursor-pointer"
                >
                  <span>Abrir detalle</span>
                  <span className="font-mono text-[10px] text-slate-400">
                    {formatMoney(activeBond.marketPrice, activeBond.displayCurrency)}
                  </span>
                  <ArrowRight className="h-3.5 w-3.5" />
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    </section>
  );
}

/** Memoizado: no se re-renderiza cuando cambian partes de la app que no le llegan por props. */
export const MarketPulseBar = memo(MarketPulseBarImpl);
