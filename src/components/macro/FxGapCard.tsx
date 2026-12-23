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
  monthTicksOf,
  REFERENCE_COLOR,
  Segmented,
  SESSION_AXIS_PROPS,
  TableToggle,
  TooltipBox,
  Y_AXIS_PROPS,
} from "@/components/macro/parts";
import { HowItWorks, pctTick } from "@/components/macro/TrendBlock";
import { buildFxGaps, type FxGapRow, type GapId } from "@/engine/macro/fxGaps";
import { PRICE, RATE, type MarketRow, type MarketRowId } from "@/engine/macro/overview";
import { buildLinearAxis } from "@/lib/axisTicks";
import { formatDateAR } from "@/lib/format";
import { formatDayMonth } from "@/lib/macro/formatMacro";

/** Ruedas que se dibujan. */
const RANGES = { "3 meses": 62, "12 meses": 260 } as const;
type Range = keyof typeof RANGES;

const TITLE = "Brechas del dólar";
const pct = (value: number | null) => (value === null ? "—" : RATE.value(value));
const pesos = (value: number | null) => (value === null ? "—" : PRICE.value(value));
/** Ese día no salió el A3500: se comparó con uno anterior. */
const isOlder = ({ date, official }: FxGapRow) => official !== null && official[0] < date;
/** En el celular quedan la rueda, las brechas y el canje. */
const LEVEL = "hidden @2xl:table-cell";

/** Cuánto más caros están el MEP y el CCL que el oficial, y el CCL que el MEP, con su último año. */
export function FxGapCard({ market, issue, className }: { market: readonly MarketRow[]; issue: string | null; className?: string }) {
  const [range, setRange] = useState<Range>("12 meses");
  const [showTable, setShowTable] = useState(false);
  const { rows: year, extremes } = buildFxGaps(market);
  const rowOf = (id: MarketRowId) => market.find((r) => r.id === id)!;
  const last = year.at(-1);
  if (!last) {
    return (
      <MacroCard id="macro-brechas" title={TITLE} note="MEP y CCL con AL30, contra el oficial (A3500)." issue={issue} className={className}>
        <EmptyChart text="Faltan los precios de AL30 para calcular el MEP y el CCL." />
      </MacroCard>
    );
  }
  const { official } = last;
  const hasHistory = year.length > 1;
  const rows = year.slice(-RANGES[range]);
  const isLive = [rowOf("mep"), rowOf("ccl")].some((r) => r.when === "En vivo");
  const span = (id: GapId) => {
    const found = extremes[id];
    return found && `${pct(found.min[1])} (${formatDayMonth(found.min[0])}) a ${pct(found.max[1])} (${formatDayMonth(found.max[0])})`;
  };
  const spans = [
    { name: "la brecha del MEP fue de", text: span("brecha-mep") },
    { name: "la del CCL, de", text: span("brecha") },
    { name: "el canje, de", text: span("canje") },
  ];
  // Con menos historia, el mínimo y el máximo no son de 12 meses.
  const since = rowOf("ccl").range ? "En 12 meses" : `Desde el ${formatDateAR(year[0].date)}`;

  return (
    <MacroCard
      id="macro-brechas"
      title={TITLE}
      note={`MEP y CCL con AL30, ${isLive ? "en vivo" : `al ${formatDayMonth(last.date)}`}${
        official ? `, contra el oficial (A3500) del ${formatDayMonth(official[0])}${isOlder(last) ? ", el último publicado" : ""}` : ""
      }. Precios de Data912 e IOL; oficial, del BCRA.`}
      issue={issue}
      className={className}
      controls={
        hasHistory && (
          <Segmented
            label="Período de las brechas"
            value={range}
            onChange={setRange}
            options={[
              { value: "3 meses", label: "3 meses" },
              { value: "12 meses", label: "12 meses" },
            ]}
          />
        )
      }
    >
      <Figures
        items={[
          { label: "Brecha del MEP", value: rowOf("brecha-mep").value ?? "—", hint: `MEP: ${rowOf("mep").value ?? "—"}` },
          { label: "Brecha del CCL", value: rowOf("brecha").value ?? "—", hint: `CCL: ${rowOf("ccl").value ?? "—"}` },
          { label: "Canje", value: rowOf("canje").value ?? "—", hint: "CCL sobre MEP" },
          ...(official ? [{ label: "Oficial", value: PRICE.value(official[1]), hint: `A3500 del ${formatDayMonth(official[0])}` }] : []),
        ]}
      />
      {!hasHistory ? (
        <EmptyChart text="Faltan los cierres anteriores del MEP y el CCL para dibujar la historia." />
      ) : (
        <>
          {showTable ? (
            <DataTable
              caption="Brechas del MEP y del CCL contra el oficial, y canje, por rueda"
              minHeight="min-h-72"
              rows={[...rows].reverse()}
              rowKey={(r) => r.date}
              columns={[
                { key: "fecha", header: "Rueda", align: "left", className: "whitespace-nowrap", cell: (r) => formatDateAR(r.date) },
                {
                  key: "oficial",
                  header: "Oficial",
                  className: LEVEL,
                  cell: (r) => (
                    <>
                      {isOlder(r) && <span className="mr-2 font-sans text-xs text-[var(--ink-secondary)]">del {formatDayMonth(r.official![0])}</span>}
                      {pesos(r.official?.[1] ?? null)}
                    </>
                  ),
                },
                { key: "mep", header: "MEP", className: LEVEL, cell: (r) => pesos(r.mep) },
                { key: "ccl", header: "CCL", className: LEVEL, cell: (r) => pesos(r.ccl) },
                { key: "brecha-mep", header: "Brecha MEP", cell: (r) => pct(r.mepGap) },
                { key: "brecha-ccl", header: "Brecha CCL", cell: (r) => pct(r.cclGap) },
                { key: "canje", header: "Canje", cell: (r) => pct(r.swap) },
              ]}
            />
          ) : (
            <GapCharts rows={rows} />
          )}
          <TableToggle shown={showTable} onToggle={() => setShowTable((v) => !v)} />
          {spans.every((s) => s.text) && (
            <div className="mt-2">
              <Insight>
                {since}, {spans.map((s) => `${s.name} ${s.text}`).join("; ")}.
              </Insight>
            </div>
          )}
        </>
      )}
      <HowItWorks>
        Brecha: cuánto más caro está el MEP o el CCL que el oficial. Canje: cuánto más caro está el CCL que el MEP. El A3500 es el promedio del día y sale a
        la tarde: hasta entonces, y las ruedas en que no sale, la cuenta usa el anterior. El MEP y el CCL son el último precio.
      </HowItWorks>
    </MacroCard>
  );
}

const valuesOf = (rows: readonly FxGapRow[], ...keys: ReadonlyArray<"mepGap" | "cclGap" | "swap">) =>
  rows.flatMap((r) => keys.map((key) => r[key])).filter((v): v is number => v !== null);

/** Dos gráficos con las mismas ruedas: las brechas contra el oficial y, con su escala, el canje. */
function GapCharts({ rows }: { rows: readonly FxGapRow[] }) {
  const ticks = monthTicksOf(rows);
  const gaps = valuesOf(rows, "mepGap", "cclGap");
  const gapAxis = buildLinearAxis(gaps, { pad: 0.5, targetCount: 6 });
  const swapAxis = buildLinearAxis(valuesOf(rows, "swap"), { pad: 0.3, targetCount: 7 });
  const from = formatDateAR(rows[0].date);
  const last = rows[rows.length - 1];
  const chart = { data: rows as FxGapRow[], syncId: "macro-brechas", margin: { top: 6, right: 10, bottom: 0, left: 0 }, accessibilityLayer: false };
  const cursor = { stroke: "var(--ink-secondary)", strokeDasharray: "3 3" };
  const line = { strokeWidth: 2, dot: false, connectNulls: true, isAnimationActive: false } as const;
  const rowOf = (active: boolean | undefined, payload: ReadonlyArray<{ payload?: unknown }> | undefined) =>
    active ? (payload?.[0]?.payload as FxGapRow | undefined) : undefined;
  return (
    <div className="grid flex-1 grid-cols-1 gap-x-8 gap-y-4 @3xl:grid-cols-[3fr_2fr]">
      <div className="flex min-w-0 flex-col">
        <p className="mb-1 text-[0.8125rem] font-medium text-[var(--ink-primary)]">Brecha contra el oficial</p>
        {gaps.length === 0 ? (
          <EmptyChart text="Falta el dólar oficial del BCRA para calcular las brechas." />
        ) : (
          <>
            <Legend
              items={[
                { label: "CCL", color: MAIN_COLOR, mark: "line" },
                { label: "MEP", color: REFERENCE_COLOR, mark: "line" },
              ]}
            />
            <ChartFrame
              className="min-h-60"
              label={`Brecha del CCL y del MEP contra el oficial por rueda, desde el ${from}. El ${formatDateAR(last.date)}: CCL ${pct(last.cclGap)}, MEP ${pct(last.mepGap)}.`}
            >
              <ResponsiveContainer width="100%" height="100%">
                <LineChart {...chart}>
                  <CartesianGrid {...GRID_PROPS} syncWithTicks />
                  <XAxis {...SESSION_AXIS_PROPS} ticks={ticks} />
                  <YAxis {...Y_AXIS_PROPS} domain={gapAxis.domain} ticks={gapAxis.ticks} tickFormatter={(v: number) => pctTick(v, gapAxis.decimals)} />
                  {gapAxis.domain[0] < 0 && <ReferenceLine y={0} stroke="var(--border-strong)" />}
                  <Tooltip
                    cursor={cursor}
                    content={({ active, payload }) => {
                      const row = rowOf(active, payload);
                      return row ? (
                        <TooltipBox
                          date={row.date}
                          rows={[
                            { label: "Brecha del CCL", value: pct(row.cclGap), color: MAIN_COLOR },
                            { label: "Brecha del MEP", value: pct(row.mepGap), color: REFERENCE_COLOR },
                            { label: "CCL", value: pesos(row.ccl) },
                            { label: "MEP", value: pesos(row.mep) },
                            { label: isOlder(row) ? `Oficial del ${formatDayMonth(row.official![0])}` : "Oficial", value: pesos(row.official?.[1] ?? null) },
                          ]}
                        />
                      ) : null;
                    }}
                  />
                  <Line dataKey="mepGap" stroke={REFERENCE_COLOR} {...line} />
                  <Line dataKey="cclGap" stroke={MAIN_COLOR} {...line} />
                </LineChart>
              </ResponsiveContainer>
            </ChartFrame>
          </>
        )}
      </div>
      <div className="flex min-w-0 flex-col">
        <p className="mb-1 text-[0.8125rem] font-medium text-[var(--ink-primary)]">Canje: CCL sobre MEP</p>
        <ChartFrame className="min-h-44" label={`Canje entre el CCL y el MEP por rueda, desde el ${from}. El ${formatDateAR(last.date)}: ${pct(last.swap)}.`}>
          <ResponsiveContainer width="100%" height="100%">
            <LineChart {...chart}>
              <CartesianGrid {...GRID_PROPS} syncWithTicks />
              <XAxis {...SESSION_AXIS_PROPS} ticks={ticks} />
              <YAxis {...Y_AXIS_PROPS} domain={swapAxis.domain} ticks={swapAxis.ticks} tickFormatter={(v: number) => pctTick(v, swapAxis.decimals)} />
              <Tooltip
                cursor={cursor}
                content={({ active, payload }) => {
                  const row = rowOf(active, payload);
                  return row ? <TooltipBox date={row.date} rows={[{ label: "Canje", value: pct(row.swap), color: MAIN_COLOR }]} /> : null;
                }}
              />
              <Line dataKey="swap" stroke={MAIN_COLOR} {...line} />
            </LineChart>
          </ResponsiveContainer>
        </ChartFrame>
      </div>
    </div>
  );
}
