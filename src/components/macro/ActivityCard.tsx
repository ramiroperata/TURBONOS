"use client";

import { useState } from "react";
import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import {
  ChartFrame,
  DataTable,
  EmptyChart,
  Figures,
  GRID_PROPS,
  Insight,
  MacroCard,
  MAIN_COLOR,
  SESSION_AXIS_PROPS,
  TableToggle,
  TooltipBox,
  Y_AXIS_PROPS,
  yearTicksOf,
} from "@/components/macro/parts";
import { extremesOf } from "@/engine/macro/chartRows";
import type { MacroSeriesPoints } from "@/engine/macro/reservesBridge";
import { buildLinearAxis } from "@/lib/axisTicks";
import { formatMonthLabel, formatNumberAR } from "@/lib/format";
import { formatMacroValue, formatMonthName } from "@/lib/macro/formatMacro";

interface ActivityRow {
  date: string;
  index: number;
  month: number | null;
  year: number | null;
}

const pct = (value: number | null) => (value === null ? "—" : formatMacroValue(value, "PCT"));

export function ActivityCard({ series, issue, className }: { series: MacroSeriesPoints; issue: string | null; className?: string }) {
  const [showTable, setShowTable] = useState(false);
  const title = "Actividad económica (EMAE)";
  const monthly = new Map(series["emae-mensual"]);
  const yearly = new Map(series["emae-interanual"]);
  const rows = series["emae-indice"].map(
    ([date, index]): ActivityRow => ({ date, index, month: monthly.get(date) ?? null, year: yearly.get(date) ?? null })
  );
  const last = rows.at(-1);
  if (rows.length < 2 || !last) {
    return (
      <MacroCard id="macro-actividad" title={title} note="INDEC." issue={issue} className={className}>
        <EmptyChart text="Faltan datos del INDEC para mostrar la actividad." />
      </MacroCard>
    );
  }
  const { max } = extremesOf(series["emae-indice"])!;
  const belowPeak = (1 - last.index / max[1]) * 100;
  const axis = buildLinearAxis(rows.map((r) => r.index), { pad: 1.5, targetCount: 5 });
  return (
    <MacroCard
      id="macro-actividad"
      title={title}
      note={`Índice sin estacionalidad, 2004 = 100, hasta ${formatMonthName(last.date)}. INDEC, que revisa la historia cada mes.`}
      issue={issue}
      className={className}
    >
      <Figures
        items={[
          { label: "Contra el mes anterior", value: pct(last.month) },
          { label: "Contra un año antes", value: pct(last.year) },
        ]}
      />
      {showTable ? (
        <DataTable
          caption="EMAE por mes"
          minHeight="min-h-56"
          rows={[...rows].reverse()}
          rowKey={(r) => r.date}
          columns={[
            { key: "mes", header: "Mes", align: "left", cell: (r) => formatMonthLabel(r.date.slice(0, 7)) },
            { key: "indice", header: "Índice", cell: (r) => formatNumberAR(r.index, 1) },
            { key: "mensual", header: "En el mes", cell: (r) => pct(r.month) },
            { key: "anual", header: "En 12 meses", cell: (r) => pct(r.year) },
          ]}
        />
      ) : (
        <ChartFrame
          className="min-h-56"
          label={`EMAE sin estacionalidad desde ${formatMonthLabel(rows[0].date.slice(0, 7))}. En ${formatMonthLabel(last.date.slice(0, 7))}: ${formatNumberAR(last.index, 1)}.`}
        >
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={rows} margin={{ top: 6, right: 10, bottom: 0, left: 0 }} accessibilityLayer={false}>
              <CartesianGrid {...GRID_PROPS} />
              <XAxis {...SESSION_AXIS_PROPS} ticks={yearTicksOf(rows)} />
              <YAxis {...Y_AXIS_PROPS} domain={axis.domain} ticks={axis.ticks} tickFormatter={(v: number) => formatNumberAR(v, axis.decimals)} />
              <Tooltip
                cursor={{ stroke: "var(--ink-secondary)", strokeDasharray: "3 3" }}
                content={({ active, payload }) => {
                  const row = active ? (payload?.[0]?.payload as ActivityRow | undefined) : undefined;
                  return row ? (
                    <TooltipBox
                      title={formatMonthLabel(row.date.slice(0, 7))}
                      rows={[
                        { label: "Índice", value: formatNumberAR(row.index, 1), color: MAIN_COLOR },
                        { label: "En el mes", value: pct(row.month) },
                        { label: "En 12 meses", value: pct(row.year) },
                      ]}
                    />
                  ) : null;
                }}
              />
              <Line dataKey="index" stroke={MAIN_COLOR} strokeWidth={2} dot={false} isAnimationActive={false} />
            </LineChart>
          </ResponsiveContainer>
        </ChartFrame>
      )}
      <TableToggle shown={showTable} onToggle={() => setShowTable((v) => !v)} />
      <div className="mt-2">
        <Insight>
          {belowPeak < 0.05 ? (
            <>Es el nivel más alto de los últimos cinco años.</>
          ) : (
            <>
              Está <strong className="font-semibold text-[var(--ink-primary)]">{formatNumberAR(belowPeak, 1)}% debajo</strong> del máximo de los
              últimos cinco años, de {formatMonthName(max[0])} de {max[0].slice(0, 4)}.
            </>
          )}
        </Insight>
      </div>
    </MacroCard>
  );
}
