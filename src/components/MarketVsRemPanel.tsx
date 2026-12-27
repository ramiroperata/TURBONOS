"use client";

import { useMemo, useState } from "react";
import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { buildLinearAxis } from "@/lib/axisTicks";
import { formatDateAR, formatMonthLabel, formatNumberAR, formatPct } from "@/lib/format";
import type { MonthlyMacroPoint, RemDefaults } from "@/types/turbonos";
import { InfoTip } from "./InfoTip";

export type MacroSeries = "inflation" | "deval" | "tamar";

const SERIES: Record<
  MacroSeries,
  { label: string; unit: string; decimals: number; pick: (m: MonthlyMacroPoint) => number; source: string }
> = {
  inflation: {
    label: "Inflación",
    unit: "% mensual",
    decimals: 2,
    pick: (m) => m.inflationMonthlyPct,
    source: "Mercado: inflación que iguala un bono CER con una letra a tasa fija del mismo plazo.",
  },
  deval: {
    label: "Dólar oficial",
    unit: "% mensual",
    decimals: 2,
    pick: (m) => m.devalMonthlyPct,
    source: "Mercado: suba mensual del A3500 implícita en los futuros o en los dólar linked, según tu configuración.",
  },
  tamar: {
    label: "TAMAR",
    unit: "TNA %",
    decimals: 1,
    pick: (m) => m.tamarTNA,
    source: "Mercado: TAMAR implícita en la curva de tasa fija.",
  },
};

/** Lo que descuentan los precios contra lo que esperan los analistas del REM, mes por mes. */
export function MarketVsRemPanel({
  initial,
  market,
  rem,
}: {
  initial: MacroSeries;
  market: MonthlyMacroPoint[];
  rem: RemDefaults;
}) {
  const [series, setSeries] = useState<MacroSeries>(initial);
  const cfg = SERIES[series];
  const rows = useMemo(() => {
    const byMonth = new Map(rem.monthly.map((m) => [m.month, m]));
    return market.flatMap((m) => {
      const r = byMonth.get(m.month);
      return r ? [{ month: m.month, market: SERIES[series].pick(m), rem: SERIES[series].pick(r) }] : [];
    });
  }, [market, rem.monthly, series]);
  const axis = useMemo(() => buildLinearAxis(rows.flatMap((r) => [r.market, r.rem]), { pad: 0.1 }), [rows]);
  if (rows.length === 0) return null;
  const pct = (v: number, sign = false) => formatPct(v, cfg.decimals, sign);

  return (
    <section className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-panel)] p-4 shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-[0.6875rem] text-[var(--ink-muted)]">
        <div className="flex items-center gap-0.5">
          <h3 className="font-semibold uppercase tracking-wider text-[var(--ink-secondary)]">
            Mes a mes: mercado contra REM ({cfg.unit})
          </h3>
          <InfoTip label="Mercado contra REM">
            {cfg.source} REM: mediana de los analistas que releva el BCRA
            {rem.remSurveyDate ? `, encuesta del ${formatDateAR(rem.remSurveyDate)}` : ""}. La diferencia incluye primas de
            riesgo y liquidez: no es un pronóstico.
          </InfoTip>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <span className="inline-flex items-center gap-1.5">
            <span className="h-0.5 w-3.5 bg-[var(--data-series-1)]" />
            Mercado
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-3.5 border-t-2 border-dashed border-[var(--data-series-2)]" />
            REM
          </span>
          <div
            role="group"
            aria-label="Variable"
            className="inline-flex rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-subtle)] p-0.5"
          >
            {(Object.keys(SERIES) as MacroSeries[]).map((k) => (
              <button
                key={k}
                type="button"
                aria-pressed={series === k}
                onClick={() => setSeries(k)}
                className={`cursor-pointer rounded-md px-2 py-0.5 font-semibold ${
                  series === k
                    ? "bg-[var(--surface-panel)] text-[var(--ink-primary)] shadow-xs"
                    : "text-[var(--ink-muted)]"
                }`}
              >
                {SERIES[k].label}
              </button>
            ))}
          </div>
        </div>
      </div>

      <div className="h-[12.5rem] w-full">
        <ResponsiveContainer width="100%" height="100%">
          <LineChart data={rows} margin={{ top: 8, right: 24, left: -3, bottom: 2 }}>
            <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="var(--border-hairline)" />
            <XAxis
              dataKey="month"
              tickFormatter={formatMonthLabel}
              minTickGap={16}
              tick={{ fontSize: "0.625rem", fill: "var(--ink-muted)", fontFamily: "var(--font-mono)" }}
              tickLine={false}
              axisLine={{ stroke: "var(--border-strong)" }}
            />
            <YAxis
              domain={axis.domain}
              ticks={axis.ticks}
              tick={{ fontSize: "0.625rem", fill: "var(--ink-muted)", fontFamily: "var(--font-mono)" }}
              tickLine={false}
              axisLine={false}
              tickFormatter={(v: number) => `${formatNumberAR(v, axis.decimals)}%`}
            />
            <Tooltip
              content={({ active, payload }) => {
                if (!active || !payload?.length) return null;
                const r = payload[0].payload as (typeof rows)[number];
                return (
                  <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-panel)] px-3 py-2 font-mono text-xs tabular-nums shadow-md">
                    <div className="mb-1 font-semibold text-[var(--ink-primary)]">{formatMonthLabel(r.month)}</div>
                    <div className="text-[var(--ink-secondary)]">Mercado {pct(r.market)}</div>
                    <div className="text-[var(--ink-secondary)]">REM {pct(r.rem)}</div>
                  </div>
                );
              }}
            />
            <Line type="linear" dataKey="market" stroke="var(--data-series-1)" strokeWidth={2} dot={{ r: 2.5 }} isAnimationActive={false} />
            <Line
              type="linear"
              dataKey="rem"
              stroke="var(--data-series-2)"
              strokeWidth={2}
              strokeDasharray="4 3"
              dot={{ r: 2.5, strokeDasharray: "0" }}
              isAnimationActive={false}
            />
          </LineChart>
        </ResponsiveContainer>
      </div>

      <div className="mt-2 overflow-x-auto">
        <table className="w-full min-w-[45rem] border-collapse text-right font-mono text-[0.6875rem] tabular-nums">
          <thead>
            <tr className="border-b border-[var(--border-hairline)] text-[0.625rem] text-[var(--ink-muted)]">
              <th className="py-1.5 pr-2 text-left font-sans font-semibold">{cfg.label}</th>
              {rows.map((r) => (
                <th key={r.month} className="px-1.5 py-1.5 font-medium">
                  {formatMonthLabel(r.month)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {(
              [
                ["Mercado", (r) => pct(r.market)],
                ["REM", (r) => pct(r.rem)],
                ["Diferencia", (r) => pct(r.market - r.rem, true)],
              ] as Array<[string, (r: (typeof rows)[number]) => string]>
            ).map(([label, cell]) => (
              <tr key={label} className="border-b border-[var(--border-hairline)] last:border-0">
                <td className="py-1.5 pr-2 text-left font-sans text-[var(--ink-secondary)]">{label}</td>
                {rows.map((r) => (
                  <td key={r.month} className="px-1.5 py-1.5 text-[var(--ink-primary)]">
                    {cell(r)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
