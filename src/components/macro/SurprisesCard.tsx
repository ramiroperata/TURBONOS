"use client";

import { useState } from "react";
import { Bar, CartesianGrid, ComposedChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import {
  ChartFrame,
  DataTable,
  EmptyChart,
  GRID_PROPS,
  Insight,
  MacroCard,
  MAIN_COLOR,
  Segmented,
  SESSION_AXIS_PROPS,
  TableToggle,
  TooltipBox,
  Y_AXIS_PROPS,
  yearTicksOf,
} from "@/components/macro/parts";
import { averageMiss, readSurprises, type Surprise, type SurpriseId } from "@/engine/macro/surprise";
import type { MacroSeriesPoints } from "@/engine/macro/reservesBridge";
import { buildBarAxis } from "@/lib/axisTicks";
import { formatMonthLabel, formatNumberAR } from "@/lib/format";
import { formatMacroValue, formatMonthName, NBSP } from "@/lib/macro/formatMacro";
import type { MacroUnit } from "@/types/macro";

const MONTHS_SHOWN = 24;
const MONTHS_AVERAGED = 12;

const OPTIONS: ReadonlyArray<{ value: SurpriseId; label: string; noun: string; unit: MacroUnit }> = [
  { value: "inflacion", label: "Inflación", noun: "La inflación", unit: "PCT" },
  { value: "nucleo", label: "Núcleo", noun: "La inflación núcleo", unit: "PCT" },
  { value: "exportaciones", label: "Expo", noun: "Las exportaciones", unit: "USD_M" },
  { value: "importaciones", label: "Impo", noun: "Las importaciones", unit: "USD_M" },
];

const signed = (value: number, decimals: number) => {
  const digits = formatNumberAR(Math.abs(value), decimals);
  return /[1-9]/.test(digits) ? `${value > 0 ? "+" : "-"}${digits}` : digits;
};

export function SurprisesCard({
  series,
  issue,
  className,
}: {
  series: MacroSeriesPoints;
  issue: string | null;
  className?: string;
}) {
  const [picked, setPicked] = useState<SurpriseId>("inflacion");
  const [showTable, setShowTable] = useState(false);
  const { noun, unit } = OPTIONS.find((o) => o.value === picked)!;
  const all = readSurprises(series)[picked];
  const rows = all.slice(-MONTHS_SHOWN);
  const last = rows.at(-1);
  const miss = averageMiss(all.slice(-MONTHS_AVERAGED));
  const show = (value: number) => formatMacroValue(value, unit);
  const missText = miss === null ? "" : unit === "PCT" ? `${formatNumberAR(miss, 2)} puntos` : show(miss);

  return (
    <MacroCard
      id="macro-sorpresas"
      title="Sorpresas contra el REM"
      note="Cuánto se apartó cada dato de la mediana, en desvíos de la encuesta. INDEC y BCRA."
      issue={issue}
      className={className}
      controls={<Segmented label="Dato a comparar con el REM" value={picked} onChange={setPicked} options={OPTIONS} />}
    >
      {!last ? (
        <EmptyChart text="Falta el dato o la encuesta para comparar." />
      ) : (
        <>
          {showTable ? (
            <DataTable
              caption={`${noun}: dato, mediana del REM y sorpresa por mes`}
              minHeight="min-h-64"
              rows={[...rows].reverse()}
              rowKey={(r) => r.date}
              columns={[
                { key: "mes", header: "Mes", align: "left", className: "whitespace-nowrap", cell: (r) => formatMonthLabel(r.date.slice(0, 7)) },
                { key: "dato", header: "Dato", cell: (r) => formatNumberAR(r.actual, unit === "PCT" ? 1 : 0) },
                { key: "rem", header: "REM", cell: (r) => formatNumberAR(r.expected, unit === "PCT" ? 1 : 0) },
                { key: "desvios", header: "Desvíos", cell: (r) => (r.deviations === null ? "—" : <PlainSigned value={r.deviations} />) },
              ]}
            />
          ) : (
            <SurpriseChart rows={rows} show={show} label={noun} />
          )}
          <TableToggle shown={showTable} onToggle={() => setShowTable((v) => !v)} />
          <div className="mt-2">
            <Insight>
              {noun} de {formatMonthName(last.date)}: <Strong>{show(last.actual)}</Strong>. El REM esperaba {show(last.expected)}
              {last.deviations !== null && (
                <>
                  , una diferencia de <Strong>{signed(last.deviations, 1)} desvíos</Strong>
                </>
              )}
              . En los últimos {MONTHS_AVERAGED} datos, el REM se equivocó {missText} en promedio.
            </Insight>
          </div>
        </>
      )}
    </MacroCard>
  );
}

const Strong = ({ children }: { children: React.ReactNode }) => (
  <strong className="font-semibold text-[var(--ink-primary)]">{children}</strong>
);

/** Con signo y sin color: en inflación un número mayor es malo y en exportaciones es bueno. */
const PlainSigned = ({ value }: { value: number }) => <>{signed(value, 1)}</>;

function SurpriseChart({ rows, show, label }: { rows: readonly Surprise[]; show: (value: number) => string; label: string }) {
  const axis = buildBarAxis(rows.map((r) => r.deviations), 7);
  const last = rows[rows.length - 1];
  return (
    <ChartFrame
      className="min-h-64"
      label={`${label}: diferencia con la mediana del REM en desvíos, de ${formatMonthLabel(rows[0].date.slice(0, 7))} a ${formatMonthLabel(last.date.slice(0, 7))}.${last.deviations === null ? "" : ` La última es de ${signed(last.deviations, 1)}.`}`}
    >
      <ResponsiveContainer width="100%" height="100%">
        <ComposedChart data={rows as Surprise[]} margin={{ top: 6, right: 4, bottom: 0, left: 0 }} barCategoryGap="25%" accessibilityLayer={false}>
          <CartesianGrid {...GRID_PROPS} />
          <XAxis {...SESSION_AXIS_PROPS} ticks={yearTicksOf(rows)} />
          <YAxis {...Y_AXIS_PROPS} domain={axis.domain} ticks={axis.ticks} tickFormatter={(v: number) => signed(v, axis.decimals)} />
          <ReferenceLine y={0} stroke="var(--border-strong)" />
          <Tooltip
            cursor={{ fill: "var(--surface-subtle)" }}
            content={({ active, payload }) => {
              const row = active ? (payload?.[0]?.payload as Surprise | undefined) : undefined;
              return row ? (
                <TooltipBox
                  title={formatMonthLabel(row.date.slice(0, 7))}
                  rows={[
                    { label: "Dato", value: show(row.actual) },
                    { label: "REM", value: show(row.expected) },
                    ...(row.deviations === null ? [] : [{ label: "Diferencia", value: `${signed(row.deviations, 1)}${NBSP}desvíos`, color: MAIN_COLOR }]),
                  ]}
                />
              ) : null;
            }}
          />
          <Bar dataKey="deviations" fill={MAIN_COLOR} radius={2} isAnimationActive={false} />
        </ComposedChart>
      </ResponsiveContainer>
    </ChartFrame>
  );
}
