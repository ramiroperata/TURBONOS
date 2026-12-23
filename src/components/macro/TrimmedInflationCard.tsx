"use client";

import { EmptyChart, Figures, MacroCard, MAIN_COLOR, REFERENCE_COLOR } from "@/components/macro/parts";
import { HowItWorks, pctTick, TrendBlock } from "@/components/macro/TrendBlock";
import { averageOf } from "@/engine/macro/points";
import type { MacroSeriesPoints } from "@/engine/macro/reservesBridge";
import { DIFFUSION_THRESHOLD_PCT } from "@/engine/macro/trimmedInflation";
import { formatMonthLabel, formatNumberAR } from "@/lib/format";
import { formatMonthName } from "@/lib/macro/formatMacro";

const MONTHS = 24;
const pct = (value: number) => `${formatNumberAR(value, 1)}%`;
const fine = (value: number) => `${formatNumberAR(value, 2)}%`;

interface CardProps {
  series: MacroSeriesPoints;
  issue: string | null;
  className?: string;
}

export function TrimmedInflationCard({ series, issue, className }: CardProps) {
  const title = "Inflación recortada y mediana";
  const trimmed = series["ipc-recortada"].slice(-MONTHS);
  const last = trimmed.at(-1);
  if (!last || trimmed.length < 2) {
    return (
      <MacroCard id="macro-recortada" title={title} note="Aperturas del IPC del INDEC." issue={issue} className={className}>
        <EmptyChart text="Faltan las aperturas del IPC del INDEC." />
      </MacroCard>
    );
  }
  const by = {
    mediana: new Map(series["ipc-mediana"]),
    general: new Map(series["inflacion-mensual"]),
    nucleo: new Map(series["ipc-nucleo"]),
  };
  const at = (key: keyof typeof by) => by[key].get(last[0]);
  const figure = (label: string, value: number | undefined, show: (v: number) => string) => ({ label, value: value === undefined ? "sin dato" : show(value) });
  return (
    <MacroCard
      id="macro-recortada"
      title={title}
      note={`Variación del mes sin los precios que más subieron y más bajaron. Cuenta propia con las aperturas del IPC del INDEC, hasta ${formatMonthName(last[0])}.`}
      issue={issue}
      className={className}
    >
      <Figures
        items={[
          figure("Recortada", last[1], fine),
          figure("Mediana", at("mediana"), fine),
          figure("Núcleo", at("nucleo"), pct),
          figure("General", at("general"), pct),
        ]}
      />
      <TrendBlock
        rows={trimmed.map(([date, value]) => ({
          date,
          values: { recortada: value, nucleo: by.nucleo.get(date) ?? null, general: by.general.get(date) ?? null, mediana: by.mediana.get(date) ?? null },
        }))}
        series={[
          { key: "recortada", label: "Recortada", color: MAIN_COLOR },
          { key: "nucleo", label: "Núcleo", color: REFERENCE_COLOR },
          { key: "general", label: "General", color: "var(--ink-muted)", mark: "dashed" },
          { key: "mediana", label: "Mediana" },
        ]}
        frequency="M"
        caption="Inflación mensual recortada, núcleo, general y mediana"
        summary={`Inflación mensual recortada, núcleo y general desde ${formatMonthLabel(trimmed[0][0].slice(0, 7))}. En ${formatMonthName(last[0])}, la recortada fue ${fine(last[1])}.`}
        format={fine}
        tick={pctTick}
        pad={0.3}
        min={0}
      />
      <HowItWorks>
        Recortada: promedio de las aperturas más finas que publica el INDEC, sin el 25% que más subió ni el 25% que menos. Mediana: la que queda en el
        medio. El INDEC las publica por región y sin su peso en el gasto: acá todas valen lo mismo y las regiones se ponderan con un ajuste al índice
        nacional. Es una aproximación.
      </HowItWorks>
    </MacroCard>
  );
}

export function DiffusionCard({ series, issue, className }: CardProps) {
  const title = "Difusión de las subas";
  const points = series["ipc-difusion"].slice(-MONTHS);
  const last = points.at(-1);
  const before = points.at(-2);
  if (!last || !before) {
    return (
      <MacroCard id="macro-difusion" title={title} note="Aperturas del IPC del INDEC." issue={issue} className={className}>
        <EmptyChart text="Faltan las aperturas del IPC del INDEC." />
      </MacroCard>
    );
  }
  const share = (value: number) => `${formatNumberAR(value, 0)}%`;
  const year = averageOf(points.slice(-12))!;
  return (
    <MacroCard
      id="macro-difusion"
      title={title}
      note={`Qué parte de las aperturas del IPC subió más de ${DIFFUSION_THRESHOLD_PCT}% en el mes. Cuenta propia con datos del INDEC.`}
      issue={issue}
      className={className}
    >
      <Figures
        items={[
          { label: formatMonthName(last[0]).replace(/^./, (c) => c.toUpperCase()), value: share(last[1]), hint: `En ${formatMonthName(before[0])}: ${share(before[1])}` },
          { label: "Promedio de 12 meses", value: share(year) },
        ]}
      />
      <TrendBlock
        rows={points.map(([date, value]) => ({ date, values: { difusion: value } }))}
        series={[{ key: "difusion", label: `Suben más de ${DIFFUSION_THRESHOLD_PCT}%`, color: MAIN_COLOR, mark: "bar" }]}
        frequency="M"
        caption={`Porcentaje de aperturas del IPC que subieron más de ${DIFFUSION_THRESHOLD_PCT}% en el mes`}
        summary={`Porcentaje de aperturas que subieron más de ${DIFFUSION_THRESHOLD_PCT}% por mes desde ${formatMonthLabel(points[0][0].slice(0, 7))}. En ${formatMonthName(last[0])}: ${share(last[1])}.`}
        format={share}
        tick={pctTick}
      />
    </MacroCard>
  );
}
