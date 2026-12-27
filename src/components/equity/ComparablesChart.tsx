"use client";

import { useMemo, useState } from "react";
import {
  CartesianGrid,
  DefaultZIndexes,
  ReferenceLine,
  ResponsiveContainer,
  Scatter,
  ScatterChart,
  Tooltip,
  usePlotArea,
  useXAxisScale,
  useYAxisScale,
  XAxis,
  YAxis,
  ZIndexLayer,
} from "recharts";
import type { ComparableGroup, ComparableRow } from "@/engine/equity/comparables";
import { buildLinearAxis, scaleFence, type LinearAxisScale } from "@/lib/axisTicks";
import { formatNumberAR } from "@/lib/format";
import { placeAllLabels, type LabelSide } from "@/lib/labelPlacement";
import { useRemPx } from "@/lib/useRemPx";
import { ChartFrame, EmptyChart, GRID_PROPS, Legend, MacroCard, MAIN_COLOR, REFERENCE_COLOR, Segmented, TooltipBox, Y_AXIS_PROPS } from "../macro/parts";
import { COMPARABLE_PAIRS, METRIC_TEXT, metricLabel, tableOf, type ComparablePair, type ComparablePairId } from "./comparablesSpec";

interface ChartPoint {
  symbol: string;
  row: ComparableRow;
  x: number;
  y: number;
}

/** El tercer grupo son pocas y muy distintas entre sí: va en gris y con otra forma, para que el color separe a los dos grandes. */
const GROUP_MARK: Record<ComparableGroup, { color: string; mark: "dot" | "diamond" }> = {
  no_financieras: { color: MAIN_COLOR, mark: "dot" },
  bancos: { color: REFERENCE_COLOR, mark: "dot" },
  otras: { color: "var(--ink-secondary)", mark: "diamond" },
};
const GROUPS = Object.keys(GROUP_MARK) as ComparableGroup[];
const PAIR_OPTIONS = (Object.keys(COMPARABLE_PAIRS) as ComparablePairId[]).map((value) => ({ value, label: COMPARABLE_PAIRS[value].label }));

const DOT_PX = 5;
/** Para acertarle con el mouse o con el dedo no hace falta estar justo encima, salvo que haya otro cerca. */
const HIT_PX = 13;

/** Hueco: lleva sus cuentas en dólares, y su ROE no es real como el de las demás. */
const isHollow = (row: ComparableRow, pair: ComparablePair) => row.structure.base === "USD" && (pair.x === "roe" || pair.y === "roe");

interface MarkProps {
  cx?: number;
  cy?: number;
  payload?: ChartPoint;
  points: readonly ChartPoint[];
  pair: ComparablePair;
  grow?: number;
}

function Mark({ cx, cy, payload, points, pair, grow = 0 }: MarkProps) {
  const xScale = useXAxisScale();
  const yScale = useYAxisScale();
  if (cx === undefined || cy === undefined || !payload || !xScale || !yScale) return <g />;
  const toNearest = Math.min(...points.filter((p) => p.symbol !== payload.symbol).map((p) => Math.hypot(Number(xScale(p.x)) - cx, Number(yScale(p.y)) - cy)));
  const { color, mark } = GROUP_MARK[payload.row.group];
  const r = DOT_PX + grow;
  const look = isHollow(payload.row, pair) ? { fill: "var(--surface-panel)", stroke: color, strokeWidth: 2 } : { fill: color, stroke: "var(--surface-panel)", strokeWidth: 1.5 };
  return (
    <g className="cursor-pointer">
      <circle cx={cx} cy={cy} r={Math.max(DOT_PX, Math.min(HIT_PX, toNearest / 2))} fill="transparent" />
      {mark === "diamond" ? <rect x={cx - r} y={cy - r} width={2 * r} height={2 * r} transform={`rotate(45 ${cx} ${cy})`} {...look} /> : <circle cx={cx} cy={cy} r={r} {...look} />}
    </g>
  );
}

/** Abajo va último: entre dos puntos en la misma vertical no se sabe de cuál es. */
const SIDES: readonly LabelSide[] = ["top", "right", "left", "bottom"];
const LABEL_CLEAR_PX = 4;

/** El código de cada papel al lado de su punto. Si no entra, se corre y lo une una línea. */
function Labels({ points }: { points: readonly ChartPoint[] }) {
  const fontSize = 0.6875 * useRemPx();
  const plot = usePlotArea();
  const xScale = useXAxisScale();
  const yScale = useYAxisScale();
  const labels = useMemo(() => {
    if (!plot || !xScale || !yScale) return null;
    const at = points.map((p) => ({ key: p.symbol, label: p.symbol, x: Number(xScale(p.x)) - plot.x, y: Number(yScale(p.y)) - plot.y }));
    return { at, spots: placeAllLabels(at, plot, { charPx: fontSize * 0.6, heightPx: fontSize, clearPx: LABEL_CLEAR_PX, sides: SIDES }) };
  }, [points, plot, xScale, yScale, fontSize]);
  if (!plot || !labels) return null;
  return (
    <g transform={`translate(${plot.x} ${plot.y})`} pointerEvents="none" fontSize={fontSize} fontFamily="var(--font-mono)" fontWeight={600} fill="var(--ink-secondary)">
      {labels.at.map(({ key, x, y }) => {
        const spot = labels.spots.get(key);
        return (
          spot && (
            <g key={key}>
              {spot.leader && <line x1={x} y1={y} x2={spot.leader.x} y2={spot.leader.y} stroke="var(--ink-muted)" strokeWidth={1} />}
              {/* El borde del color del fondo la despega de la grilla. */}
              <text x={spot.x} y={spot.y} dy="0.35em" textAnchor="middle" stroke="var(--surface-panel)" strokeWidth={3} paintOrder="stroke">
                {key}
              </text>
            </g>
          )
        );
      })}
    </g>
  );
}

/** Las que no se dibujan, juntas si es por lo mismo. */
function leftOut(rows: readonly ComparableRow[], pair: ComparablePair, fences: { x: [number, number]; y: [number, number] }): string[] {
  const byReason = new Map<string, string[]>();
  for (const { symbol, metrics } of rows) {
    const [x, y] = [metrics[pair.x], metrics[pair.y]];
    const isFar = (value: number, [from, to]: [number, number]) => value < from || value > to;
    const missing = [...new Set([x.why, y.why].filter((why) => why !== null))].join(" ");
    const reason =
      missing ||
      (isFar(x.value!, fences.x) || isFar(y.value!, fences.y) ? "Fuera de escala" : null);
    if (reason === null) continue;
    const name = missing ? symbol : `${symbol} (${METRIC_TEXT[pair.x](x.value!)} y ${METRIC_TEXT[pair.y](y.value!)})`;
    byReason.set(reason, [...(byReason.get(reason) ?? []), name]);
  }
  return [...byReason].map(([reason, names]) => (reason.endsWith(".") ? `${names.join(", ")}: ${reason.charAt(0).toLowerCase()}${reason.slice(1)}` : `${reason}: ${names.join(", ")}.`));
}

const axisOf = (values: readonly number[], targetCount: number): LinearAxisScale => {
  const span = values.length > 0 ? Math.max(...values) - Math.min(...values) : 0;
  return buildLinearAxis([...values], { pad: Math.max(span * 0.06, 0.05), targetCount });
};

const PLOT_HEIGHT = "min-h-[26rem]";

/** Dos medidas de cada empresa, una en cada eje. Los números están en las tablas de arriba. */
export function ComparablesChart({
  rows,
  pairId,
  onChangePair,
  onOpen,
}: {
  rows: readonly ComparableRow[];
  pairId: ComparablePairId;
  onChangePair: (pair: ComparablePairId) => void;
  onOpen: (symbol: string) => void;
}) {
  const pair = COMPARABLE_PAIRS[pairId];
  /** Con el dedo, el toque muestra los números y no abre la ficha, que los taparía: se abre desde la tabla. */
  const [canHover] = useState(() => window.matchMedia("(hover: hover)").matches);
  const { points, outside, xAxis, yAxis } = useMemo(() => {
    const scope = rows.filter((r) => pair.group === null || r.group === pair.group);
    const known = scope.flatMap((row): ChartPoint[] => {
      const [x, y] = [row.metrics[pair.x].value, row.metrics[pair.y].value];
      return x === null || y === null ? [] : [{ symbol: row.symbol, row, x, y }];
    });
    const fences = { x: scaleFence(known.map((p) => p.x)), y: scaleFence(known.map((p) => p.y)) };
    const inside = known
      .filter(({ x, y }) => x >= fences.x[0] && x <= fences.x[1] && y >= fences.y[0] && y <= fences.y[1])
      // Las más grandes eligen primero de qué lado va su etiqueta.
      .sort((a, b) => (b.row.metrics.marketCap.value ?? 0) - (a.row.metrics.marketCap.value ?? 0));
    return { points: inside, outside: leftOut(scope, pair, fences), xAxis: axisOf(inside.map((p) => p.x), 7), yAxis: axisOf(inside.map((p) => p.y), 6) };
  }, [rows, pair]);

  const groups = GROUPS.filter((group) => points.some((p) => p.row.group === group));
  const isPct = pair.y === "roe";
  const tick = (axis: LinearAxisScale, suffix: string) => (value: number) => `${formatNumberAR(value, axis.decimals)}${suffix}`;
  const summary = `${pair.title}. Dispersión de ${points.length} empresas: abajo, ${pair.xTitle}; al costado, ${pair.yTitle}. Los números de cada una están en las tablas de arriba.`;

  return (
    <MacroCard
      id="fundamentales-grafico"
      title={pair.title}
      note={pair.group ? "Solo las empresas no financieras." : "El ROE es real, salvo en las que llevan sus cuentas en dólares."}
      controls={<Segmented label="Qué se compara" options={PAIR_OPTIONS} value={pairId} onChange={onChangePair} />}
    >
      {points.length === 0 ? (
        <EmptyChart text="Sin precios no hay múltiplos para dibujar." />
      ) : (
        <>
          {groups.length > 1 && (
            <Legend
              items={[
                ...groups.map((group) => ({ label: tableOf(group).title, ...GROUP_MARK[group] })),
                ...(points.some((p) => isHollow(p.row, pair)) ? [{ label: "ROE en dólares", color: MAIN_COLOR, mark: "ring" as const }] : []),
              ]}
            />
          )}
          <p aria-hidden className="mb-1 mt-1.5 text-xs text-[var(--ink-secondary)]">
            {pair.yTitle}
          </p>
          <ChartFrame className={PLOT_HEIGHT} label={summary}>
            <ResponsiveContainer width="100%" height="100%">
              <ScatterChart margin={{ top: 6, right: 14, bottom: 0, left: 0 }} accessibilityLayer={false}>
                <CartesianGrid {...GRID_PROPS} vertical />
                <XAxis
                  {...Y_AXIS_PROPS}
                  type="number"
                  dataKey="x"
                  width={undefined}
                  domain={xAxis.domain}
                  ticks={xAxis.ticks}
                  tickFormatter={tick(xAxis, "x")}
                  axisLine={{ stroke: "var(--border-strong)" }}
                />
                <YAxis {...Y_AXIS_PROPS} type="number" dataKey="y" domain={yAxis.domain} ticks={yAxis.ticks} tickFormatter={tick(yAxis, isPct ? "%" : "x")} />
                {yAxis.domain[0] < 0 && <ReferenceLine y={0} stroke="var(--border-strong)" />}
                {xAxis.domain[0] < 0 && <ReferenceLine x={0} stroke="var(--border-strong)" />}
                <Tooltip
                  cursor={false}
                  trigger={canHover ? "hover" : "click"}
                  isAnimationActive={false}
                  content={({ active, payload }) => {
                    const point = active ? (payload?.[0]?.payload as ChartPoint | undefined) : undefined;
                    if (!point) return null;
                    const { row, x, y } = point;
                    const cap = row.metrics.marketCap.value;
                    return (
                      <TooltipBox
                        title={`${row.symbol} · ${row.name}`}
                        rows={[
                          { label: metricLabel(pair.x), value: METRIC_TEXT[pair.x](x) },
                          { label: `${metricLabel(pair.y)}${isHollow(row, pair) ? ", en dólares" : ""}`, value: METRIC_TEXT[pair.y](y) },
                          ...(cap === null ? [] : [{ label: "Valor de mercado, US$ M", value: METRIC_TEXT.marketCap(cap) }]),
                        ]}
                      />
                    );
                  }}
                />
                {/* Entre las líneas del cero y los puntos. */}
                <ZIndexLayer zIndex={DefaultZIndexes.scatter - 1}>
                  <Labels points={points} />
                </ZIndexLayer>
                {/* Una sola serie: con una por grupo, al pasar por un punto se agrandaba uno de cada una. */}
                <Scatter
                  data={points}
                  isAnimationActive={false}
                  shape={(props: object) => <Mark {...props} points={points} pair={pair} />}
                  activeShape={(props: object) => <Mark {...props} points={points} pair={pair} grow={1.5} />}
                  onClick={(entry) => {
                    const { symbol } = (entry as { payload?: ChartPoint }).payload ?? {};
                    if (symbol && canHover) onOpen(symbol);
                  }}
                />
              </ScatterChart>
            </ResponsiveContainer>
          </ChartFrame>
          <p aria-hidden className="mt-1 text-right text-xs text-[var(--ink-secondary)]">
            {pair.xTitle}
          </p>
        </>
      )}
      {points.length > 0 && outside.length > 0 && (
        <div className="mt-2 text-xs leading-snug text-[var(--ink-secondary)]">
          <p className="font-medium">No están en el gráfico:</p>
          <ul>
            {outside.map((text) => (
              <li key={text}>{text}</li>
            ))}
          </ul>
        </div>
      )}
    </MacroCard>
  );
}
