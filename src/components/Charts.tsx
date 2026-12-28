"use client";

import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ComposedChart,
  Line,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import type { BondValuation, MonthlyMacroPoint } from "@/types/turbonos";
import { formatMoney, formatMonthLabel, formatNumberAR, formatPct, formatShortDateAR, formatAxisCompact } from "@/lib/format";

interface MacroCurveChartProps {
  monthly: MonthlyMacroPoint[];
  discountRateTNA: number;
}

/**
 * Curva combinada del Escenario Global:
 * - Barras: Inflación mensual proyectada (%) — eje izquierdo
 * - Línea discontinua ámbar: Devaluación mensual A3500 (%) — eje izquierdo
 * - Línea azul: TAMAR proyectada (TNA %) — eje derecho
 * - Línea punteada: Tasa de Descuento ARS (TNA %)
 */
export function MacroCurveChart({
  monthly,
  discountRateTNA,
}: MacroCurveChartProps) {
  const data = monthly.map((pt) => ({
    month: pt.month,
    label: formatMonthLabel(pt.month),
    inflationMonthlyPct: pt.inflationMonthlyPct,
    devalMonthlyPct: pt.devalMonthlyPct,
    tamarTNA: pt.tamarTNA,
  }));

  const tamarValues = monthly.map((m) => m.tamarTNA);
  const minRate = Math.floor(Math.min(...tamarValues, discountRateTNA) - 3);
  const maxRate = Math.ceil(Math.max(...tamarValues, discountRateTNA) + 3);

  return (
    <div className="h-[12.5rem] w-full">
      <ResponsiveContainer width="100%" height="100%">
        <ComposedChart
          data={data}
          margin={{ top: 10, right: 12, left: -7, bottom: 0 }}
        >
          <CartesianGrid
            strokeDasharray="3 3"
            vertical={false}
            stroke="var(--border-hairline)"
          />
          <XAxis
            dataKey="label"
            tick={{ fontSize: "0.6875rem", fill: "var(--ink-muted)", fontFamily: "var(--font-mono)" }}
            tickLine={false}
            axisLine={{ stroke: "var(--border-strong)" }}
          />
          <YAxis
            yAxisId="left"
            tick={{ fontSize: "0.6875rem", fill: "var(--data-series-3)", fontFamily: "var(--font-mono)" }}
            tickLine={false}
            axisLine={false}
            tickFormatter={(v: number) => `${formatNumberAR(v, 1)}%`}
            domain={[0, "auto"]}
          />
          <YAxis
            yAxisId="right"
            orientation="right"
            tick={{ fontSize: "0.6875rem", fill: "var(--brand-accent)", fontFamily: "var(--font-mono)" }}
            tickLine={false}
            axisLine={false}
            tickFormatter={(v: number) => `${Math.round(v)}%`}
            domain={[Math.max(0, minRate), maxRate]}
          />
          <Tooltip
            content={({ active, payload, label }) => {
              if (!active || !payload || payload.length === 0) return null;
              const inf = payload.find((p) => p.dataKey === "inflationMonthlyPct");
              const deval = payload.find((p) => p.dataKey === "devalMonthlyPct");
              const tamar = payload.find((p) => p.dataKey === "tamarTNA");
              return (
                <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-panel)] px-3 py-2 text-xs shadow-md">
                  <div className="font-mono font-semibold text-[var(--ink-primary)]">
                    {label}
                  </div>
                  <div className="mt-1 space-y-0.5 font-mono tabular-nums">
                    {inf && typeof inf.value === "number" && (
                      <div className="flex items-center justify-between gap-4 text-[var(--ink-primary)]">
                        <span>IPC mensual</span>
                        <span className="font-semibold">
                          {formatPct(inf.value, 2)}
                        </span>
                      </div>
                    )}
                    {deval && typeof deval.value === "number" && (
                      <div className="flex items-center justify-between gap-4 text-[var(--data-series-2)]">
                        <span>Deval. A3500</span>
                        <span className="font-semibold">
                          {formatPct(deval.value, 2)}
                        </span>
                      </div>
                    )}
                    {tamar && typeof tamar.value === "number" && (
                      <div className="flex items-center justify-between gap-4 text-[var(--brand-accent)]">
                        <span>TAMAR TNA</span>
                        <span className="font-semibold">
                          {formatPct(tamar.value, 2)}
                        </span>
                      </div>
                    )}
                    <div className="flex items-center justify-between gap-4 border-t border-[var(--border-hairline)] pt-1 text-[var(--ink-secondary)]">
                      <span>Desc. ARS TNA</span>
                      <span className="font-semibold">
                        {formatPct(discountRateTNA, 2)}
                      </span>
                    </div>
                  </div>
                </div>
              );
            }}
          />
          <ReferenceLine
            yAxisId="right"
            y={discountRateTNA}
            stroke="var(--ink-muted)"
            strokeDasharray="3 4"
            strokeWidth={1.25}
          />
          <Bar
            yAxisId="left"
            dataKey="inflationMonthlyPct"
            name="Inflación mensual (%)"
            fill="var(--data-series-3)"
            fillOpacity={0.28}
            stroke="var(--data-series-3)"
            strokeWidth={1}
            radius={[3, 3, 0, 0]}
            maxBarSize={26}
            isAnimationActive={false}
          />
          <Line
            yAxisId="left"
            type="monotone"
            dataKey="devalMonthlyPct"
            name="Deval. A3500 (%)"
            stroke="var(--data-series-2)"
            strokeWidth={1.75}
            strokeDasharray="4 3"
            dot={{ r: 2.5, fill: "var(--surface-panel)", stroke: "var(--data-series-2)", strokeWidth: 1.5 }}
            isAnimationActive={false}
          />
          <Line
            yAxisId="right"
            type="monotone"
            dataKey="tamarTNA"
            name="TAMAR (TNA %)"
            stroke="var(--brand-accent)"
            strokeWidth={2.25}
            dot={{ r: 3, fill: "var(--surface-panel)", stroke: "var(--brand-accent)", strokeWidth: 2 }}
            activeDot={{ r: 5, fill: "var(--brand-accent)" }}
            isAnimationActive={false}
          />
        </ComposedChart>
      </ResponsiveContainer>
    </div>
  );
}

interface UpsideComparisonChartProps {
  valuations: BondValuation[];
  onSelectBond: (ticker: string) => void;
}

/**
 * Comparativa visual Top 6 Longs (VP > Ask, derecha/verde) vs Top 6 Shorts (Bid > VP, izquierda/rojo).
 */
export function UpsideComparisonChart({
  valuations,
  onSelectBond,
}: UpsideComparisonChartProps) {
  const topLongs = valuations
    .filter((v) => v.isExecutableArbitrage && v.longEdgePct !== null)
    .sort((a, b) => (b.longEdgePct ?? 0) - (a.longEdgePct ?? 0))
    .slice(0, 6)
    .map((v) => ({
      ticker: v.bond.ticker,
      displayTicker: v.quoteTicker,
      type: v.bond.type,
      currency: v.displayCurrency,
      side: "LONG" as const,
      signedEdgePct: Number((v.longEdgePct ?? 0).toFixed(2)),
      edgePct: Number((v.longEdgePct ?? 0).toFixed(2)),
      bid: v.quote?.bid ?? null,
      ask: v.quote?.ask ?? null,
      presentValue: v.presentValue,
      longEdge: v.longEdge,
      shortEdge: v.shortEdge,
    }));

  const topShorts = valuations
    .filter((v) => v.isExecutableShort && v.shortEdgePct !== null)
    .sort((a, b) => (b.shortEdgePct ?? 0) - (a.shortEdgePct ?? 0))
    .slice(0, 6)
    .map((v) => ({
      ticker: v.bond.ticker,
      displayTicker: v.quoteTicker,
      type: v.bond.type,
      currency: v.displayCurrency,
      side: "SHORT" as const,
      signedEdgePct: -Number((v.shortEdgePct ?? 0).toFixed(2)),
      edgePct: Number((v.shortEdgePct ?? 0).toFixed(2)),
      bid: v.quote?.bid ?? null,
      ask: v.quote?.ask ?? null,
      presentValue: v.presentValue,
      longEdge: v.longEdge,
      shortEdge: v.shortEdge,
    }));

  const data = [...topLongs, ...topShorts.reverse()];

  if (data.length === 0) {
    return (
      <div className="flex h-[10.625rem] items-center justify-center text-xs text-[var(--ink-muted)]">
        No hay oportunidades ejecutables (VP &gt; Ask o Bid &gt; VP) en el escenario actual.
      </div>
    );
  }

  const height = Math.max(200, data.length * 28 + 32);

  return (
    <div style={{ height }} className="w-full">
      <ResponsiveContainer width="100%" height="100%">
        <BarChart
          data={data}
          layout="vertical"
          margin={{ top: 4, right: 28, left: 8, bottom: 4 }}
        >
          <CartesianGrid
            strokeDasharray="3 3"
            horizontal={false}
            stroke="var(--border-hairline)"
          />
          <XAxis
            type="number"
            tick={{ fontSize: "0.6875rem", fill: "var(--ink-muted)", fontFamily: "var(--font-mono)" }}
            tickLine={false}
            axisLine={{ stroke: "var(--border-strong)" }}
            tickFormatter={(v: number) =>
              v < 0 ? `Short ${formatNumberAR(Math.abs(v), 1)}%` : `${formatNumberAR(v, 1)}%`
            }
          />
          <YAxis
            type="category"
            dataKey="displayTicker"
            width={75}
            tick={{
              fontSize: "0.6875rem",
              fontWeight: 600,
              fill: "var(--ink-primary)",
              fontFamily: "var(--font-mono)",
            }}
            tickLine={false}
            axisLine={false}
          />
          <ReferenceLine x={0} stroke="var(--ink-muted)" strokeWidth={1.25} />
          <Tooltip
            cursor={{ fill: "var(--surface-subtle)" }}
            content={({ active, payload }) => {
              if (!active || !payload || payload.length === 0) return null;
              const row = payload[0].payload as (typeof data)[number];
              return (
                <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-panel)] px-3 py-2 text-xs shadow-md">
                  <div className="flex items-center justify-between gap-3">
                    <span className="font-mono font-bold text-[var(--ink-primary)]">
                      {row.displayTicker}
                    </span>
                    <span
                      className={`rounded px-1.5 py-0.5 font-mono text-[0.625rem] font-bold ${
                        row.side === "LONG"
                          ? "bg-[var(--signal-pos)] text-[var(--signal-ink-on)]"
                          : "bg-[var(--signal-neg)] text-[var(--signal-ink-on)]"
                      }`}
                    >
                      {row.side}
                    </span>
                  </div>
                  <div className="mt-1.5 space-y-0.5 font-mono tabular-nums">
                    <div className="flex justify-between gap-4 text-[var(--ink-secondary)]">
                      <span>Bid</span>
                      <span>{formatMoney(row.bid, row.currency)}</span>
                    </div>
                    <div className="flex justify-between gap-4 text-[var(--ink-secondary)]">
                      <span>Ask</span>
                      <span>{formatMoney(row.ask, row.currency)}</span>
                    </div>
                    <div className="flex justify-between gap-4 text-[var(--ink-primary)]">
                      <span>Valor Presente</span>
                      <span className="font-semibold">
                        {formatMoney(row.presentValue, row.currency)}
                      </span>
                    </div>
                    <div
                      className={`flex justify-between gap-4 border-t border-[var(--border-hairline)] pt-1 font-semibold ${
                        row.side === "LONG" ? "text-[var(--signal-pos)]" : "text-[var(--signal-neg)]"
                      }`}
                    >
                      <span>{row.side === "LONG" ? "Long Edge" : "Short Edge"}</span>
                      <span>
                        {formatPct(row.edgePct, 2, true)} (
                        {formatMoney(
                          row.side === "LONG" ? row.longEdge : row.shortEdge,
                          row.currency,
                          true
                        )}
                        )
                      </span>
                    </div>
                  </div>
                </div>
              );
            }}
          />
          <Bar
            dataKey="signedEdgePct"
            radius={[4, 4, 4, 4]}
            barSize={20}
            isAnimationActive={false}
            className="cursor-pointer"
            onClick={(entry) => {
              const payload = entry?.payload as { ticker?: string } | undefined;
              if (payload?.ticker) {
                onSelectBond(payload.ticker);
              }
            }}
          >
            {data.map((entry) => (
              <Cell
                key={`${entry.side}-${entry.ticker}`}
                fill={entry.side === "LONG" ? "var(--signal-pos)" : "var(--signal-neg)"}
                fillOpacity={0.88}
              />
            ))}
          </Bar>
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

interface BondFlowsChartProps {
  valuation: BondValuation;
}

/**
 * Gráfico de barras apiladas de flujos proyectados fecha por fecha dentro del Drawer,
 * diferenciando Amortización y Cupón / Interés y respetando moneda (ARS / USD).
 */
export function BondFlowsChart({ valuation }: BondFlowsChartProps) {
  const currency = valuation.displayCurrency;
  const flowData = valuation.projectedFlows.map((f) => ({
    dateLabel: formatShortDateAR(f.date),
    daysFromSettlement: f.daysFromSettlement,
    nominalPrincipal: Number(f.nominalPrincipal.toFixed(2)),
    nominalCoupon: Number(f.nominalCoupon.toFixed(2)),
    nominalAmount: Number(f.nominalAmount.toFixed(2)),
    presentValue: Number(f.presentValue.toFixed(2)),
  }));

  const hasCoupon = flowData.some((f) => f.nominalCoupon > 0.005);
  const axisPrefix = currency === "USD" ? "US$" : "$";

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2 text-[0.6875rem] text-[var(--ink-muted)]">
        <span className="font-medium text-[var(--ink-secondary)]">
          Flujos Proyectados por fecha (c/ 100 VN · {currency})
        </span>
        <div className="flex items-center gap-3">
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-xs bg-[var(--brand-accent)]" />
            Amortización
          </span>
          {hasCoupon && (
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-xs bg-[var(--data-series-3)]" />
              Cupón / Interés
            </span>
          )}
        </div>
      </div>

      <div className="h-[10.9375rem] w-full">
        <ResponsiveContainer width="100%" height="100%">
          <BarChart
            data={flowData}
            margin={{ top: 8, right: 12, left: 4, bottom: 0 }}
          >
            <CartesianGrid
              strokeDasharray="3 3"
              vertical={false}
              stroke="var(--border-hairline)"
            />
            <XAxis
              dataKey="dateLabel"
              tick={{
                fontSize: "0.625rem",
                fill: "var(--ink-secondary)",
                fontFamily: "var(--font-mono)",
              }}
              tickLine={false}
              axisLine={{ stroke: "var(--border-strong)" }}
            />
            <YAxis
              tick={{
                fontSize: "0.625rem",
                fill: "var(--ink-muted)",
                fontFamily: "var(--font-mono)",
              }}
              tickLine={false}
              axisLine={false}
              tickFormatter={(v: number) => formatAxisCompact(v, { prefix: axisPrefix })}
            />
            <Tooltip
              cursor={{ fill: "var(--surface-subtle)" }}
              content={({ active, payload }) => {
                if (!active || !payload || payload.length === 0) return null;
                const row = payload[0].payload as (typeof flowData)[number];
                return (
                  <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-panel)] px-3 py-2 text-xs shadow-md">
                    <div className="flex items-center justify-between gap-4 border-b border-[var(--border-hairline)] pb-1">
                      <span className="font-mono font-bold text-[var(--ink-primary)]">
                        {row.dateLabel}
                      </span>
                      <span className="font-mono text-[0.625rem] text-[var(--ink-muted)]">
                        {row.daysFromSettlement} d (T+1)
                      </span>
                    </div>
                    <div className="mt-1.5 space-y-0.5 font-mono tabular-nums">
                      <div className="flex items-center justify-between gap-5 text-[var(--brand-accent)]">
                        <span>Amortización</span>
                        <span className="font-semibold">
                          {formatMoney(row.nominalPrincipal, currency)}
                        </span>
                      </div>
                      {hasCoupon && (
                        <div className="flex items-center justify-between gap-5 text-[var(--ink-primary)]">
                          <span>Cupón / Int.</span>
                          <span className="font-semibold">
                            {formatMoney(row.nominalCoupon, currency)}
                          </span>
                        </div>
                      )}
                      <div className="flex items-center justify-between gap-5 border-t border-[var(--border-hairline)] pt-1 text-[var(--ink-primary)]">
                        <span>Flujo Nominal</span>
                        <span className="font-bold">
                          {formatMoney(row.nominalAmount, currency)}
                        </span>
                      </div>
                      <div className="flex items-center justify-between gap-5 text-[var(--ink-secondary)]">
                        <span>Valor Presente</span>
                        <span className="font-semibold">
                          {formatMoney(row.presentValue, currency)}
                        </span>
                      </div>
                    </div>
                  </div>
                );
              }}
            />
            <Bar
              dataKey="nominalPrincipal"
              name="Amortización"
              stackId="nominal"
              fill="var(--brand-accent)"
              fillOpacity={0.9}
              radius={hasCoupon ? [0, 0, 0, 0] : [4, 4, 0, 0]}
              maxBarSize={44}
              isAnimationActive={false}
            />
            {hasCoupon && (
              <Bar
                dataKey="nominalCoupon"
                name="Cupón / Interés"
                stackId="nominal"
                fill="var(--data-series-3)"
                fillOpacity={0.9}
                radius={[4, 4, 0, 0]}
                maxBarSize={44}
                isAnimationActive={false}
              />
            )}
          </BarChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}
