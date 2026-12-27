"use client";

import { useState } from "react";
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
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
  TableToggle,
  TooltipBox,
  Y_AXIS_PROPS,
} from "@/components/macro/parts";
import { buildMoneyMix, readMoneyMix, type MoneyMix } from "@/engine/macro/moneyMix";
import { closesMonth } from "@/engine/macro/months";
import type { MacroSeriesPoints } from "@/engine/macro/reservesBridge";
import { formatMonthLabel, formatNumberAR } from "@/lib/format";
import { formatDayMonth, formatMacroValue, formatMonthName, signedText } from "@/lib/macro/formatMacro";
import { HowItWorks } from "@/components/macro/TrendBlock";

const TITLE = "Índice de composición monetaria";
const OTHER_COLOR = "var(--ink-muted)";
const share = (value: number) => `${formatNumberAR(value, 1)}%`;

const PARTS = [
  { key: "index", label: "Para gastar", color: MAIN_COLOR },
  { key: "term", label: "A plazo", color: REFERENCE_COLOR },
  { key: "other", label: "Remunerados a la vista y otros", color: OTHER_COLOR },
] as const;

export function MoneyMixCard({ series, issue, className }: { series: MacroSeriesPoints; issue: string | null; className?: string }) {
  const [showTable, setShowTable] = useState(false);
  const rows = buildMoneyMix(series);
  const reading = readMoneyMix(rows, series);
  if (!reading || rows.length < 2) {
    return (
      <MacroCard id="macro-composicion" title={TITLE} note="Agregados monetarios del BCRA." issue={issue} className={className}>
        <EmptyChart text="Faltan datos del BCRA para armar el índice." />
      </MacroCard>
    );
  }
  const { last, yearAgo, real } = reading;
  const isPartial = !closesMonth(last.until);
  return (
    <MacroCard
      id="macro-composicion"
      title={TITLE}
      note={`Qué parte del dinero privado en pesos es para gastar: M2 transaccional sobre M3 privado. Promedio de cada mes, hasta el ${formatDayMonth(last.until)}. BCRA.`}
      issue={issue}
      className={className}
    >
      <Figures
        items={[
          {
            label: `Índice, ${formatMonthName(last.date)}`,
            value: share(last.index),
            ...(yearAgo ? { hint: `Un año antes${isPartial ? `, al ${formatDayMonth(yearAgo.until)}` : ""}: ${share(yearAgo.index)}` } : {}),
          },
          { label: "M3 privado", value: formatMacroValue(last.total, "ARS_M", { short: true }) },
          ...(real
            ? [{ label: "Para gastar, real en 12 meses", value: signedText(real.transactional, 1, "%"), hint: `A ${formatMonthName(real.date)}. M3: ${signedText(real.total, 1, "%")}` }]
            : []),
        ]}
      />
      {showTable ? (
        <DataTable
          caption="Composición del M3 privado por mes, en porcentaje"
          minHeight="min-h-60"
          rows={[...rows].reverse()}
          rowKey={(r) => r.date}
          columns={[
            { key: "mes", header: "Mes", align: "left", cell: (r) => formatMonthLabel(r.date.slice(0, 7)) },
            { key: "indice", header: "Para gastar", cell: (r) => share(r.index) },
            { key: "plazo", header: "A plazo", cell: (r) => share(r.term) },
            { key: "otros", header: "Otros", cell: (r) => share(r.other) },
          ]}
        />
      ) : (
        <MixChart rows={rows} />
      )}
      <TableToggle shown={showTable} onToggle={() => setShowTable((v) => !v)} />
      <HowItWorks>
        Para gastar son los billetes en la calle, las cuentas corrientes y las cajas de ahorro sin las remuneradas de empresas. En diciembre
        suele subir por el aguinaldo: por eso se compara contra el mismo mes del año anterior, y si está en curso, hasta el mismo día.
      </HowItWorks>
    </MacroCard>
  );
}

function MixChart({ rows }: { rows: readonly MoneyMix[] }) {
  const last = rows[rows.length - 1];
  return (
    <>
      <Legend items={PARTS.map(({ label, color }) => ({ label, color, mark: "bar" as const }))} />
      <ChartFrame
        className="min-h-60"
        label={`Composición del M3 privado por mes desde ${formatMonthLabel(rows[0].date.slice(0, 7))}. En ${formatMonthName(last.date)}: ${share(last.index)} para gastar y ${share(last.term)} a plazo.`}
      >
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={rows as MoneyMix[]} margin={{ top: 6, right: 4, bottom: 0, left: 0 }} barCategoryGap="18%" accessibilityLayer={false}>
            <CartesianGrid {...GRID_PROPS} />
            <XAxis {...SESSION_AXIS_PROPS} />
            <YAxis {...Y_AXIS_PROPS} domain={[0, 100]} ticks={[0, 25, 50, 75, 100]} tickFormatter={(v: number) => `${v}%`} />
            <Tooltip
              cursor={{ fill: "var(--surface-subtle)" }}
              content={({ active, payload }) => {
                const row = active ? (payload?.[0]?.payload as MoneyMix | undefined) : undefined;
                return row ? (
                  <TooltipBox
                    title={formatMonthLabel(row.date.slice(0, 7))}
                    rows={[
                      ...PARTS.map(({ key, label, color }) => ({ label, value: share(row[key]), color })),
                      { label: "M3 privado", value: formatMacroValue(row.total, "ARS_M", { short: true }) },
                    ]}
                  />
                ) : null;
              }}
            />
            {PARTS.map(({ key, color }) => (
              <Bar key={key} dataKey={key} stackId="m3" fill={color} stroke="var(--surface-panel)" strokeWidth={1} isAnimationActive={false} />
            ))}
          </BarChart>
        </ResponsiveContainer>
      </ChartFrame>
    </>
  );
}
