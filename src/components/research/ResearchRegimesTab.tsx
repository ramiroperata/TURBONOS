"use client";

import { useMemo, useState } from "react";
import { RefreshCw } from "lucide-react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  LabelList,
  ReferenceLine,
  ResponsiveContainer,
  Scatter,
  ScatterChart,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import {
  evaluatePerformanceByRegime,
  MACRO_REGIME_META,
  MACRO_REGIME_ORDER,
  monthlyReturnsFromDaily,
  type RegimePerformanceSummary,
} from "@/engine/research/macroRegimes";
import { buildLinearAxis } from "@/lib/axisTicks";
import { formatDateAR, formatNumberAR, formatPct } from "@/lib/format";
import { labelOf } from "@/lib/research/lab";
import type { MacroRegimeId, MacroRegimeMonth, MacroRegimeRegionPayload, MacroRegion } from "@/types/macroRegimes";
import { CardNote, HowItWorks } from "../macro/parts";
import {
  Card,
  ChartFrame,
  DataTable,
  EmptyChart,
  Figures,
  GRID_PROPS,
  Legend,
  Segmented,
  SignedNumber,
  SourceIssue,
  TableToggle,
  TooltipBox,
  Y_AXIS_PROPS,
  type DataColumn,
  type Figure,
} from "../portfolio/ui";
import { BENCHMARK_COLOR, orNoData, pct, type ResearchTabProps } from "./shared";
import { useMacroRegimes } from "./useMacroRegimes";

const REGIONS: ReadonlyArray<{ value: MacroRegion; label: string }> = [
  { value: "us", label: "EE.UU." },
  { value: "ar", label: "Argentina" },
];

const WINDOWS = [
  { value: "12", label: "12M" },
  { value: "24", label: "24M" },
  { value: "36", label: "36M" },
] as const;
type WindowMonths = (typeof WINDOWS)[number]["value"];

type MetricMode = "annualized" | "monthly";
const METRIC_OPTIONS: ReadonlyArray<{ value: MetricMode; label: string }> = [
  { value: "annualized", label: "Anualizado" },
  { value: "monthly", label: "Prom. mensual" },
];

const formatMonth = (month: string | null) =>
  month ? `${month.slice(5, 7)}/${month.slice(0, 4)}` : "—";

const signedNum = (value: number, decimals = 1) =>
  `${value > 0 ? "+" : ""}${formatNumberAR(value, decimals)}`;

const signedPctPp = (value: number | null, decimals = 1) =>
  value === null ? "sin dato" : `${signedNum(value, decimals)} pp`;

const LINK = "underline decoration-[var(--border-strong)] underline-offset-4 hover:text-[var(--ink-primary)]";

interface ClockPoint extends MacroRegimeMonth {
  x: number;
  y: number;
  monthLabel: string;
  isCurrent: boolean;
}

function InvestmentClockChart({ region, months }: { region: MacroRegimeRegionPayload; months: readonly MacroRegimeMonth[] }) {
  const trajectory: ClockPoint[] = months.map((m, i) => ({
    ...m,
    x: m.growthDelta,
    y: m.inflationDelta,
    monthLabel: formatMonth(m.month),
    isCurrent: i === months.length - 1,
  }));

  const xs = trajectory.map((p) => p.x);
  const ys = trajectory.map((p) => p.y);
  const maxAbsX = Math.max(0.5, ...xs.map(Math.abs));
  const maxAbsY = Math.max(0.5, ...ys.map(Math.abs));
  const xAxis = buildLinearAxis([-maxAbsX, maxAbsX], { pad: maxAbsX * 0.14 });
  const yAxis = buildLinearAxis([-maxAbsY, maxAbsY], { pad: maxAbsY * 0.14 });
  const currentDot = trajectory.at(-1) ?? null;
  const past = trajectory.slice(0, -1);

  return (
    <ChartFrame
      label={`Reloj de inversión de ${region.label}: cambio de actividad contra cambio de inflación en 3 meses`}
      className="min-h-80"
    >
      <ResponsiveContainer width="100%" height="100%">
        <ScatterChart margin={{ top: 18, right: 20, bottom: 18, left: 10 }}>
          <CartesianGrid {...GRID_PROPS} />
          <XAxis
            type="number"
            dataKey="x"
            domain={xAxis.domain}
            ticks={xAxis.ticks}
            tick={Y_AXIS_PROPS.tick}
            tickLine={false}
            axisLine={{ stroke: "var(--border-strong)" }}
            tickFormatter={(v: number) => `${formatNumberAR(v, xAxis.decimals)}`}
            height={32}
            label={{
              value: "Δ 3m actividad (pp)",
              position: "insideBottom",
              offset: -8,
              style: { fontSize: "0.6875rem", fill: "var(--ink-secondary)" },
            }}
          />
          <YAxis
            {...Y_AXIS_PROPS}
            type="number"
            dataKey="y"
            domain={yAxis.domain}
            ticks={yAxis.ticks}
            tickFormatter={(v: number) => `${formatNumberAR(v, yAxis.decimals)}`}
            label={{
              value: "Δ 3m inflación (pp)",
              angle: -90,
              position: "insideLeft",
              offset: 4,
              style: { fontSize: "0.6875rem", fill: "var(--ink-secondary)" },
            }}
          />
          <ReferenceLine x={0} stroke="var(--border-strong)" strokeWidth={1.25} />
          <ReferenceLine y={0} stroke="var(--border-strong)" strokeWidth={1.25} />
          <Tooltip
            cursor={false}
            content={({ active, payload }) => {
              const p = active ? (payload?.[0]?.payload as ClockPoint | undefined) : undefined;
              if (!p) return null;
              return (
                <TooltipBox
                  title={`${p.monthLabel} · ${MACRO_REGIME_META[p.regime].label}`}
                  rows={[
                    { label: "Actividad YoY", value: formatPct(p.growthYoY, 1) },
                    { label: "Δ 3m actividad", value: signedPctPp(p.growthDelta, 2) },
                    { label: "Inflación YoY", value: formatPct(p.inflationYoY, 1) },
                    { label: "Δ 3m inflación", value: signedPctPp(p.inflationDelta, 2) },
                  ]}
                />
              );
            }}
          />
          <Scatter
            data={trajectory}
            line={{ stroke: "var(--border-strong)", strokeWidth: 1.5 }}
            shape={() => <g />}
            isAnimationActive={false}
          />
          {MACRO_REGIME_ORDER.map((id) => {
            const pts = past.filter((p) => p.regime === id);
            if (pts.length === 0) return null;
            return (
              <Scatter
                key={id}
                data={pts}
                fill={MACRO_REGIME_META[id].color}
                stroke="var(--surface-panel)"
                strokeWidth={1.5}
                isAnimationActive={false}
              />
            );
          })}
          {currentDot && (
            <Scatter
              data={[currentDot]}
              fill="var(--brand-accent)"
              stroke="var(--surface-panel)"
              strokeWidth={2}
              isAnimationActive={false}
            >
              <LabelList
                dataKey="monthLabel"
                position="top"
                offset={8}
                formatter={(v) => `Actual (${String(v ?? "")})`}
                style={{
                  fontSize: "0.6875rem",
                  fill: "var(--ink-primary)",
                  stroke: "var(--surface-panel)",
                  strokeWidth: 4,
                  paintOrder: "stroke",
                }}
              />
            </Scatter>
          )}
        </ScatterChart>
      </ResponsiveContainer>
    </ChartFrame>
  );
}

interface PortfolioSeriesRow {
  key: string;
  label: string;
  color: string;
  summary: RegimePerformanceSummary;
}

export function ResearchRegimesTab({ runs, active, benchmark, activeDataset }: ResearchTabProps) {
  const [regionKey, setRegionKey] = useState<MacroRegion>("us");
  const [windowMonths, setWindowMonths] = useState<WindowMonths>("24");
  const [metric, setMetric] = useState<MetricMode>("annualized");
  const [showTable, setShowTable] = useState(false);

  const regimes = useMacroRegimes();
  const payload = regimes.data?.[regionKey] ?? null;
  const recentMonths = useMemo(
    () => (payload ? payload.months.slice(-Number(windowMonths)) : []),
    [payload, windowMonths]
  );

  const windowCounts = useMemo(() => {
    const c: Record<MacroRegimeId, number> = {
      recuperacion: 0,
      sobrecalentamiento: 0,
      estanflacion: 0,
      desaceleracion: 0,
    };
    for (const m of recentMonths) c[m.regime] += 1;
    return c;
  }, [recentMonths]);

  const portfolioSeries = useMemo<PortfolioSeriesRow[]>(() => {
    if (!payload || payload.months.length === 0) return [];
    const list: PortfolioSeriesRow[] = [];
    for (const run of runs) {
      if (!run.result || run.result.points.length < 2) continue;
      const dates = run.result.points.slice(1).map((p) => p.date);
      const monthly = monthlyReturnsFromDaily(dates, run.result.dailyReturns);
      list.push({
        key: `p-${run.portfolio.slot}`,
        label: run.portfolio.name || `Cartera ${run.portfolio.slot + 1}`,
        color: run.color,
        summary: evaluatePerformanceByRegime(monthly, payload.months),
      });
    }
    if (benchmark && benchmark.result.points.length >= 2) {
      const dates = benchmark.result.points.slice(1).map((p) => p.date);
      const monthly = monthlyReturnsFromDaily(dates, benchmark.result.dailyReturns);
      list.push({
        key: "benchmark",
        label: `Benchmark (${benchmark.label})`,
        color: BENCHMARK_COLOR,
        summary: evaluatePerformanceByRegime(monthly, payload.months),
      });
    }
    return list;
  }, [payload, runs, benchmark]);

  const barData = useMemo(
    () =>
      MACRO_REGIME_ORDER.map((id) => {
        const row: Record<string, string | number | null> = {
          regime: MACRO_REGIME_META[id].short,
          fullName: MACRO_REGIME_META[id].label,
        };
        for (const s of portfolioSeries) {
          const b = s.summary.byRegime[id];
          const v = metric === "annualized" ? b.annualizedReturn : b.avgMonthlyReturn;
          row[s.key] = v === null ? null : v * 100;
        }
        return row;
      }),
    [portfolioSeries, metric]
  );

  const assetRows = useMemo(() => {
    if (!payload || payload.months.length === 0 || !activeDataset || activeDataset.dates.length < 2) return [];
    const returnDates = activeDataset.dates.slice(1);
    return activeDataset.assetIds.map((id, idx) => {
      const monthly = monthlyReturnsFromDaily(returnDates, activeDataset.returns[idx]);
      return {
        id,
        label: labelOf(id),
        summary: evaluatePerformanceByRegime(monthly, payload.months),
      };
    });
  }, [payload, activeDataset]);

  const figures: Figure[] = payload?.current
    ? [
        {
          label: "Régimen actual",
          value: MACRO_REGIME_META[payload.current.regime].label,
          hint: `${payload.streakMonths} ${payload.streakMonths === 1 ? "mes seguido" : "meses seguidos"} · ${formatMonth(payload.current.month)}`,
        },
        {
          label: "Actividad YoY",
          value: formatPct(payload.current.growthYoY, 1),
          hint: `Δ 3m: ${signedNum(payload.current.growthDelta, 2)} pp`,
        },
        {
          label: "Inflación YoY",
          value: formatPct(payload.current.inflationYoY, 1),
          hint: `Δ 3m: ${signedNum(payload.current.inflationDelta, 2)} pp`,
        },
        regionKey === "us"
          ? {
              label: "Curva UST 10Y–2Y",
              value: payload.yieldCurve ? `${signedNum(payload.yieldCurve.spreadBps, 0)} pb` : "sin dato",
              hint: payload.yieldCurve
                ? `10Y ${formatPct(payload.yieldCurve.y10Pct, 2)} · 2Y ${formatPct(payload.yieldCurve.y2Pct, 2)} (${formatDateAR(payload.yieldCurve.asOfDate)})`
                : "Tesoro EE.UU. no disponible",
            }
          : {
              label: "Corte de datos",
              value: formatMonth(payload.current.month),
              hint: `EMAE ${formatMonth(payload.latestGrowthMonth)} · IPC ${formatMonth(payload.latestInflationMonth)}`,
            },
      ]
    : [];

  const trajectoryColumns: DataColumn<MacroRegimeMonth>[] = [
    { key: "month", header: "Mes", align: "left", cell: (m) => <span className="font-mono tabular-nums">{formatMonth(m.month)}</span> },
    { key: "regime", header: "Régimen", align: "left", cell: (m) => MACRO_REGIME_META[m.regime].label },
    { key: "g", header: "Actividad YoY", cell: (m) => formatPct(m.growthYoY, 1) },
    { key: "gd", header: "Δ 3m act. (pp)", cell: (m) => signedNum(m.growthDelta, 2) },
    { key: "i", header: "Inflación YoY", cell: (m) => formatPct(m.inflationYoY, 1) },
    { key: "id", header: "Δ 3m inf. (pp)", cell: (m) => signedNum(m.inflationDelta, 2) },
  ];

  type PerfTableRow = {
    key: string;
    portfolio: string;
    regime: string;
    months: number;
    annualized: number | null;
    avgMonthly: number | null;
    vol: number | null;
    posPct: number | null;
    worst: { month: string; value: number } | null;
  };
  const perfTableRows: PerfTableRow[] = portfolioSeries.flatMap((s) =>
    MACRO_REGIME_ORDER.map((id) => {
      const b = s.summary.byRegime[id];
      return {
        key: `${s.key}-${id}`,
        portfolio: s.label,
        regime: MACRO_REGIME_META[id].short,
        months: b.months,
        annualized: b.annualizedReturn,
        avgMonthly: b.avgMonthlyReturn,
        vol: b.volatility,
        posPct: b.positivePct,
        worst: b.worstMonth,
      };
    })
  );
  const perfColumns: DataColumn<PerfTableRow>[] = [
    { key: "p", header: "Cartera", align: "left", cell: (r) => r.portfolio },
    { key: "r", header: "Régimen", align: "left", cell: (r) => r.regime },
    { key: "m", header: "Meses", cell: (r) => String(r.months) },
    { key: "ann", header: "Anualizado", cell: (r) => (r.annualized === null ? "s/d" : <SignedNumber value={r.annualized * 100} decimals={1} suffix="%" />) },
    { key: "avg", header: "Prom. mensual", cell: (r) => (r.avgMonthly === null ? "s/d" : <SignedNumber value={r.avgMonthly * 100} decimals={2} suffix="%" />) },
    { key: "vol", header: "Volatilidad", cell: (r) => orNoData(r.vol, (v) => pct(v, 1)) },
    { key: "pos", header: "% pos.", cell: (r) => orNoData(r.posPct, (v) => pct(v, 0)) },
    { key: "w", header: "Peor mes", cell: (r) => (r.worst ? `${pct(r.worst.value, 1, true)} (${formatMonth(r.worst.month)})` : "s/d") },
  ];

  const assetColumns: DataColumn<(typeof assetRows)[number]>[] = [
    { key: "asset", header: "Activo", align: "left", cell: (r) => r.label },
    ...MACRO_REGIME_ORDER.map(
      (id): DataColumn<(typeof assetRows)[number]> => ({
        key: id,
        header: MACRO_REGIME_META[id].short,
        cell: (r) => {
          const b = r.summary.byRegime[id];
          const val = metric === "annualized" ? b.annualizedReturn : b.avgMonthlyReturn;
          if (val === null) return <span className="text-[var(--ink-secondary)]">s/d</span>;
          return <SignedNumber value={val * 100} decimals={metric === "annualized" ? 1 : 2} suffix="%" />;
        },
      })
    ),
  ];

  const controls = (
    <div className="flex flex-wrap items-center gap-2">
      <Segmented<MacroRegion> label="Economía del reloj macro" options={REGIONS} value={regionKey} onChange={setRegionKey} />
      <Segmented<WindowMonths> label="Ventana de trayectoria" options={WINDOWS} value={windowMonths} onChange={setWindowMonths} />
      <button
        type="button"
        onClick={regimes.refresh}
        disabled={regimes.status === "loading"}
        aria-label="Actualizar regímenes macro"
        title="Actualizar"
        className="inline-flex min-h-8 cursor-pointer items-center gap-1 rounded-lg border border-[var(--border-hairline)] px-2 text-xs text-[var(--ink-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--ink-primary)] disabled:cursor-default disabled:opacity-60"
      >
        <RefreshCw aria-hidden className={`h-3.5 w-3.5 ${regimes.status === "loading" ? "motion-safe:animate-spin" : ""}`} />
        <span className="hidden sm:inline">Actualizar</span>
      </button>
    </div>
  );

  const primarySummary = portfolioSeries[0]?.summary ?? null;
  const barRange = barData.flatMap((row) =>
    portfolioSeries.flatMap((s) => {
      const v = row[s.key];
      return typeof v === "number" ? [v] : [];
    })
  );
  const barYAxis = barRange.length > 0 ? buildLinearAxis([...barRange, 0], { pad: Math.max(2, (Math.max(...barRange, 0) - Math.min(...barRange, 0)) * 0.12) }) : null;

  return (
    <div className="@container space-y-3">
      <Card
        id="inv-reloj"
        title="Reloj de inversión (Investment Clock)"
        note={
          payload
            ? `${payload.growthLabel} vs. ${payload.inflationLabel}. Trayectoria de los últimos ${windowMonths} meses.`
            : "Clasificación descriptiva según la aceleración de actividad e inflación interanuales."
        }
        controls={controls}
        issue={payload?.error ?? null}
      >
        <HowItWorks>
          <p>
            Cada mes se ubica según el cambio de 3 meses en el promedio móvil trimestral (<code>MA3(t) − MA3(t−3)</code>) de la variación interanual de actividad e inflación, exigiendo 6 meses consecutivos sin huecos.
          </p>
          <p>
            Para EE.UU. usa <code>INDPRO</code> (Reserva Federal) y <code>CPIAUCSL</code> (BLS) vía FRED, más el spread <code>10Y–2Y</code> del Tesoro de EE.UU. Para Argentina reutiliza el EMAE y el IPC nacional del INDEC.
          </p>
          <p>
            Es un análisis descriptivo ex-post con rezago de publicación (EMAE ~54 días, IPC ~17 días, INDPRO/CPI ~15–20 días): no es una señal en tiempo real ni una recomendación de inversión.
          </p>
        </HowItWorks>

        {!regimes.data && regimes.status === "loading" && (
          <div role="status" className="flex min-h-80 items-center justify-center rounded-lg bg-[var(--surface-subtle)] px-6 text-center text-[0.8125rem] text-[var(--ink-secondary)]">
            Consultando series macroeconómicas de EE.UU. y Argentina…
          </div>
        )}

        {!regimes.data && regimes.status === "error" && (
          <div className="space-y-2">
            <SourceIssue text="No se pudo consultar el servicio de regímenes macro." />
            <button type="button" onClick={regimes.refresh} className={`inline-flex min-h-8 cursor-pointer items-center text-[0.8125rem] text-[var(--ink-secondary)] ${LINK}`}>
              Reintentar
            </button>
          </div>
        )}

        {payload && payload.months.length === 0 && (
          <EmptyChart text={payload.error ?? `Sin datos suficientes de ${payload.label} para armar el reloj macro.`} />
        )}

        {payload && payload.months.length > 0 && (
          <>
            <Figures items={figures} />
            <div className="mb-2 grid grid-cols-2 gap-2 text-xs @3xl:grid-cols-4">
              {MACRO_REGIME_ORDER.map((id) => {
                const meta = MACRO_REGIME_META[id];
                return (
                  <div key={id} className="rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-subtle)] px-2.5 py-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5 font-medium text-[var(--ink-primary)]">
                        <span aria-hidden className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ backgroundColor: meta.color }} />
                        {meta.short}
                      </span>
                      <span className="font-mono tabular-nums text-[var(--ink-secondary)]">{windowCounts[id]}m</span>
                    </div>
                    <p className="mt-0.5 text-[0.6875rem] text-[var(--ink-secondary)]">
                      Act. {meta.growthDir === "Acelera" ? "↑" : "↓"} · Inf. {meta.inflationDir === "Acelera" ? "↑" : "↓"}
                    </p>
                  </div>
                );
              })}
            </div>
            {showTable ? (
              <DataTable
                caption={`Trayectoria mensual del reloj macro de ${payload.label}`}
                columns={trajectoryColumns}
                rows={[...recentMonths].reverse()}
                rowKey={(m) => m.month}
                minHeight="min-h-80"
              />
            ) : (
              <InvestmentClockChart region={payload} months={recentMonths} />
            )}
            <TableToggle shown={showTable} onToggle={() => setShowTable((v) => !v)} />
            <CardNote>
              Fuentes:{" "}
              {payload.sources.map((s, i) => (
                <span key={s.name}>
                  {i > 0 && " · "}
                  {s.url ? (
                    <a href={s.url} target="_blank" rel="noreferrer" className={LINK}>
                      {s.name}
                    </a>
                  ) : (
                    s.name
                  )}
                </span>
              ))}
              . Los retornos en dólares se cruzan contra meses con al menos 10 ruedas operadas.
            </CardNote>
          </>
        )}
      </Card>

      <Card
        id="inv-regimenes-carteras"
        title="Rendimiento de tus carteras por régimen"
        note={
          payload
            ? `Cruce histórico de retornos mensuales en dólares contra el reloj de ${payload.label}.`
            : "Esperando los regímenes macro para cruzar las carteras."
        }
        controls={<Segmented<MetricMode> label="Métrica por régimen" options={METRIC_OPTIONS} value={metric} onChange={setMetric} />}
      >
        {!payload || payload.months.length === 0 ? (
          <EmptyChart text="Cuando lleguen los datos macro se cruzan contra tus carteras." />
        ) : portfolioSeries.length === 0 ? (
          <EmptyChart text="Cargá al menos una cartera con historia para evaluar su rendimiento por régimen." />
        ) : (
          <>
            <Legend items={portfolioSeries.map((s) => ({ label: s.label, color: s.color, mark: "bar" as const }))} />
            {barYAxis && (
              <ChartFrame label="Retorno por régimen macro de las carteras y el benchmark" className="min-h-72">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={barData} margin={{ top: 10, right: 16, bottom: 10, left: 6 }}>
                    <CartesianGrid {...GRID_PROPS} />
                    <XAxis dataKey="regime" tick={Y_AXIS_PROPS.tick} tickLine={false} axisLine={{ stroke: "var(--border-strong)" }} />
                    <YAxis
                      {...Y_AXIS_PROPS}
                      domain={barYAxis.domain}
                      ticks={barYAxis.ticks}
                      tickFormatter={(v: number) => `${formatNumberAR(v, barYAxis.decimals)}%`}
                    />
                    <ReferenceLine y={0} stroke="var(--border-strong)" />
                    <Tooltip
                      cursor={{ fill: "var(--surface-subtle)", opacity: 0.45 }}
                      content={({ active: on, payload: items }) => {
                        if (!on || !items?.length) return null;
                        const row = items[0].payload as Record<string, string | number | null>;
                        return (
                          <TooltipBox
                            title={String(row.fullName ?? row.regime)}
                            rows={portfolioSeries.map((s) => {
                              const v = row[s.key];
                              return {
                                label: s.label,
                                value: typeof v === "number" ? `${signedNum(v, 1)}%` : "s/d (< 3m)",
                              };
                            })}
                          />
                        );
                      }}
                    />
                    {portfolioSeries.map((s) => (
                      <Bar key={s.key} dataKey={s.key} name={s.label} fill={s.color} radius={[4, 4, 0, 0]} isAnimationActive={false} />
                    ))}
                  </BarChart>
                </ResponsiveContainer>
              </ChartFrame>
            )}
            <div tabIndex={0} role="region" aria-label="Detalle de rendimiento y riesgo de cada cartera por régimen macro" className="mt-3 overflow-x-auto">
              <div className="min-w-[42rem]">
                <DataTable
                  caption="Detalle de rendimiento y riesgo de cada cartera por régimen macro"
                  columns={perfColumns}
                  rows={perfTableRows}
                  rowKey={(r) => r.key}
                />
              </div>
            </div>
            <CardNote>
              {primarySummary && primarySummary.totalMatchedMonths > 0
                ? `Muestra común (${portfolioSeries[0].label}): ${formatMonth(primarySummary.fromMonth)} a ${formatMonth(primarySummary.toMonth)} (${primarySummary.totalMatchedMonths} meses completos). Con menos de 3 meses en un régimen, el retorno anualizado y la volatilidad quedan en s/d.`
                : "No hay meses completos en común entre las carteras y la serie macro."}
            </CardNote>
          </>
        )}
      </Card>

      <Card
        id="inv-regimenes-activos"
        title="Activos de tu cartera en cada régimen"
        note={`Cartera activa (${active.portfolio.name || "sin nombre"}) · ${metric === "annualized" ? "retorno compuesto anualizado" : "promedio mensual simple"}.`}
      >
        {!payload || payload.months.length === 0 ? (
          <EmptyChart text="Sin serie macro disponible para comparar activos." />
        ) : assetRows.length === 0 ? (
          <EmptyChart text="No hay activos con historia común suficiente en la cartera activa." />
        ) : (
          <div tabIndex={0} role="region" aria-label="Retorno de cada activo de la cartera activa según el régimen macro" className="overflow-x-auto">
            <div className="min-w-[34rem]">
              <DataTable
                caption="Retorno de cada activo de la cartera activa según el régimen macro"
                columns={assetColumns}
                rows={assetRows}
                rowKey={(r) => r.id}
              />
            </div>
          </div>
        )}
      </Card>
    </div>
  );
}
