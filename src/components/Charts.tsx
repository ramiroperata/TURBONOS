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
import {
  formatARS,
  formatMonthLabel,
  formatNumberAR,
  formatPct,
  formatShortDateAR,
} from "@/lib/format";

interface MacroCurveChartProps {
  monthly: MonthlyMacroPoint[];
  discountRateTNA: number;
}

/**
 * Curva combinada del Escenario Global:
 * - Barras: Inflación mensual proyectada (%) — eje izquierdo
 * - Línea: TAMAR proyectada (TNA %) — eje derecho
 * - Línea punteada de referencia: Tasa de Descuento (TNA %)
 */
export function MacroCurveChart({
  monthly,
  discountRateTNA,
}: MacroCurveChartProps) {
  const data = monthly.map((pt) => ({
    month: pt.month,
    label: formatMonthLabel(pt.month),
    inflationMonthlyPct: pt.inflationMonthlyPct,
    tamarTNA: pt.tamarTNA,
  }));

  const tamarValues = monthly.map((m) => m.tamarTNA);
  const minRate = Math.floor(Math.min(...tamarValues, discountRateTNA) - 3);
  const maxRate = Math.ceil(Math.max(...tamarValues, discountRateTNA) + 3);

  return (
    <div className="h-[195px] w-full">
      <ResponsiveContainer width="100%" height="100%">
        <ComposedChart
          data={data}
          margin={{ top: 10, right: 12, left: -12, bottom: 0 }}
        >
          <CartesianGrid
            strokeDasharray="3 3"
            vertical={false}
            stroke="#E2E8F0"
          />
          <XAxis
            dataKey="label"
            tick={{ fontSize: 11, fill: "#64748B", fontFamily: "var(--font-mono)" }}
            tickLine={false}
            axisLine={{ stroke: "#CBD5E1" }}
          />
          <YAxis
            yAxisId="left"
            tick={{ fontSize: 11, fill: "#0F766E", fontFamily: "var(--font-mono)" }}
            tickLine={false}
            axisLine={false}
            tickFormatter={(v: number) => `${formatNumberAR(v, 1)}%`}
            domain={[0, "auto"]}
          />
          <YAxis
            yAxisId="right"
            orientation="right"
            tick={{ fontSize: 11, fill: "#0F4C81", fontFamily: "var(--font-mono)" }}
            tickLine={false}
            axisLine={false}
            tickFormatter={(v: number) => `${Math.round(v)}%`}
            domain={[Math.max(0, minRate), maxRate]}
          />
          <Tooltip
            content={({ active, payload, label }) => {
              if (!active || !payload || payload.length === 0) return null;
              const inf = payload.find((p) => p.dataKey === "inflationMonthlyPct");
              const tamar = payload.find((p) => p.dataKey === "tamarTNA");
              return (
                <div className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs shadow-md">
                  <div className="font-mono font-semibold text-slate-800">
                    {label}
                  </div>
                  <div className="mt-1 space-y-0.5 font-mono tabular-nums">
                    {inf && typeof inf.value === "number" && (
                      <div className="flex items-center justify-between gap-4 text-teal-700">
                        <span>IPC mensual</span>
                        <span className="font-semibold">
                          {formatPct(inf.value, 2)}
                        </span>
                      </div>
                    )}
                    {tamar && typeof tamar.value === "number" && (
                      <div className="flex items-center justify-between gap-4 text-[#0F4C81]">
                        <span>TAMAR TNA</span>
                        <span className="font-semibold">
                          {formatPct(tamar.value, 2)}
                        </span>
                      </div>
                    )}
                    <div className="flex items-center justify-between gap-4 border-t border-slate-100 pt-1 text-amber-700">
                      <span>Descuento TNA</span>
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
            stroke="#D97706"
            strokeDasharray="4 4"
            strokeWidth={1.5}
          />
          <Bar
            yAxisId="left"
            dataKey="inflationMonthlyPct"
            name="Inflación mensual (%)"
            fill="#14B8A6"
            fillOpacity={0.28}
            stroke="#0D9488"
            strokeWidth={1}
            radius={[3, 3, 0, 0]}
            maxBarSize={26}
            isAnimationActive={false}
          />
          <Line
            yAxisId="right"
            type="monotone"
            dataKey="tamarTNA"
            name="TAMAR (TNA %)"
            stroke="#0F4C81"
            strokeWidth={2.25}
            dot={{ r: 3, fill: "#FFFFFF", stroke: "#0F4C81", strokeWidth: 2 }}
            activeDot={{ r: 5, fill: "#0F4C81" }}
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
 * Comparativa visual de Upside % por ticker (clic en cada barra abre el Drawer).
 */
export function UpsideComparisonChart({
  valuations,
  onSelectBond,
}: UpsideComparisonChartProps) {
  const data = valuations
    .filter((v) => v.upsidePct !== null)
    .map((v) => ({
      ticker: v.bond.ticker,
      name: v.bond.name,
      type: v.bond.type,
      source: v.source,
      upsidePct: Number((v.upsidePct ?? 0).toFixed(2)),
      marketPrice: v.marketPrice,
      presentValue: v.presentValue,
      diffARS: v.diffARS,
    }));

  if (data.length === 0) {
    return (
      <div className="flex h-[170px] items-center justify-center text-xs text-slate-400">
        Esperando cotizaciones de mercado para graficar Upside %…
      </div>
    );
  }

  return (
    <div className="h-[180px] w-full">
      <ResponsiveContainer width="100%" height="100%">
        <BarChart
          data={data}
          layout="vertical"
          margin={{ top: 4, right: 28, left: 6, bottom: 4 }}
        >
          <CartesianGrid
            strokeDasharray="3 3"
            horizontal={false}
            stroke="#E2E8F0"
          />
          <XAxis
            type="number"
            tick={{ fontSize: 11, fill: "#64748B", fontFamily: "var(--font-mono)" }}
            tickLine={false}
            axisLine={{ stroke: "#CBD5E1" }}
            tickFormatter={(v: number) => `${formatNumberAR(v, 1)}%`}
          />
          <YAxis
            type="category"
            dataKey="ticker"
            width={62}
            tick={{
              fontSize: 12,
              fontWeight: 600,
              fill: "#0F172A",
              fontFamily: "var(--font-mono)",
            }}
            tickLine={false}
            axisLine={false}
          />
          <ReferenceLine x={0} stroke="#94A3B8" strokeWidth={1.25} />
          <Tooltip
            cursor={{ fill: "#F1F5F9" }}
            content={({ active, payload }) => {
              if (!active || !payload || payload.length === 0) return null;
              const row = payload[0].payload as (typeof data)[number];
              return (
                <div className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs shadow-md">
                  <div className="flex items-center gap-2">
                    <span className="font-mono font-bold text-slate-900">
                      {row.ticker}
                    </span>
                    <span className="font-mono text-[10px] text-slate-500">
                      {row.type} · {row.source}
                    </span>
                  </div>
                  <div className="mt-1 space-y-0.5 font-mono tabular-nums">
                    <div className="flex justify-between gap-4 text-slate-600">
                      <span>Mercado</span>
                      <span>{formatARS(row.marketPrice)}</span>
                    </div>
                    <div className="flex justify-between gap-4 text-slate-800">
                      <span>Valor Presente</span>
                      <span className="font-semibold">
                        {formatARS(row.presentValue)}
                      </span>
                    </div>
                    <div
                      className={`flex justify-between gap-4 border-t border-slate-100 pt-1 font-semibold ${
                        row.upsidePct >= 0 ? "text-emerald-700" : "text-rose-700"
                      }`}
                    >
                      <span>Upside</span>
                      <span>
                        {formatPct(row.upsidePct, 2, true)} ({formatARS(row.diffARS, true)})
                      </span>
                    </div>
                  </div>
                </div>
              );
            }}
          />
          <Bar
            dataKey="upsidePct"
            radius={[4, 4, 4, 4]}
            barSize={22}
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
                key={entry.ticker}
                fill={entry.upsidePct >= 0 ? "#059669" : "#E11D48"}
                fillOpacity={0.85}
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
 * Gráfico de barras de flujos nominales proyectados fecha por fecha dentro del Drawer,
 * diferenciando Amortización y Cupón / Interés cuando aplica.
 */
export function BondFlowsChart({ valuation }: BondFlowsChartProps) {
  const flowData = valuation.projectedFlows.map((f) => ({
    dateLabel: formatShortDateAR(f.date),
    daysFromSettlement: f.daysFromSettlement,
    nominalPrincipal: Number(f.nominalPrincipal.toFixed(2)),
    nominalCoupon: Number(f.nominalCoupon.toFixed(2)),
    nominalAmount: Number(f.nominalAmount.toFixed(2)),
    presentValue: Number(f.presentValue.toFixed(2)),
  }));

  const hasCoupon = flowData.some((f) => f.nominalCoupon > 0.005);

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500">
        <span className="font-medium text-slate-600">
          Flujos Nominales Proyectados por fecha (c/ 100 VN)
        </span>
        <div className="flex items-center gap-3">
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-xs bg-[#0F4C81]" />
            Amortización
          </span>
          {hasCoupon && (
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-xs bg-[#0D9488]" />
              Cupón / Interés
            </span>
          )}
        </div>
      </div>

      <div className="h-[175px] w-full">
        <ResponsiveContainer width="100%" height="100%">
          <BarChart
            data={flowData}
            margin={{ top: 8, right: 12, left: -4, bottom: 0 }}
          >
            <CartesianGrid
              strokeDasharray="3 3"
              vertical={false}
              stroke="#E2E8F0"
            />
            <XAxis
              dataKey="dateLabel"
              tick={{
                fontSize: 11,
                fill: "#475569",
                fontFamily: "var(--font-mono)",
              }}
              tickLine={false}
              axisLine={{ stroke: "#CBD5E1" }}
            />
            <YAxis
              tick={{
                fontSize: 11,
                fill: "#64748B",
                fontFamily: "var(--font-mono)",
              }}
              tickLine={false}
              axisLine={false}
              tickFormatter={(v: number) => `$${Math.round(v)}`}
            />
            <Tooltip
              cursor={{ fill: "#F1F5F9" }}
              content={({ active, payload }) => {
                if (!active || !payload || payload.length === 0) return null;
                const row = payload[0].payload as (typeof flowData)[number];
                return (
                  <div className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs shadow-md">
                    <div className="flex items-center justify-between gap-4 border-b border-slate-100 pb-1">
                      <span className="font-mono font-bold text-slate-900">
                        {row.dateLabel}
                      </span>
                      <span className="font-mono text-[10px] text-slate-400">
                        {row.daysFromSettlement} d (T+1)
                      </span>
                    </div>
                    <div className="mt-1.5 space-y-0.5 font-mono tabular-nums">
                      <div className="flex items-center justify-between gap-5 text-[#0F4C81]">
                        <span>Amortización</span>
                        <span className="font-semibold">
                          {formatARS(row.nominalPrincipal)}
                        </span>
                      </div>
                      {hasCoupon && (
                        <div className="flex items-center justify-between gap-5 text-teal-700">
                          <span>Cupón / Int.</span>
                          <span className="font-semibold">
                            {formatARS(row.nominalCoupon)}
                          </span>
                        </div>
                      )}
                      <div className="flex items-center justify-between gap-5 border-t border-slate-100 pt-1 text-slate-900">
                        <span>Flujo Nominal</span>
                        <span className="font-bold">
                          {formatARS(row.nominalAmount)}
                        </span>
                      </div>
                      <div className="flex items-center justify-between gap-5 text-slate-600">
                        <span>Valor Presente</span>
                        <span className="font-semibold">
                          {formatARS(row.presentValue)}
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
              fill="#0F4C81"
              fillOpacity={0.9}
              radius={hasCoupon ? [0, 0, 0, 0] : [4, 4, 0, 0]}
              maxBarSize={48}
              isAnimationActive={false}
            />
            {hasCoupon && (
              <Bar
                dataKey="nominalCoupon"
                name="Cupón / Interés"
                stackId="nominal"
                fill="#0D9488"
                fillOpacity={0.9}
                radius={[4, 4, 0, 0]}
                maxBarSize={48}
                isAnimationActive={false}
              />
            )}
          </BarChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}
