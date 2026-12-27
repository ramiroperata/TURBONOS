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
import type { EquityCurrency } from "@/engine/equity/periodReturns";
import type { PricePoint } from "@/engine/equity/priceSeries";
import { buildBarAxis, buildLinearAxis } from "@/lib/axisTicks";
import { formatAxisCompact, formatDateAR, formatMoney } from "@/lib/format";
import { NBSP } from "@/lib/macro/formatMacro";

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
function pointsInRange(points: readonly PricePoint[], range: Range): PricePoint[] {
  const months = RANGES.find((r) => r.value === range)?.months ?? null;
  const last = points.at(-1);
  const from = months === null || !last ? "" : format(subMonths(parseISO(last.date), months), "yyyy-MM-dd");
  const start = points.findIndex((p) => p.date >= from && p.price !== null);
  return start < 0 ? [] : points.slice(start);
}

/** Primera rueda de cada mes, de cada semestre o de cada año, según cuánto abarca el dibujo. */
function ticksOf(rows: readonly PricePoint[]): string[] {
  const months = rows.length > 900 ? ["01"] : rows.length > 300 ? ["01", "07"] : null;
  return rows.flatMap(({ date }, i) =>
    i > 0 && rows[i - 1].date.slice(0, 7) !== date.slice(0, 7) && (months === null || months.includes(date.slice(5, 7))) ? [date] : []
  );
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

interface EquityChartProps {
  symbol: string;
  /** Todas las ruedas, en la moneda elegida. */
  points: readonly PricePoint[];
  /** Los precios ya vienen ajustados por dividendos. */
  isTotalReturn?: boolean;
  currency: EquityCurrency;
  events: readonly ChartEvent[];
  /** Fecha del CER con que se llevan los pesos a hoy. */
  cerDate: string | null;
  /** Qué se muestra si no hay ninguna rueda con precio. */
  emptyText: string;
  issue?: string | null;
  /** Aclaraciones de abajo: splits, dónde empieza la historia. */
  notes?: React.ReactNode;
  className?: string;
}

/** Precio por rueda en la moneda elegida y, abajo, lo operado. Los huecos quedan vacíos. */
export function EquityChart({ symbol, points, isTotalReturn = false, currency, events, cerDate, emptyText, issue, notes, className }: EquityChartProps) {
  const [range, setRange] = useState<Range>("1A");
  const [showTable, setShowTable] = useState(false);
  const syncId = useId();
  const rows = useMemo(() => pointsInRange(points, range), [points, range]);
  const hasTurnover = rows.some((r) => r.turnoverUsd !== null);

  const priced = rows.filter((r): r is PricePoint & { price: number } => r.price !== null);
  const [first, last] = [priced[0], priced.at(-1)];
  const prices = priced.map((r) => r.price);
  const [low, high] = [Math.min(...prices), Math.max(...prices)];

  const priceAxis = buildLinearAxis(prices, { pad: (high - low) * 0.06 || high * 0.02, min: 0, targetCount: 5 });
  const turnoverAxis = buildBarAxis(rows.map((r) => r.turnoverUsd), 3);
  const priceTick = (v: number) => formatMoney(v, isDollar(currency) ? "USD" : "ARS", false, priceAxis.decimals);
  const turnoverTick = (v: number) => formatAxisCompact(v);
  const axisWidth = Math.max(Y_AXIS_PROPS.width, ...priceAxis.ticks.map((v) => priceTick(v).length * 7.4 + 8), ...turnoverAxis.ticks.map((v) => turnoverTick(v).length * 7.4 + 8));
  const ticks = ticksOf(rows);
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
      {!first || !last ? (
        <EmptyChart text={emptyText} />
      ) : showTable ? (
        <DataTable
          caption={`${title}, y operado de ${symbol} en cada rueda`}
          minHeight="min-h-80"
          rows={[...rows].reverse()}
          rowKey={(r) => r.date}
          columns={[
            { key: "fecha", header: "Rueda", align: "left", className: "whitespace-nowrap", cell: (r) => formatDateAR(r.date) },
            { key: "precio", header: title, cell: cellPrice },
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
                  <YAxis {...Y_AXIS_PROPS} width={axisWidth} domain={priceAxis.domain} ticks={priceAxis.ticks} tickFormatter={priceTick} />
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
                            ...(hasTurnover ? [{ label: "Operado", value: cellTurnover(row), color: "var(--ink-muted)" }] : []),
                          ]}
                        />
                      ) : null;
                    }}
                  />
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
      {isTotalReturn && <p className="mt-2 text-pretty text-[0.8125rem] leading-snug text-[var(--ink-secondary)]">El último punto es el precio de hoy. Los anteriores bajan en la proporción de lo que se pagó después: la pendiente es el retorno total.</p>}
      {notes}
    </MacroCard>
  );
}
