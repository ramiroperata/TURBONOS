"use client";

import { useMemo } from "react";
import {
  Area,
  AreaChart,
  CartesianGrid,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { buildLinearAxis } from "@/lib/axisTicks";
import { formatMoney, formatNumberAR } from "@/lib/format";
import { labelOf, sampleIndexes } from "@/lib/research/lab";
import type { BacktestPoint } from "@/types/research";
import { ChartFrame, GRID_PROPS, Legend, SESSION_AXIS_PROPS, TooltipBox, Y_AXIS_PROPS } from "../portfolio/ui";
import { ASSET_COLORS, orNoData } from "./shared";

export interface ChartSeries {
  key: string;
  name: string;
  color: string;
  isDashed: boolean;
  points: readonly BacktestPoint[];
}

export type ChartRow = { date: string } & Record<string, number | string | null>;

const LONG_YEARS = 4;
const yearOf = (date: string) => date.slice(0, 4);

/** Una fila por fecha muestreada y una columna por serie. */
export function rowsOf(
  series: readonly ChartSeries[],
  valueAt: (points: readonly BacktestPoint[], from: number, i: number) => number | null
): ChartRow[] {
  const dates = series[0]?.points ?? [];
  const at = sampleIndexes(dates.length);
  return at.map((i, k) => ({
    date: dates[i].date,
    ...Object.fromEntries(series.map((s) => [s.key, i < s.points.length ? valueAt(s.points, k === 0 ? 0 : at[k - 1] + 1, i) : null])),
  }));
}

/** Marcas positivas espaciadas en escala logarítmica (1, 2, 5 × 10^k). */
export function buildLogAxis(values: readonly number[]): { domain: [number, number]; ticks: number[] } | null {
  const positives = values.filter((v) => Number.isFinite(v) && v > 0);
  if (positives.length === 0) return null;
  const rawMin = Math.min(...positives);
  const rawMax = Math.max(...positives);
  const lo = rawMin * 0.92;
  const hi = rawMax === rawMin ? rawMax * 1.15 : rawMax * 1.08;
  const minPow = Math.floor(Math.log10(lo));
  const maxPow = Math.ceil(Math.log10(hi));
  const ticks: number[] = [];
  for (let exp = minPow; exp <= maxPow; exp++) {
    const base = 10 ** exp;
    for (const m of [1, 2, 5]) {
      const tick = m * base;
      if (tick >= lo * 0.99 && tick <= hi * 1.01) ticks.push(Number(tick.toPrecision(6)));
    }
  }
  return { domain: [lo, hi], ticks: ticks.length >= 2 ? ticks : [Number(lo.toPrecision(3)), Number(hi.toPrecision(3))] };
}

function formatAxisValue(v: number, decimals: number, suffix: string, prefix: string): string {
  if (prefix) {
    return `${prefix}${formatNumberAR(v, Math.abs(v) >= 100 ? 0 : decimals)}`;
  }
  return `${formatNumberAR(v, decimals)}${suffix}`;
}

export const legendOf = (series: readonly ChartSeries[]) =>
  series.map((s) => ({ label: s.name, color: s.color, mark: s.isDashed ? ("dashed" as const) : ("line" as const) }));

export function ResearchSeriesChart({
  label,
  series,
  rows,
  decimals,
  suffix = "",
  prefix = "",
  reference,
  max,
  logScale = false,
  className = "min-h-64",
}: {
  label: string;
  series: readonly ChartSeries[];
  rows: readonly ChartRow[];
  decimals: number;
  suffix?: string;
  prefix?: string;
  reference?: number;
  max?: number;
  logScale?: boolean;
  className?: string;
}) {
  const axis = useMemo(() => {
    const values = rows.flatMap((r) => series.flatMap((s) => (typeof r[s.key] === "number" ? [r[s.key] as number] : [])));
    if (reference !== undefined && (!logScale || reference > 0)) values.push(reference);
    if (logScale) {
      const log = buildLogAxis(values);
      if (log) return { ...log, decimals, isLog: true };
    }
    const spread = Math.max(...values) - Math.min(...values) || 1;
    const scale = buildLinearAxis(values, { pad: spread * 0.04 });
    const bounded = max === undefined ? scale : { ...scale, domain: [scale.domain[0], max] as [number, number], ticks: scale.ticks.filter((t) => t <= max) };
    return { ...bounded, isLog: false };
  }, [rows, series, reference, max, logScale, decimals]);

  const yearStarts = rows.flatMap((r, i) => (i > 0 && yearOf(rows[i - 1].date) !== yearOf(r.date) ? [r.date] : []));
  const isLong = yearStarts.length >= LONG_YEARS;

  return (
    <ChartFrame label={label} className={className}>
      <ResponsiveContainer width="100%" height="100%">
        <LineChart data={rows as ChartRow[]} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
          <CartesianGrid {...GRID_PROPS} />
          <XAxis {...SESSION_AXIS_PROPS} minTickGap={28} {...(isLong && { ticks: yearStarts, tickFormatter: yearOf })} />
          <YAxis
            {...Y_AXIS_PROPS}
            scale={axis.isLog ? "log" : "linear"}
            domain={axis.domain}
            ticks={axis.ticks}
            tickFormatter={(v: number) => formatAxisValue(v, axis.decimals, suffix, prefix)}
          />
          {reference !== undefined && (!axis.isLog || reference > 0) && <ReferenceLine y={reference} stroke="var(--border-strong)" />}
          <Tooltip
            cursor={{ stroke: "var(--border-strong)" }}
            content={({ active, payload }) => {
              const row = active ? (payload?.[0]?.payload as ChartRow | undefined) : undefined;
              if (!row) return null;
              return (
                <TooltipBox
                  date={row.date}
                  rows={series.map((s) => ({
                    label: s.name,
                    color: s.color,
                    value: orNoData(row[s.key] as number | null, (v) =>
                      prefix ? formatMoney(v, "USD", false, decimals) : `${formatNumberAR(v, decimals)}${suffix}`
                    ),
                  }))}
                />
              );
            }}
          />
          {series.map((s) => (
            <Line
              key={s.key}
              dataKey={s.key}
              name={s.name}
              stroke={s.color}
              strokeWidth={s.isDashed ? 1.5 : 2}
              strokeDasharray={s.isDashed ? "5 4" : undefined}
              dot={false}
              activeDot={{ r: 4 }}
              isAnimationActive={false}
            />
          ))}
        </LineChart>
      </ResponsiveContainer>
    </ChartFrame>
  );
}

export function ResearchWeightsAreaChart({
  dates,
  assetIds,
  weightSeries,
  name,
}: {
  dates: readonly string[];
  assetIds: readonly string[];
  weightSeries: readonly (readonly number[])[];
  name: string;
}) {
  const rows = useMemo(() => {
    const at = sampleIndexes(dates.length);
    return at.map((i) => ({
      date: dates[i],
      ...Object.fromEntries(assetIds.map((id, a) => [id, (weightSeries[a]?.[i] ?? 0) * 100])),
    })) as ChartRow[];
  }, [dates, assetIds, weightSeries]);
  const yearStarts = rows.flatMap((r, i) => (i > 0 && yearOf(rows[i - 1].date) !== yearOf(r.date) ? [r.date] : []));
  const isLong = yearStarts.length >= LONG_YEARS;

  const colorOf = (id: string, idx: number) => (id === "cash:USD" ? "var(--ink-muted)" : ASSET_COLORS[idx % ASSET_COLORS.length]);

  return (
    <>
      <Legend items={assetIds.map((id, a) => ({ label: labelOf(id), color: colorOf(id, a), mark: "bar" as const }))} />
      <ChartFrame label={`Evolución de pesos de ${name}`} className="min-h-64">
        <ResponsiveContainer width="100%" height="100%">
          <AreaChart data={rows} margin={{ top: 8, right: 8, bottom: 0, left: 0 }} stackOffset="none">
            <CartesianGrid {...GRID_PROPS} />
            <XAxis {...SESSION_AXIS_PROPS} minTickGap={28} {...(isLong && { ticks: yearStarts, tickFormatter: yearOf })} />
            <YAxis {...Y_AXIS_PROPS} domain={[0, 100]} ticks={[0, 25, 50, 75, 100]} tickFormatter={(v: number) => `${v}%`} />
            <Tooltip
              cursor={{ stroke: "var(--border-strong)" }}
              content={({ active, payload }) => {
                const row = active ? (payload?.[0]?.payload as ChartRow | undefined) : undefined;
                if (!row) return null;
                return (
                  <TooltipBox
                    date={row.date}
                    rows={assetIds.map((id, a) => ({
                      label: labelOf(id),
                      color: colorOf(id, a),
                      value: orNoData(row[id] as number | null, (v) => `${formatNumberAR(v, 1)}%`),
                    }))}
                  />
                );
              }}
            />
            {assetIds.map((id, a) => {
              const color = colorOf(id, a);
              return (
                <Area
                  key={id}
                  type="monotone"
                  dataKey={id}
                  stackId="weights"
                  stroke={color}
                  fill={color}
                  fillOpacity={0.45}
                  strokeWidth={1.25}
                  isAnimationActive={false}
                />
              );
            })}
          </AreaChart>
        </ResponsiveContainer>
      </ChartFrame>
    </>
  );
}
