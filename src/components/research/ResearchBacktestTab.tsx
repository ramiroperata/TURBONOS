"use client";

import { useMemo, useState } from "react";
import { CartesianGrid, Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { buildLinearAxis } from "@/lib/axisTicks";
import { formatDateAR, formatMoney, formatNumberAR } from "@/lib/format";
import { sampleIndexes } from "@/lib/research/lab";
import type { BacktestResult, PortfolioMetrics, RollingPoint } from "@/types/research";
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
import { BENCHMARK_COLOR, NameWithDot, Notices, num, orNoData, pct, type ResearchTabProps } from "./shared";

interface ChartSeries {
  key: string;
  name: string;
  color: string;
  isDashed: boolean;
  result: BacktestResult;
}

type Row = { date: string } & Record<string, number | string | null>;

const LONG_YEARS = 4;
const yearOf = (date: string) => date.slice(0, 4);

const RED = "text-[var(--signal-neg)]";

/** Una fila por fecha elegida y una columna por cartera. */
function rowsOf(series: readonly ChartSeries[], valueAt: (r: BacktestResult, from: number, i: number) => number | null): Row[] {
  const dates = series[0]?.result.points ?? [];
  const at = sampleIndexes(dates.length);
  return at.map((i, k) => ({
    date: dates[i].date,
    ...Object.fromEntries(series.map((s) => [s.key, valueAt(s.result, k === 0 ? 0 : at[k - 1] + 1, i)])),
  }));
}

function SeriesChart({
  label,
  series,
  rows,
  decimals,
  suffix = "",
  reference,
  max,
  className = "min-h-64",
}: {
  label: string;
  series: readonly ChartSeries[];
  rows: readonly Row[];
  decimals: number;
  suffix?: string;
  reference?: number;
  max?: number;
  className?: string;
}) {
  const axis = useMemo(() => {
    const values = rows.flatMap((r) => series.flatMap((s) => (typeof r[s.key] === "number" ? [r[s.key] as number] : [])));
    if (reference !== undefined) values.push(reference);
    const spread = Math.max(...values) - Math.min(...values) || 1;
    const scale = buildLinearAxis(values, { pad: spread * 0.04 });
    return max === undefined ? scale : { ...scale, domain: [scale.domain[0], max] as [number, number], ticks: scale.ticks.filter((t) => t <= max) };
  }, [rows, series, reference, max]);
  // Con muchos años, el mes solo no dice nada: va una marca por año.
  const yearStarts = rows.flatMap((r, i) => (i > 0 && yearOf(rows[i - 1].date) !== yearOf(r.date) ? [r.date] : []));
  const isLong = yearStarts.length >= LONG_YEARS;
  return (
    <ChartFrame label={label} className={className}>
      <ResponsiveContainer width="100%" height="100%">
        <LineChart data={rows as Row[]} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
          <CartesianGrid {...GRID_PROPS} />
          <XAxis {...SESSION_AXIS_PROPS} minTickGap={28} {...(isLong && { ticks: yearStarts, tickFormatter: yearOf })} />
          <YAxis {...Y_AXIS_PROPS} domain={axis.domain} ticks={axis.ticks} tickFormatter={(v: number) => `${formatNumberAR(v, axis.decimals)}${suffix}`} />
          {reference !== undefined && <ReferenceLine y={reference} stroke="var(--border-strong)" />}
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
                    value: orNoData(row[s.key] as number | null, (v) => `${formatNumberAR(v, decimals)}${suffix}`),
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

const legendOf = (series: readonly ChartSeries[]) =>
  series.map((s) => ({ label: s.name, color: s.color, mark: s.isDashed ? ("dashed" as const) : ("line" as const) }));

interface KpiRow {
  label: string;
  hint: string;
  read: (r: BacktestResult) => string;
}

const relative = (read: (m: NonNullable<PortfolioMetrics["relative"]>) => number | null, write: (v: number) => string) => (r: BacktestResult) =>
  r.metrics.relative ? orNoData(read(r.metrics.relative), write) : "—";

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
  { label: "Costos pagados", hint: "Por rebalancear", read: (r) => formatMoney(r.totalCostsPaid, "USD", false, 0) },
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

export function ResearchBacktestTab({ runs, benchmark, isLoading }: ResearchTabProps) {
  const [rolling, setRolling] = useState<RollingKey>("cagr1Y");
  const [picked, setPicked] = useState<string | null>(null);
  const [showMore, setShowMore] = useState(false);
  const [asTable, setAsTable] = useState(false);

  const series = useMemo<ChartSeries[]>(
    () => [
      ...runs.flatMap((r) =>
        r.result ? [{ key: `c${r.portfolio.slot}`, name: r.portfolio.name || "Sin nombre", color: r.color, isDashed: false, result: r.result }] : []
      ),
      ...(benchmark ? [{ key: "bench", name: benchmark.label, color: BENCHMARK_COLOR, isDashed: true, result: benchmark.result }] : []),
    ],
    [runs, benchmark]
  );
  const growth = useMemo(() => rowsOf(series, (r, _, i) => r.points[i].twrIndex * 100), [series]);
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

  if (!series.some((s) => s.key !== "bench")) {
    return (
      <Card id="inv-backtest" title="Backtest" note="Cómo le hubiera ido a cada cartera.">
        <EmptyChart text={isLoading ? "Bajando la historia de precios…" : "Ninguna cartera tiene la historia completa para simular."} />
      </Card>
    );
  }

  const detail = series.find((s) => s.key === picked) ?? series[0];
  const { dates, warnings } = {
    dates: [series[0].result.points[0].date, series[0].result.points.at(-1)!.date],
    warnings: series.flatMap((s) => [...s.result.warnings, ...s.result.metrics.warnings].map((w) => `${s.name}: ${w}`)),
  };
  const kpiColumns: DataColumn<KpiRow>[] = [
    {
      key: "label",
      header: "Medida",
      align: "left",
      cell: (k) => (
        <>
          {k.label}
          <span className="hidden text-xs text-[var(--ink-secondary)] @2xl:block">{k.hint}</span>
        </>
      ),
    },
    ...series.map(
      (s): DataColumn<KpiRow> => ({
        key: s.key,
        header: <NameWithDot color={s.color} name={s.name} isDashed={s.isDashed} />,
        cell: (k) => k.read(s.result),
      })
    ),
  ];
  const pointColumns: DataColumn<Row>[] = [
    { key: "date", header: "Fecha", align: "left", cell: (r) => formatDateAR(r.date) },
    ...series.map((s): DataColumn<Row> => ({ key: s.key, header: s.name, cell: (r) => num(r[s.key] as number | null, 1) })),
  ];
  const yearEnds = growth.filter((r, i) => i === growth.length - 1 || growth[i + 1].date.slice(0, 4) !== r.date.slice(0, 4)).toReversed();
  const detailPicker = series.length > 1 && (
    <div className="max-w-full overflow-x-auto">
      <div className="w-max">
        <Segmented label="Cartera" value={detail.key} onChange={setPicked} options={series.map((s) => ({ value: s.key, label: s.name }))} />
      </div>
    </div>
  );

  return (
    <div className="@container">
      <div className="grid gap-3 @5xl:grid-cols-12">
        <Card
          id="inv-evolucion"
          className="@5xl:col-span-7"
          title="Evolución en base 100"
          note={`Rendimiento en dólares del ${formatDateAR(dates[0])} al ${formatDateAR(dates[1])}, con costos y sin el efecto de los aportes.`}
        >
          <Legend items={legendOf(series)} />
          {asTable ? (
            <DataTable caption="Índice al cierre de cada año" columns={pointColumns} rows={yearEnds} rowKey={(r) => r.date} minHeight="min-h-72" />
          ) : (
            <SeriesChart label="Evolución de cada cartera en base 100" series={series} rows={growth} decimals={1} reference={100} className="min-h-72" />
          )}
          <TableToggle shown={asTable} onToggle={() => setAsTable(!asTable)} />
        </Card>

        <Card id="inv-medidas" className="@container @5xl:col-span-5" title="Rendimiento y riesgo" note="Con retornos diarios. s/d: la muestra no alcanza para calcularlo.">
          <div className="min-w-0 overflow-x-auto">
            <DataTable
              caption="Medidas de rendimiento y riesgo por cartera"
              columns={kpiColumns}
              rows={showMore ? [...KPIS, ...MORE] : KPIS}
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
