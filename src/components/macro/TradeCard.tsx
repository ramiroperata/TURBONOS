"use client";

import { useState } from "react";
import { Bar, CartesianGrid, Cell, ComposedChart, Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import {
  ChartFrame,
  DataTable,
  EmptyChart,
  GRID_PROPS,
  Insight,
  Legend,
  MacroCard,
  MAIN_COLOR,
  REFERENCE_COLOR,
  Segmented,
  SESSION_AXIS_PROPS,
  SignedNumber,
  TableToggle,
  TooltipBox,
  Y_AXIS_PROPS,
  yearTicksOf,
} from "@/components/macro/parts";
import type { MacroSeriesPoints } from "@/engine/macro/reservesBridge";
import { buildTradeRows, readTrade, rollingBalance, type TradeChartRow } from "@/engine/macro/trade";
import { buildBarAxis, buildLinearAxis } from "@/lib/axisTicks";
import { formatMonthLabel, formatNumberAR } from "@/lib/format";
import { formatMacroValue, formatMonthName } from "@/lib/macro/formatMacro";

const RANGES = { "2 años": 24, "5 años": 60 } as const;
type Range = keyof typeof RANGES;

const usd = (value: number | null) => (value === null ? "—" : formatMacroValue(value, "USD_M"));
const millions = (value: number | null) => formatNumberAR(value, 0);

export function TradeCard({ series, issue, className }: { series: MacroSeriesPoints; issue: string | null; className?: string }) {
  const [range, setRange] = useState<Range>("2 años");
  const [showTable, setShowTable] = useState(false);
  const title = "Exportaciones, importaciones y saldo";
  const rows = buildTradeRows(series, RANGES[range]);
  if (rows.length < 2) {
    return (
      <MacroCard id="macro-comercio" title={title} note="Intercambio comercial del INDEC." issue={issue} className={className}>
        <EmptyChart text="Faltan datos del INDEC para mostrar la balanza comercial." />
      </MacroCard>
    );
  }
  const last = rows[rows.length - 1];
  return (
    <MacroCard
      id="macro-comercio"
      title={title}
      note={`Bienes, en millones de dólares por mes, hasta ${formatMonthName(last.date)}. INDEC; los tres últimos años son provisorios.`}
      issue={issue}
      className={className}
      controls={
        <Segmented
          label="Período de comercio exterior"
          value={range}
          onChange={setRange}
          options={[
            { value: "2 años", label: "2 años" },
            { value: "5 años", label: "5 años" },
          ]}
        />
      }
    >
      {showTable ? (
        <DataTable
          caption="Exportaciones, importaciones y saldo por mes, en millones de dólares"
          minHeight="min-h-96"
          rows={[...rows].reverse()}
          rowKey={(r) => r.date}
          columns={[
            { key: "mes", header: "Mes", align: "left", cell: (r) => formatMonthLabel(r.date.slice(0, 7)) },
            { key: "expo", header: "Exportaciones", cell: (r) => millions(r.exports) },
            { key: "impo", header: "Importaciones", cell: (r) => millions(r.imports) },
            { key: "saldo", header: "Saldo", cell: (r) => (r.balance === null ? "—" : <SignedNumber value={r.balance} />) },
          ]}
        />
      ) : (
        <TradeCharts rows={rows} />
      )}
      <TableToggle shown={showTable} onToggle={() => setShowTable((v) => !v)} />
    </MacroCard>
  );
}

/** Dos gráficos con los mismos meses: los flujos arriba y el saldo abajo, cada uno con su escala. */
function TradeCharts({ rows }: { rows: TradeChartRow[] }) {
  const flows = buildLinearAxis(rows.flatMap((r) => [r.exports, r.imports]).filter((v): v is number => v !== null), { pad: 300, min: 0, targetCount: 5 });
  const balance = buildBarAxis(rows.map((r) => r.balance), 4);
  const first = formatMonthLabel(rows[0].date.slice(0, 7));
  const last = rows[rows.length - 1];
  const barColor = (r: TradeChartRow) => (r.balance !== null && r.balance < 0 ? "var(--signal-neg)" : MAIN_COLOR);
  const tooltip = (row: TradeChartRow) => (
    <TooltipBox
      title={formatMonthLabel(row.date.slice(0, 7))}
      rows={[
        { label: "Exportaciones", value: usd(row.exports), color: MAIN_COLOR },
        { label: "Importaciones", value: usd(row.imports), color: REFERENCE_COLOR },
        { label: "Saldo", value: usd(row.balance) },
      ]}
    />
  );
  return (
    <>
      <Legend
        items={[
          { label: "Exportaciones", color: MAIN_COLOR, mark: "line" },
          { label: "Importaciones", color: REFERENCE_COLOR, mark: "line" },
        ]}
      />
      <ChartFrame
        className="min-h-52"
        label={`Exportaciones e importaciones por mes desde ${first}. En ${formatMonthLabel(last.date.slice(0, 7))}: ${usd(last.exports)} y ${usd(last.imports)}.`}
      >
        <ResponsiveContainer width="100%" height="100%">
          <LineChart data={rows} syncId="macro-comercio" margin={{ top: 4, right: 4, bottom: 0, left: 0 }} accessibilityLayer={false}>
            <CartesianGrid {...GRID_PROPS} />
            <XAxis {...SESSION_AXIS_PROPS} ticks={yearTicksOf(rows)} padding={{ left: 8, right: 8 }} />
            <YAxis {...Y_AXIS_PROPS} width={57} domain={flows.domain} ticks={flows.ticks} tickFormatter={(v: number) => formatNumberAR(v, 0)} />
            <Tooltip
              cursor={{ stroke: "var(--ink-secondary)", strokeDasharray: "3 3" }}
              content={({ active, payload }) => (active && payload?.[0] ? tooltip(payload[0].payload as TradeChartRow) : null)}
            />
            <Line dataKey="imports" stroke={REFERENCE_COLOR} strokeWidth={2} dot={false} isAnimationActive={false} />
            <Line dataKey="exports" stroke={MAIN_COLOR} strokeWidth={2} dot={false} isAnimationActive={false} />
          </LineChart>
        </ResponsiveContainer>
      </ChartFrame>
      <p className="mb-1 mt-4 text-[0.8125rem] font-medium text-[var(--ink-primary)]">Saldo</p>
      <ChartFrame className="min-h-36" label={`Saldo comercial por mes desde ${first}. En ${formatMonthLabel(last.date.slice(0, 7))}: ${usd(last.balance)}.`}>
        <ResponsiveContainer width="100%" height="100%">
          <ComposedChart data={rows} syncId="macro-comercio" margin={{ top: 4, right: 4, bottom: 0, left: 0 }} barCategoryGap="25%" accessibilityLayer={false}>
            <CartesianGrid {...GRID_PROPS} />
            <XAxis {...SESSION_AXIS_PROPS} ticks={yearTicksOf(rows)} />
            <YAxis {...Y_AXIS_PROPS} width={57} domain={balance.domain} ticks={balance.ticks} tickFormatter={(v: number) => formatNumberAR(v, 0)} />
            <ReferenceLine y={0} stroke="var(--border-strong)" />
            <Tooltip cursor={{ fill: "var(--surface-subtle)" }} content={() => null} />
            <Bar dataKey="balance" isAnimationActive={false}>
              {rows.map((r) => (
                <Cell key={r.date} fill={barColor(r)} />
              ))}
            </Bar>
          </ComposedChart>
        </ResponsiveContainer>
      </ChartFrame>
    </>
  );
}

function RollingChart({ rows }: { rows: Array<{ date: string; total: number }> }) {
  const axis = buildLinearAxis(rows.map((r) => r.total), { pad: 1000, targetCount: 6 });
  const last = rows[rows.length - 1];
  return (
    <>
      <p className="mb-1 mt-4 text-[0.8125rem] font-medium text-[var(--ink-primary)]">Saldo acumulado en 12 meses</p>
      <ChartFrame
        className="mb-2 min-h-40"
        label={`Saldo comercial acumulado en 12 meses, desde ${formatMonthLabel(rows[0].date.slice(0, 7))}. En ${formatMonthLabel(last.date.slice(0, 7))}: ${usd(last.total)}.`}
      >
        <ResponsiveContainer width="100%" height="100%">
          <LineChart data={rows} margin={{ top: 4, right: 8, bottom: 0, left: 0 }} accessibilityLayer={false}>
            <CartesianGrid {...GRID_PROPS} />
            <XAxis {...SESSION_AXIS_PROPS} ticks={yearTicksOf(rows)} />
            <YAxis {...Y_AXIS_PROPS} width={57} domain={axis.domain} ticks={axis.ticks} tickFormatter={(v: number) => formatNumberAR(v, 0)} />
            {axis.domain[0] < 0 && <ReferenceLine y={0} stroke="var(--border-strong)" />}
            <Tooltip
              cursor={{ stroke: "var(--ink-secondary)", strokeDasharray: "3 3" }}
              content={({ active, payload }) => {
                const row = active ? (payload?.[0]?.payload as (typeof rows)[number] | undefined) : undefined;
                return row ? (
                  <TooltipBox
                    title={`12 meses hasta ${formatMonthLabel(row.date.slice(0, 7))}`}
                    rows={[{ label: "Saldo", value: usd(row.total), color: MAIN_COLOR }]}
                  />
                ) : null;
              }}
            />
            <Line dataKey="total" stroke={MAIN_COLOR} strokeWidth={2} dot={false} isAnimationActive={false} />
          </LineChart>
        </ResponsiveContainer>
      </ChartFrame>
    </>
  );
}

export function TradeMonthCard({ series, issue, className }: { series: MacroSeriesPoints; issue: string | null; className?: string }) {
  const reading = readTrade(series);
  const month = reading && formatMonthLabel(reading.date.slice(0, 7));
  const balance = reading?.rows.find((r) => r.key === "saldo");
  const rolling = rollingBalance(series["saldo-comercial"]).map(([date, total]) => ({ date, total }));
  return (
    <MacroCard
      id="macro-comercio-mes"
      title={month ? `${month}: contra el año anterior y el REM` : "Contra el año anterior y el REM"}
      note="Millones de dólares. INDEC y mediana del REM del BCRA."
      issue={issue}
      className={className}
    >
      {!reading || reading.rows.length === 0 ? (
        <EmptyChart text="Faltan datos del INDEC para comparar." />
      ) : (
        <>
          <DataTable
            caption="Balanza comercial del último mes contra el año anterior y contra el REM"
            rows={reading.rows}
            rowKey={(r) => r.key}
            columns={[
              { key: "dato", header: "", align: "left", cell: (r) => r.label },
              { key: "mes", header: "Mes", cell: (r) => millions(r.value) },
              { key: "rem", header: "REM", cell: (r) => millions(r.expected) },
              { key: "antes", header: "Un año antes", cell: (r) => millions(r.yearAgo) },
              { key: "doce", header: "12 meses", className: "hidden @xl:table-cell", cell: (r) => millions(r.twelve) },
            ]}
          />
          {balance && balance.twelve !== null && balance.twelveBefore !== null && (
            <>
              {rolling.length > 1 && <RollingChart rows={rolling} />}
              <Insight>
                En 12 meses el saldo suma <strong className="font-semibold text-[var(--ink-primary)]">{usd(balance.twelve)}</strong>. En los 12
                anteriores había sido de {usd(balance.twelveBefore)}.
              </Insight>
            </>
          )}
          <p className="mt-auto pt-2 text-[0.8125rem] leading-snug text-[var(--ink-secondary)]">
            Es lo que se embarca y se despacha en el mes. Lo que se cobra y se paga pasa por el mercado de cambios, y puede ir a otro ritmo. En
            el saldo, el REM es la mediana de exportaciones menos la de importaciones.
          </p>
        </>
      )}
    </MacroCard>
  );
}
