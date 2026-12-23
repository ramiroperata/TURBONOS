"use client";

import { useMemo, useSyncExternalStore } from "react";
import { ImageIcon } from "lucide-react";
import { CartesianGrid, ComposedChart, Line, ReferenceDot, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { CopyButton } from "@/components/macro/CopyButton";
import { copyImage, drawDeskImage, LINE_STYLE } from "@/components/macro/deskImage";
import { OverviewCard } from "@/components/macro/overviewParts";
import { ChartFrame, EmptyChart, GRID_PROPS, Legend, Segmented, TooltipBox } from "@/components/macro/parts";
import { toTimestamp } from "@/engine/macro/chartRows";
import { PERIODS, type DeskRowId, type DeskSelection, type Drawable } from "@/engine/macro/desk";
import { buildDeskChart, chartRowsOf, priceTags, readChartAt, type ChartPane, type ChartRow, type DeskChartModel } from "@/engine/macro/deskChart";
import { formatDateAR, formatMonthLabel, formatNumberAR } from "@/lib/format";
import { UNIT_LABEL } from "@/lib/macro/formatMacro";

const REM = 16;
const subscribeResize = (onChange: () => void) => {
  window.addEventListener("resize", onChange);
  return () => window.removeEventListener("resize", onChange);
};
/** Cuántos píxeles mide un rem: la pantalla de mesa agranda todo con el monitor, y el gráfico se dibuja en píxeles. */
const useRemPx = () => useSyncExternalStore(subscribeResize, () => parseFloat(getComputedStyle(document.documentElement).fontSize) || REM, () => REM);

const periodLabel = (months: number) => (months === 60 ? "5 años" : `${months}M`);
const dateLabel = (dateISO: string, frequency: "D" | "M") => (frequency === "M" ? formatMonthLabel(dateISO.slice(0, 7)) : formatDateAR(dateISO));
/** La unidad, si el número no la lleva escrita. */
const unitOf = (row: Drawable) => (row.unit === "ARS_M" ? "billones de $" : row.unit === "PCT" ? "" : UNIT_LABEL[row.unit]);
const withUnit = (row: Drawable) => [row.label, unitOf(row) || "%"].join(", ");

export function DeskChart({
  row,
  versus,
  months,
  groups,
  onChange,
  onOpen,
  className,
}: {
  row: Drawable;
  versus: Drawable | null;
  months: number;
  /** Todo lo que se puede comparar, por grupo. */
  groups: ReadonlyArray<{ label: string; rows: readonly Drawable[] }>;
  onChange: (change: Partial<DeskSelection>) => void;
  /** Abre el tema del renglón. null si no tiene. */
  onOpen: (() => void) | null;
  className?: string;
}) {
  const model = useMemo(() => buildDeskChart(row, versus, months), [row, versus, months]);
  const last = row.points.at(-1);
  const endOf = (r: Drawable) => (r.points.length > 0 ? dateLabel(r.points[r.points.length - 1][0], r.frequency) : "sin dato");
  const source = [
    `Fuente: ${row.source}. Último dato: ${endOf(row)}.`,
    versus && (versus.source !== row.source || endOf(versus) !== endOf(row)) && `${versus.label}: ${versus.source}. Último dato: ${endOf(versus)}.`,
  ]
    .filter(Boolean)
    .join(" ");
  const stats = model && [
    model.stats.change && `${model.stats.change} desde ${dateLabel(model.stats.fromISO, row.frequency)}`,
    `Mínimo ${model.stats.min}`,
    `Máximo ${model.stats.max}`,
  ].filter((s): s is string => Boolean(s));
  const paneTitles = model ? model.panes.map((p, i) => (i === 0 ? "" : versus ? withUnit(versus) : "")) : [];
  const value = last ? row.measure.value(last[1]) : "Sin dato";

  return (
    <OverviewCard id="macro-mesa-grafico" title={row.label} onOpenTitle={onOpen ?? undefined} className={`@container ${className ?? ""}`}>
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
        <p className="font-mono text-2xl font-semibold leading-tight tabular-nums text-[var(--ink-primary)]">{value}</p>
        {last && unitOf(row) && <p className="text-[0.8125rem] text-[var(--ink-secondary)]">{unitOf(row)}</p>}
        {stats && <p className="text-[0.8125rem] text-[var(--ink-secondary)]">{stats.join(" · ")}</p>}
      </div>
      <div className="mb-2 mt-2 flex flex-wrap items-center gap-2">
        <Segmented
          label="Período"
          options={PERIODS[row.frequency].map((m) => ({ value: String(m), label: periodLabel(m) }))}
          value={String(months)}
          onChange={(m) => onChange({ months: Number(m) })}
        />
        <label className="flex min-w-0 items-center gap-1.5 text-[0.8125rem] text-[var(--ink-secondary)]">
          Comparar con
          <select
            value={versus?.id ?? ""}
            onChange={(e) => onChange({ versus: (e.target.value || null) as DeskRowId | null })}
            className="min-h-8 min-w-0 max-w-48 cursor-pointer rounded-lg border px-1.5"
          >
            <option value="">Nada</option>
            {groups.map(({ label, rows }) => (
              <optgroup key={label} label={label}>
                {rows
                  .filter((r) => r.id !== row.id)
                  .map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.label}
                    </option>
                  ))}
              </optgroup>
            ))}
          </select>
        </label>
        {model && (
          <span className="ml-auto">
            <CopyButton
              label="Copiar imagen"
              title="Copia el gráfico con su título, su período y su fuente"
              icon={ImageIcon}
              onCopy={() => copyImage(drawDeskImage(model, { title: row.label, value, subtitle: [unitOf(row), ...stats!].filter(Boolean).join(" · "), panes: paneTitles, source }), `macro-${row.id}.png`)}
            />
          </span>
        )}
      </div>
      {!model ? (
        <EmptyChart text={last ? "Hay un solo dato guardado: el gráfico aparece desde el segundo." : `Falta el dato de ${row.label}.`} />
      ) : (
        <>
          <Legend
            items={model.panes.flatMap((p) =>
              p.lines.map(({ role, label }) => ({ label, color: `var(${LINE_STYLE[role].color})`, mark: LINE_STYLE[role].dash ? "dashed" : "line" }))
            )}
          />
          {model.panes.map((pane, i) => (
            <div key={pane.rowId} className={`flex min-h-0 flex-col ${i > 0 ? "mt-1 min-h-20 grow-[3] basis-0" : model.panes.length > 1 ? "min-h-36 grow-[5] basis-0" : "min-h-48 grow-[5] basis-0"}`}>
              {paneTitles[i] && <p className="text-xs text-[var(--ink-secondary)]">{paneTitles[i]}</p>}
              <Pane model={model} pane={pane} isMain={i === 0} label={`${pane.lines.map((l) => `${l.label}: ${l.last}`).join(". ")}. ${source}`} />
            </div>
          ))}
        </>
      )}
      <p className="pt-1.5 text-xs leading-snug text-[var(--ink-secondary)]">{source}</p>
    </OverviewCard>
  );
}

function Pane({ model, pane, isMain, label }: { model: DeskChartModel; pane: ChartPane; isMain: boolean; label: string }) {
  const rem = useRemPx();
  const rows = useMemo(() => chartRowsOf(model), [model]);
  const tick = { fontSize: 0.6875 * rem, fill: "var(--ink-secondary)", fontFamily: "var(--font-mono)" };
  const until = toTimestamp(model.untilISO);
  const labels = new Map(model.ticks.map((t) => [toTimestamp(t.date), t.label]));
  const mainFrequency = model.panes[0].lines[0].frequency;
  return (
    <ChartFrame label={label} className="">
      <ResponsiveContainer width="100%" height="100%">
        <ComposedChart data={rows} syncId="macro-mesa" margin={{ top: 0.4 * rem, right: 5 * rem, bottom: 0, left: 0 }} accessibilityLayer={false}>
          <CartesianGrid {...GRID_PROPS} syncWithTicks />
          <XAxis
            dataKey="ts"
            type="number"
            scale="time"
            domain={[toTimestamp(model.fromISO), until]}
            allowDataOverflow
            ticks={[...labels.keys()]}
            interval="equidistantPreserveStart"
            minTickGap={0.75 * rem}
            tick={tick}
            tickLine={false}
            axisLine={{ stroke: "var(--border-strong)" }}
            tickFormatter={(ts: number) => labels.get(ts) ?? ""}
            height={1.4 * rem}
          />
          <YAxis
            tick={tick}
            tickLine={false}
            axisLine={false}
            width={3.2 * rem}
            domain={pane.axis.domain}
            ticks={pane.axis.ticks}
            tickFormatter={(v: number) => formatNumberAR(v, pane.axis.decimals)}
          />
          <Tooltip
            cursor={{ stroke: "var(--ink-secondary)", strokeDasharray: "3 3" }}
            // El cartel va en el cuadro de arriba, con todo; abajo queda solo la línea del día.
            content={({ active, payload }) => {
              const point = payload?.[0]?.payload as ChartRow | undefined;
              if (!isMain || !active || !point) return null;
              return (
                <TooltipBox
                  title={dateLabel(point.date, mainFrequency)}
                  rows={readChartAt(model, point.date).map(({ line, date, value }) => ({
                    label: date === point.date ? line.label : `${line.label}, ${dateLabel(date, line.frequency)}`,
                    value,
                    color: `var(${LINE_STYLE[line.role].color})`,
                  }))}
                />
              );
            }}
          />
          {pane.lines.map(({ role, label: name, frequency, points }) => {
            const { color, dash, width } = LINE_STYLE[role];
            return (
              <Line
                key={role}
                dataKey={role}
                name={name}
                stroke={`var(${color})`}
                strokeWidth={(width * rem) / REM}
                strokeDasharray={dash?.join(" ")}
                dot={frequency === "M" && points.length <= 3 ? { r: 0.15 * rem, fill: `var(${color})`, strokeWidth: 0 } : false}
                activeDot={role === "limit" ? false : { r: 0.22 * rem }}
                connectNulls
                isAnimationActive={false}
              />
            );
          })}
          {priceTags(pane, isMain && model.panes.length === 1 ? 0.05 : 0.09).flatMap(({ line, at, labelAt }) => [
            <ReferenceDot
              key={`${line.role}-punto`}
              x={toTimestamp(at[0])}
              y={at[1]}
              r={0.2 * rem}
              fill={`var(${LINE_STYLE[line.role].color})`}
              stroke="var(--surface-panel)"
              strokeWidth={0.1 * rem}
              ifOverflow="visible"
            />,
            <ReferenceDot
              key={`${line.role}-valor`}
              x={until}
              y={labelAt}
              ifOverflow="visible"
              shape={({ cx = 0, cy = 0 }: { cx?: number; cy?: number }) => (
                <g>
                  <line
                    x1={cx + 0.4 * rem}
                    x2={cx + 0.9 * rem}
                    y1={cy}
                    y2={cy}
                    stroke={`var(${LINE_STYLE[line.role].color})`}
                    strokeWidth={0.125 * rem}
                    strokeDasharray={LINE_STYLE[line.role].dash ? `${0.2 * rem} ${0.1 * rem}` : undefined}
                  />
                  <text x={cx + 1.1 * rem} y={cy} dominantBaseline="central" fontSize={0.75 * rem} fontWeight={600} fontFamily="var(--font-mono)" fill="var(--ink-primary)">
                    {line.last}
                  </text>
                </g>
              )}
            />,
          ])}
        </ComposedChart>
      </ResponsiveContainer>
    </ChartFrame>
  );
}
