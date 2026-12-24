"use client";

import { useState } from "react";
import { CartesianGrid, Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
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
  REFERENCE_COLOR,
  Segmented,
  SESSION_AXIS_PROPS,
  TableToggle,
  TooltipBox,
  Y_AXIS_PROPS,
  yearTicksOf,
} from "@/components/macro/parts";
import { annualizedPace, buildInflationRows, rankDivisions, type InflationRow } from "@/engine/macro/inflation";
import type { MacroSeriesPoints } from "@/engine/macro/reservesBridge";
import { buildLinearAxis } from "@/lib/axisTicks";
import { formatMonthLabel, formatNumberAR } from "@/lib/format";
import { formatMacroValue, formatMonthName, NBSP } from "@/lib/macro/formatMacro";
import type { MacroPoint } from "@/types/macro";

const RANGES = { "2 años": 24, "5 años": 60 } as const;
type Range = keyof typeof RANGES;

const pct = (value: number | null) => (value === null ? "—" : formatMacroValue(value, "PCT"));
const upperFirst = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** El último dato con el del mes anterior al lado. */
function figureOf(label: string, points: readonly MacroPoint[]) {
  const last = points.at(-1);
  const before = points.at(-2);
  return last ? [{ label, value: pct(last[1]), hint: before && `${upperFirst(formatMonthName(before[0]))}: ${pct(before[1])}` }] : [];
}

export function InflationCard({ series, issue, className }: { series: MacroSeriesPoints; issue: string | null; className?: string }) {
  const [range, setRange] = useState<Range>("2 años");
  const [showTable, setShowTable] = useState(false);
  const title = "Inflación mensual y lo que espera el REM";
  const rows = buildInflationRows(series, RANGES[range]);
  const last = series["inflacion-mensual"].at(-1);
  if (rows.length < 2 || !last) {
    return (
      <MacroCard id="macro-ipc" title={title} note="IPC nacional del INDEC y REM del BCRA." issue={issue} className={className}>
        <EmptyChart text="Faltan datos del IPC para mostrar." />
      </MacroCard>
    );
  }
  const pace = annualizedPace(series["ipc-indice"], 3);
  const corePace = annualizedPace(series["ipc-nucleo-indice"], 3);
  const ahead = rows.filter((r) => r.headline === null);
  return (
    <MacroCard
      id="macro-ipc"
      title={title}
      note={`IPC nacional del INDEC hasta ${formatMonthName(last[0])}. ${ahead.length > 0 ? "Adelante, la mediana de la última encuesta del BCRA." : "Sin pronósticos del BCRA."}`}
      issue={issue}
      className={className}
      controls={
        <Segmented
          label="Período de inflación"
          value={range}
          onChange={setRange}
          options={[
            { value: "2 años", label: "2 años" },
            { value: "5 años", label: "5 años" },
          ]}
        />
      }
    >
      <Figures
        items={[
          ...figureOf("General", series["inflacion-mensual"]),
          ...figureOf("Núcleo", series["ipc-nucleo"]),
          ...figureOf("Regulados", series["ipc-regulados"]),
          ...figureOf("Estacionales", series["ipc-estacionales"]),
        ]}
      />
      {showTable ? (
        <DataTable
          caption="Inflación mensual general y núcleo, y mediana del REM"
          minHeight="min-h-72"
          rows={[...rows].reverse()}
          rowKey={(r) => r.date}
          columns={[
            { key: "mes", header: "Mes", align: "left", cell: (r) => formatMonthLabel(r.date.slice(0, 7)) },
            { key: "general", header: "General", cell: (r) => pct(r.headline) },
            { key: "nucleo", header: "Núcleo", cell: (r) => pct(r.core) },
            { key: "rem", header: "REM", cell: (r) => pct(r.headline === null ? r.expected : null) },
          ]}
        />
      ) : (
        <InflationChart rows={rows} />
      )}
      <TableToggle shown={showTable} onToggle={() => setShowTable((v) => !v)} />
      {pace !== null && corePace !== null && (
        <div className="mt-2">
          <Insight>
            Al ritmo de los últimos tres meses, en un año la general sería <Strong>{pct(pace)}</Strong> y la núcleo,{" "}
            <Strong>{pct(corePace)}</Strong>.
          </Insight>
        </div>
      )}
    </MacroCard>
  );
}

const Strong = ({ children }: { children: React.ReactNode }) => (
  <strong className="font-semibold text-[var(--ink-primary)]">{children}</strong>
);

function InflationChart({ rows }: { rows: readonly InflationRow[] }) {
  const values = rows.flatMap((r) => [r.headline, r.core, r.expected]).filter((v): v is number => v !== null);
  const axis = buildLinearAxis(values, { pad: 0.3, min: Math.min(0, ...values), targetCount: 6 });
  const published = rows.filter((r) => r.headline !== null);
  const latest = published[published.length - 1];
  const hasExpected = rows.length > published.length;
  return (
    <>
      <Legend
        items={[
          { label: "General", color: MAIN_COLOR, mark: "line" },
          { label: "Núcleo", color: REFERENCE_COLOR, mark: "line" },
          ...(hasExpected ? [{ label: "General según el REM", color: MAIN_COLOR, mark: "dashed" as const }] : []),
        ]}
      />
      <ChartFrame
        className="min-h-72"
        label={`Inflación mensual desde ${formatMonthLabel(rows[0].date.slice(0, 7))}. En ${formatMonthLabel(latest.date.slice(0, 7))}: general ${pct(latest.headline)}, núcleo ${pct(latest.core)}.${hasExpected ? ` El REM espera ${pct(rows[rows.length - 1].expected)} en ${formatMonthLabel(rows[rows.length - 1].date.slice(0, 7))}.` : ""}`}
      >
        <ResponsiveContainer width="100%" height="100%">
          <LineChart data={rows as InflationRow[]} margin={{ top: 6, right: 10, bottom: 0, left: 0 }} accessibilityLayer={false}>
            <CartesianGrid {...GRID_PROPS} />
            <XAxis {...SESSION_AXIS_PROPS} ticks={yearTicksOf(rows)} />
            <YAxis {...Y_AXIS_PROPS} domain={axis.domain} ticks={axis.ticks} tickFormatter={(v: number) => `${formatNumberAR(v, axis.decimals)}%`} />
            <Tooltip
              cursor={{ stroke: "var(--ink-secondary)", strokeDasharray: "3 3" }}
              content={({ active, payload }) => {
                const row = active ? (payload?.[0]?.payload as InflationRow | undefined) : undefined;
                if (!row) return null;
                return (
                  <TooltipBox
                    title={formatMonthLabel(row.date.slice(0, 7))}
                    rows={
                      row.headline === null
                        ? [{ label: "General, REM", value: pct(row.expected), color: MAIN_COLOR }]
                        : [
                            { label: "General", value: pct(row.headline), color: MAIN_COLOR },
                            { label: "Núcleo", value: pct(row.core), color: REFERENCE_COLOR },
                          ]
                    }
                  />
                );
              }}
            />
            {hasExpected && (
              <ReferenceLine
                x={latest.date}
                stroke="var(--border-strong)"
                label={{ value: "Último dato", position: "insideTopLeft", fontSize: "0.6875rem", fill: "var(--ink-secondary)" }}
              />
            )}
            <Line dataKey="core" stroke={REFERENCE_COLOR} strokeWidth={2} dot={false} isAnimationActive={false} />
            <Line dataKey="headline" stroke={MAIN_COLOR} strokeWidth={2} dot={false} isAnimationActive={false} />
            <Line dataKey="expected" stroke={MAIN_COLOR} strokeWidth={2} strokeDasharray="4 4" dot={false} isAnimationActive={false} />
          </LineChart>
        </ResponsiveContainer>
      </ChartFrame>
    </>
  );
}

export function DivisionsCard({ series, issue, className }: { series: MacroSeriesPoints; issue: string | null; className?: string }) {
  const title = "Inflación por rubro";
  const ranking = rankDivisions(series);
  if (!ranking) {
    return (
      <MacroCard id="macro-rubros" title={title} note="IPC nacional del INDEC." issue={issue} className={className}>
        <EmptyChart text="Faltan datos del IPC por rubro." />
      </MacroCard>
    );
  }
  const { date, rows } = ranking;
  const widest = Math.max(...rows.map((r) => Math.abs(r.month)), 0.1);
  const at = (points: readonly MacroPoint[]) => points.find(([d]) => d === date)?.[1] ?? null;
  const goods = at(series["ipc-bienes"]);
  const services = at(series["ipc-servicios"]);
  return (
    <MacroCard
      id="macro-rubros"
      title={title}
      note={`${upperFirst(formatMonthName(date))} contra el mes anterior, y en 12 meses. IPC nacional del INDEC.`}
      issue={issue}
      className={className}
    >
      <DataTable
        caption={`Inflación por rubro en ${formatMonthName(date)}`}
        rows={rows}
        rowKey={(r) => r.id}
        columns={[
          { key: "rubro", header: "Rubro", align: "left", cell: (r) => r.label },
          {
            key: "mes",
            header: "Mes",
            className: "w-[38%]",
            cell: (r) => (
              <span className="flex flex-row-reverse items-center gap-2">
                <span className="w-12 shrink-0">{pct(r.month)}</span>
                <span aria-hidden className="h-1.5 min-w-8 flex-1 overflow-hidden rounded-full bg-[var(--surface-muted)]">
                  <span className="block h-full rounded-full" style={{ width: `${(Math.max(0, r.month) / widest) * 100}%`, backgroundColor: MAIN_COLOR }} />
                </span>
              </span>
            ),
          },
          { key: "anio", header: `12${NBSP}meses`, cell: (r) => pct(r.year) },
        ]}
      />
      {goods !== null && services !== null && (
        <div className="mt-auto pt-3">
          <Insight>
            En el mes, los bienes subieron <Strong>{pct(goods)}</Strong> y los servicios, <Strong>{pct(services)}</Strong>.
          </Insight>
        </div>
      )}
    </MacroCard>
  );
}
