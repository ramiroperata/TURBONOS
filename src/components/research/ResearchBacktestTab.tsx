"use client";

import { useMemo, useState } from "react";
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
import { HISTORICAL_CRISES } from "@/data/research/presets";
import { compareRebalanceRules } from "@/engine/research/backtest";
import { computeCohortAnalysis, evaluateCrises } from "@/engine/research/backtestAnalytics";
import { buildLinearAxis } from "@/lib/axisTicks";
import { formatDateAR, formatMoney, formatNumberAR } from "@/lib/format";
import { labelOf, pickAssets, sampleIndexes } from "@/lib/research/lab";
import type { BacktestResult, PortfolioMetrics, ResearchRebalance, RollingPoint } from "@/types/research";
import { HowItWorks } from "../macro/TrendBlock";
import {
  Card,
  ChartFrame,
  DataTable,
  EmptyChart,
  GRID_PROPS,
  Legend,
  Segmented,
  SESSION_AXIS_PROPS,
  SignedNumber,
  TableToggle,
  TooltipBox,
  Y_AXIS_PROPS,
  type DataColumn,
} from "../portfolio/ui";
import { ASSET_COLORS, BENCHMARK_COLOR, NameWithDot, Notices, num, orNoData, pct, type ResearchTabProps } from "./shared";

interface ChartSeries {
  key: string;
  name: string;
  color: string;
  isDashed: boolean;
  result: BacktestResult;
}

type Row = { date: string } & Record<string, number | string | null>;
type GrowthMode = "twr" | "capital";

const LONG_YEARS = 4;
const yearOf = (date: string) => date.slice(0, 4);
const RED = "text-[var(--signal-neg)]";

const REBALANCE_LABELS: Record<ResearchRebalance, string> = {
  none: "Sin rebalanceo",
  annual: "Anual",
  quarterly: "Trimestral",
  monthly: "Mensual",
  band_3pct: "Banda ±3%",
  band_5pct: "Banda ±5%",
  band_10pct: "Banda ±10%",
  cashflow_only: "Solo aportes",
};

/** Una fila por fecha elegida y una columna por cartera. */
function rowsOf(series: readonly ChartSeries[], valueAt: (r: BacktestResult, from: number, i: number) => number | null): Row[] {
  const dates = series[0]?.result.points ?? [];
  const at = sampleIndexes(dates.length);
  return at.map((i, k) => ({
    date: dates[i].date,
    ...Object.fromEntries(series.map((s) => [s.key, valueAt(s.result, k === 0 ? 0 : at[k - 1] + 1, i)])),
  }));
}

/** Marcas positivas espaciadas en escala logarítmica (1, 2, 5 × 10^k). */
function buildLogAxis(values: readonly number[]): { domain: [number, number]; ticks: number[] } | null {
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

function SeriesChart({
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
  rows: readonly Row[];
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

  // Con muchos años, el mes solo no dice nada: va una marca por año.
  const yearStarts = rows.flatMap((r, i) => (i > 0 && yearOf(rows[i - 1].date) !== yearOf(r.date) ? [r.date] : []));
  const isLong = yearStarts.length >= LONG_YEARS;

  return (
    <ChartFrame label={label} className={className}>
      <ResponsiveContainer width="100%" height="100%">
        <LineChart data={rows as Row[]} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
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
              const row = active ? (payload?.[0]?.payload as Row | undefined) : undefined;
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

function WeightsAreaChart({ result, name }: { result: BacktestResult; name: string }) {
  const assets = result.assetAttribution.map((a) => a.assetId);
  const rows = useMemo(() => {
    const at = sampleIndexes(result.points.length);
    return at.map((i) => ({
      date: result.points[i].date,
      ...Object.fromEntries(assets.map((id, a) => [id, (result.weightSeries[a]?.[i] ?? 0) * 100])),
    })) as Row[];
  }, [result, assets]);
  const yearStarts = rows.flatMap((r, i) => (i > 0 && yearOf(rows[i - 1].date) !== yearOf(r.date) ? [r.date] : []));
  const isLong = yearStarts.length >= LONG_YEARS;

  return (
    <>
      <Legend items={assets.map((id, a) => ({ label: labelOf(id), color: ASSET_COLORS[a % ASSET_COLORS.length], mark: "bar" as const }))} />
      <ChartFrame label={`Evolución de pesos de ${name}`} className="min-h-64">
        <ResponsiveContainer width="100%" height="100%">
          <AreaChart data={rows} margin={{ top: 8, right: 8, bottom: 0, left: 0 }} stackOffset="none">
            <CartesianGrid {...GRID_PROPS} />
            <XAxis {...SESSION_AXIS_PROPS} minTickGap={28} {...(isLong && { ticks: yearStarts, tickFormatter: yearOf })} />
            <YAxis {...Y_AXIS_PROPS} domain={[0, 100]} ticks={[0, 25, 50, 75, 100]} tickFormatter={(v: number) => `${v}%`} />
            <Tooltip
              cursor={{ stroke: "var(--border-strong)" }}
              content={({ active, payload }) => {
                const row = active ? (payload?.[0]?.payload as Row | undefined) : undefined;
                if (!row) return null;
                return (
                  <TooltipBox
                    date={row.date}
                    rows={assets.map((id, a) => ({
                      label: labelOf(id),
                      color: ASSET_COLORS[a % ASSET_COLORS.length],
                      value: orNoData(row[id] as number | null, (v) => `${formatNumberAR(v, 1)}%`),
                    }))}
                  />
                );
              }}
            />
            {assets.map((id, a) => {
              const color = ASSET_COLORS[a % ASSET_COLORS.length];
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

const legendOf = (series: readonly ChartSeries[]) =>
  series.map((s) => ({ label: s.name, color: s.color, mark: s.isDashed ? ("dashed" as const) : ("line" as const) }));

interface KpiRow {
  label: string;
  hint: string;
  read: (r: BacktestResult) => string;
}

const relative = (read: (m: NonNullable<PortfolioMetrics["relative"]>) => number | null, write: (v: number) => string) => (r: BacktestResult) =>
  r.metrics.relative ? orNoData(read(r.metrics.relative), write) : "—";

const XIRR_ROW: KpiRow = {
  label: "XIRR inversor",
  hint: "Tasa anual real con aportes y retiros",
  read: (r) => orNoData(r.investorXirr, (v) => pct(v)),
};

const KPIS: readonly KpiRow[] = [
  { label: "CAGR", hint: "Retorno anual compuesto", read: ({ metrics: m }) => orNoData(m.cagr, (v) => pct(v)) },
  { label: "Volatilidad", hint: "Anualizada", read: ({ metrics: m }) => orNoData(m.volatility, (v) => pct(v)) },
  { label: "Sharpe", hint: "Exceso sobre la tasa sin riesgo, por unidad de volatilidad", read: ({ metrics: m }) => orNoData(m.sharpe, num) },
  { label: "Sortino", hint: "Como Sharpe, solo con las bajas", read: ({ metrics: m }) => orNoData(m.sortino, num) },
  { label: "Calmar", hint: "CAGR sobre la caída máxima", read: ({ metrics: m }) => orNoData(m.calmar, num) },
  { label: "Caída máxima", hint: "Del pico al valle", read: ({ metrics: m }) => orNoData(m.maxDrawdown, (v) => pct(v)) },
  { label: "Ulcer", hint: "Qué tan hondas y largas fueron las caídas", read: ({ metrics: m }) => orNoData(m.ulcerIndex, (v) => pct(v)) },
  { label: "Omega", hint: "Ganancias sobre pérdidas, contra la tasa sin riesgo", read: ({ metrics: m }) => orNoData(m.omega, num) },
  { label: "VaR 95%", hint: "Una rueda de cada veinte pierde más que esto", read: ({ metrics: m }) => orNoData(m.var95, (v) => pct(v, 2)) },
  { label: "CVaR 95%", hint: "Pérdida media de esas ruedas", read: ({ metrics: m }) => orNoData(m.cvar95, (v) => pct(v, 2)) },
];

const MORE: readonly KpiRow[] = [
  { label: "Asimetría", hint: "Negativa: las bajas son más bruscas", read: ({ metrics: m }) => orNoData(m.skewness, num) },
  { label: "Curtosis en exceso", hint: "Mayor que 0: más ruedas extremas", read: ({ metrics: m }) => orNoData(m.excessKurtosis, num) },
  { label: "Beta", hint: "Contra el benchmark", read: relative((m) => m.beta, num) },
  { label: "Alfa anual", hint: "Contra el benchmark", read: relative((m) => m.alphaAnnual, (v) => pct(v)) },
  { label: "Correlación", hint: "Con el benchmark", read: relative((m) => m.correlation, num) },
  { label: "Tracking error", hint: "Anualizado", read: relative((m) => m.trackingErrorAnnual, (v) => pct(v)) },
  { label: "Information ratio", hint: "Exceso sobre el benchmark por unidad de desvío", read: relative((m) => m.informationRatio, num) },
  { label: "Captura de subas", hint: "Parte de lo que sube el benchmark", read: relative((m) => m.upCapture, (v) => pct(v, 0)) },
  { label: "Captura de bajas", hint: "Parte de lo que baja el benchmark", read: relative((m) => m.downCapture, (v) => pct(v, 0)) },
  { label: "Capital final", hint: "Con aportes y retiros", read: (r) => formatMoney(r.finalValue, "USD", false, 0) },
  { label: "Capital puesto", hint: "Inicial más aportes menos retiros", read: (r) => formatMoney(r.netContributed, "USD", false, 0) },
  { label: "Costos rebalanceo", hint: "Por comprar y vender", read: (r) => formatMoney(r.totalCostsPaid, "USD", false, 0) },
  { label: "Costos anuales (TER)", hint: "Gestión y custodia descontados a diario", read: (r) => formatMoney(r.totalAnnualFeesPaid, "USD", false, 0) },
  { label: "Rebalanceos", hint: "Cantidad", read: (r) => formatNumberAR(r.rebalanceCount, 0) },
  { label: "Rotación anual", hint: "Parte de la cartera que se cambia por año", read: (r) => orNoData(r.turnoverAnnualized, (v) => pct(v)) },
];

type RollingKey = Exclude<keyof RollingPoint, "date">;
const ROLLING: ReadonlyArray<{ value: RollingKey; label: string; sessions: number; isRatio?: boolean }> = [
  { value: "cagr1Y", label: "Retorno 1A", sessions: 252 },
  { value: "cagr3Y", label: "Retorno 3A", sessions: 756 },
  { value: "vol1Y", label: "Volatilidad 1A", sessions: 252 },
  { value: "sharpe1Y", label: "Sharpe 1A", sessions: 252, isRatio: true },
  { value: "corrBenchmark1Y", label: "Correlación 1A", sessions: 252, isRatio: true },
];

const MONTHS = ["Ene", "Feb", "Mar", "Abr", "May", "Jun", "Jul", "Ago", "Sep", "Oct", "Nov", "Dic"];

function CalendarTable({ result, name }: { result: BacktestResult; name: string }) {
  const rows = result.calendar.toReversed();
  const hasPartial = rows.some((r) => r.isPartial);
  const cell = "px-1.5 py-1.5 text-right font-mono text-xs tabular-nums whitespace-nowrap";
  return (
    <>
      <div tabIndex={0} role="region" aria-label={`Retornos por mes de ${name}`} className="macro-scroll max-h-96 min-w-0 overflow-auto">
        <table className="w-full border-collapse">
          <caption className="sr-only">Retorno de {name} por mes y por año, en porcentaje</caption>
          <thead className="sticky top-0 z-20 bg-[var(--surface-panel)]">
            <tr className="border-b border-[var(--border-strong)] text-xs font-medium text-[var(--ink-secondary)]">
              <th scope="col" className="sticky left-0 z-10 bg-[var(--surface-panel)] py-1.5 pr-2 text-left font-medium">
                Año
              </th>
              <th scope="col" className="px-1.5 py-1.5 text-right font-medium">
                Total
              </th>
              {MONTHS.map((m) => (
                <th key={m} scope="col" className="px-1.5 py-1.5 text-right font-medium">
                  {m}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-[var(--border-hairline)]">
            {rows.map((r) => (
              <tr key={r.year}>
                <th scope="row" className="sticky left-0 bg-[var(--surface-panel)] py-1.5 pr-2 text-left font-mono text-xs font-normal tabular-nums text-[var(--ink-primary)]">
                  {r.year}
                  {r.isPartial && "*"}
                </th>
                <td className={`${cell} font-medium`}>
                  <SignedNumber value={r.total * 100} decimals={1} />
                </td>
                {r.months.map((v, m) => (
                  <td key={m} className={cell}>
                    {v === null ? (
                      <span className="text-[var(--ink-muted)]">—</span>
                    ) : (
                      <>
                        <SignedNumber value={v * 100} decimals={1} />
                        {r.partialMonths.includes(m) && "*"}
                      </>
                    )}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="mt-2 text-xs text-[var(--ink-secondary)]">En porcentaje.{hasPartial && " * El período no está completo."}</p>
    </>
  );
}

export function ResearchBacktestTab({ runs, active, benchmark, dataset, riskFree, isLoading }: ResearchTabProps) {
  const [rolling, setRolling] = useState<RollingKey>("cagr1Y");
  const [growthMode, setGrowthMode] = useState<GrowthMode>("twr");
  const [isLog, setIsLog] = useState(false);
  const [showMore, setShowMore] = useState(false);
  const [asTable, setAsTable] = useState(false);

  const activeKey = `c${active.portfolio.slot}`;
  const [pickedState, setPickedState] = useState<{ key: string | null; forActive: string }>({ key: null, forActive: activeKey });
  const picked = pickedState.forActive === activeKey ? pickedState.key : null;
  const setPicked = (key: string) => setPickedState({ key, forActive: activeKey });

  const series = useMemo<ChartSeries[]>(
    () => [
      ...runs.flatMap((r) =>
        r.result ? [{ key: `c${r.portfolio.slot}`, name: r.portfolio.name || "Sin nombre", color: r.color, isDashed: false, result: r.result }] : []
      ),
      ...(benchmark ? [{ key: "bench", name: benchmark.label, color: BENCHMARK_COLOR, isDashed: true, result: benchmark.result }] : []),
    ],
    [runs, benchmark]
  );

  const growthRows = useMemo(
    () => rowsOf(series, (r, _, i) => (growthMode === "capital" ? r.points[i].value : r.points[i].twrIndex * 100)),
    [series, growthMode]
  );
  const canUseLog = useMemo(
    () => growthRows.every((r) => series.every((s) => r[s.key] === null || (typeof r[s.key] === "number" && (r[s.key] as number) > 0))),
    [growthRows, series]
  );
  const effectiveLog = isLog && canUseLog;

  // De cada tramo se dibuja lo más hondo: saltear puntos escondería la caída máxima.
  const underwater = useMemo(
    () => rowsOf(series, (r, from, i) => r.points.slice(from, i + 1).reduce((min, p) => Math.min(min, p.drawdown), 0) * 100),
    [series]
  );
  const option = ROLLING.find((o) => o.value === rolling)!;
  const ownSeries = useMemo(() => (rolling === "corrBenchmark1Y" ? series.filter((s) => s.key !== "bench") : series), [series, rolling]);
  const rollingRows = useMemo(() => {
    const byDate = ownSeries.map((s) => new Map(s.result.rolling.map((p) => [p.date, p[rolling]])));
    const scale = option.isRatio ? 1 : 100;
    return rowsOf(ownSeries, () => null).flatMap((row) => {
      const values = ownSeries.map((s, i) => {
        const v = byDate[i].get(row.date) ?? null;
        return [s.key, v === null ? null : v * scale] as const;
      });
      return values.some(([, v]) => v !== null) ? [{ date: row.date, ...Object.fromEntries(values) } as Row] : [];
    });
  }, [ownSeries, rolling, option.isRatio]);

  const detail = series.find((s) => s.key === (picked ?? activeKey)) ?? series[0];

  const cohorts = useMemo(
    () =>
      detail
        ? computeCohortAnalysis(
            detail.result.points.map((p) => p.date),
            detail.result.dailyReturns
          )
        : [],
    [detail]
  );

  const rebalanceComparison = useMemo(() => {
    if (!detail || detail.key === "bench" || !dataset) return [];
    const assetIds = detail.result.assetAttribution.map((a) => a.assetId);
    const own = pickAssets(dataset, assetIds);
    if (!own) return [];
    return compareRebalanceRules(own, detail.result.spec, {
      riskFreeAnnual: riskFree?.annualRate ?? null,
      benchmarkReturns: benchmark?.result.dailyReturns ?? null,
    });
  }, [detail, dataset, riskFree, benchmark]);

  const crisisMatrix = useMemo(() => {
    const bySeries = series.map((s) =>
      evaluateCrises(
        s.result.points.map((p) => p.date),
        s.result.dailyReturns,
        HISTORICAL_CRISES
      )
    );
    return HISTORICAL_CRISES.map((crisis, idx) => ({
      crisis,
      cells: bySeries.map((rows) => rows[idx]),
    }));
  }, [series]);

  if (!series.some((s) => s.key !== "bench")) {
    return (
      <Card id="inv-backtest" title="Backtest" note="Cómo le hubiera ido a cada cartera.">
        <EmptyChart text={isLoading ? "Bajando la historia de precios…" : "Ninguna cartera tiene la historia completa para simular."} />
      </Card>
    );
  }

  const hasFlows = series.some((s) => s.result.spec.contributionFreq !== "none" && s.result.spec.periodicContribution !== 0);
  const kpiRows = hasFlows ? [KPIS[0], XIRR_ROW, ...KPIS.slice(1)] : KPIS;
  const moreRows = hasFlows ? MORE : [XIRR_ROW, ...MORE];

  const dates = [series[0].result.points[0].date, series[0].result.points.at(-1)!.date];
  const warnings = series.flatMap((s) => [...s.result.warnings, ...s.result.metrics.warnings].map((w) => `${s.name}: ${w}`));

  const kpiColumns: DataColumn<KpiRow>[] = [
    {
      key: "label",
      header: "Medida",
      align: "left",
      className: "whitespace-nowrap pr-2",
      cell: (k) => (
        <>
          <span className="whitespace-nowrap">{k.label}</span>
          <span className="hidden text-xs text-[var(--ink-secondary)] @3xl:block">{k.hint}</span>
        </>
      ),
    },
    ...series.map(
      (s): DataColumn<KpiRow> => ({
        key: s.key,
        header: (
          <span className="inline-flex max-w-28 justify-end text-right leading-tight">
            <NameWithDot color={s.color} name={s.name} isDashed={s.isDashed} />
          </span>
        ),
        className: "whitespace-nowrap px-2",
        cell: (k) => k.read(s.result),
      })
    ),
  ];

  const pointColumns: DataColumn<Row>[] = [
    { key: "date", header: "Fecha", align: "left", cell: (r) => formatDateAR(r.date) },
    ...series.map(
      (s): DataColumn<Row> => ({
        key: s.key,
        header: s.name,
        cell: (r) =>
          growthMode === "capital"
            ? orNoData(r[s.key] as number | null, (v) => formatMoney(v, "USD", false, 0))
            : num(r[s.key] as number | null, 1),
      })
    ),
  ];
  const yearEnds = growthRows.filter((r, i) => i === growthRows.length - 1 || growthRows[i + 1].date.slice(0, 4) !== r.date.slice(0, 4)).toReversed();

  const detailPicker = series.length > 1 && (
    <div className="max-w-full overflow-x-auto">
      <div className="w-max">
        <Segmented label="Cartera" value={detail.key} onChange={setPicked} options={series.map((s) => ({ value: s.key, label: s.name }))} />
      </div>
    </div>
  );

  const flowNote =
    growthMode === "capital" && hasFlows
      ? ` Con aportes/retiros: puesto ${formatMoney(detail.result.netContributed, "USD", false, 0)} → final ${formatMoney(detail.result.finalValue, "USD", false, 0)}${detail.result.investorXirr !== null ? ` (XIRR ${pct(detail.result.investorXirr)})` : ""}.`
      : "";

  return (
    <div className="@container">
      <div className="grid gap-3 @5xl:grid-cols-12">
        <Card
          id="inv-evolucion"
          className="@5xl:col-span-7"
          title={growthMode === "capital" ? "Capital en dólares" : "Evolución en base 100"}
          note={
            growthMode === "capital"
              ? `Patrimonio en dólares del ${formatDateAR(dates[0])} al ${formatDateAR(dates[1])}, con costos, TER y aportes.${flowNote}`
              : `Rendimiento en dólares del ${formatDateAR(dates[0])} al ${formatDateAR(dates[1])}, con costos y sin el efecto de los aportes.`
          }
          controls={
            <div className="flex flex-wrap items-center gap-2">
              <Segmented
                label="Curva"
                value={growthMode}
                onChange={setGrowthMode}
                options={[
                  { value: "twr", label: "Base 100" },
                  { value: "capital", label: "Capital US$" },
                ]}
              />
              <button
                type="button"
                aria-pressed={effectiveLog}
                disabled={!canUseLog}
                title={canUseLog ? "Escala logarítmica para comparar cambios porcentuales iguales" : "Requiere valores mayores que cero"}
                onClick={() => setIsLog((v) => !v)}
                className={`min-h-8 cursor-pointer rounded-md border px-2 text-xs transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
                  effectiveLog
                    ? "border-[var(--border-strong)] bg-[var(--surface-muted)] font-medium text-[var(--ink-primary)]"
                    : "border-[var(--border-hairline)] text-[var(--ink-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--ink-primary)]"
                }`}
              >
                Log
              </button>
            </div>
          }
        >
          <Legend items={legendOf(series)} />
          {asTable ? (
            <DataTable caption="Valores al cierre de cada año" columns={pointColumns} rows={yearEnds} rowKey={(r) => r.date} minHeight="min-h-72" />
          ) : (
            <SeriesChart
              label={growthMode === "capital" ? "Evolución del capital en dólares" : "Evolución de cada cartera en base 100"}
              series={series}
              rows={growthRows}
              decimals={growthMode === "capital" ? 0 : 1}
              prefix={growthMode === "capital" ? "US$" : ""}
              reference={growthMode === "twr" ? 100 : undefined}
              logScale={effectiveLog}
              className="min-h-72"
            />
          )}
          <TableToggle shown={asTable} onToggle={() => setAsTable(!asTable)} />
        </Card>

        <Card id="inv-medidas" className="@container @5xl:col-span-5" title="Rendimiento y riesgo" note="Con retornos diarios. s/d: la muestra no alcanza para calcularlo.">
          <div className="min-w-0 overflow-x-auto">
            <DataTable
              caption="Medidas de rendimiento y riesgo por cartera"
              columns={kpiColumns}
              rows={showMore ? [...kpiRows, ...moreRows] : kpiRows}
              rowKey={(k) => k.label}
            />
          </div>
          <TableToggle shown={false} tableLabel={showMore ? "Ver menos medidas" : "Ver más medidas"} onToggle={() => setShowMore(!showMore)} />
          <Notices items={warnings} />
        </Card>

        <Card id="inv-caidas" className="@5xl:col-span-6" title="Caídas desde el máximo" note="Cuánto perdía cada cartera contra su mejor momento.">
          <Legend items={legendOf(series)} />
          <SeriesChart label="Caída de cada cartera desde su máximo" series={series} rows={underwater} decimals={1} suffix="%" max={0} />
        </Card>

        <Card
          id="inv-moviles"
          className="@5xl:col-span-6"
          title="Ventanas móviles"
          note={`Cada punto mira las ${option.sessions} ruedas anteriores.`}
          controls={
            <div className="max-w-full overflow-x-auto">
              <div className="w-max">
                <Segmented label="Medida" value={rolling} onChange={setRolling} options={ROLLING} />
              </div>
            </div>
          }
        >
          {rollingRows.length > 1 ? (
            <>
              <Legend items={legendOf(ownSeries)} />
              <SeriesChart
                label={`${option.label} móvil de cada cartera`}
                series={ownSeries}
                rows={rollingRows}
                decimals={option.isRatio ? 2 : 1}
                suffix={option.isRatio ? "" : "%"}
                reference={0}
              />
            </>
          ) : (
            <EmptyChart
              text={
                rolling === "corrBenchmark1Y" && !benchmark
                  ? "Elegí un benchmark para ver la correlación."
                  : `Hacen falta más de ${option.sessions} ruedas en común.`
              }
            />
          )}
        </Card>

        <Card id="inv-atribucion" className="@5xl:col-span-12" title="Evolución de pesos y atribución" note={detail.name} controls={detailPicker}>
          <div className="grid gap-4 @5xl:grid-cols-12">
            <div className="min-w-0 @5xl:col-span-5">
              <WeightsAreaChart result={detail.result} name={detail.name} />
            </div>
            <div className="min-w-0 overflow-x-auto @5xl:col-span-7">
              <DataTable
                caption={`Atribución de retorno y caída por activo en ${detail.name}`}
                rows={detail.result.assetAttribution}
                rowKey={(a) => a.assetId}
                columns={[
                  {
                    key: "asset",
                    header: "Activo",
                    align: "left",
                    className: "whitespace-nowrap",
                    cell: (a) => labelOf(a.assetId),
                  },
                  { key: "target", header: "Obj.", className: "whitespace-nowrap", cell: (a) => pct(a.targetWeight, 1) },
                  { key: "avg", header: "Medio", className: "whitespace-nowrap", cell: (a) => pct(a.averageWeight, 1) },
                  { key: "final", header: "Final", className: "whitespace-nowrap", cell: (a) => pct(a.finalWeight, 1) },
                  {
                    key: "ret",
                    header: "Ret. activo",
                    className: "whitespace-nowrap",
                    cell: (a) => (a.assetTotalReturn === null ? "—" : <SignedNumber value={a.assetTotalReturn * 100} decimals={1} />),
                  },
                  {
                    key: "contrib",
                    header: "Aporte ret.",
                    className: "whitespace-nowrap",
                    cell: (a) => <SignedNumber value={a.returnContribution * 100} decimals={1} />,
                  },
                  {
                    key: "dd",
                    header: "Peor caída",
                    className: "whitespace-nowrap",
                    cell: (a) =>
                      a.worstDrawdownContribution === null ? "—" : <SignedNumber value={a.worstDrawdownContribution * 100} decimals={1} />,
                  },
                ]}
              />
              <HowItWorks>
                El aporte al retorno y a la peor caída se enlaza día a día (método Carino) antes de descontar costos de rebalanceo y TER. Por eso la suma
                coincide con el retorno bruto del período.
              </HowItWorks>
            </div>
          </div>
        </Card>

        <Card
          id="inv-cohortes"
          className="@5xl:col-span-6"
          title="Sensibilidad a la fecha de entrada"
          note={`${detail.name} · CAGR entrando en cada rueda posible`}
          controls={detailPicker}
        >
          {cohorts.length === 0 ? (
            <EmptyChart text="Hacen falta al menos 252 ruedas (1 año) para medir cohortes móviles." />
          ) : (
            <>
              <div className="min-w-0 overflow-x-auto">
                <DataTable
                  caption={`Distribución de CAGR por horizonte para ${detail.name}`}
                  rows={cohorts}
                  rowKey={(c) => String(c.years)}
                  columns={[
                    { key: "years", header: "Plazo", align: "left", className: "whitespace-nowrap", cell: (c) => `${c.years}A` },
                    { key: "count", header: "Ventanas", className: "whitespace-nowrap", cell: (c) => formatNumberAR(c.count, 0) },
                    { key: "pos", header: "Positivas", className: "whitespace-nowrap", cell: (c) => pct(c.positivePct, 0) },
                    {
                      key: "min",
                      header: "Peor",
                      className: "whitespace-nowrap",
                      cell: (c) => (
                        <span title={`${formatDateAR(c.worstPeriod.from)} → ${formatDateAR(c.worstPeriod.to)}`}>
                          <SignedNumber value={c.minCagr * 100} decimals={1} />
                        </span>
                      ),
                    },
                    {
                      key: "median",
                      header: "Mediana",
                      className: "whitespace-nowrap",
                      cell: (c) => <SignedNumber value={c.medianCagr * 100} decimals={1} />,
                    },
                    {
                      key: "max",
                      header: "Mejor",
                      className: "whitespace-nowrap",
                      cell: (c) => (
                        <span title={`${formatDateAR(c.bestPeriod.from)} → ${formatDateAR(c.bestPeriod.to)}`}>
                          <SignedNumber value={c.maxCagr * 100} decimals={1} />
                        </span>
                      ),
                    },
                  ]}
                />
              </div>
              <HowItWorks>Pasá el cursor sobre Peor o Mejor para ver qué período fue. Valores en % anual compuesto (CAGR).</HowItWorks>
            </>
          )}
        </Card>

        <Card
          id="inv-rebalanceo"
          className="@5xl:col-span-6"
          title="Comparador de rebalanceo"
          note={`${detail.name} · mismos costos, TER y flujos`}
          controls={detailPicker}
        >
          {rebalanceComparison.length === 0 ? (
            <EmptyChart text="Elegí una cartera (no el benchmark) para comparar reglas de rebalanceo." />
          ) : (
            <div className="min-w-0 overflow-x-auto">
              <DataTable
                caption={`Comparación de reglas de rebalanceo para ${detail.name}`}
                rows={rebalanceComparison}
                rowKey={(r) => r.rebalance}
                columns={[
                  {
                    key: "rule",
                    header: "Regla",
                    align: "left",
                    className: "whitespace-nowrap",
                    cell: (r) => {
                      const isCurrent = r.rebalance === detail.result.spec.rebalance;
                      return (
                        <span className={isCurrent ? "font-semibold text-[var(--ink-primary)]" : ""}>
                          {REBALANCE_LABELS[r.rebalance]}
                          {isCurrent && " (actual)"}
                        </span>
                      );
                    },
                  },
                  { key: "cagr", header: "CAGR", className: "whitespace-nowrap", cell: (r) => orNoData(r.cagr, (v) => pct(v)) },
                  { key: "sharpe", header: "Sharpe", className: "whitespace-nowrap", cell: (r) => orNoData(r.sharpe, num) },
                  { key: "dd", header: "Caída máx.", className: "whitespace-nowrap", cell: (r) => orNoData(r.maxDrawdown, (v) => pct(v)) },
                  { key: "count", header: "Rebal.", className: "whitespace-nowrap", cell: (r) => formatNumberAR(r.rebalanceCount, 0) },
                  { key: "cost", header: "Costos", className: "whitespace-nowrap", cell: (r) => formatMoney(r.totalCostsPaid, "USD", false, 0) },
                  { key: "final", header: "Final", className: "whitespace-nowrap", cell: (r) => formatMoney(r.finalValue, "USD", false, 0) },
                ]}
              />
            </div>
          )}
        </Card>

        <Card id="inv-crisis" className="@5xl:col-span-12" title="Comportamiento en crisis históricas" note="Retorno acumulado / peor caída dentro de cada ventana.">
          <div className="min-w-0 overflow-x-auto">
            <DataTable
              caption="Desempeño por crisis histórica"
              rows={crisisMatrix}
              rowKey={(row) => row.crisis.id}
              columns={[
                {
                  key: "crisis",
                  header: "Crisis",
                  align: "left",
                  className: "whitespace-nowrap",
                  cell: (row) => (
                    <span title={row.crisis.note}>
                      <span className="font-medium text-[var(--ink-primary)]">{row.crisis.label}</span>
                      <span className="block text-xs text-[var(--ink-secondary)]">
                        {formatDateAR(row.crisis.from)} → {formatDateAR(row.crisis.to)}
                      </span>
                    </span>
                  ),
                },
                ...series.map((s, sIdx): DataColumn<(typeof crisisMatrix)[number]> => ({
                  key: s.key,
                  header: <NameWithDot color={s.color} name={s.name} isDashed={s.isDashed} />,
                  className: "whitespace-nowrap",
                  cell: (row) => {
                    const cell = row.cells[sIdx];
                    if (!cell?.covered || cell.totalReturn === null) {
                      return <span className="text-xs text-[var(--ink-muted)]">fuera de rango</span>;
                    }
                    return (
                      <span className="inline-flex flex-col items-end">
                        <SignedNumber value={cell.totalReturn * 100} decimals={1} />
                        <span className="text-xs text-[var(--ink-secondary)]">mín. {orNoData(cell.maxDrawdown, (v) => pct(v))}</span>
                      </span>
                    );
                  },
                })),
              ]}
            />
          </div>
          <HowItWorks>
            Una crisis se muestra solo si el período común cubre su inicio (con hasta 10 días de margen) y tiene al menos 10 ruedas dentro de la ventana.
          </HowItWorks>
        </Card>

        <Card id="inv-calendario" className="@5xl:col-span-8" title="Retornos por mes y por año" note={detail.name} controls={detailPicker}>
          <CalendarTable result={detail.result} name={detail.name} />
        </Card>

        <Card id="inv-peores" className="@5xl:col-span-4" title="Las cinco peores caídas" note={detail.name} controls={detailPicker}>
          {detail.result.metrics.topDrawdowns.length === 0 ? (
            <EmptyChart text="Sin caídas en el período." />
          ) : (
            <DataTable
              caption={`Las peores caídas de ${detail.name}`}
              rows={detail.result.metrics.topDrawdowns}
              rowKey={(d) => d.peakDate}
              columns={[
                { key: "depth", header: "Caída", align: "left", cell: (d) => <span className={`font-mono tabular-nums ${RED}`}>{pct(d.depth)}</span> },
                {
                  key: "span",
                  header: "Del pico al valle",
                  cell: (d) => (
                    <>
                      <span className="block">{formatDateAR(d.peakDate)}</span>
                      <span className="block">{formatDateAR(d.troughDate)}</span>
                    </>
                  ),
                },
                { key: "back", header: "Recuperó", cell: (d) => (d.recoveryDate ? formatDateAR(d.recoveryDate) : "Todavía no") },
              ]}
            />
          )}
          <HowItWorks>Una caída termina cuando la cartera vuelve al máximo anterior.</HowItWorks>
        </Card>
      </div>
    </div>
  );
}
