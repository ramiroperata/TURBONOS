"use client";

import { DataTable, EmptyChart, Figures, MacroCard, MAIN_COLOR } from "@/components/macro/parts";
import { plainTick, TrendBlock } from "@/components/macro/TrendBlock";
import { readRealFx } from "@/engine/macro/realFx";
import type { MacroSeriesPoints } from "@/engine/macro/reservesBridge";
import { formatMonthLabel, formatNumberAR } from "@/lib/format";
import { formatDayMonth, signedText } from "@/lib/macro/formatMacro";

const TITLE = "Tipo de cambio real";
const index = (value: number) => formatNumberAR(value, 1);
const change = (value: number | null) => (value === null ? "—" : signedText(value, 1, "%"));

export function RealFxCard({ series, issue, className }: { series: MacroSeriesPoints; issue: string | null; className?: string }) {
  const reading = readRealFx(series);
  const months = series["tcr-mensual"];
  if (!reading || months.length < 2) {
    return (
      <MacroCard id="macro-tcr" title={TITLE} note="Índice multilateral del BCRA (ITCRM)." issue={issue} className={className}>
        <EmptyChart text="Falta el tipo de cambio real del BCRA." />
      </MacroCard>
    );
  }
  const { last, yearPct, percentile, average, partners } = reading;
  const lastMonth = months[months.length - 1][0];
  const isPartial = last[0] < lastMonth;
  return (
    <MacroCard
      id="macro-tcr"
      title={TITLE}
      note={`Índice multilateral del BCRA (ITCRM) al ${formatDayMonth(last[0])}, 17/12/2015 = 100. Más alto: el peso está más barato contra los países con los que se comercia.`}
      issue={issue}
      className={className}
    >
      <Figures
        items={[
          { label: "Último", value: index(last[1]) },
          { label: "En 12 meses", value: change(yearPct) },
          ...(percentile === null
            ? []
            : [{ label: "Lugar en 10 años", value: `${formatNumberAR(percentile, 0)}%`, hint: "de los días estuvo igual o más bajo" }]),
        ]}
      />
      <TrendBlock
        rows={months.map(([date, value]) => ({ date, values: { itcrm: value } }))}
        series={[{ key: "itcrm", label: "ITCRM, promedio del mes", color: MAIN_COLOR }]}
        frequency="M"
        caption="Tipo de cambio real multilateral, promedio de cada mes"
        summary={`Tipo de cambio real multilateral por mes desde ${formatMonthLabel(months[0][0].slice(0, 7))}. Último dato: ${index(last[1])}.`}
        format={index}
        tick={plainTick}
        pad={4}
        reference={average === null ? undefined : { value: average, label: `Promedio de 10 años: ${index(average)}` }}
        dateLabel={(date) => `${formatMonthLabel(date.slice(0, 7))}${isPartial && date === lastMonth ? `, hasta el ${Number(last[0].slice(8))}` : ""}`}
      />
      <div className="mt-3">
        <DataTable
          caption="Tipo de cambio real contra cada socio"
          rows={partners}
          rowKey={(r) => r.id}
          columns={[
            { key: "socio", header: "Contra un solo país", align: "left", cell: (r) => r.label },
            { key: "valor", header: "Índice", cell: (r) => index(r.value) },
            { key: "anual", header: "En 12 meses", cell: (r) => change(r.yearPct) },
          ]}
        />
      </div>
    </MacroCard>
  );
}
