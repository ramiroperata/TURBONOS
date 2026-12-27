"use client";

import { useState } from "react";
import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import {
  ChartFrame,
  DataTable,
  EmptyChart,
  Figures,
  GRID_PROPS,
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
import { buildMomentumRows, listDivisionMomentum, momentumOf, type MomentumRow } from "@/engine/macro/inflation";
import type { MacroSeriesPoints } from "@/engine/macro/reservesBridge";
import { buildLinearAxis } from "@/lib/axisTicks";
import { formatMonthLabel, formatNumberAR } from "@/lib/format";
import { formatMacroChange, formatMacroValue, formatMonthName, NBSP } from "@/lib/macro/formatMacro";
import { HowItWorks } from "@/components/macro/TrendBlock";

const MONTHS = 24;
const INDEXES = { Núcleo: "ipc-nucleo-indice", General: "ipc-indice" } as const;
type IndexName = keyof typeof INDEXES;

const TITLE = "Momentum inflacionario";
const pct = (value: number | null) => (value === null ? "—" : formatMacroValue(value, "PCT"));
const points = (value: number | null) => (value === null ? "—" : formatMacroChange(0, value, "PCT").replace(" ", NBSP));

export function MomentumCard({ series, issue, className }: { series: MacroSeriesPoints; issue: string | null; className?: string }) {
  const [name, setName] = useState<IndexName>("Núcleo");
  const [showTable, setShowTable] = useState(false);
  const rows = buildMomentumRows(series[INDEXES[name]], MONTHS);
  const last = rows.at(-1);
  if (rows.length < 2 || !last) {
    return (
      <MacroCard id="macro-momentum" title={TITLE} note="IPC nacional del INDEC." issue={issue} className={className}>
        <EmptyChart text="Faltan datos del IPC para mostrar." />
      </MacroCard>
    );
  }
  const before = rows[rows.length - 2];
  return (
    <MacroCard
      id="macro-momentum"
      title={TITLE}
      note={`Ritmo de los últimos 3 meses, llevado a un año, menos la inflación de 12 meses. IPC nacional del INDEC hasta ${formatMonthName(last.date)}.`}
      issue={issue}
      className={className}
      controls={
        <Segmented
          label="Índice del momentum"
          value={name}
          onChange={setName}
          options={[
            { value: "Núcleo", label: "Núcleo" },
            { value: "General", label: "General" },
          ]}
        />
      }
    >
      <Figures
        items={[
          { label: "Momentum", value: points(momentumOf(last)), hint: `En ${formatMonthName(before.date)}: ${points(momentumOf(before))}` },
          { label: "3 meses, anualizada", value: pct(last.three) },
          { label: "6 meses, anualizada", value: pct(last.six) },
          { label: "12 meses", value: pct(last.twelve) },
        ]}
      />
      {showTable ? (
        <DataTable
          caption={`Ritmos de inflación ${name.toLowerCase()} por mes`}
          minHeight="min-h-72"
          rows={[...rows].reverse()}
          rowKey={(r) => r.date}
          columns={[
            { key: "mes", header: "Mes", align: "left", cell: (r) => formatMonthLabel(r.date.slice(0, 7)) },
            { key: "tres", header: `3${NBSP}meses`, cell: (r) => pct(r.three) },
            { key: "seis", header: `6${NBSP}meses`, className: "hidden @xl:table-cell", cell: (r) => pct(r.six) },
            { key: "doce", header: `12${NBSP}meses`, cell: (r) => pct(r.twelve) },
            { key: "momentum", header: "Momentum", cell: (r) => points(momentumOf(r)) },
          ]}
        />
      ) : (
        <MomentumChart rows={rows} name={name} />
      )}
      <TableToggle shown={showTable} onToggle={() => setShowTable((v) => !v)} />
      <HowItWorks>
        Sale del índice, sin quitar la época del año: marzo trae los colegios y diciembre, el turismo. En la núcleo pesa menos.
      </HowItWorks>
    </MacroCard>
  );
}

function MomentumChart({ rows, name }: { rows: readonly MomentumRow[]; name: IndexName }) {
  const values = rows.flatMap((r) => [r.three, r.twelve]).filter((v): v is number => v !== null);
  const axis = buildLinearAxis(values, { pad: 2, min: Math.min(0, ...values), targetCount: 6 });
  const last = rows[rows.length - 1];
  return (
    <>
      <Legend
        items={[
          { label: "3 meses, anualizada", color: MAIN_COLOR, mark: "line" },
          { label: "12 meses", color: REFERENCE_COLOR, mark: "line" },
        ]}
      />
      <ChartFrame
        className="min-h-72"
        label={`Inflación ${name.toLowerCase()} de 3 meses anualizada y de 12 meses, desde ${formatMonthLabel(rows[0].date.slice(0, 7))}. En ${formatMonthName(last.date)}: ${pct(last.three)} y ${pct(last.twelve)}.`}
      >
        <ResponsiveContainer width="100%" height="100%">
          <LineChart data={rows as MomentumRow[]} margin={{ top: 6, right: 10, bottom: 0, left: 0 }} accessibilityLayer={false}>
            <CartesianGrid {...GRID_PROPS} />
            <XAxis {...SESSION_AXIS_PROPS} ticks={yearTicksOf(rows)} />
            <YAxis {...Y_AXIS_PROPS} domain={axis.domain} ticks={axis.ticks} tickFormatter={(v: number) => `${formatNumberAR(v, axis.decimals)}%`} />
            <Tooltip
              cursor={{ stroke: "var(--ink-secondary)", strokeDasharray: "3 3" }}
              content={({ active, payload }) => {
                const row = active ? (payload?.[0]?.payload as MomentumRow | undefined) : undefined;
                return row ? (
                  <TooltipBox
                    title={formatMonthLabel(row.date.slice(0, 7))}
                    rows={[
                      { label: "3 meses", value: pct(row.three), color: MAIN_COLOR },
                      { label: "12 meses", value: pct(row.twelve), color: REFERENCE_COLOR },
                      { label: "6 meses", value: pct(row.six) },
                      { label: "Momentum", value: points(momentumOf(row)) },
                    ]}
                  />
                ) : null;
              }}
            />
            <Line dataKey="twelve" stroke={REFERENCE_COLOR} strokeWidth={2} dot={false} isAnimationActive={false} />
            <Line dataKey="three" stroke={MAIN_COLOR} strokeWidth={2} dot={false} isAnimationActive={false} />
          </LineChart>
        </ResponsiveContainer>
      </ChartFrame>
    </>
  );
}

/** Cada rubro contra su propio año: cuántos aceleran y cuáles. */
export function DivisionMomentumCard({ series, issue, className }: { series: MacroSeriesPoints; issue: string | null; className?: string }) {
  const title = "Momentum por rubro";
  const list = listDivisionMomentum(series);
  if (!list) {
    return (
      <MacroCard id="macro-momentum-rubros" title={title} note="IPC nacional del INDEC." issue={issue} className={className}>
        <EmptyChart text="Faltan datos del IPC por rubro." />
      </MacroCard>
    );
  }
  const faster = list.rows.filter((r) => r.gap > 0).length;
  return (
    <MacroCard
      id="macro-momentum-rubros"
      title={title}
      note={`A ${formatMonthName(list.date)}. ${faster} de ${list.rows.length} rubros suben más rápido en los últimos 3 meses que en 12.`}
      issue={issue}
      className={className}
    >
      <DataTable
        caption="Ritmo de 3 meses anualizado contra 12 meses, por rubro del IPC"
        rows={list.rows}
        rowKey={(r) => r.id}
        columns={[
          { key: "rubro", header: "Rubro", align: "left", cell: (r) => r.label },
          { key: "tres", header: `3${NBSP}meses`, cell: (r) => pct(r.three) },
          { key: "doce", header: `12${NBSP}meses`, cell: (r) => pct(r.twelve) },
          { key: "momentum", header: "Momentum", cell: (r) => points(r.gap) },
        ]}
      />
    </MacroCard>
  );
}
