"use client";

import { EmptyChart, Figures, MacroCard, MAIN_COLOR } from "@/components/macro/parts";
import { HowItWorks, pctTick, TrendBlock } from "@/components/macro/TrendBlock";
import type { MacroSeriesPoints } from "@/engine/macro/reservesBridge";
import { buildWideLiquidity, LIQUIDITY_SESSIONS, readWideLiquidity } from "@/engine/macro/wideLiquidity";
import { formatDateAR, formatNumberAR } from "@/lib/format";
import { formatDayMonth } from "@/lib/macro/formatMacro";

const TITLE = "Liquidez ampliada de los bancos";
const pct = (value: number) => `${formatNumberAR(value, 1)}%`;

export function WideLiquidityCard({ series, issue, className }: { series: MacroSeriesPoints; issue: string | null; className?: string }) {
  const rows = buildWideLiquidity(series);
  const reading = readWideLiquidity(rows);
  if (!reading) {
    return (
      <MacroCard id="macro-liquidez-ampliada" title={TITLE} note="BCRA, series 19, 198 y 100." issue={issue} className={className}>
        <EmptyChart text="Faltan datos del BCRA para hacer la cuenta." />
      </MacroCard>
    );
  }
  const { last, yearAverage, yearAgo } = reading;
  const drawn = rows.filter((r) => r.average !== null);
  return (
    <MacroCard
      id="macro-liquidez-ampliada"
      title={TITLE}
      note={`Pesos de los bancos en el BCRA, en cuentas corrientes y REPO, sobre los depósitos privados en pesos, al ${formatDayMonth(last.date)}. BCRA, series 19, 198 y 100.`}
      issue={issue}
      className={className}
    >
      <Figures
        items={[
          { label: `Promedio de ${LIQUIDITY_SESSIONS} ruedas`, value: pct(last.average!), ...(yearAgo === null ? {} : { hint: `Un año antes: ${pct(yearAgo)}` }) },
          { label: "Último día", value: pct(last.value) },
          { label: "Promedio de 12 meses", value: pct(yearAverage) },
        ]}
      />
      <TrendBlock
        rows={drawn.map((r) => ({ date: r.date, values: { promedio: r.average, dia: r.value } }))}
        series={[
          { key: "promedio", label: `Promedio de ${LIQUIDITY_SESSIONS} ruedas`, color: MAIN_COLOR },
          { key: "dia", label: "Del día" },
        ]}
        frequency="D"
        caption="Liquidez ampliada de los bancos, en porcentaje de los depósitos privados en pesos"
        summary={`Liquidez ampliada desde el ${formatDateAR(drawn[0].date)}, promedio de ${LIQUIDITY_SESSIONS} ruedas. Al ${formatDateAR(last.date)}: ${pct(last.average!)}.`}
        format={pct}
        tick={pctTick}
        height="min-h-56"
      />
      <HowItWorks>Incluye los pesos que los bancos tienen que dejar por encajes. Un día sin REPO cuenta como cero.</HowItWorks>
    </MacroCard>
  );
}
