"use client";

import { useMemo, useState } from "react";
import {
  CartesianGrid,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import type {
  BondHistoryStats,
  HistoricalPoint,
  HistoryApiResponse,
  HistoryRange,
  YieldUnit,
} from "@/types/turbonos";
import { sliceSeriesByRange } from "@/engine/historyEngine";
import { teaToUnit, unitToTea } from "@/engine/yieldDisplay";
import { formatNumberAR, formatShortDateAR } from "@/lib/format";

const LINE_COLORS = ["var(--ink-primary)", "#2563EB", "#0D9488", "#D97706"];

interface HistoricalYieldChartProps {
  title?: string;
  tickers: string[];
  defaultSelected?: string[];
  seriesByTicker: Record<string, HistoricalPoint[]>;
  statsByTicker?: Record<string, BondHistoryStats>;
  backend: HistoryApiResponse["backend"];
  snapshotDays: number;
  metricLabel: string;
  /** Unidad en que está guardada la serie y unidad en que se muestra. */
  storedUnit?: YieldUnit;
  displayUnit?: YieldUnit;
  singleMode?: boolean;
  defaultRange?: HistoryRange;
}

export function HistoricalYieldChart({
  title = "Histórico por bono",
  tickers,
  defaultSelected,
  seriesByTicker,
  statsByTicker,
  backend,
  snapshotDays,
  metricLabel,
  storedUnit = "tea",
  displayUnit = storedUnit,
  singleMode = false,
  defaultRange = "3M",
}: HistoricalYieldChartProps) {
  const [range, setRange] = useState<HistoryRange>(defaultRange);
  const [mode, setMode] = useState<"yield" | "spread">("yield");
  const [selectedTickers, setSelectedTickers] = useState<string[]>(() => {
    if (defaultSelected && defaultSelected.length > 0) {
      return defaultSelected.slice(0, singleMode ? 1 : 4);
    }
    return tickers.slice(0, singleMode ? 1 : Math.min(2, tickers.length));
  });

  const activeTickers = useMemo(() => {
    if (singleMode) return tickers.slice(0, 1);
    const valid = selectedTickers.filter((t) => tickers.includes(t));
    if (valid.length > 0) return valid;
    return tickers.slice(0, Math.min(2, tickers.length));
  }, [singleMode, selectedTickers, tickers]);

  const toggleTicker = (tk: string) => {
    setSelectedTickers((prev) => {
      if (prev.includes(tk)) {
        return prev.length > 1 ? prev.filter((x) => x !== tk) : prev;
      }
      if (prev.length >= 4) {
        return [...prev.slice(1), tk];
      }
      return [...prev, tk];
    });
  };

  const chartData = useMemo(() => {
    const byDate = new Map<string, Record<string, string | number | null>>();
    for (const tk of activeTickers) {
      const sliced = sliceSeriesByRange(seriesByTicker[tk] ?? [], range);
      for (const pt of sliced) {
        const row = byDate.get(pt.date) ?? { date: pt.date };
        const shownYield =
          pt.yieldPct === null || storedUnit === displayUnit
            ? pt.yieldPct
            : teaToUnit(unitToTea(pt.yieldPct, storedUnit), displayUnit);
        row[tk] = mode === "yield" ? shownYield : pt.spreadVsCurveBps;
        byDate.set(pt.date, row);
      }
    }
    return Array.from(byDate.values()).sort((a, b) =>
      String(a.date).localeCompare(String(b.date))
    );
  }, [activeTickers, seriesByTicker, range, mode, storedUnit, displayUnit]);

  const provenanceText =
    backend === "kv_cron" && snapshotDays > 0
      ? `KV · ${snapshotDays} rueda${snapshotDays === 1 ? "" : "s"}`
      : backend === "local_store" && snapshotDays > 0
        ? `Local · ${snapshotDays} rueda${snapshotDays === 1 ? "" : "s"}`
        : "Simulada · no es dato real";

  if (tickers.length === 0 || chartData.length === 0) return null;

  return (
    <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-panel)] p-4 shadow-[0_1px_2px_rgba(15,23,42,0.03)] sm:p-5 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="text-sm font-bold tracking-tight text-[var(--ink-primary)]">
            {title}
          </h3>
          <span
            title={
              snapshotDays > 0
                ? "Combina snapshots diarios persistidos con base calibrada 1A hasta completar 252 ruedas."
                : "Serie simulada de referencia: se dibuja para orientar, pero no son precios reales. Percentil y VaR se activan cuando el Cron diario acumule 20 ruedas reales."
            }
            className={`rounded-md border px-2 py-0.5 font-mono text-[10px] font-semibold ${
              backend === "kv_cron" && snapshotDays >= 20
                ? "border-emerald-200 bg-emerald-50 text-emerald-800"
                : snapshotDays === 0
                  ? "border-amber-300 bg-amber-50 text-amber-800"
                  : "border-[var(--border-hairline)] bg-[var(--surface-subtle)] text-[var(--ink-muted)]"
            }`}
          >
            {provenanceText}
          </span>
        </div>

        <div className="inline-flex items-center rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-subtle)] p-0.5 text-xs">
          {(["1M", "3M", "6M", "1A"] as const).map((r) => (
            <button
              key={r}
              type="button"
              onClick={() => setRange(r)}
              className={`rounded-md px-2 py-0.5 font-mono text-[11px] font-semibold transition-colors cursor-pointer ${
                range === r
                  ? "bg-[var(--surface-panel)] text-[var(--ink-primary)] shadow-xs"
                  : "text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
              }`}
            >
              {r}
            </button>
          ))}
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="inline-flex items-center rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-subtle)] p-0.5 text-xs">
          <button
            type="button"
            onClick={() => setMode("yield")}
            className={`rounded-md px-2.5 py-1 text-[11px] font-semibold transition-colors cursor-pointer ${
              mode === "yield"
                ? "bg-[var(--surface-panel)] text-[var(--ink-primary)] shadow-xs"
                : "text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
            }`}
          >
            {metricLabel}
          </button>
          <button
            type="button"
            onClick={() => setMode("spread")}
            className={`rounded-md px-2.5 py-1 text-[11px] font-semibold transition-colors cursor-pointer ${
              mode === "spread"
                ? "bg-[var(--surface-panel)] text-[var(--ink-primary)] shadow-xs"
                : "text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
            }`}
          >
            Contra su curva (pb)
          </button>
        </div>

        {!singleMode && (
          <div className="flex flex-wrap items-center gap-1">
            {tickers.slice(0, 12).map((tk) => {
              const idx = activeTickers.indexOf(tk);
              const isSelected = idx >= 0;
              return (
                <button
                  key={tk}
                  type="button"
                  onClick={() => toggleTicker(tk)}
                  className={`rounded-full border px-2.5 py-0.5 font-mono text-[10px] font-semibold transition-colors cursor-pointer ${
                    isSelected
                      ? "border-transparent text-white"
                      : "border-[var(--border-hairline)] bg-[var(--surface-panel)] text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)]"
                  }`}
                  style={
                    isSelected
                      ? { backgroundColor: LINE_COLORS[idx % LINE_COLORS.length] }
                      : undefined
                  }
                >
                  {tk}
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* Leyenda rápida con último valor */}
      <div className="flex flex-wrap items-center gap-3 font-mono text-[11px] tabular-nums">
        {activeTickers.map((tk, idx) => {
          const lastPt = chartData[chartData.length - 1];
          const val = lastPt?.[tk];
          const stats = statsByTicker?.[tk];
          return (
            <span key={tk} className="inline-flex items-center gap-1.5 text-[var(--ink-secondary)]">
              <span
                className="h-2 w-2 rounded-full"
                style={{ backgroundColor: LINE_COLORS[idx % LINE_COLORS.length] }}
              />
              <strong className="text-[var(--ink-primary)]">{tk}</strong>
              {typeof val === "number" && (
                <span>
                  {mode === "yield"
                    ? `${formatNumberAR(val, 2)}%`
                    : `${val >= 0 ? "+" : ""}${Math.round(val)} pb`}
                </span>
              )}
              {mode === "yield" && stats?.percentile1Y !== null && stats?.percentile1Y !== undefined && (
                <span className="text-[10px] text-[var(--ink-muted)]">
                  (P{Math.round(stats.percentile1Y)})
                </span>
              )}
            </span>
          );
        })}
      </div>

      <div className="h-[230px] w-full">
        <ResponsiveContainer width="100%" height="100%">
          <LineChart
            data={chartData}
            margin={{ top: 8, right: 16, left: -8, bottom: 2 }}
          >
            <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="var(--border-hairline)" />
            <XAxis
              dataKey="date"
              minTickGap={36}
              tick={{ fontSize: 10, fill: "var(--ink-muted)", fontFamily: "var(--font-mono)" }}
              tickLine={false}
              axisLine={{ stroke: "var(--border-strong)" }}
              tickFormatter={(d: string) => formatShortDateAR(d).replace(/ \d{2}$/, "")}
            />
            <YAxis
              orientation="right"
              domain={["auto", "auto"]}
              tick={{ fontSize: 10, fill: "var(--ink-muted)", fontFamily: "var(--font-mono)" }}
              tickLine={false}
              axisLine={false}
              tickFormatter={(v: number) =>
                mode === "yield" ? `${formatNumberAR(v, 1)}%` : `${Math.round(v)} pb`
              }
            />
            {mode === "spread" && (
              <ReferenceLine y={0} stroke="var(--ink-muted)" strokeDasharray="3 3" />
            )}
            <Tooltip
              content={({ active, payload, label }) => {
                if (!active || !payload || payload.length === 0) return null;
                return (
                  <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-panel)] px-3 py-2 text-xs shadow-md font-mono tabular-nums">
                    <div className="font-semibold text-[var(--ink-primary)] mb-1">
                      {formatShortDateAR(String(label))}
                    </div>
                    {payload.map((entry) => {
                      const val = typeof entry.value === "number" ? entry.value : null;
                      return (
                        <div
                          key={String(entry.dataKey)}
                          className="flex items-center justify-between gap-4"
                          style={{ color: entry.color }}
                        >
                          <span>{String(entry.dataKey)}</span>
                          <span className="font-bold">
                            {val === null
                              ? "—"
                              : mode === "yield"
                                ? `${formatNumberAR(val, 2)}%`
                                : `${val >= 0 ? "+" : ""}${Math.round(val)} pb`}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                );
              }}
            />
            {activeTickers.map((tk, idx) => (
              <Line
                key={tk}
                type="monotone"
                dataKey={tk}
                stroke={LINE_COLORS[idx % LINE_COLORS.length]}
                strokeWidth={2}
                dot={false}
                activeDot={{ r: 4 }}
                connectNulls
                isAnimationActive={false}
              />
            ))}
          </LineChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}
