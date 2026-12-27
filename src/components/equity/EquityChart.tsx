"use client";

import { useId, useMemo, useState } from "react";
import { format, parseISO, subMonths } from "date-fns";
import {
  CartesianGrid,
  ComposedChart,
  Line,
  ReferenceDot,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  usePlotArea,
  useXAxisScale,
  useYAxisScale,
  XAxis,
  YAxis,
} from "recharts";
import {
  ChartFrame,
  DataTable,
  EmptyChart,
  GRID_PROPS,
  MacroCard,
  MAIN_COLOR,
  Segmented,
  SESSION_AXIS_PROPS,
  TableToggle,
  TooltipBox,
  Y_AXIS_PROPS,
} from "@/components/macro/parts";
import { canUseLog, distancePct, logTicks, movingAverage } from "@/engine/equity/chartSeries";
import type { EquityCurrency } from "@/engine/equity/periodReturns";
import type { PricePoint } from "@/engine/equity/priceSeries";
import type { ReturnPanel } from "@/engine/portfolio/returnPanel";
import { buildBarAxis, buildLinearAxis } from "@/lib/axisTicks";
import { toggleReference, type ReferenceOption } from "@/lib/equity/references";
import { formatAxisCompact, formatDateAR, formatMoney, formatPct } from "@/lib/format";
import { NBSP } from "@/lib/macro/formatMacro";
import { monthTicks } from "./chartAxis";
import { ComparisonChart, REFERENCE_COLORS } from "./ComparisonChart";

/** Un papel de centavos necesita más decimales: en dólares, el Panel General está lleno. */
const priceDecimals = (value: number) => (Math.abs(value) >= 1 ? 2 : Math.abs(value) >= 0.1 ? 3 : 4);

/** Precio por papel en la moneda elegida. "Real" son pesos de hoy. */
export const priceText = (value: number | null, currency: EquityCurrency): string =>
  value === null ? "sin dato" : formatMoney(value, isDollar(currency) ? "USD" : "ARS", false, priceDecimals(value));

/** Monto operado, corto: "US$ 10,3 M". */
export const amountText = (value: number | null, prefix = "US$"): string =>
  value === null ? "sin dato" : formatAxisCompact(value, { prefix: `${prefix}${NBSP}` });

const isDollar = (currency: EquityCurrency) => currency === "MEP" || currency === "CCL";

/** Un split o un cambio de ratio, para marcarlo en el gráfico y explicarlo abajo. */
export interface ChartEvent {
  date: string;
  /** Corto, sobre la línea: "10 a 1". */
  mark: string;
}

type Range = "3M" | "6M" | "1A" | "3A" | "MAX";
const RANGES: ReadonlyArray<{ value: Range; label: string; months: number | null }> = [
  { value: "3M", label: "3M", months: 3 },
  { value: "6M", label: "6M", months: 6 },
  { value: "1A", label: "1A", months: 12 },
  { value: "3A", label: "3A", months: 36 },
  { value: "MAX", label: "Todo", months: null },
];

/** Las ruedas del rango, desde el primer precio. */
function pointsInRange<T extends PricePoint>(points: readonly T[], range: Range): T[] {
  const months = RANGES.find((r) => r.value === range)?.months ?? null;
  const last = points.at(-1);
  const from = months === null || !last ? "" : format(subMonths(parseISO(last.date), months), "yyyy-MM-dd");
  const start = points.findIndex((p) => p.date >= from && p.price !== null);
  return start < 0 ? [] : points.slice(start);
}

/** Sin vecinos con precio no hay línea que dibujar: esa rueda va con un punto. */
const isLonely = (rows: readonly PricePoint[], i: number) =>
  rows[i].price !== null && (rows[i - 1]?.price ?? null) === null && (rows[i + 1]?.price ?? null) === null;

const X_PADDING = { left: 6, right: 8 };
const MARGIN = { top: 8, right: 4, bottom: 0, left: 0 };
const MAX_BAR_PX = 14;

/** Las barras de lo operado, en un solo trazo: con ocho años de ruedas, un elemento por barra traba la pantalla. */
function TurnoverBars({ rows }: { rows: readonly PricePoint[] }) {
  const x = useXAxisScale();
  const y = useYAxisScale();
  const plot = usePlotArea();
  const base = y?.(0);
  if (!x || !y || !plot || base === undefined) return null;
  const slot = (plot.width - X_PADDING.left - X_PADDING.right) / Math.max(1, rows.length - 1);
  const width = Math.min(MAX_BAR_PX, Math.max(0.75, slot * 0.7));
  const path = rows
    .map(({ date, turnoverUsd }) => {
      const [cx, top] = [x(date), turnoverUsd ? y(turnoverUsd) : undefined];
      return cx === undefined || top === undefined ? "" : `M${(cx - width / 2).toFixed(2)},${base.toFixed(2)}V${top.toFixed(2)}h${width.toFixed(2)}V${base.toFixed(2)}Z`;
    })
    .join("");
  return <path d={path} fill="var(--ink-muted)" />;
}

/** Dónde está el último precio respecto de una media. */
function averageText({ key, label, sessions }: (typeof AVERAGES)[number], last: ChartRow): string {
  const distance = distancePct(last.price, last[key]);
  if (distance === null) return `${label}: no hay ${sessions} cierres para promediar.`;
  return `El último precio está ${formatPct(Math.abs(distance), 1)} por ${distance >= 0 ? "encima" : "debajo"} de la ${label}.`;
}

const paneTitle = "mb-0.5 text-xs text-[var(--ink-secondary)]";

const UNIT_TITLE: Record<EquityCurrency, string> = {
  ARS: "Precio, en pesos",
  MEP: "Precio, en dólares MEP",
  CCL: "Precio, en dólares CCL",
  REAL: "Precio, en pesos de hoy",
};

const ADJUSTED_TITLE: Record<EquityCurrency, string> = {
  ARS: "Precio ajustado por dividendos, en pesos",
  MEP: "Precio ajustado por dividendos, en dólares MEP",
  CCL: "Precio ajustado por dividendos, en dólares CCL",
  REAL: "Precio ajustado por dividendos, en pesos de hoy",
};

const CURRENCY_TEXT: Record<EquityCurrency, string> = { ARS: "en pesos", MEP: "en dólares MEP", CCL: "en dólares CCL", REAL: "en pesos de hoy" };

type Mode = "precio" | "comparar";
const MODES: ReadonlyArray<{ value: Mode; label: string }> = [
  { value: "precio", label: "Precio" },
  { value: "comparar", label: "Base 100" },
];
type Scale = "lineal" | "log";
const SCALES: ReadonlyArray<{ value: Scale; label: string }> = [
  { value: "lineal", label: "Lineal" },
  { value: "log", label: "Logarítmica" },
];

/** Medias simples sobre los cierres. Son una referencia de nivel: no se marca ningún cruce. */
const AVERAGES = [
  { sessions: 50, key: "ma50", label: "MA50", color: "var(--data-series-2)" },
  { sessions: 200, key: "ma200", label: "MA200", color: "var(--data-series-5)" },
] as const;
type AverageKey = (typeof AVERAGES)[number]["key"];
type ChartRow = PricePoint & Record<AverageKey, number | null>;

/** Un botón que prende o apaga una línea. */
function LineToggle({ label, title, color, isOn, onToggle }: { label: string; title: string; color: string | undefined; isOn: boolean; onToggle: () => void }) {
  return (
    <button
      type="button"
      title={title}
      aria-pressed={isOn}
      onClick={onToggle}
      className={`inline-flex min-h-8 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-lg border px-2.5 text-[0.8125rem] font-medium transition-colors ${
        isOn
          ? "border-[var(--border-strong)] bg-[var(--surface-subtle)] text-[var(--ink-primary)]"
          : "border-[var(--border-hairline)] text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]"
      }`}
    >
      <span aria-hidden className="h-2 w-2 rounded-full border border-[var(--ink-muted)]" style={isOn && color ? { backgroundColor: color, borderColor: color } : undefined} />
      {label}
    </button>
  );
}

interface EquityChartProps {
  symbol: string;
  /** Todas las ruedas, en la moneda elegida. */
  points: readonly PricePoint[];
  /** Los precios ya vienen ajustados por dividendos. */
  isTotalReturn?: boolean;
  currency: EquityCurrency;
  /** El dólar y el CER con que se pasan las referencias a la moneda elegida. */
  panel: ReturnPanel | null;
  /** Con qué se puede comparar. */
  references: readonly ReferenceOption[];
  events: readonly ChartEvent[];
  /** Fecha del CER con que se llevan los pesos a hoy. */
  cerDate: string | null;
  /** Qué se muestra si no hay ninguna rueda con precio. */
  emptyText: string;
  issue?: string | null;
  /** Aclaraciones de abajo: splits, dónde empieza la historia. */
  notes?: React.ReactNode;
  /** Solo el precio, con el rango: las medias, la escala y la comparación van en Precio y riesgo. */
  isSimple?: boolean;
  className?: string;
}

/** Precio por rueda en la moneda elegida y, abajo, lo operado. Los huecos quedan vacíos. */
export function EquityChart({ symbol, points, isTotalReturn = false, currency, panel, references, events, cerDate, emptyText, issue, notes, isSimple = false, className }: EquityChartProps) {
  const [range, setRange] = useState<Range>("1A");
  const [showTable, setShowTable] = useState(false);
  const syncId = useId();
  const [mode, setMode] = useState<Mode>("precio");
  const [scale, setScale] = useState<Scale>("lineal");
  const [averages, setAverages] = useState<readonly AverageKey[]>([]);
  const [chosenIds, setChosenIds] = useState<readonly string[]>(() => references.slice(0, 1).map((r) => r.id));
  const chosen = useMemo(() => chosenIds.flatMap((id) => references.find((r) => r.id === id) ?? []), [chosenIds, references]);
  // Las medias salen de toda la historia: si no, en un rango corto no habría 200 ruedas para promediar.
  const all = useMemo<ChartRow[]>(() => {
    const closes = points.map((p) => p.price);
    const [ma50, ma200] = AVERAGES.map(({ sessions }) => movingAverage(closes, sessions));
    return points.map((p, i) => ({ ...p, ma50: ma50[i], ma200: ma200[i] }));
  }, [points]);
  const rows = useMemo(() => pointsInRange(all, range), [all, range]);
  const hasTurnover = rows.some((r) => r.turnoverUsd !== null);

  const priced = rows.filter((r): r is ChartRow & { price: number } => r.price !== null);
  const [first, last] = [priced[0], priced.at(-1)];
  const prices = priced.map((r) => r.price);
  const [low, high] = [Math.min(...prices), Math.max(...prices)];

  const shownAverages = AVERAGES.filter((a) => averages.includes(a.key));
  const drawnLevels = [...prices, ...shownAverages.flatMap((a) => rows.flatMap((r) => r[a.key] ?? []))];
  const [bottom, top] = [Math.min(...drawnLevels), Math.max(...drawnLevels)];
  const canLog = canUseLog(prices);
  const isLog = scale === "log" && canLog;
  const linearAxis = buildLinearAxis(drawnLevels, { pad: (top - bottom) * 0.06 || top * 0.02, min: 0, targetCount: 5 });
  const logMarks = isLog ? logTicks(bottom / 1.04, top * 1.04) : [];
  const priceAxis =
    logMarks.length > 0
      ? { domain: [bottom / 1.04, top * 1.04], ticks: logMarks, decimals: Math.max(0, ...logMarks.map((t) => (String(t).split(".")[1] ?? "").length)) }
      : linearAxis;
  const turnoverAxis = buildBarAxis(rows.map((r) => r.turnoverUsd), 3);
  const priceTick = (v: number) => formatMoney(v, isDollar(currency) ? "USD" : "ARS", false, priceAxis.decimals);
  const turnoverTick = (v: number) => formatAxisCompact(v);
  const axisWidth = Math.max(Y_AXIS_PROPS.width, ...priceAxis.ticks.map((v) => priceTick(v).length * 7.4 + 8), ...turnoverAxis.ticks.map((v) => turnoverTick(v).length * 7.4 + 8));
  const ticks = monthTicks(rows.map((r) => r.date));
  const shownEvents = rows.length > 0 ? events.filter((e) => e.date > rows[0].date && rows.some((r) => r.date === e.date)) : [];
  const middle = rows[Math.floor(rows.length / 2)]?.date ?? "";
  const hasLonely = rows.some((_, i) => isLonely(rows, i));

  const unitTitle = (isTotalReturn ? ADJUSTED_TITLE : UNIT_TITLE)[currency];
  const title = currency === "REAL" && cerDate ? `${unitTitle} (CER del ${formatDateAR(cerDate)})` : unitTitle;
  const cellPrice = (r: PricePoint) => (r.price === null ? "sin precio" : priceText(r.price, currency));
  const cellTurnover = (r: PricePoint) => (r.turnoverUsd === null ? (r.price === null ? "no operó" : "sin dato") : amountText(r.turnoverUsd));

  return (
    <MacroCard
      id="ficha-precio"
      title={isTotalReturn ? "Historia con dividendos" : "Historia del precio"}
      note={first && last ? `Cierre de cada rueda, del ${formatDateAR(first.date)} al ${formatDateAR(last.date)}.` : "Cierre de cada rueda."}
      issue={issue}
      className={className}
      controls={<Segmented label="Rango del gráfico" options={RANGES} value={range} onChange={setRange} />}
    >
      {first && !isSimple && (
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <Segmented label="Qué muestra el gráfico" options={MODES} value={mode} onChange={setMode} />
          {canLog && <Segmented label="Escala" options={SCALES} value={scale} onChange={setScale} />}
          {mode === "precio"
            ? AVERAGES.map((a) => (
                <LineToggle
                  key={a.key}
                  label={a.label}
                  title={`Promedio simple de los últimos ${a.sessions} cierres`}
                  color={a.color}
                  isOn={averages.includes(a.key)}
                  onToggle={() => setAverages((on) => (on.includes(a.key) ? on.filter((k) => k !== a.key) : [...on, a.key]))}
                />
              ))
            : references.map((r) => (
                <LineToggle
                  key={r.id}
                  label={r.label}
                  title={r.detail}
                  color={REFERENCE_COLORS[chosen.indexOf(r)]}
                  isOn={chosen.includes(r)}
                  onToggle={() => setChosenIds((ids) => toggleReference(ids, r.id, references))}
                />
              ))}
        </div>
      )}
      {!first || !last ? (
        <EmptyChart text={emptyText} />
      ) : mode === "comparar" ? (
        <ComparisonChart
          symbol={symbol}
          points={points}
          panel={panel}
          chosen={chosen}
          currency={currency}
          currencyText={CURRENCY_TEXT[currency]}
          basis={isTotalReturn ? "total" : "price"}
          isLog={scale === "log"}
          from={first.date}
          showTable={showTable}
        />
      ) : showTable ? (
        <DataTable
          caption={`${title}, y operado de ${symbol} en cada rueda`}
          minHeight="min-h-80"
          rows={[...rows].reverse()}
          rowKey={(r) => r.date}
          columns={[
            { key: "fecha", header: "Rueda", align: "left", className: "whitespace-nowrap", cell: (r) => formatDateAR(r.date) },
            { key: "precio", header: title, cell: cellPrice },
            ...shownAverages.map((a) => ({ key: a.key, header: a.label, cell: (r: ChartRow) => priceText(r[a.key], currency) })),
            ...(hasTurnover ? [{ key: "operado", header: "Operado", cell: cellTurnover }] : []),
          ]}
        />
      ) : (
        <ChartFrame
          className="min-h-80"
          label={`${title}, de ${symbol}: ${priceText(first.price, currency)} el ${formatDateAR(first.date)} y ${priceText(last.price, currency)} el ${formatDateAR(last.date)}. Mínimo ${priceText(low, currency)}, máximo ${priceText(high, currency)}.`}
        >
          <div className="flex h-full flex-col">
            <p className={paneTitle}>{title}</p>
            <div className="min-h-0 flex-1">
              <ResponsiveContainer width="100%" height="100%">
                <ComposedChart data={rows} syncId={syncId} margin={MARGIN} accessibilityLayer={false}>
                  <CartesianGrid {...GRID_PROPS} />
                  <XAxis {...SESSION_AXIS_PROPS} ticks={ticks} padding={X_PADDING} hide={hasTurnover} />
                  <YAxis {...Y_AXIS_PROPS} width={axisWidth} scale={logMarks.length > 0 ? "log" : "linear"} domain={priceAxis.domain} ticks={priceAxis.ticks} tickFormatter={priceTick} />
                  {shownEvents.map((e) => (
                    <ReferenceLine
                      key={e.date}
                      x={e.date}
                      stroke="var(--ink-secondary)"
                      strokeDasharray="4 4"
                      label={{
                        value: e.mark,
                        position: e.date > middle ? "insideTopRight" : "insideTopLeft",
                        fill: "var(--ink-secondary)",
                        fontSize: "0.6875rem",
                      }}
                    />
                  ))}
                  <Tooltip
                    cursor={{ stroke: "var(--ink-secondary)", strokeDasharray: "3 3" }}
                    content={({ active, label }) => {
                      const row = active ? rows.find((r) => r.date === label) : undefined;
                      return row ? (
                        <TooltipBox
                          date={row.date}
                          rows={[
                            { label: isTotalReturn ? "Precio ajustado" : "Precio", value: cellPrice(row), color: MAIN_COLOR },
                            ...shownAverages.map((a) => ({ label: a.label, value: priceText(row[a.key], currency), color: a.color })),
                            ...(hasTurnover ? [{ label: "Operado", value: cellTurnover(row), color: "var(--ink-muted)" }] : []),
                          ]}
                        />
                      ) : null;
                    }}
                  />
                  {shownAverages.map((a) => (
                    <Line key={a.key} dataKey={a.key} stroke={a.color} strokeWidth={1.5} strokeLinejoin="round" dot={false} activeDot={false} connectNulls isAnimationActive={false} />
                  ))}
                  <Line
                    dataKey="price"
                    stroke={MAIN_COLOR}
                    strokeWidth={rows.length > 500 ? 1.5 : 2}
                    strokeLinejoin="round"
                    connectNulls={false}
                    dot={
                      hasLonely &&
                      (({ cx, cy, index, key }) =>
                        isLonely(rows, index) && cx != null && cy != null ? <circle key={key} cx={cx} cy={cy} r={2} fill={MAIN_COLOR} /> : <g key={key} />)
                    }
                    activeDot={{ r: 4, fill: MAIN_COLOR, stroke: "var(--surface-panel)", strokeWidth: 2 }}
                    isAnimationActive={false}
                  />
                  <ReferenceDot x={last.date} y={last.price} r={4} fill={MAIN_COLOR} stroke="var(--surface-panel)" strokeWidth={2} />
                </ComposedChart>
              </ResponsiveContainer>
            </div>
            {hasTurnover && (
              <>
                <p className={`mt-2 ${paneTitle}`}>Operado por rueda, en dólares CCL</p>
                <div className="h-[5.5rem] shrink-0">
                  <ResponsiveContainer width="100%" height="100%">
                    <ComposedChart data={rows} syncId={syncId} margin={MARGIN} accessibilityLayer={false}>
                      <CartesianGrid {...GRID_PROPS} />
                      <XAxis {...SESSION_AXIS_PROPS} ticks={ticks} padding={X_PADDING} />
                      <YAxis {...Y_AXIS_PROPS} width={axisWidth} domain={turnoverAxis.domain} ticks={turnoverAxis.ticks} tickFormatter={turnoverTick} />
                      {/* Recharts arma la escala con las series que dibuja él: esta no se ve. */}
                      <Line dataKey="turnoverUsd" stroke="none" dot={false} activeDot={false} isAnimationActive={false} />
                      <TurnoverBars rows={rows} />
                      {/* El cartel sale arriba, con el precio: acá solo se marca la rueda. */}
                      <Tooltip cursor={{ stroke: "var(--ink-secondary)", strokeDasharray: "3 3" }} content={() => null} />
                    </ComposedChart>
                  </ResponsiveContainer>
                </div>
              </>
            )}
          </div>
        </ChartFrame>
      )}
      {first && <TableToggle shown={showTable} onToggle={() => setShowTable((v) => !v)} />}
      {last && mode === "precio" && shownAverages.length > 0 && <p className="mt-2 text-[0.8125rem] leading-snug text-[var(--ink-secondary)]">{shownAverages.map((a) => averageText(a, last)).join(" ")}</p>}
      {isTotalReturn && mode === "precio" && <p className="mt-2 text-pretty text-[0.8125rem] leading-snug text-[var(--ink-secondary)]">El último punto es el precio de hoy. Los anteriores bajan en la proporción de lo que se pagó después: la pendiente es el retorno total.</p>}
      {notes}
    </MacroCard>
  );
}
