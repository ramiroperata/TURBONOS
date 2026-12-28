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
  HistoryRange,
  YieldUnit,
} from "@/types/turbonos";
import { MIN_REAL_POINTS_FOR_STATS, sliceSeriesByRange, splitSeriesAtGaps } from "@/engine/historyEngine";
import { teaToUnit, unitToTea } from "@/engine/yieldDisplay";
import { formatNumberAR, formatShortDateAR } from "@/lib/format";
import { AfterPaint } from "./AfterPaint";

const DAY_MS = 86_400_000;
const isoOfTs = (ts: number) => new Date(ts).toISOString().slice(0, 10);

const LINE_COLORS = ["var(--ink-primary)", "var(--data-series-2)", "var(--data-series-3)", "var(--data-series-1)"];

interface HistoricalYieldChartProps {
  title?: string;
  tickers: string[];
  defaultSelected?: string[];
  seriesByTicker: Record<string, HistoricalPoint[]>;
  statsByTicker?: Record<string, BondHistoryStats>;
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

  const { chartData, storedCount, lines } = useMemo(() => {
    // Todos los bonos comparten la misma ventana, que termina en el último dato disponible.
    const endISO = activeTickers
      .flatMap((tk) => (seriesByTicker[tk] ?? []).slice(-1).map((p) => p.date))
      .sort()
      .pop();
    const byDate = new Map<string, { date: string; ts: number } & Record<string, string | number | null>>();
    const counts: number[] = [];
    // Una línea por tramo sin huecos: los días que faltan no se unen.
    const lines: Array<{ key: string; ticker: string; points: number }> = [];
    for (const tk of activeTickers) {
      const sliced = sliceSeriesByRange(seriesByTicker[tk] ?? [], range, endISO);
      counts.push(sliced.filter((p) => p.isReal !== false).length);
      splitSeriesAtGaps(sliced).forEach((segment, i) => {
        const key = `${tk}#${i}`;
        lines.push({ key, ticker: tk, points: segment.length });
        for (const pt of segment) {
          const row = byDate.get(pt.date) ?? { date: pt.date, ts: Date.parse(`${pt.date}T12:00:00Z`) };
          const shownYield =
            pt.yieldPct === null || storedUnit === displayUnit
              ? pt.yieldPct
              : teaToUnit(unitToTea(pt.yieldPct, storedUnit), displayUnit);
          const value = mode === "yield" ? shownYield : pt.spreadVsCurveBps;
          row[tk] = value;
          row[key] = value;
          byDate.set(pt.date, row);
        }
      });
    }
    return {
      chartData: Array.from(byDate.values()).sort((a, b) => a.ts - b.ts),
      lines,
      storedCount: { min: Math.min(...counts), max: Math.max(...counts) },
    };
  }, [activeTickers, seriesByTicker, range, mode, storedUnit, displayUnit]);

  // Eje de tiempo real: un hueco en la historia se ve como hueco, no se comprime.
  const timeTicks = useMemo(() => {
    if (chartData.length === 0) return [];
    const first = chartData[0].ts;
    const last = chartData[chartData.length - 1].ts;
    const steps = Math.max(1, Math.min(5, Math.round((last - first) / DAY_MS)));
    const ticks = Array.from({ length: steps + 1 }, (_, i) =>
      first + Math.round(((last - first) * i) / steps / DAY_MS) * DAY_MS
    );
    return Array.from(new Set(ticks));
  }, [chartData]);

  if (tickers.length === 0) return null;

  const { min: minCount, max: maxCount } = storedCount;
  const provenanceText =
    maxCount === 0
      ? "Sin ruedas guardadas"
      : `${minCount === maxCount ? maxCount : `${minCount} a ${maxCount}`} rueda${maxCount === 1 ? "" : "s"} guardada${maxCount === 1 ? "" : "s"}`;

  return (
    <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-panel)] p-4 shadow-[0_1px_2px_rgba(15,23,42,0.03)] sm:p-5 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="text-sm font-bold tracking-tight text-[var(--ink-primary)]">
            {title}
          </h3>
          <span
            title="Cierres diarios guardados por la app y, donde faltan, cierres históricos de Data912. El último punto puede ser el precio en vivo de hoy. No hay datos simulados: los días sin dato quedan vacíos."
            className={`rounded-md border px-2 py-0.5 font-mono text-[0.625rem] font-semibold ${
              minCount >= MIN_REAL_POINTS_FOR_STATS
                ? "border-[var(--border-strong)] bg-[var(--signal-pos-soft)] text-[var(--signal-pos)]"
                : maxCount === 0
                  ? "border-[var(--border-strong)] bg-[var(--signal-warn-soft)] text-[var(--signal-warn)]"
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
              className={`rounded-md px-2 py-0.5 font-mono text-[0.6875rem] font-semibold transition-colors cursor-pointer ${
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
            className={`rounded-md px-2.5 py-1 text-[0.6875rem] font-semibold transition-colors cursor-pointer ${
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
            className={`rounded-md px-2.5 py-1 text-[0.6875rem] font-semibold transition-colors cursor-pointer ${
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
                  className={`rounded-full border px-2.5 py-0.5 font-mono text-[0.625rem] font-semibold transition-colors cursor-pointer ${
                    isSelected
                      ? "border-transparent text-[var(--surface-canvas)]"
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
      <div className="flex flex-wrap items-center gap-3 font-mono text-[0.6875rem] tabular-nums">
        {activeTickers.map((tk, idx) => {
          const val = chartData.findLast((row) => typeof row[tk] === "number")?.[tk];
          const stats = statsByTicker?.[tk];
          return (
            <span key={tk} className="inline-flex items-center gap-1.5 text-[var(--ink-secondary)]">
              <span
                className="h-2 w-2 rounded-full"
                style={{ backgroundColor: LINE_COLORS[idx % LINE_COLORS.length] }}
              />
              <strong className="text-[var(--ink-primary)]">{tk}</strong>
              {typeof val === "number" ? (
                <span>
                  {mode === "yield"
                    ? `${formatNumberAR(val, 2)}%`
                    : `${val >= 0 ? "+" : ""}${Math.round(val)} pb`}
                </span>
              ) : (
                <span className="text-[var(--ink-muted)]">sin datos</span>
              )}
              {mode === "yield" && stats?.percentile1Y !== null && stats?.percentile1Y !== undefined && (
                <span className="text-[0.625rem] text-[var(--ink-muted)]">
                  (P{Math.round(stats.percentile1Y)})
                </span>
              )}
            </span>
          );
        })}
      </div>

      {chartData.length < 2 ? (
        <p className="rounded-lg border border-dashed border-[var(--border-hairline)] bg-[var(--surface-subtle)] px-4 py-10 text-center text-xs text-[var(--ink-secondary)]">
          Todavía no hay cierres guardados para {activeTickers.join(", ")}
          {chartData.length === 1 ? ": arriba está el dato de hoy" : ""}. El gráfico se arma con cada
          cierre diario.
        </p>
      ) : (
        <div className="h-[14.375rem] w-full">
          <AfterPaint>
            <ResponsiveContainer width="100%" height="100%">
              <LineChart
                data={chartData}
                margin={{ top: 8, right: 16, left: -3, bottom: 2 }}
              >
                <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="var(--border-hairline)" />
                <XAxis
                  dataKey="ts"
                  type="number"
                  domain={["dataMin", "dataMax"]}
                  ticks={timeTicks}
                  minTickGap={36}
                  tick={{ fontSize: "0.625rem", fill: "var(--ink-muted)", fontFamily: "var(--font-mono)" }}
                  tickLine={false}
                  axisLine={{ stroke: "var(--border-strong)" }}
                  tickFormatter={(ts: number) => formatShortDateAR(isoOfTs(ts)).replace(/ \d{2}$/, "")}
                />
                <YAxis
                  orientation="right"
                  domain={["auto", "auto"]}
                  tick={{ fontSize: "0.625rem", fill: "var(--ink-muted)", fontFamily: "var(--font-mono)" }}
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
                          {formatShortDateAR(isoOfTs(Number(label)))}
                        </div>
                        {payload.map((entry) => {
                          const val = typeof entry.value === "number" ? entry.value : null;
                          return (
                            <div
                              key={String(entry.dataKey)}
                              className="flex items-center justify-between gap-4"
                              style={{ color: entry.color }}
                            >
                              <span>{String(entry.dataKey).split("#")[0]}</span>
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
                {lines.map(({ key, ticker, points }) => (
                  <Line
                    key={key}
                    type="linear"
                    dataKey={key}
                    stroke={LINE_COLORS[activeTickers.indexOf(ticker) % LINE_COLORS.length]}
                    strokeWidth={2}
                    dot={points <= 25 ? { r: 2 } : false}
                    activeDot={{ r: 4 }}
                    connectNulls
                    isAnimationActive={false}
                  />
                ))}
              </LineChart>
            </ResponsiveContainer>
          </AfterPaint>
        </div>
      )}
    </div>
  );
}
