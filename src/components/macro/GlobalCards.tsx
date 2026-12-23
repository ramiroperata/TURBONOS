"use client";

import { EmptyChart, Figures, MacroCard, MAIN_COLOR, REFERENCE_COLOR } from "@/components/macro/parts";
import { pctTick, plainTick, TrendBlock } from "@/components/macro/TrendBlock";
import { readReal, readTreasury } from "@/engine/macro/globalContext";
import type { MacroSeriesPoints } from "@/engine/macro/reservesBridge";
import { formatDateAR, formatNumberAR } from "@/lib/format";
import { formatDayMonth, signedText } from "@/lib/macro/formatMacro";

interface CardProps {
  series: MacroSeriesPoints;
  issue: string | null;
  className?: string;
}

const pct = (value: number) => `${formatNumberAR(value, 2)}%`;
const bps = (value: number | null) => (value === null ? "—" : signedText(value, 0, " pb"));
const change = (value: number | null) => (value === null ? "—" : signedText(value, 1, "%"));

export function TreasuryCard({ series, issue, className }: CardProps) {
  const title = "Tasas del Tesoro de EE.UU.";
  const reading = readTreasury(series);
  if (!reading) {
    return (
      <MacroCard id="macro-treasury" title={title} note="Curva par del Tesoro de EE.UU." issue={issue} className={className}>
        <EmptyChart text="Faltan las tasas del Tesoro de EE.UU." />
      </MacroCard>
    );
  }
  const { last, monthBps, yearBps, slopeBps, slopeYearAgoBps, days } = reading;
  return (
    <MacroCard
      id="macro-treasury"
      title={title}
      note={`Curva par del Tesoro de EE.UU., al cierre del ${formatDayMonth(last.date)}. Con ella se miden los spreads de los bonos en dólares de la app.`}
      issue={issue}
      className={className}
    >
      <Figures
        items={[
          { label: "A 10 años", value: pct(last.ten) },
          { label: "En 20 ruedas", value: bps(monthBps) },
          { label: "En 12 meses", value: bps(yearBps) },
          {
            label: "10 años menos 2 años",
            value: bps(slopeBps),
            ...(slopeYearAgoBps === null ? {} : { hint: `Hace un año: ${bps(slopeYearAgoBps)}` }),
          },
        ]}
      />
      <TrendBlock
        rows={days.map(({ date, ten, two }) => ({ date, values: { diez: ten, dos: two } }))}
        series={[
          { key: "diez", label: "10 años", color: MAIN_COLOR },
          { key: "dos", label: "2 años", color: REFERENCE_COLOR },
        ]}
        frequency="D"
        caption="Tasas del Tesoro de EE.UU. a 10 y a 2 años, por día"
        summary={`Tasas del Tesoro de EE.UU. en los últimos 12 meses. El ${formatDateAR(last.date)}: ${pct(last.ten)} a 10 años${last.two === null ? "" : ` y ${pct(last.two)} a 2 años`}.`}
        format={pct}
        tick={pctTick}
        pad={0.1}
        height="min-h-56"
      />
    </MacroCard>
  );
}

export function RealCard({ series, issue, className }: CardProps) {
  const title = "Real brasileño";
  const reading = readReal(series);
  if (!reading) {
    return (
      <MacroCard id="macro-real" title={title} note="Cotizaciones del BCRA." issue={issue} className={className}>
        <EmptyChart text="Falta la cotización del real que publica el BCRA." />
      </MacroCard>
    );
  }
  const { last, monthPct, yearPct, pesos, days } = reading;
  const reais = (value: number) => formatNumberAR(value, 2);
  return (
    <MacroCard
      id="macro-real"
      title={title}
      note={`Reales por dólar, cotización del BCRA al ${formatDayMonth(last[0])}. Más alto: el real vale menos.`}
      issue={issue}
      className={className}
    >
      <Figures
        items={[
          { label: "Por dólar", value: reais(last[1]) },
          { label: "En 20 ruedas", value: change(monthPct) },
          { label: "En 12 meses", value: change(yearPct) },
          ...(pesos
            ? [{ label: "Pesos por real", value: formatNumberAR(pesos.value, 1), hint: `Dólar oficial, al ${formatDayMonth(pesos.date)}. En 12 meses: ${change(pesos.yearPct)}` }]
            : []),
        ]}
      />
      <TrendBlock
        rows={days.map(([date, value]) => ({ date, values: { real: value } }))}
        series={[{ key: "real", label: "Reales por dólar", color: MAIN_COLOR }]}
        frequency="D"
        caption="Reales por dólar, por día"
        summary={`Reales por dólar en los últimos 12 meses. El ${formatDateAR(last[0])}: ${reais(last[1])}.`}
        format={reais}
        tick={plainTick}
        pad={0.05}
        height="min-h-56"
      />
    </MacroCard>
  );
}
