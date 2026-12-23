"use client";

import { useState } from "react";
import { Bar, CartesianGrid, Cell, ComposedChart, Line, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import {
  ChartFrame,
  DataTable,
  EmptyChart,
  GRID_PROPS,
  Insight,
  Legend,
  MacroCard,
  MAIN_COLOR,
  monthTicksOf,
  REFERENCE_COLOR,
  Segmented,
  SESSION_AXIS_PROPS,
  SignedNumber,
  TableToggle,
  TooltipBox,
  Y_AXIS_PROPS,
} from "@/components/macro/parts";
import { buildPurchaseRows, sumByMonth } from "@/engine/macro/chartRows";
import { PACE_SESSIONS, readPurchases, type PurchasesReading } from "@/engine/macro/liquidity";
import { buildBarAxis } from "@/lib/axisTicks";
import { formatDateAR, formatMonthLabel, formatNumberAR } from "@/lib/format";
import { formatDayMonth, formatMonthName, formatMonthTick, NBSP } from "@/lib/macro/formatMacro";
import type { MacroPoint } from "@/types/macro";

/** Mes sin terminar: la misma serie, más clara. */
const OPEN_MONTH_COLOR = "color-mix(in srgb, var(--data-series-1) 45%, var(--surface-panel))";
const SESSIONS_SHOWN = 60;
const MONTHS_SHOWN = 13;

const usd = (millions: number, decimals = 1) => `${millions < 0 ? "-" : ""}US$${NBSP}${formatNumberAR(Math.abs(millions), decimals)}${NBSP}M`;

export function PurchasesCard({
  points,
  issue,
  className,
}: {
  points: readonly MacroPoint[];
  issue: string | null;
  className?: string;
}) {
  const [view, setView] = useState<"dia" | "mes">("dia");
  const [showTable, setShowTable] = useState(false);
  const reading = readPurchases(points);
  const title = "Compras de dólares del BCRA";
  if (!reading) {
    return (
      <MacroCard id="macro-compras" title={title} note="BCRA, serie 78." issue={issue} className={className}>
        <EmptyChart text="No hay compras publicadas para mostrar." />
      </MacroCard>
    );
  }

  const days = buildPurchaseRows(points, SESSIONS_SHOWN);
  const months = sumByMonth(points, MONTHS_SHOWN);
  const until = formatDayMonth(reading.last[0]);
  const byDay = view === "dia";

  return (
    <MacroCard
      id="macro-compras"
      title={title}
      note={`Compras menos ventas, en millones de dólares. BCRA, serie 78, hasta el ${until}.`}
      issue={issue}
      className={className}
      controls={
        <Segmented
          label="Compras por día o por mes"
          value={view}
          onChange={setView}
          options={[
            { value: "dia", label: "Por día" },
            { value: "mes", label: "Por mes" },
          ]}
        />
      }
    >
      {showTable ? (
        byDay ? (
          <DataTable
            caption="Compras del BCRA por rueda, en millones de dólares"
            minHeight="min-h-72"
            rows={[...days].reverse()}
            rowKey={(r) => r.date}
            columns={[
              { key: "fecha", header: "Rueda", align: "left", cell: (r) => formatDateAR(r.date) },
              { key: "compras", header: "Compras", cell: (r) => <SignedNumber value={r.bought} decimals={1} /> },
              { key: "promedio", header: `Promedio ${PACE_SESSIONS}`, cell: (r) => formatNumberAR(r.average, 1) },
            ]}
          />
        ) : (
          <DataTable
            caption="Compras del BCRA por mes, en millones de dólares"
            minHeight="min-h-72"
            rows={[...months].reverse()}
            rowKey={(r) => r.month}
            columns={[
              {
                key: "mes",
                header: "Mes",
                align: "left",
                cell: (r) => (r.closed ? formatMonthLabel(r.month) : `${formatMonthLabel(r.month)}, hasta el ${formatDayMonth(r.until)}`),
              },
              { key: "compras", header: "Compras", cell: (r) => <SignedNumber value={r.total} /> },
            ]}
          />
        )
      ) : byDay ? (
        <DailyChart rows={days} />
      ) : (
        <MonthlyChart rows={months} />
      )}
      <TableToggle shown={showTable} onToggle={() => setShowTable((v) => !v)} />
      <div className="mt-2">
        <Insight>
          {byDay ? (
            <DailyInsight reading={reading} />
          ) : (
            <MonthlyInsight months={months} />
          )}
        </Insight>
      </div>
    </MacroCard>
  );
}

const countSessions = (n: number) => `${n} ${n === 1 ? "rueda" : "ruedas"}`;

function DailyInsight({ reading: { avgRecent, avgYear, zeroDays, soldDays } }: { reading: PurchasesReading }) {
  const idle = [
    ...(soldDays > 0 ? [`En ${countSessions(soldDays)} vendió.`] : []),
    ...(zeroDays > 0 ? [`En ${countSessions(zeroDays)} no compró nada.`] : []),
  ];
  return (
    <>
      En las últimas {PACE_SESSIONS} ruedas {avgRecent < 0 ? "vendió" : "compró"}{" "}
      <strong className="font-semibold text-[var(--ink-primary)]">{usd(Math.abs(avgRecent))} por día</strong>. En los últimos 12
      meses, el promedio es {usd(avgYear)}. {idle.length > 0 ? idle.join(" ") : "Compró en todas."}
    </>
  );
}

function MonthlyInsight({ months }: { months: ReturnType<typeof sumByMonth> }) {
  const current = months.at(-1)!;
  const closed = months.filter((m) => m.closed);
  const best = closed.length > 0 ? closed.reduce((a, b) => (b.total > a.total ? b : a)) : null;
  const name = formatMonthName(current.month);
  return (
    <>
      En {name}
      {!current.closed && `, hasta el ${Number(current.until.slice(8))},`} {current.total < 0 ? "vendió" : "compró"}{" "}
      <strong className="font-semibold text-[var(--ink-primary)]">{usd(Math.abs(current.total), 0)}</strong>.
      {best && ` El mes de más compras del último año fue ${formatMonthName(best.month)}, con ${usd(best.total, 0)}.`}
    </>
  );
}

function DailyChart({ rows }: { rows: ReturnType<typeof buildPurchaseRows> }) {
  const axis = buildBarAxis(rows.map((r) => r.bought));
  const last = rows[rows.length - 1];
  return (
    <>
      <Legend
        items={[
          { label: "Compras del día", color: MAIN_COLOR, mark: "bar" },
          { label: `Promedio de ${PACE_SESSIONS} ruedas`, color: REFERENCE_COLOR, mark: "line" },
        ]}
      />
      <ChartFrame
        className="min-h-60"
        label={`Compras diarias del BCRA en las últimas ${rows.length} ruedas. La última, del ${formatDateAR(last.date)}: ${usd(last.bought)}. Promedio de ${PACE_SESSIONS} ruedas: ${usd(last.average ?? 0)}.`}
      >
        <ResponsiveContainer width="100%" height="100%">
          <ComposedChart data={rows} margin={{ top: 6, right: 4, bottom: 0, left: 0 }} barCategoryGap="20%" accessibilityLayer={false}>
            <CartesianGrid {...GRID_PROPS} />
            <XAxis {...SESSION_AXIS_PROPS} ticks={monthTicksOf(rows)} />
            <YAxis {...Y_AXIS_PROPS} domain={axis.domain} ticks={axis.ticks} tickFormatter={(v: number) => formatNumberAR(v, axis.decimals)} />
            <ReferenceLine y={0} stroke="var(--border-strong)" />
            <Tooltip
              cursor={{ fill: "var(--surface-subtle)" }}
              content={({ active, payload }) => {
                const row = active ? (payload?.[0]?.payload as (typeof rows)[number] | undefined) : undefined;
                return row ? (
                  <TooltipBox
                    date={row.date}
                    rows={[
                      { label: "Compras", value: usd(row.bought), color: MAIN_COLOR },
                      ...(row.average === null ? [] : [{ label: "Promedio", value: usd(row.average), color: REFERENCE_COLOR }]),
                    ]}
                  />
                ) : null;
              }}
            />
            <Bar dataKey="bought" radius={[2, 2, 0, 0]} isAnimationActive={false}>
              {rows.map((r) => (
                <Cell key={r.date} fill={r.bought < 0 ? "var(--signal-neg)" : MAIN_COLOR} />
              ))}
            </Bar>
            <Line dataKey="average" stroke={REFERENCE_COLOR} strokeWidth={2} dot={false} activeDot={false} isAnimationActive={false} />
          </ComposedChart>
        </ResponsiveContainer>
      </ChartFrame>
    </>
  );
}

function MonthlyChart({ rows }: { rows: ReturnType<typeof sumByMonth> }) {
  const axis = buildBarAxis(rows.map((r) => r.total));
  const open = rows.find((r) => !r.closed);
  return (
    <>
      <Legend
        items={[
          { label: "Mes completo", color: MAIN_COLOR, mark: "bar" },
          ...(open ? [{ label: `En curso, hasta el ${formatDayMonth(open.until)}`, color: OPEN_MONTH_COLOR, mark: "bar" as const }] : []),
        ]}
      />
      <ChartFrame
        className="min-h-60"
        label={`Compras del BCRA por mes. ${rows.map((r) => `${formatMonthLabel(r.month)}: ${usd(r.total, 0)}`).join(". ")}.`}
      >
        <ResponsiveContainer width="100%" height="100%">
          <ComposedChart data={rows} margin={{ top: 6, right: 4, bottom: 0, left: 0 }} barCategoryGap="20%" accessibilityLayer={false}>
            <CartesianGrid {...GRID_PROPS} />
            <XAxis {...SESSION_AXIS_PROPS} dataKey="month" tickFormatter={(m: string) => formatMonthTick(`${m}-01`)} />
            <YAxis {...Y_AXIS_PROPS} domain={axis.domain} ticks={axis.ticks} tickFormatter={(v: number) => formatNumberAR(v, axis.decimals)} />
            <ReferenceLine y={0} stroke="var(--border-strong)" />
            <Tooltip
              cursor={{ fill: "var(--surface-subtle)" }}
              content={({ active, payload }) => {
                const row = active ? (payload?.[0]?.payload as (typeof rows)[number] | undefined) : undefined;
                return row ? (
                  <TooltipBox
                    title={row.closed ? formatMonthLabel(row.month) : `${formatMonthLabel(row.month)}, hasta el ${formatDayMonth(row.until)}`}
                    rows={[{ label: "Compras", value: usd(row.total, 0) }]}
                  />
                ) : null;
              }}
            />
            <Bar dataKey="total" radius={[3, 3, 0, 0]} isAnimationActive={false}>
              {rows.map((r) => (
                <Cell key={r.month} fill={r.total < 0 ? "var(--signal-neg)" : r.closed ? MAIN_COLOR : OPEN_MONTH_COLOR} />
              ))}
            </Bar>
          </ComposedChart>
        </ResponsiveContainer>
      </ChartFrame>
    </>
  );
}
