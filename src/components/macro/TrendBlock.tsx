"use client";

import { useState } from "react";
import { Bar, CartesianGrid, ComposedChart, Line, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import {
  ChartFrame,
  DataTable,
  GRID_PROPS,
  Legend,
  monthTicksOf,
  SESSION_AXIS_PROPS,
  TableToggle,
  TooltipBox,
  Y_AXIS_PROPS,
  yearTicksOf,
} from "@/components/macro/parts";
import { buildBarAxis, buildLinearAxis } from "@/lib/axisTicks";
import { formatDateAR, formatMonthLabel, formatNumberAR } from "@/lib/format";

export interface TrendRow {
  date: string;
  /** Un valor por serie. null donde falta. */
  values: Readonly<Record<string, number | null>>;
}

export interface TrendSeries {
  key: string;
  label: string;
  /** Sin color la serie va sólo en el cartel y en la tabla. */
  color?: string;
  /** dot: puntos sueltos, para lo que sólo existe en algunas fechas. */
  mark?: "line" | "dashed" | "bar" | "stack" | "dot";
}

/** Una marca de referencia que cruza todo el gráfico. */
export interface TrendReference {
  value: number;
  label: string;
}

/**
 * Gráfico de una o más series sobre las mismas fechas, con su tabla. Lo usan las tarjetas que sólo
 * necesitan mostrar una evolución: todas leen, dibujan y se escriben igual.
 */
export function TrendBlock({
  rows,
  series,
  frequency,
  summary,
  caption,
  format,
  tick,
  reference,
  pad = 1,
  min,
  height = "min-h-64",
  dateLabel,
  dateTick,
  upcoming = false,
  zeroLine = false,
}: {
  rows: readonly TrendRow[];
  series: readonly TrendSeries[];
  /** Con "Y" cada fila es un año. */
  frequency: "D" | "M" | "Y";
  /** Qué dice el dibujo, para quien no lo ve. */
  summary: string;
  caption: string;
  format: (value: number) => string;
  /** Texto de las marcas del eje, con los decimales que necesitan. */
  tick: (value: number, decimals: number) => string;
  reference?: TrendReference;
  /** Aire arriba y abajo de las líneas, en la unidad de los datos. */
  pad?: number;
  min?: number;
  height?: string;
  dateLabel?: (date: string) => string;
  /** Texto de las fechas del eje, si no alcanza con el mes. */
  dateTick?: (date: string) => string;
  /** Las fechas son futuras: la tabla arranca por la más cercana. */
  upcoming?: boolean;
  /** Marca el cero en un gráfico de líneas. En los de barras va siempre. */
  zeroLine?: boolean;
}) {
  const [showTable, setShowTable] = useState(false);
  const yearOf = (date: string) => date.slice(0, 4);
  const label = dateLabel ?? ((date: string) => (frequency === "Y" ? yearOf(date) : frequency === "M" ? formatMonthLabel(date.slice(0, 7)) : formatDateAR(date)));
  const cell = (value: number | null | undefined) => (value === null || value === undefined ? "—" : format(value));
  const drawn = series.filter((s) => s.color !== undefined);
  const hasBars = drawn.some((s) => s.mark === "bar" || s.mark === "stack");
  const stacked = rows.map((r) => drawn.filter((s) => s.mark === "stack").reduce((sum, s) => sum + (r.values[s.key] ?? 0), 0));
  const values = rows.flatMap((r) => drawn.map((s) => r.values[s.key])).filter((v): v is number => v !== null && v !== undefined);
  const withReference = reference ? [...values, reference.value] : values;
  const axis = hasBars ? buildBarAxis([...withReference, ...stacked], 6) : buildLinearAxis(withReference, { pad, min, targetCount: 5 });
  const yTick = (v: number) => tick(v, axis.decimals);
  // El ancho de siempre alcanza para cinco caracteres: "20.000" necesita más.
  const yWidth = Math.max(Y_AXIS_PROPS.width, ...axis.ticks.map((v) => yTick(v).length * 7 + 10));
  return (
    <>
      {showTable ? (
        <DataTable
          caption={caption}
          minHeight={height}
          rows={upcoming ? [...rows] : [...rows].reverse()}
          rowKey={(r) => r.date}
          columns={[
            { key: "fecha", header: { Y: "Año", M: "Mes", D: "Día" }[frequency], align: "left", className: "whitespace-nowrap", cell: (r) => label(r.date) },
            ...series.map((s) => ({ key: s.key, header: s.label, cell: (r: TrendRow) => cell(r.values[s.key]) })),
          ]}
        />
      ) : (
        <>
          {(drawn.length > 1 || reference) && (
            <Legend
              items={[
                ...drawn.map((s) => ({ label: s.label, color: s.color!, mark: s.mark === "stack" ? ("bar" as const) : (s.mark ?? ("line" as const)) })),
                ...(reference ? [{ label: reference.label, color: "var(--ink-secondary)", mark: "dashed" as const }] : []),
              ]}
            />
          )}
          <ChartFrame className={height} label={summary}>
            <ResponsiveContainer width="100%" height="100%">
              <ComposedChart data={rows as TrendRow[]} margin={{ top: 6, right: 10, bottom: 0, left: 0 }} barCategoryGap="20%" barGap={1} accessibilityLayer={false}>
                <CartesianGrid {...GRID_PROPS} />
                <XAxis
                  {...SESSION_AXIS_PROPS}
                  {...(frequency === "Y" ? { tickFormatter: yearOf } : { ticks: frequency === "M" ? (rows.length > 18 ? yearTicksOf(rows) : undefined) : monthTicksOf(rows) })}
                  {...(dateTick && { tickFormatter: dateTick })}
                />
                <YAxis {...Y_AXIS_PROPS} width={yWidth} domain={axis.domain} ticks={axis.ticks} tickFormatter={yTick} />
                {(hasBars || zeroLine) && <ReferenceLine y={0} stroke="var(--border-strong)" />}
                {reference && <ReferenceLine y={reference.value} stroke="var(--ink-secondary)" strokeDasharray="4 4" />}
                <Tooltip
                  cursor={hasBars ? { fill: "var(--surface-subtle)" } : { stroke: "var(--ink-secondary)", strokeDasharray: "3 3" }}
                  content={({ active, payload }) => {
                    const row = active ? (payload?.[0]?.payload as TrendRow | undefined) : undefined;
                    return row ? (
                      <TooltipBox title={label(row.date)} rows={series.map((s) => ({ label: s.label, value: cell(row.values[s.key]), color: s.color }))} />
                    ) : null;
                  }}
                />
                {drawn.map((s) =>
                  s.mark === "bar" || s.mark === "stack" ? (
                    <Bar
                      key={s.key}
                      dataKey={(r: TrendRow) => r.values[s.key]}
                      stackId={s.mark === "stack" ? "suma" : undefined}
                      fill={s.color}
                      stroke={s.mark === "stack" ? "var(--surface-panel)" : undefined}
                      radius={s.mark === "stack" ? 0 : 2}
                      isAnimationActive={false}
                    />
                  ) : (
                    <Line
                      key={s.key}
                      dataKey={(r: TrendRow) => r.values[s.key]}
                      stroke={s.color}
                      strokeWidth={s.mark === "dot" ? 0 : 2}
                      strokeDasharray={s.mark === "dashed" ? "5 4" : undefined}
                      // Con un solo dato no hay línea que dibujar: sin el punto, no se vería.
                      dot={
                        s.mark === "dot"
                          ? { r: 5, fill: s.color, stroke: "var(--surface-panel)", strokeWidth: 2 }
                          : rows.filter((r) => r.values[s.key] != null).length === 1 && { r: 3, fill: s.color, strokeWidth: 0 }
                      }
                      isAnimationActive={false}
                    />
                  )
                )}
              </ComposedChart>
            </ResponsiveContainer>
          </ChartFrame>
        </>
      )}
      <TableToggle shown={showTable} onToggle={() => setShowTable((v) => !v)} />
    </>
  );
}

export const plainTick = (value: number, decimals: number) => formatNumberAR(value, decimals);
export const pctTick = (value: number, decimals: number) => `${formatNumberAR(value, decimals)}%`;

/** Cómo se hace la cuenta y qué límites tiene. */
export function HowItWorks({ children }: { children: React.ReactNode }) {
  return <p className="mt-2 text-pretty text-[0.8125rem] leading-snug text-[var(--ink-secondary)]">{children}</p>;
}
