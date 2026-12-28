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
import { formatAxisCompact, formatDateAR, formatNumberAR, formatPct } from "@/lib/format";
import { emptyPricesText, type PriceStatus } from "@/lib/priceStatus";
import { DataTableBox, DESKTOP_CELL, PHONE_CELL, PINNED_CELL } from "./dataTable";
import { InfoTip } from "./InfoTip";
import { OPTION_ON } from "./segmented";

interface VolumeViewProps {
  analytics: VolumeAnalytics;
  familyAvgVolume20d?: Record<string, number>;
  /** "reference" cuando el promedio de 20 ruedas son anclas estáticas, no snapshots reales. */
  familyAvgVolumeSource?: "real" | "reference";
  statsByTicker?: Record<string, BondHistoryStats>;
  onSelectBond: (ticker: string) => void;
  priceStatus: PriceStatus;
  /** La rueda de los precios, para decir de cuál falta el operado. */
  sessionISO: string;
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
  priceStatus,
  sessionISO,
}: VolumeViewProps) {
  // Si no se operó nada en ninguna familia, lo que falta es el dato: un cero en cada una diría otra cosa.
  const hasVolume = analytics.grandTotalArsM > 0;
  const missingText = emptyPricesText(priceStatus, `Sin dato de lo operado en la rueda del ${formatDateAR(sessionISO)}.`);
  const inThousands = (arsM: number, decimals: number) => (hasVolume ? formatNumberAR(arsM / 1000, decimals) : "—");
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
      color: "var(--ink-muted)",
      sharePct: analytics.al30ShareOfGrandTotalPct,
    },
  ];

  const topRows = analytics.topBonds.filter(
    (r) => includeAl30InTop || !r.isAl30
  );

  return (
    <section aria-label="Volumen operado por familia" className="space-y-4">
      <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-panel)] p-4 shadow-[0_1px_2px_rgba(15,23,42,0.03)] sm:p-5 space-y-4">
        <div>
          <div className="flex items-center gap-0.5">
            <h2 className="flex items-center gap-2 text-sm font-bold tracking-tight text-[var(--ink-primary)]">
              <BarChart3 className="h-4 w-4 text-[var(--brand-accent)]" />
              Dónde estuvo la plata
            </h2>
            <InfoTip label="Dónde estuvo la plata">
              Nota: AL30 se separa explícitamente porque concentra operatoria cambiaria MEP/CCL.
              {familyAvgIsReference
                ? " La comparación contra un día normal aparece cuando haya 5 ruedas guardadas."
                : " Relativo × normal: contra el promedio real de las últimas 20 ruedas."}
            </InfoTip>
          </div>
          <p className="mt-0.5 text-xs font-medium text-[var(--ink-secondary)]">
            {hasVolume ? analytics.headline : missingText}
          </p>
        </div>

        <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
          {/* Tabla por familia + AL30 separado */}
          <div className="overflow-x-auto lg:col-span-5">
            <table className="w-full border-collapse text-xs">
              <thead>
                <tr className="border-b border-[var(--border-hairline)] text-[0.625rem] font-semibold uppercase tracking-wider text-[var(--ink-muted)]">
                  <th className="py-2 pr-2 text-left">Familia</th>
                  <th className="py-2 px-2 text-right">Miles de M $</th>
                  <th className="py-2 px-2 text-right">Share</th>
                  {!familyAvgIsReference && (
                    <th className="py-2 pl-2 text-right" title="Contra el promedio real de las últimas 20 ruedas guardadas.">
                      × normal
                    </th>
                  )}
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-hairline)] font-mono tabular-nums">
                {analytics.families.map((fam) => (
                  <tr key={fam.key}>
                    <td className="py-2 pr-2 font-sans font-semibold text-[var(--ink-primary)]">
                      <span className="inline-flex items-center gap-2">
                        <span
                          className="h-2.5 w-2.5 rounded-[3px]"
                          style={{ backgroundColor: fam.color }}
                        />
                        {fam.label}
                      </span>
                    </td>
                    <td className="py-2 px-2 text-right font-bold text-[var(--ink-primary)]">
                      {inThousands(fam.volumeArsM, fam.volumeArsM >= 100_000 ? 0 : 1)}
                    </td>
                    <td className="py-2 px-2 text-right text-[var(--ink-muted)]">
                      {formatPct(hasVolume ? fam.shareExAl30Pct : null, 1)}
                    </td>
                    {!familyAvgIsReference && (
                      <td className="py-2 pl-2 text-right text-[var(--ink-secondary)] font-semibold">
                        {fmtRelVol(fam.volumeArsM, familyAvgVolume20d?.[fam.key])}
                      </td>
                    )}
                  </tr>
                ))}

                <tr className="border-t-2 border-[var(--border-hairline)] bg-[var(--surface-subtle)] font-bold text-[var(--ink-primary)]">
                  <td className="py-2 pr-2 font-sans">Total (sin AL30)</td>
                  <td className="py-2 px-2 text-right">
                    {inThousands(analytics.totalExAl30ArsM, 0)}
                  </td>
                  <td className="py-2 px-2 text-right">{analytics.totalExAl30ArsM > 0 ? "100,0%" : "—"}</td>
                  {!familyAvgIsReference && <td className="py-2 pl-2 text-right text-[var(--ink-muted)]">—</td>}
                </tr>

                <tr className="bg-[var(--surface-muted)]">
                  <td className="py-2 pr-2 font-sans text-[var(--ink-secondary)]">
                    <span className="inline-flex items-center gap-2 font-semibold">
                      <span className="h-2.5 w-2.5 rounded-[3px] bg-[var(--ink-muted)]" />
                      AL30 (dólar)
                    </span>
                    <div className="mt-0.5 pl-4 font-mono text-[0.625rem] text-[var(--ink-muted)]">
                      ARS {inThousands(analytics.al30Breakdown.arsM, 1)} · D {inThousands(analytics.al30Breakdown.mepM, 1)} · C{" "}
                      {inThousands(analytics.al30Breakdown.cclM, 1)}
                    </div>
                  </td>
                  <td className="py-2 px-2 text-right font-bold text-[var(--ink-secondary)] align-top">
                    {inThousands(analytics.al30TotalArsM, 0)}
                  </td>
                  <td className="py-2 px-2 text-right text-[0.6875rem] text-[var(--ink-muted)] align-top">
                    {hasVolume ? `${formatPct(analytics.al30ShareOfGrandTotalPct, 1)} tot.` : "—"}
                  </td>
                  {!familyAvgIsReference && (
                    <td className="py-2 pl-2 text-right text-[var(--ink-secondary)] font-semibold align-top">
                      {fmtRelVol(analytics.al30TotalArsM, familyAvgVolume20d?.AL30)}
                    </td>
                  )}
                </tr>
              </tbody>
            </table>
          </div>

          {/* Gráfico de barras horizontales */}
          <div className="lg:col-span-7">
            <div className="h-[18.75rem] w-full">
              {hasVolume ? (
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart
                    data={chartData}
                    layout="vertical"
                    margin={{ top: 4, right: 24, left: 16, bottom: 4 }}
                  >
                    <CartesianGrid strokeDasharray="3 3" horizontal={false} stroke="var(--border-hairline)" />
                    <XAxis
                      type="number"
                      tick={{ fontSize: "0.625rem", fill: "var(--ink-muted)", fontFamily: "var(--font-mono)" }}
                      tickLine={false}
                      axisLine={{ stroke: "var(--border-strong)" }}
                      tickFormatter={(v: number) => formatAxisCompact(v * 1_000_000, { prefix: "$" })}
                    />
                    <YAxis
                      type="category"
                      dataKey="label"
                      width={132}
                      tick={{ fontSize: "0.6875rem", fill: "var(--ink-primary)", fontWeight: 500 }}
                      tickLine={false}
                      axisLine={false}
                    />
                    <Tooltip
                      cursor={{ fill: "var(--surface-subtle)" }}
                      content={({ active, payload }) => {
                        if (!active || !payload || payload.length === 0) return null;
                        const d = payload[0].payload as (typeof chartData)[number];
                        return (
                          <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-panel)] px-3 py-2 text-xs shadow-md font-mono tabular-nums">
                            <div className="font-sans font-bold text-[var(--ink-primary)]">
                              {d.label}
                            </div>
                            <div className="mt-1 text-[var(--ink-secondary)]">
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
              ) : (
                <p className="flex h-full items-center justify-center rounded-lg border border-dashed border-[var(--border-hairline)] px-3 text-center text-xs text-[var(--ink-secondary)]">
                  {missingText}
                </p>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Top bonos más operados */}
      <div className="overflow-clip rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-panel)] shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-hairline)] px-4 py-3 sm:px-5">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--ink-secondary)]">
            Top bonos más operados
          </h3>
          <button
            type="button"
            onClick={() => setIncludeAl30InTop((prev) => !prev)}
            className={`rounded-md border px-2.5 py-1 text-[0.6875rem] font-semibold transition-colors cursor-pointer ${
              includeAl30InTop
                ? OPTION_ON
                : "border-[var(--border-hairline)] bg-[var(--surface-panel)] text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)]"
            }`}
          >
            {includeAl30InTop ? "Con AL30" : "Sin AL30"}
          </button>
        </div>

        <DataTableBox>
          <table className={`w-full border-collapse md:min-w-[46.25rem] ${topRows.length > 0 ? "max-md:min-w-[30rem]" : ""} text-left text-xs`}>
            <thead>
              <tr className="border-b border-[var(--border-hairline)] bg-[var(--surface-subtle)] text-[0.625rem] font-semibold uppercase tracking-wider text-[var(--ink-muted)]">
                <th data-corner className="px-4 py-2.5 max-md:left-0">Ticker</th>
                <th className={`px-2 py-2.5 ${DESKTOP_CELL}`}>Familia</th>
                <th className="px-2 py-2.5 text-right">Operado ARS (M)</th>
                <th className="px-2 py-2.5 text-right">Eq. USD (M)</th>
                {!familyAvgIsReference && <th className="px-2 py-2.5 text-right">× normal</th>}
                <th className="px-2 py-2.5 text-right">Var. hoy</th>
                <th className="px-4 py-2.5 text-right">Operaciones</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border-hairline)] font-mono tabular-nums">
              {topRows.length === 0 && (
                <tr>
                  <td colSpan={familyAvgIsReference ? 6 : 7} className="px-4 py-8 text-center font-sans text-[var(--ink-secondary)]">
                    {hasVolume ? "Sin otros bonos operados." : missingText}
                  </td>
                </tr>
              )}
              {topRows.map((row) => {
                const statKey = row.isAl30 ? "AL30" : row.ticker;
                const avgVol = statsByTicker?.[statKey]?.avgVolume20dArsM ?? null;
                const familyName = (
                  <span className="inline-flex items-center gap-1.5 font-sans text-[var(--ink-secondary)]">
                    <span className="h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: row.color }} />
                    {row.familyLabel}
                  </span>
                );
                return (
                  <tr
                    key={row.ticker}
                    onClick={() => onSelectBond(statKey)}
                    className="group cursor-pointer hover:bg-[var(--surface-hover)]"
                  >
                    <td className={`px-4 py-2 font-bold text-[var(--ink-primary)] ${PINNED_CELL}`}>
                      {row.ticker}
                      <span className={`block text-[0.6875rem] font-normal ${PHONE_CELL}`}>{familyName}</span>
                    </td>
                    <td className={`px-2 py-2 ${DESKTOP_CELL}`}>{familyName}</td>
                    <td className="whitespace-nowrap px-2 py-2 text-right font-bold text-[var(--ink-primary)]">
                      ${formatNumberAR(row.volumeArsM, 0)} M
                    </td>
                    <td className="whitespace-nowrap px-2 py-2 text-right text-[var(--ink-secondary)]">
                      {row.volumeUsdM !== null
                        ? `US$${formatNumberAR(row.volumeUsdM, 1)} M`
                        : "—"}
                    </td>
                    {!familyAvgIsReference && (
                      <td className="whitespace-nowrap px-2 py-2 text-right font-semibold text-[var(--ink-secondary)]">
                        {fmtRelVol(row.volumeArsM, avgVol)}
                      </td>
                    )}
                    <td
                      className={`px-2 py-2 text-right font-semibold ${
                        (row.pctChange ?? 0) > 0
                          ? "text-[var(--signal-pos)]"
                          : (row.pctChange ?? 0) < 0
                            ? "text-[var(--signal-neg)]"
                            : "text-[var(--ink-muted)]"
                      }`}
                    >
                      {row.pctChange !== null ? formatPct(row.pctChange, 2, true) : "—"}
                    </td>
                    <td className="px-4 py-2 text-right text-[var(--ink-muted)]">
                      {row.operationsCount !== null
                        ? new Intl.NumberFormat("es-AR").format(row.operationsCount)
                        : "—"}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </DataTableBox>
      </div>
    </section>
  );
}
