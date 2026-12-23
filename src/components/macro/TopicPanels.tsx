"use client";

import type { ReactNode } from "react";
import { Bar, CartesianGrid, ComposedChart, Line, ReferenceDot, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import {
  ChartFrame,
  GRID_PROPS,
  Legend,
  MAIN_COLOR,
  monthTicksOf,
  SESSION_AXIS_PROPS,
  TooltipBox,
  Y_AXIS_PROPS,
  yearTicksOf,
} from "@/components/macro/parts";
import { OverviewCard } from "@/components/macro/overviewParts";
import { sumByMonth } from "@/engine/macro/chartRows";
import { buildInflationRows } from "@/engine/macro/inflation";
import { endOfMonthISO } from "@/engine/macro/months";
import type { Panel, PanelFigure } from "@/engine/macro/panels";
import { oneYearBefore } from "@/engine/macro/points";
import type { MacroSeriesPoints } from "@/engine/macro/reservesBridge";
import { buildBarAxis, buildLinearAxis } from "@/lib/axisTicks";
import { formatDateAR, formatMonthLabel, formatNumberAR } from "@/lib/format";
import { formatMacroValue } from "@/lib/macro/formatMacro";
import type { MacroPoint, MacroUnit } from "@/types/macro";

const MONTHS = 24;
const PURCHASE_MONTHS = 13;

interface PanelRow {
  date: string;
  value: number | null;
  /** Lo que se espera, o la estimación en vivo. */
  ahead?: number | null;
}

interface PanelChartProps {
  rows: readonly PanelRow[];
  kind: "line" | "bars";
  frequency: "D" | "M";
  unit: MacroUnit;
  /** Qué se dibuja, para el cartel y para quien no lo ve. */
  name: string;
  aheadName?: string;
  /** Por cuánto se divide para el eje: los pesos van en billones. */
  divisor?: number;
}

const lastYear = (points: readonly MacroPoint[]): MacroPoint[] => {
  const from = points.length > 0 ? oneYearBefore(points[points.length - 1][0]) : "";
  return points.filter(([date]) => date >= from);
};
const toRows = (points: readonly MacroPoint[]): PanelRow[] => points.map(([date, value]) => ({ date, value }));

/** Los números de un tema en una fila, con su gráfico abajo. */
export function PanelFigures({ figures }: { figures: readonly PanelFigure[] }) {
  return (
    // Los tres números van a la misma altura aunque una etiqueta ocupe dos renglones.
    <dl className="grid grid-cols-3 grid-rows-[auto_auto] gap-x-3">
      {figures.map(({ label, value, hint }) => (
        <div key={label} className="row-span-2 grid min-w-0 grid-rows-subgrid">
          <dt className="text-xs leading-snug text-[var(--ink-secondary)]">{label}</dt>
          <dd>
            <span className="block whitespace-nowrap text-[15px] font-semibold tabular-nums tracking-tight text-[var(--ink-primary)]">{value}</span>
            <span className="block text-xs leading-snug text-[var(--ink-secondary)]">{hint}</span>
          </dd>
        </div>
      ))}
    </dl>
  );
}

export function TopicPanel({
  id,
  title,
  panel,
  empty,
  onOpen,
  className,
  children,
}: {
  id: string;
  title: string;
  panel: Panel;
  /** Qué decir si falta el dato principal. */
  empty: string;
  onOpen: () => void;
  className?: string;
  children: ReactNode;
}) {
  const missing = panel.figures.length === 0;
  const note = (
    <>
      {panel.when}
      {panel.delayed && <span className="text-[var(--signal-warn)]"> · demorado</span>}
    </>
  );
  return (
    <OverviewCard id={id} title={title} note={note} onOpen={onOpen} className={className}>
      {missing ? (
        <p className="flex min-h-40 flex-1 items-center justify-center px-6 text-center text-[13px] text-[var(--ink-secondary)]">{empty}</p>
      ) : (
        <>
          <PanelFigures figures={panel.figures} />
          <div className="mt-3 flex min-h-0 flex-1 flex-col">{children}</div>
        </>
      )}
    </OverviewCard>
  );
}

function PanelChart({ rows, kind, frequency, unit, name, aheadName, divisor = 1 }: PanelChartProps) {
  if (rows.length < 2) return null;
  const values = rows.flatMap((r) => [r.value, r.ahead ?? null]).filter((v): v is number => v !== null);
  const scaled = values.map((v) => v / divisor);
  const span = Math.max(...scaled) - Math.min(...scaled);
  const axis = kind === "bars" ? buildBarAxis(scaled, 3) : buildLinearAxis(scaled, { pad: span * 0.08, targetCount: 4 });
  const label = (date: string) => (frequency === "M" ? formatMonthLabel(date.slice(0, 7)) : formatDateAR(date));
  const published = rows.filter((r) => r.value !== null);
  const latest = published[published.length - 1];
  const live = rows.at(-1)!;
  const crossesZero = Math.min(...scaled) < 0;
  return (
    <ChartFrame
      className="min-h-32"
      label={`${name}, del ${label(rows[0].date)} al ${label(latest.date)}. Último: ${formatMacroValue(latest.value!, unit)}.`}
    >
      <ResponsiveContainer width="100%" height="100%">
        <ComposedChart
          data={rows.map((r) => ({ ...r, value: r.value === null ? null : r.value / divisor, ahead: r.ahead == null ? null : r.ahead / divisor }))}
          margin={{ top: 6, right: 8, bottom: 0, left: 0 }}
          accessibilityLayer={false}
        >
          <CartesianGrid {...GRID_PROPS} />
          <XAxis {...SESSION_AXIS_PROPS} ticks={frequency === "M" ? yearTicksOf(rows) : monthTicksOf(rows)} minTickGap={24} height={20} />
          <YAxis {...Y_AXIS_PROPS} width={42} domain={axis.domain} ticks={axis.ticks} tickFormatter={(v: number) => formatNumberAR(v, axis.decimals)} />
          <Tooltip
            cursor={kind === "bars" ? { fill: "var(--surface-muted)", opacity: 0.5 } : { stroke: "var(--ink-secondary)", strokeDasharray: "3 3" }}
            content={({ active, payload }) => {
              const row = active ? (payload?.[0]?.payload as PanelRow | undefined) : undefined;
              if (!row) return null;
              const value = row.value ?? row.ahead;
              if (value == null) return null;
              return (
                <TooltipBox
                  title={label(row.date)}
                  rows={[{ label: row.value !== null ? name : (aheadName ?? name), value: formatMacroValue(value * divisor, unit), color: MAIN_COLOR }]}
                />
              );
            }}
          />
          {crossesZero && <ReferenceLine y={0} stroke="var(--border-strong)" />}
          {kind === "bars" ? (
            <Bar dataKey="value" fill={MAIN_COLOR} radius={[3, 3, 0, 0]} maxBarSize={18} isAnimationActive={false} />
          ) : (
            <Line dataKey="value" stroke={MAIN_COLOR} strokeWidth={2} dot={false} connectNulls isAnimationActive={false} />
          )}
          {aheadName && kind === "line" && (
            <Line dataKey="ahead" stroke={MAIN_COLOR} strokeWidth={2} strokeDasharray="4 4" dot={false} isAnimationActive={false} />
          )}
          {aheadName && live.value === null && live.ahead != null && frequency === "D" && (
            <ReferenceDot x={live.date} y={live.ahead / divisor} r={4} fill="var(--surface-panel)" stroke={MAIN_COLOR} strokeWidth={2} />
          )}
        </ComposedChart>
      </ResponsiveContainer>
    </ChartFrame>
  );
}

const Caption = ({ children }: { children: ReactNode }) => <p className="mb-1 text-xs text-[var(--ink-secondary)]">{children}</p>;

export function InflationPanelChart({ series }: { series: MacroSeriesPoints }) {
  const rows = buildInflationRows(series, MONTHS);
  const hasAhead = rows.some((r) => r.headline === null);
  return (
    <>
      <Legend
        items={[
          { label: "General, % mensual", color: MAIN_COLOR, mark: "line" },
          ...(hasAhead ? [{ label: "REM", color: MAIN_COLOR, mark: "dashed" as const }] : []),
        ]}
      />
      <PanelChart
        rows={rows.map((r) => ({ date: r.date, value: r.headline, ahead: r.expected }))}
        kind="line"
        frequency="M"
        unit="PCT"
        name="Inflación mensual"
        aheadName="Espera el REM"
      />
    </>
  );
}

export function PurchasesPanelChart({ series }: { series: MacroSeriesPoints }) {
  const rows = sumByMonth(series["compras-bcra"], PURCHASE_MONTHS).map((m) => ({ date: endOfMonthISO(m.month), value: m.total }));
  return (
    <>
      <Caption>Compras por mes, en millones de dólares</Caption>
      <PanelChart rows={rows} kind="bars" frequency="M" unit="USD_M" name="Compras del BCRA" />
    </>
  );
}

export function PesosPanelChart({ series }: { series: MacroSeriesPoints }) {
  return (
    <>
      <Caption>Pesos de los bancos en el BCRA, en billones</Caption>
      <PanelChart
        rows={toRows(lastYear(series["repo-saldo"]))}
        kind="line"
        frequency="D"
        unit="ARS_M"
        name="Pesos en el BCRA"
        divisor={1e6}
      />
    </>
  );
}

export function TradePanelChart({ series }: { series: MacroSeriesPoints }) {
  return (
    <>
      <Caption>Saldo por mes, en millones de dólares</Caption>
      <PanelChart rows={toRows(series["saldo-comercial"].slice(-MONTHS))} kind="bars" frequency="M" unit="USD_M" name="Saldo comercial" />
    </>
  );
}

export function ActivityPanelChart({ series }: { series: MacroSeriesPoints }) {
  return (
    <>
      <Caption>Índice sin estacionalidad, 2004 = 100</Caption>
      <PanelChart rows={toRows(series["emae-indice"])} kind="line" frequency="M" unit="INDEX" name="EMAE" />
    </>
  );
}

export function RiskPanelChart({ series, liveBps, liveDate }: { series: MacroSeriesPoints; liveBps: number | null; liveDate: string }) {
  const rows = toRows(lastYear(series["riesgo-pais"]));
  return (
    <>
      <Caption>En puntos básicos, últimos 12 meses</Caption>
      <PanelChart
        rows={liveBps === null ? rows : [...rows, { date: liveDate, value: null, ahead: liveBps }]}
        kind="line"
        frequency="D"
        unit="BPS"
        name="Riesgo país"
        aheadName="En vivo, estimado"
      />
    </>
  );
}
