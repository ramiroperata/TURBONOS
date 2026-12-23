"use client";

import { EmptyChart, Figures, MacroCard, MAIN_COLOR } from "@/components/macro/parts";
import { HowItWorks, TrendBlock } from "@/components/macro/TrendBlock";
import { buildNominalSurprise, HALF_LIFE_MONTHS } from "@/engine/macro/nominalSurprise";
import type { MacroSeriesPoints } from "@/engine/macro/reservesBridge";
import { yearAgo } from "@/engine/macro/trade";
import { formatMonthLabel } from "@/lib/format";
import { formatMonthName, signedText } from "@/lib/macro/formatMacro";

const TITLE = "Índice de sorpresa nominal";
const MONTHS = 36;
const deviations = (value: number) => signedText(value, 2);

export function NominalSurpriseCard({ series, issue, className }: { series: MacroSeriesPoints; issue: string | null; className?: string }) {
  const all = buildNominalSurprise(series);
  const points = all.slice(-MONTHS);
  const last = points.at(-1);
  const before = points.at(-2);
  if (!last || !before) {
    return (
      <MacroCard id="macro-sorpresa-nominal" title={TITLE} note="IPC del INDEC contra el REM del BCRA." issue={issue} className={className}>
        <EmptyChart text="Faltan meses con dato y encuesta para armar el índice." />
      </MacroCard>
    );
  }
  const yearBefore = yearAgo(all, last[0]);
  return (
    <MacroCard
      id="macro-sorpresa-nominal"
      title={TITLE}
      note={`Sorpresas de inflación general y núcleo contra el REM, en desvíos de la encuesta, hasta ${formatMonthName(last[0])}. Cuenta propia con datos del INDEC y del BCRA.`}
      issue={issue}
      className={className}
    >
      <Figures
        items={[
          { label: formatMonthName(last[0]).replace(/^./, (c) => c.toUpperCase()), value: deviations(last[1]), hint: `En ${formatMonthName(before[0])}: ${deviations(before[1])}` },
          ...(yearBefore === null ? [] : [{ label: "Un año antes", value: deviations(yearBefore) }]),
        ]}
      />
      <TrendBlock
        rows={points.map(([date, value]) => ({ date, values: { indice: value } }))}
        series={[{ key: "indice", label: "Desvíos", color: MAIN_COLOR, mark: "bar" }]}
        frequency="M"
        caption="Índice de sorpresa nominal por mes, en desvíos"
        summary={`Índice de sorpresa nominal por mes desde ${formatMonthLabel(points[0][0].slice(0, 7))}. En ${formatMonthName(last[0])}: ${deviations(last[1])}.`}
        format={deviations}
        tick={(v, decimals) => signedText(v, decimals)}
        height="min-h-56"
      />
      <HowItWorks>
        Positivo: los datos salieron por encima de lo que esperaba la encuesta. Cada mes pesa la mitad que el dato de {HALF_LIFE_MONTHS} meses después.
      </HowItWorks>
    </MacroCard>
  );
}
