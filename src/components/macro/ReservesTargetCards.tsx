"use client";

import { CartesianGrid, Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { LINK } from "@/components/macro/AgendaTable";
import {
  ChartFrame,
  DataTable,
  Figures,
  GRID_PROPS,
  Legend,
  MacroCard,
  MAIN_COLOR,
  SignedNumber,
  TIME_AXIS_PROPS,
  TooltipBox,
  Y_AXIS_PROPS,
  type Figure,
} from "@/components/macro/parts";
import { HowItWorks } from "@/components/macro/TrendBlock";
import { FUND_FLOWS, RESERVES_TARGET } from "@/data/macro/reservesTarget";
import { monthStarts, toTimestamp } from "@/engine/macro/chartRows";
import type { ReservesTargetReading } from "@/engine/macro/reservesTarget";
import { buildLinearAxis } from "@/lib/axisTicks";
import { formatDateAR, formatNumberAR } from "@/lib/format";
import { formatDayMonth, formatMacroValue, formatMonthName, NBSP } from "@/lib/macro/formatMacro";

const TARGET_COLOR = "var(--ink-primary)";
/** El FMI publica con un decimal en miles de millones: la estimación no puede decir más que eso. */
const rounded = (value: number) => Math.round(value / 100) * 100 + 0;
const usd = (value: number) => formatMacroValue(value, "USD_M");
const millions = (value: number) => formatNumberAR(value, 0);
const range = (low: number, high: number) => {
  if (low === high) return usd(low);
  return low >= 0 ? `US$${NBSP}${millions(low)} a${NBSP}${millions(high)}${NBSP}M` : `${usd(low)} a ${usd(high)}`;
};
const monthAndYear = (date: string) => `${formatMonthName(date)} de ${date.slice(0, 4)}`;

/** "US$ 700 a 1.400 M sobre la meta". */
function gapText(low: number, high: number): string {
  if (low >= 0) return `${range(low, high)} sobre la meta`;
  return high <= 0 ? `${low === high ? "Falta" : "Faltan"} ${range(-high, -low)}` : `Contra la meta: ${range(low, high)}`;
}

/** Va lo que subieron en el año, que es como se sigue la meta. El gráfico y la tabla, desde fines de 2024, como la fija el acuerdo. */
function targetFigures({ last, estimate, next, projectionM, yearStartM }: ReservesTargetReading): Figure[] {
  const start = yearStartM ?? 0;
  const since = (value: number) => `${usd(value)} desde fines de 2024`;
  const figures: Figure[] = [];
  if (next) {
    const label = yearStartM !== null && next.date.endsWith("-12-31") ? `Meta de ${next.date.slice(0, 4)}` : `Meta a ${formatMonthName(next.date)}`;
    figures.push({ label, value: usd(next.targetM - start), hint: since(next.targetM) });
  }
  const gap = next && last.changeM - next.targetM;
  figures.push({ label: `FMI, al ${formatDayMonth(last.date)}`, value: usd(last.changeM - start), hint: gap === null ? since(last.changeM) : gapText(gap, gap) });
  if (estimate) {
    const [low, high] = [rounded(estimate.lowM), rounded(estimate.highM)];
    figures.push({
      label: `Estimación al ${formatDayMonth(estimate.date)}`,
      value: range(low - start, high - start),
      ...(next ? { hint: gapText(low - next.targetM, high - next.targetM) } : {}),
    });
  }
  if (projectionM !== null && next) figures.push({ label: "Lo que espera el FMI", value: usd(projectionM - start), hint: `A fin de ${formatMonthName(next.date)}` });
  return figures;
}

interface ChartRow {
  date: string;
  ts: number;
  measured: number | null;
  target: number | null;
  low: number | null;
  high: number | null;
}

function buildRows({ measured, last, estimate }: ReservesTargetReading): ChartRow[] {
  const dates = [...new Set([...measured.map((p) => p.date), ...RESERVES_TARGET.marks.map((m) => m.date), ...(estimate ? [estimate.date] : [])])].sort();
  return dates.map((date) => ({
    date,
    ts: toTimestamp(date),
    measured: measured.find((p) => p.date === date)?.changeM ?? null,
    target: RESERVES_TARGET.marks.find((m) => m.date === date)?.targetM ?? null,
    // La estimación arranca en la última medición, para que la línea no se corte.
    low: date === last.date ? last.changeM : date === estimate?.date ? rounded(estimate.lowM) : null,
    high: date === last.date ? last.changeM : date === estimate?.date ? rounded(estimate.highM) : null,
  }));
}

/** El cambio de las reservas netas desde fines de 2024 contra las metas del acuerdo con el FMI. */
export function ReservesTargetCard({ reading, issue, className }: { reading: ReservesTargetReading; issue: string | null; className?: string }) {
  const { last, estimate, next, following, yearStartM } = reading;
  const rows = buildRows(reading);
  const axis = buildLinearAxis(
    rows.flatMap((r) => [r.measured, r.target, r.low, r.high]).filter((v): v is number => v !== null),
    { pad: 800, targetCount: 6 }
  );
  const ticks = monthStarts(rows[0].date, rows[rows.length - 1].date)
    .filter((d) => ["01", "04", "07", "10"].includes(d.slice(5, 7)))
    .map(toTimestamp);
  const line = { strokeWidth: 2, isAnimationActive: false, connectNulls: true } as const;
  return (
    <MacroCard
      id="macro-reservas-meta"
      title="Meta de reservas del FMI"
      note={`Cuánto subieron las reservas netas${yearStartM !== null && next ? ` en ${next.date.slice(0, 4)}` : ""}, como las mide el FMI. En el gráfico, desde fines de 2024 y en millones de dólares.`}
      issue={issue}
      className={className}
    >
      <Figures items={targetFigures(reading)} />
      <Legend
        items={[
          { label: "Medido por el FMI", color: MAIN_COLOR, mark: "line" },
          ...(estimate ? [{ label: "Estimación", color: MAIN_COLOR, mark: "dashed" as const }] : []),
          { label: "Meta", color: TARGET_COLOR, mark: "dot" },
        ]}
      />
      <ChartFrame
        className="min-h-64"
        label={`Reservas netas según el FMI y sus metas desde ${monthAndYear(rows[0].date)}. Al ${formatDateAR(last.date)}: ${usd(last.changeM)}.${next ? ` Meta al ${formatDateAR(next.date)}: ${usd(next.targetM)}.` : ""}`}
      >
        <ResponsiveContainer width="100%" height="100%">
          <LineChart data={rows} margin={{ top: 6, right: 10, bottom: 0, left: 0 }} accessibilityLayer={false}>
            <CartesianGrid {...GRID_PROPS} />
            <XAxis {...TIME_AXIS_PROPS} ticks={ticks} />
            <YAxis {...Y_AXIS_PROPS} width={60} domain={axis.domain} ticks={axis.ticks} tickFormatter={millions} />
            <ReferenceLine y={0} stroke="var(--border-strong)" />
            <Tooltip
              cursor={{ stroke: "var(--ink-secondary)", strokeDasharray: "3 3" }}
              content={({ active, payload }) => {
                const row = active ? (payload?.[0]?.payload as ChartRow | undefined) : undefined;
                if (!row) return null;
                return (
                  <TooltipBox
                    title={formatDateAR(row.date)}
                    rows={[
                      ...(row.measured !== null ? [{ label: "Medido por el FMI", value: usd(row.measured), color: MAIN_COLOR }] : []),
                      ...(row.measured === null && row.low !== null ? [{ label: "Estimación", value: range(row.low, row.high!), color: MAIN_COLOR }] : []),
                      ...(row.target !== null ? [{ label: "Meta", value: usd(row.target), color: TARGET_COLOR }] : []),
                    ]}
                  />
                );
              }}
            />
            <Line dataKey="low" stroke={MAIN_COLOR} strokeDasharray="4 3" dot={false} {...line} />
            <Line dataKey="high" stroke={MAIN_COLOR} strokeDasharray="4 3" dot={false} {...line} />
            <Line dataKey="measured" stroke={MAIN_COLOR} dot={{ r: 3, fill: MAIN_COLOR, strokeWidth: 0 }} {...line} />
            <Line dataKey="target" dot={{ r: 5, fill: TARGET_COLOR, stroke: "var(--surface-panel)", strokeWidth: 2 }} {...line} stroke="none" />
          </LineChart>
        </ResponsiveContainer>
      </ChartFrame>
      <HowItWorks>
        {following && next && `Para ${monthAndYear(following.date)} la meta pide ${usd(following.targetM - next.targetM)} más que la de ${formatMonthName(next.date)}. `}
        {estimate ? (
          <>
            La estimación suma a lo que midió el FMI el {formatDayMonth(last.date)} lo que subieron desde entonces las reservas sin encajes, y descuenta{" "}
            <a href={FUND_FLOWS.url} target="_blank" rel="noreferrer" className={LINK}>
              lo que prestó o cobró el FMI
            </a>
            . Entre sus últimas tres mediciones, la misma cuenta se apartó hasta {usd(RESERVES_TARGET.checkedErrorM)}.
            {RESERVES_TARGET.loansM > 0 &&
              ` El número más bajo resta además ${usd(RESERVES_TARGET.loansM)} de préstamos de organismos que aparecen en la planilla del BCRA de ${formatMonthName(last.date)}: no se sabe si el FMI ya los había restado.`}
          </>
        ) : (
          "Falta el dato diario de reservas o de encajes para estimar desde la última medición."
        )}
      </HowItWorks>
    </MacroCard>
  );
}

/** Cada fecha del acuerdo: qué se pidió y qué midió el FMI. */
export function ReservesMarksCard({ className }: { className?: string }) {
  const rows = [...RESERVES_TARGET.marks].reverse();
  return (
    <MacroCard id="macro-reservas-fechas" title="Cada meta de reservas" note="Cambio desde fines de 2024, en millones de dólares." className={className}>
      <DataTable
        caption="Meta de reservas netas, meta corregida y resultado en cada fecha del acuerdo con el FMI, en millones de dólares"
        rows={rows}
        rowKey={(m) => m.date}
        columns={[
          { key: "fecha", header: "Fecha", align: "left", className: "whitespace-nowrap", cell: (m) => formatDateAR(m.date) },
          {
            key: "meta",
            header: "Meta",
            cell: (m) => (
              <>
                {millions(m.targetM)}
                {m.adjustedM !== null && m.adjustedM !== m.targetM && (
                  <span className="block text-xs text-[var(--ink-secondary)]">corregida {millions(m.adjustedM)}</span>
                )}
              </>
            ),
          },
          { key: "medido", header: "Resultado", cell: (m) => (m.actualM === null ? "—" : millions(m.actualM)) },
          { key: "diferencia", header: "Diferencia", cell: (m) => (m.actualM === null ? "—" : <SignedNumber value={m.actualM - (m.adjustedM ?? m.targetM)} />) },
        ]}
      />
      <HowItWorks>
        La meta se corrige si los préstamos de otros organismos no son los previstos: para diciembre, {usd(RESERVES_TARGET.expectedLoansM)} en el año. La de
        marzo de 2026 era indicativa. El FMI resta los encajes, los swaps, los préstamos de hasta un año y lo que prestó en el programa, y usa cambios
        fijos: por eso no es igual a las netas de esta vista. Fuente:{" "}
        <a href={RESERVES_TARGET.url} target="_blank" rel="noreferrer" className={LINK}>
          {RESERVES_TARGET.source}
        </a>
        .
      </HowItWorks>
    </MacroCard>
  );
}
