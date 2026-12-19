"use client";

import { useState } from "react";
import { BarChart3 } from "lucide-react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import type { BondHistoryStats, VolumeAnalytics } from "@/types/turbonos";
import { formatNumberAR, formatPct } from "@/lib/format";

interface VolumeViewProps {
  analytics: VolumeAnalytics;
  familyAvgVolume20d?: Record<string, number>;
  /** "reference" cuando el promedio de 20 ruedas son anclas estáticas, no snapshots reales. */
  familyAvgVolumeSource?: "real" | "reference";
  statsByTicker?: Record<string, BondHistoryStats>;
  onSelectBond: (ticker: string) => void;
}

function fmtArsBillions(arsM: number): string {
  return `$${formatNumberAR(arsM / 1000, arsM >= 100_000 ? 0 : 1)} mil M`;
}

function fmtRelVol(current: number, avg: number | null | undefined): string {
  if (!avg || avg <= 0 || current <= 0) return "—";
  return `${formatNumberAR(current / avg, 1)}×`;
}

export function VolumeView({
  analytics,
  familyAvgVolume20d,
  familyAvgVolumeSource = "reference",
  statsByTicker,
  onSelectBond,
}: VolumeViewProps) {
  const familyAvgIsReference = familyAvgVolumeSource !== "real";
  const [includeAl30InTop, setIncludeAl30InTop] = useState(true);

  const chartData = [
    ...analytics.families.map((f) => ({
      label: f.label,
      volumeArsM: Number(f.volumeArsM.toFixed(1)),
      color: f.color,
      sharePct: f.shareExAl30Pct,
    })),
    {
      label: "AL30 (MEP/CCL)",
      volumeArsM: Number(analytics.al30TotalArsM.toFixed(1)),
      color: "#94A3B8",
      sharePct: analytics.al30ShareOfGrandTotalPct,
    },
  ];

  const topRows = analytics.topBonds.filter(
    (r) => includeAl30InTop || !r.isAl30
  );

  return (
    <section aria-label="Volumen operado por familia" className="space-y-4">
      <div className="rounded-xl border border-slate-200/90 bg-white p-4 shadow-[0_1px_2px_rgba(15,23,42,0.03)] sm:p-5 space-y-4">
        <div>
          <h2 className="flex items-center gap-2 text-sm font-bold tracking-tight text-slate-900">
            <BarChart3 className="h-4 w-4 text-[#0F4C81]" />
            Dónde estuvo la plata
          </h2>
          <p className="mt-0.5 text-xs font-medium text-slate-600">
            {analytics.headline}
          </p>
        </div>

        <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
          {/* Tabla por familia + AL30 separado */}
          <div className="overflow-x-auto lg:col-span-5">
            <table className="w-full border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                  <th className="py-2 pr-2 text-left">Familia</th>
                  <th className="py-2 px-2 text-right">Miles de M $</th>
                  <th className="py-2 px-2 text-right">Share</th>
                  <th
                    className="py-2 pl-2 text-right"
                    title={
                      familyAvgIsReference
                        ? "Promedio de referencia estático: todavía no hay 5 ruedas reales guardadas."
                        : "Promedio real de las últimas 20 ruedas guardadas."
                    }
                  >
                    × normal{familyAvgIsReference ? " (ref.)" : ""}
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 font-mono tabular-nums">
                {analytics.families.map((fam) => (
                  <tr key={fam.key}>
                    <td className="py-2 pr-2 font-sans font-semibold text-slate-800">
                      <span className="inline-flex items-center gap-2">
                        <span
                          className="h-2.5 w-2.5 rounded-[3px]"
                          style={{ backgroundColor: fam.color }}
                        />
                        {fam.label}
                      </span>
                    </td>
                    <td className="py-2 px-2 text-right font-bold text-slate-900">
                      {formatNumberAR(fam.volumeArsM / 1000, fam.volumeArsM >= 100_000 ? 0 : 1)}
                    </td>
                    <td className="py-2 px-2 text-right text-slate-500">
                      {formatPct(fam.shareExAl30Pct, 1)}
                    </td>
                    <td className="py-2 pl-2 text-right text-slate-600 font-semibold">
                      {fmtRelVol(fam.volumeArsM, familyAvgVolume20d?.[fam.key])}
                    </td>
                  </tr>
                ))}

                <tr className="border-t-2 border-slate-200 bg-slate-50/70 font-bold text-slate-900">
                  <td className="py-2 pr-2 font-sans">Total (sin AL30)</td>
                  <td className="py-2 px-2 text-right">
                    {formatNumberAR(analytics.totalExAl30ArsM / 1000, 0)}
                  </td>
                  <td className="py-2 px-2 text-right">100,0%</td>
                  <td className="py-2 pl-2 text-right text-slate-400">—</td>
                </tr>

                <tr className="bg-slate-100/70">
                  <td className="py-2 pr-2 font-sans text-slate-700">
                    <span className="inline-flex items-center gap-2 font-semibold">
                      <span className="h-2.5 w-2.5 rounded-[3px] bg-slate-400" />
                      AL30 (dólar)
                    </span>
                    <div className="mt-0.5 pl-4 font-mono text-[10px] text-slate-500">
                      ARS {formatNumberAR(analytics.al30Breakdown.arsM / 1000, 1)} · D{" "}
                      {formatNumberAR(analytics.al30Breakdown.mepM / 1000, 1)} · C{" "}
                      {formatNumberAR(analytics.al30Breakdown.cclM / 1000, 1)}
                    </div>
                  </td>
                  <td className="py-2 px-2 text-right font-bold text-slate-700 align-top">
                    {formatNumberAR(analytics.al30TotalArsM / 1000, 0)}
                  </td>
                  <td className="py-2 px-2 text-right text-[11px] text-slate-500 align-top">
                    {formatPct(analytics.al30ShareOfGrandTotalPct, 1)} tot.
                  </td>
                  <td className="py-2 pl-2 text-right text-slate-600 font-semibold align-top">
                    {fmtRelVol(analytics.al30TotalArsM, familyAvgVolume20d?.AL30)}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>

          {/* Gráfico de barras horizontales */}
          <div className="lg:col-span-7">
            <div className="h-[300px] w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart
                  data={chartData}
                  layout="vertical"
                  margin={{ top: 4, right: 24, left: 16, bottom: 4 }}
                >
                  <CartesianGrid strokeDasharray="3 3" horizontal={false} stroke="#E2E8F0" />
                  <XAxis
                    type="number"
                    tick={{ fontSize: 10, fill: "#64748B", fontFamily: "var(--font-mono)" }}
                    tickLine={false}
                    axisLine={{ stroke: "#CBD5E1" }}
                    tickFormatter={(v: number) => `${Math.round(v / 1000)}k M`}
                  />
                  <YAxis
                    type="category"
                    dataKey="label"
                    width={120}
                    tick={{ fontSize: 11, fill: "#0F172A", fontWeight: 500 }}
                    tickLine={false}
                    axisLine={false}
                  />
                  <Tooltip
                    cursor={{ fill: "#F1F5F9" }}
                    content={({ active, payload }) => {
                      if (!active || !payload || payload.length === 0) return null;
                      const d = payload[0].payload as (typeof chartData)[number];
                      return (
                        <div className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs shadow-md font-mono tabular-nums">
                          <div className="font-sans font-bold text-slate-900">
                            {d.label}
                          </div>
                          <div className="mt-1 text-slate-700">
                            {fmtArsBillions(d.volumeArsM)} ({formatPct(d.sharePct, 1)})
                          </div>
                        </div>
                      );
                    }}
                  />
                  <Bar dataKey="volumeArsM" radius={[0, 4, 4, 0]} barSize={20} isAnimationActive={false}>
                    {chartData.map((entry) => (
                      <Cell key={entry.label} fill={entry.color} fillOpacity={0.9} />
                    ))}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            </div>
            <p className="mt-1 text-center text-[11px] text-slate-400">
              Nota: AL30 se separa explícitamente porque concentra operatoria cambiaria MEP/CCL. Relativo × normal calculado contra promedio de 20 ruedas
              {familyAvgIsReference
                ? " (por ahora es un promedio de referencia, no snapshots reales)."
                : " reales."}
            </p>
          </div>
        </div>
      </div>

      {/* Top bonos más operados */}
      <div className="overflow-x-auto rounded-xl border border-slate-200/90 bg-white shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200/80 px-4 py-3 sm:px-5">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-700">
            Top bonos más operados hoy
          </h3>
          <button
            type="button"
            onClick={() => setIncludeAl30InTop((prev) => !prev)}
            className={`rounded-md border px-2.5 py-1 text-[11px] font-semibold transition-colors cursor-pointer ${
              includeAl30InTop
                ? "border-slate-800 bg-slate-800 text-white"
                : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50"
            }`}
          >
            {includeAl30InTop ? "Con AL30" : "Sin AL30"}
          </button>
        </div>

        <table className="w-full min-w-[740px] border-collapse text-left text-xs">
          <thead>
            <tr className="border-b border-slate-200 bg-slate-50/80 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
              <th className="px-4 py-2.5">Ticker</th>
              <th className="px-2 py-2.5">Familia</th>
              <th className="px-2 py-2.5 text-right">Operado ARS (M)</th>
              <th className="px-2 py-2.5 text-right">Eq. USD (M)</th>
              <th className="px-2 py-2.5 text-right">× normal</th>
              <th className="px-2 py-2.5 text-right">Var. hoy</th>
              <th className="px-4 py-2.5 text-right">Operaciones</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 font-mono tabular-nums">
            {topRows.map((row) => {
              const statKey = row.isAl30 ? "AL30" : row.ticker;
              const avgVol = statsByTicker?.[statKey]?.avgVolume20dArsM ?? null;
              return (
                <tr
                  key={row.ticker}
                  onClick={() => onSelectBond(statKey)}
                  className="cursor-pointer transition-colors hover:bg-slate-50"
                >
                  <td className="px-4 py-2 font-bold text-slate-900">
                    {row.ticker}
                  </td>
                  <td className="px-2 py-2 font-sans text-slate-600">
                    <span className="inline-flex items-center gap-1.5">
                      <span
                        className="h-2 w-2 rounded-full"
                        style={{ backgroundColor: row.color }}
                      />
                      {row.familyLabel}
                    </span>
                  </td>
                  <td className="px-2 py-2 text-right font-bold text-slate-900">
                    ${formatNumberAR(row.volumeArsM, 0)} M
                  </td>
                  <td className="px-2 py-2 text-right text-slate-600">
                    {row.volumeUsdM !== null
                      ? `US$${formatNumberAR(row.volumeUsdM, 1)} M`
                      : "—"}
                  </td>
                  <td className="px-2 py-2 text-right font-semibold text-slate-700">
                    {fmtRelVol(row.volumeArsM, avgVol)}
                  </td>
                  <td
                    className={`px-2 py-2 text-right font-semibold ${
                      (row.pctChange ?? 0) > 0
                        ? "text-emerald-700"
                        : (row.pctChange ?? 0) < 0
                          ? "text-rose-700"
                          : "text-slate-500"
                    }`}
                  >
                    {row.pctChange !== null ? formatPct(row.pctChange, 2, true) : "—"}
                  </td>
                  <td className="px-4 py-2 text-right text-slate-500">
                    {row.operationsCount !== null
                      ? new Intl.NumberFormat("es-AR").format(row.operationsCount)
                      : "—"}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}
