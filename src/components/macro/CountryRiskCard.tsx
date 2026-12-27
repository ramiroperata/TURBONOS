"use client";

import { useState } from "react";
import { CartesianGrid, LineChart, Line, ReferenceDot, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import {
  ChartFrame,
  DataTable,
  EmptyChart,
  Figures,
  GRID_PROPS,
  Insight,
  Legend,
  MacroCard,
  MAIN_COLOR,
  TableToggle,
  TIME_AXIS_PROPS,
  TooltipBox,
  Y_AXIS_PROPS,
} from "@/components/macro/parts";
import type { LiveCountryRisk } from "@/engine/curveAnalyticsEngine";
import { extremesOf, monthStarts, toTimestamp } from "@/engine/macro/chartRows";
import { changeOverSessions, lastOnOrBefore, oneYearBefore } from "@/engine/macro/points";
import { buildLinearAxis } from "@/lib/axisTicks";
import { formatDateAR, formatNumberAR } from "@/lib/format";
import { formatDayMonth, formatMacroChange, signedText } from "@/lib/macro/formatMacro";
import type { MacroPoint } from "@/types/macro";
import { HowItWorks } from "@/components/macro/TrendBlock";

const points0 = (value: number) => formatNumberAR(value, 0);

export function CountryRiskCard({
  points,
  live,
  liveDate,
  issue,
  className,
}: {
  points: readonly MacroPoint[];
  /** El de la rueda en curso, estimado con los Globales. null si ya se publicó. */
  live: LiveCountryRisk | null;
  /** Rueda de esos precios. */
  liveDate: string;
  issue: string | null;
  className?: string;
}) {
  const [showTable, setShowTable] = useState(false);
  const last = points.at(-1);
  if (!last) {
    return (
      <MacroCard id="macro-riesgo" title="Riesgo país (EMBI)" note="EMBI de JP Morgan, por ArgentinaDatos." issue={issue} className={className}>
        <EmptyChart text="No hay datos de riesgo país para mostrar." />
      </MacroCard>
    );
  }
  const year = points.filter(([date]) => date > oneYearBefore(last[0]));
  const extremes = extremesOf(year)!;
  const recent = changeOverSessions(points, 5);
  const yearBefore = lastOnOrBefore(points, oneYearBefore(last[0]));
  const rows = year.map(([date, value]) => ({ date, ts: toTimestamp(date), value: value as number | null, live: null as number | null }));
  if (live) rows.push({ date: liveDate, ts: toTimestamp(liveDate), value: null, live: live.bps });
  const axis = buildLinearAxis([...year.map(([, v]) => v), ...(live ? [live.bps] : [])], { pad: 40, min: 0, targetCount: 5 });

  return (
    <MacroCard
      id="macro-riesgo"
      title="Riesgo país (EMBI)"
      note={`JP Morgan, en puntos básicos, hasta el ${formatDayMonth(last[0])}. Por ArgentinaDatos.`}
      issue={issue}
      className={className}
    >
      <Figures
        items={[
          { label: "Último", value: points0(last[1]), hint: `Al ${formatDayMonth(last[0])}` },
          ...(live ? [{ label: "En vivo, estimado", value: points0(live.bps), hint: `${signedText(live.changeBps, 0)} en la rueda` }] : []),
          ...(recent ? [{ label: "En 5 ruedas", value: formatMacroChange(recent.from[1], recent.to[1], "BPS") }] : []),
          ...(yearBefore ? [{ label: "En 12 meses", value: formatMacroChange(yearBefore[1], last[1], "BPS") }] : []),
        ]}
      />
      {showTable ? (
        <DataTable
          caption="Riesgo país por día, en puntos básicos"
          minHeight="min-h-56"
          rows={[...year].reverse()}
          rowKey={([date]) => date}
          columns={[
            { key: "fecha", header: "Día", align: "left", cell: ([date]) => formatDateAR(date) },
            { key: "valor", header: "Puntos", cell: ([, value]) => points0(value) },
          ]}
        />
      ) : (
        <>
          {live && (
            <Legend
              items={[
                { label: "Publicado", color: MAIN_COLOR, mark: "line" },
                { label: "En vivo, estimado", color: MAIN_COLOR, mark: "ring" },
              ]}
            />
          )}
          <ChartFrame
            className="min-h-48"
            label={`Riesgo país en los últimos 12 meses. El ${formatDateAR(last[0])}: ${points0(last[1])} puntos. Mínimo ${points0(extremes.min[1])} el ${formatDateAR(extremes.min[0])}, máximo ${points0(extremes.max[1])} el ${formatDateAR(extremes.max[0])}.`}
          >
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={rows} margin={{ top: 6, right: 10, bottom: 0, left: 0 }} accessibilityLayer={false}>
                <CartesianGrid {...GRID_PROPS} />
                <XAxis {...TIME_AXIS_PROPS} ticks={monthStarts(rows[0].date, rows[rows.length - 1].date).map(toTimestamp)} />
                <YAxis {...Y_AXIS_PROPS} domain={axis.domain} ticks={axis.ticks} tickFormatter={(v: number) => formatNumberAR(v, axis.decimals)} />
                <Tooltip
                  cursor={{ stroke: "var(--ink-secondary)", strokeDasharray: "3 3" }}
                  content={({ active, payload }) => {
                    const row = active ? (payload?.[0]?.payload as (typeof rows)[number] | undefined) : undefined;
                    if (!row) return null;
                    return (
                      <TooltipBox
                        date={row.date}
                        rows={[
                          row.value !== null
                            ? { label: "Riesgo país", value: points0(row.value), color: MAIN_COLOR }
                            : { label: "En vivo, estimado", value: points0(row.live!), color: MAIN_COLOR },
                        ]}
                      />
                    );
                  }}
                />
                <Line dataKey="value" stroke={MAIN_COLOR} strokeWidth={2} dot={false} isAnimationActive={false} />
                {/* Sin trazo propio: sólo hace que el cartel responda sobre el punto en vivo. */}
                <Line dataKey="live" stroke="none" dot={false} activeDot={false} isAnimationActive={false} />
                {live && (
                  <ReferenceDot x={toTimestamp(liveDate)} y={live.bps} r={4} fill="var(--surface-panel)" stroke={MAIN_COLOR} strokeWidth={2} />
                )}
              </LineChart>
            </ResponsiveContainer>
          </ChartFrame>
        </>
      )}
      <TableToggle shown={showTable} onToggle={() => setShowTable((v) => !v)} />
      <div className="mt-2">
        <Insight>
          En 12 meses fue de {points0(extremes.min[1])} ({formatDayMonth(extremes.min[0])}) a {points0(extremes.max[1])} (
          {formatDayMonth(extremes.max[0])}).
        </Insight>
      </div>
      {live && (
        <HowItWorks>
          El estimado en vivo es el publicado del {formatDayMonth(live.from.date)} más lo que cambió en la rueda el spread de los Globales en cable. No incluye lo que se movió hoy la curva del Tesoro de EE.UU.
        </HowItWorks>
      )}
    </MacroCard>
  );
}
