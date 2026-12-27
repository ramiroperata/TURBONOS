"use client";

import { useState } from "react";
import { CartesianGrid, Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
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
  SESSION_AXIS_PROPS,
  SignedNumber,
  TableToggle,
  TooltipBox,
  Y_AXIS_PROPS,
} from "@/components/macro/parts";
import { buildRealRateMonths, compoundUntil, HORIZON_DAYS, readRealRates, type RealRateMonth } from "@/engine/macro/realRate";
import type { CaucionQuote } from "@/engine/macro/caucionQuote";
import type { MacroSeriesPoints } from "@/engine/macro/reservesBridge";
import { buildLinearAxis } from "@/lib/axisTicks";
import { formatMonthLabel, formatNumberAR } from "@/lib/format";
import { formatDayMonth, formatMonthName, signedText } from "@/lib/macro/formatMacro";
import { HowItWorks } from "@/components/macro/TrendBlock";

const TITLE = "Incentivo de tasa real";
const pct = (value: number | null) => (value === null ? "—" : `${formatNumberAR(value, 2)}%`);
/** Con signo, para comparar contra cero. */
const Signed = ({ value }: { value: number | null }) => (value === null ? "—" : <SignedNumber value={value} decimals={2} suffix="%" />);

export function RealRateCard({
  series,
  caucion,
  marketInflation,
  todayISO,
  issue,
  className,
}: {
  series: MacroSeriesPoints;
  caucion: CaucionQuote | null;
  marketInflation: ReadonlyArray<{ month: string; inflationMonthlyPct: number }> | null;
  todayISO: string;
  issue: string | null;
  className?: string;
}) {
  const [showTable, setShowTable] = useState(false);
  const { rows, expectedRem, expectedMarket } = readRealRates({ series, caucion, market: marketInflation, todayISO, formatDate: formatDayMonth });
  const months = buildRealRateMonths(series);
  if (rows.length === 0 && months.length < 2) {
    return (
      <MacroCard id="macro-tasa-real" title={TITLE} note="Tasas y REM del BCRA, IPC del INDEC." issue={issue} className={className}>
        <EmptyChart text="Faltan las tasas del BCRA para hacer la cuenta." />
      </MacroCard>
    );
  }
  const lastClosed = months.findLast((m) => m.real !== null);
  const year = lastClosed ? { real: compoundUntil(months, "real", lastClosed.date, 12), inUsd: compoundUntil(months, "inUsd", lastClosed.date, 12) } : null;
  const expected = [
    ...(expectedRem !== null ? [`${pct(expectedRem)} según el REM`] : []),
    ...(expectedMarket !== null ? [`${pct(expectedMarket)} según los bonos`] : []),
  ].join(" y ");
  return (
    <MacroCard
      id="macro-tasa-real"
      title={TITLE}
      note={`Lo que paga cada tasa por encima de la inflación, en % por mes de 30,4 días.${expected ? ` Inflación esperada para los próximos ${HORIZON_DAYS} días, en la misma base: ${expected}.` : " No hay pronóstico de inflación para comparar."}`}
      issue={issue}
      className={className}
    >
      {rows.length > 0 && (
        <DataTable
          caption="Tasas en pesos y su tasa real mensual esperada"
          rows={rows}
          rowKey={(r) => r.key}
          columns={[
            {
              key: "tasa",
              header: "Tasa",
              align: "left",
              cell: (r) => (
                <>
                  {r.label}
                  <span className="block text-xs text-[var(--ink-secondary)]">{r.when}</span>
                </>
              ),
            },
            { key: "tna", header: "TNA", className: "hidden @xl:table-cell", cell: (r) => pct(r.tna) },
            { key: "tem", header: "Efectiva mensual", cell: (r) => pct(r.tem) },
            { key: "rem", header: "Real con el REM", cell: (r) => <Signed value={r.realRem} /> },
            { key: "bonos", header: "Real con los bonos", cell: (r) => <Signed value={r.realMarket} /> },
          ]}
        />
      )}
      {months.length > 1 && (
        <>
          <h4 className="mb-1 mt-4 text-[0.8125rem] font-medium text-[var(--ink-primary)]">Lo que rindió la TAMAR cada mes</h4>
          {lastClosed && year && year.real !== null && year.inUsd !== null && (
            <Figures
              items={[
                { label: `Real, 12 meses a ${formatMonthName(lastClosed.date)}`, value: signedText(year.real, 1, "%") },
                { label: "En dólares, mismos meses", value: signedText(year.inUsd, 1, "%") },
              ]}
            />
          )}
          {showTable ? (
            <DataTable
              caption="TAMAR de cada mes contra la inflación y contra el dólar oficial"
              minHeight="min-h-60"
              rows={[...months].reverse()}
              rowKey={(r) => r.date}
              columns={[
                { key: "mes", header: "Mes", align: "left", cell: (r) => formatMonthLabel(r.date.slice(0, 7)) },
                { key: "tamar", header: "TAMAR", cell: (r) => pct(r.yieldPct) },
                { key: "ipc", header: "IPC", className: "hidden @xl:table-cell", cell: (r) => pct(r.inflation) },
                {
                  key: "real",
                  header: "Real",
                  cell: (r) => (
                    <>
                      <Signed value={r.real ?? r.realExpected} />
                      {r.realExpected !== null && <span className="block text-xs text-[var(--ink-secondary)]">con el REM</span>}
                    </>
                  ),
                },
                { key: "dolar", header: "Dólar", className: "hidden @xl:table-cell", cell: (r) => pct(r.devaluation) },
                { key: "usd", header: "En dólares", cell: (r) => <Signed value={r.inUsd} /> },
              ]}
            />
          ) : (
            <RealRateChart months={months} />
          )}
          <TableToggle shown={showTable} onToggle={() => setShowTable((v) => !v)} />
        </>
      )}
      <HowItWorks>
        La tasa real es (1 + tasa) / (1 + inflación) − 1. En dólares, la misma cuenta contra el cambio del A3500 entre cierres de mes. Mes a
        mes, la TAMAR es lo que rindió su promedio en los días de ese mes; el mes sin IPC usa la mediana del REM.
      </HowItWorks>
    </MacroCard>
  );
}

interface ChartRow extends RealRateMonth {
  /** Arranca en el último mes con IPC, para que la línea no se corte. */
  expectedLine: number | null;
}

function RealRateChart({ months }: { months: readonly RealRateMonth[] }) {
  const lastKnown = months.findLastIndex((m) => m.real !== null);
  const rows: ChartRow[] = months.map((m, i) => ({ ...m, expectedLine: i === lastKnown ? m.real : m.realExpected }));
  const axis = buildLinearAxis(
    rows.flatMap((r) => [r.real, r.realExpected, r.inUsd]).filter((v): v is number => v !== null),
    { pad: 0.3, targetCount: 7 }
  );
  const hasExpected = rows.some((r) => r.realExpected !== null);
  const known = months[lastKnown];
  const line = { strokeWidth: 2, isAnimationActive: false } as const;
  const dots = (color: string) => ({ r: 2.5, fill: color, stroke: color, strokeWidth: 0, strokeDasharray: "0" });
  return (
    <>
      <Legend
        items={[
          { label: "Real, contra la inflación", color: MAIN_COLOR, mark: "line" },
          { label: "En dólares, contra el A3500", color: REFERENCE_COLOR, mark: "line" },
          ...(hasExpected ? [{ label: "Real, con el REM", color: MAIN_COLOR, mark: "dashed" as const }] : []),
        ]}
      />
      <ChartFrame
        className="min-h-60"
        label={`Rendimiento mensual de la TAMAR desde ${formatMonthLabel(rows[0].date.slice(0, 7))}.${known ? ` En ${formatMonthName(known.date)}: ${pct(known.real)} real y ${pct(known.inUsd)} en dólares.` : ""}`}
      >
        <ResponsiveContainer width="100%" height="100%">
          <LineChart data={rows} margin={{ top: 6, right: 10, bottom: 0, left: 0 }} accessibilityLayer={false}>
            <CartesianGrid {...GRID_PROPS} />
            <XAxis {...SESSION_AXIS_PROPS} padding={{ left: 8, right: 8 }} />
            <YAxis {...Y_AXIS_PROPS} domain={axis.domain} ticks={axis.ticks} tickFormatter={(v: number) => `${formatNumberAR(v, axis.decimals)}%`} />
            <ReferenceLine y={0} stroke="var(--border-strong)" />
            <Tooltip
              cursor={{ stroke: "var(--ink-secondary)", strokeDasharray: "3 3" }}
              content={({ active, payload }) => {
                const row = active ? (payload?.[0]?.payload as ChartRow | undefined) : undefined;
                if (!row) return null;
                return (
                  <TooltipBox
                    title={formatMonthLabel(row.date.slice(0, 7))}
                    rows={[
                      row.real === null
                        ? { label: "Real, con el REM", value: pct(row.realExpected), color: MAIN_COLOR }
                        : { label: "Real", value: pct(row.real), color: MAIN_COLOR },
                      { label: "En dólares", value: pct(row.inUsd), color: REFERENCE_COLOR },
                      { label: "TAMAR", value: pct(row.yieldPct) },
                      { label: "Inflación", value: pct(row.inflation) },
                      { label: "Dólar", value: pct(row.devaluation) },
                    ]}
                  />
                );
              }}
            />
            <Line dataKey="inUsd" stroke={REFERENCE_COLOR} dot={dots(REFERENCE_COLOR)} {...line} />
            <Line dataKey="expectedLine" stroke={MAIN_COLOR} strokeDasharray="4 3" dot={dots(MAIN_COLOR)} {...line} />
            <Line dataKey="real" stroke={MAIN_COLOR} dot={dots(MAIN_COLOR)} {...line} />
          </LineChart>
        </ResponsiveContainer>
      </ChartFrame>
    </>
  );
}
