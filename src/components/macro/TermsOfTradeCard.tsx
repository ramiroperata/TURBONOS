"use client";

import { DataTable, EmptyChart, Figures, MacroCard, MAIN_COLOR, Sparkline } from "@/components/macro/parts";
import { HowItWorks, plainTick, TrendBlock } from "@/components/macro/TrendBlock";
import { oneYearBefore, pointsBetween } from "@/engine/macro/points";
import type { MacroSeriesPoints } from "@/engine/macro/reservesBridge";
import { buildTermsOfTrade, listCommodities, readTermsOfTrade, SHORT_DAYS } from "@/engine/macro/termsOfTrade";
import { formatMonthLabel, formatNumberAR } from "@/lib/format";
import { formatDayMonth, formatMonthName, signedText } from "@/lib/macro/formatMacro";

const index = (value: number) => formatNumberAR(value, 1);
const change = (value: number | null) => (value === null ? "—" : signedText(value, 1, "%"));

interface CardProps {
  series: MacroSeriesPoints;
  issue: string | null;
  className?: string;
}

export function TermsOfTradeCard({ series, issue, className }: CardProps) {
  const title = "Términos de intercambio";
  const points = buildTermsOfTrade(series);
  const reading = readTermsOfTrade(points);
  if (!reading || points.length < 2) {
    return (
      <MacroCard id="macro-terminos" title={title} note="Índices de comercio exterior del INDEC." issue={issue} className={className}>
        <EmptyChart text="Faltan los precios de comercio exterior del INDEC." />
      </MacroCard>
    );
  }
  const { last, yearPct, quarterPct, average } = reading;
  return (
    <MacroCard
      id="macro-terminos"
      title={title}
      note={`Precio de lo que se exporta sobre precio de lo que se importa, 2004 = 100, hasta ${formatMonthName(last[0])}. Cuenta con los índices del INDEC.`}
      issue={issue}
      className={className}
    >
      <Figures
        items={[
          { label: "Último", value: index(last[1]) },
          { label: "Contra un año antes", value: change(yearPct) },
          { label: "3 meses contra los 3 previos", value: change(quarterPct) },
        ]}
      />
      <TrendBlock
        rows={points.map(([date, value]) => ({ date, values: { terminos: value } }))}
        series={[{ key: "terminos", label: "Términos de intercambio", color: MAIN_COLOR }]}
        frequency="M"
        caption="Términos de intercambio por mes, 2004 = 100"
        summary={`Términos de intercambio por mes desde ${formatMonthLabel(points[0][0].slice(0, 7))}. En ${formatMonthName(last[0])}: ${index(last[1])}.`}
        format={index}
        tick={plainTick}
        pad={4}
        height="min-h-52"
        reference={{ value: average, label: `Promedio desde ${formatMonthLabel(points[0][0].slice(0, 7))}: ${index(average)}` }}
      />
    </MacroCard>
  );
}

export function CommoditiesCard({ series, issue, className }: CardProps) {
  const title = "Precios de las materias primas";
  const rows = listCommodities(series);
  if (rows.length === 0) {
    return (
      <MacroCard id="macro-materias-primas" title={title} note="Índice del BCRA (IPMP)." issue={issue} className={className}>
        <EmptyChart text="Falta el índice de materias primas del BCRA." />
      </MacroCard>
    );
  }
  return (
    <MacroCard
      id="macro-materias-primas"
      title={title}
      note={`Índice del BCRA (IPMP) de lo que exporta el país, por día, al ${formatDayMonth(rows[0].last[0])}.`}
      issue={issue}
      className={className}
    >
      <DataTable
        caption="Índice de precios de las materias primas por rubro"
        rows={rows}
        rowKey={(r) => r.id}
        columns={[
          { key: "rubro", header: "Rubro", align: "left", cell: (r) => r.label },
          {
            key: "linea",
            header: "12 meses",
            className: "hidden w-28 @sm:table-cell",
            cell: (r) => <Sparkline points={pointsBetween(series[r.id], oneYearBefore(r.last[0]), r.last[0])} />,
          },
          { key: "ultimo", header: "Índice", cell: (r) => index(r.last[1]) },
          { key: "corto", header: `${SHORT_DAYS} días`, cell: (r) => change(r.shortPct) },
          { key: "anual", header: "Un año", cell: (r) => change(r.yearPct) },
        ]}
      />
      <HowItWorks>Sale todos los días hábiles, semanas antes que los precios de exportación del INDEC. No incluye lo que se importa.</HowItWorks>
    </MacroCard>
  );
}
