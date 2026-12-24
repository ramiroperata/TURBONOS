"use client";

import { EmptyChart, Figures, MacroCard, MAIN_COLOR, REFERENCE_COLOR, type Figure } from "@/components/macro/parts";
import { HowItWorks, pctTick, TrendBlock } from "@/components/macro/TrendBlock";
import { PREVIOUS_ELECTION } from "@/data/macro/election";
import { aroundVote } from "@/engine/macro/election";
import type { BandTouchReading, BandTouchRow } from "@/engine/macro/bandTouch";
import { formatDateAR, formatNumberAR } from "@/lib/format";
import { formatDayMonth, NBSP } from "@/lib/macro/formatMacro";

const TITLE = "Probabilidad de tocar la banda";

/** Debajo de una décima la cuenta no distingue nada: decir "0,0%" sería prometer que no pasa. */
const probability = (pct: number) => (pct < 0.1 ? `menos${NBSP}de${NBSP}0,1%` : `${formatNumberAR(pct, pct < 10 ? 1 : 0)}%`);
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
const vol = (pct: number) => `${formatNumberAR(pct, 1)}%`;

function between({ calm, election }: BandTouchRow): string {
  const [low, high] = [calm, election].sort((a, b) => a - b).map(probability);
  return capital(low === high ? low : `${low} a ${high}`);
}

export function BandTouchCard({
  reading,
  futuresNote,
  assumptionText,
  issue,
  className,
}: {
  reading: BandTouchReading | null;
  /** De qué fuente y de qué día son los futuros. */
  futuresNote: string;
  /** Con qué inflación se estimó el techo. */
  assumptionText: string | null;
  issue: string | null;
  className?: string;
}) {
  if (!reading) {
    return (
      <MacroCard id="macro-tocar-banda" title={TITLE} note={futuresNote} issue={issue} className={className}>
        <EmptyChart text="Falta la banda, un año de dólar oficial o los futuros para hacer la cuenta." />
      </MacroCard>
    );
  }
  const { spot, volatilityPct, electionFromISO, rows, floorPct } = reading;
  const last = rows[rows.length - 1];
  const { before, crossing } = aroundVote(rows);
  const picked: Array<[string, BandTouchRow]> = [
    ...(before && crossing ? [["Tocar el techo antes de votar", before] as [string, BandTouchRow]] : []),
    [crossing ? "Tocarlo con la elección adentro" : "Tocar el techo", crossing ?? last],
  ];
  const end = picked[picked.length - 1][1];
  const figures: Figure[] = [
    ...picked.map(([label, row]) => ({ label, value: between(row), hint: `Hasta el ${formatDateAR(row.date)}` })),
    {
      label: "Futuro contra REM",
      value: end.twoOutcomes === null ? "sin dato" : capital(probability(end.twoOutcomes)),
      hint: `Terminar en el techo el ${formatDateAR(end.date)}`,
    },
    { label: "Tocar el piso", value: capital(probability(floorPct)), hint: `Hasta el ${formatDateAR(last.date)}` },
  ];

  return (
    <MacroCard
      id="macro-tocar-banda"
      title={TITLE}
      note={`Desde el A3500 del ${formatDayMonth(spot[0])}. En promedio el dólar sigue a los futuros. ${futuresNote}`}
      issue={issue}
      className={className}
    >
      <Figures items={figures} />
      <TrendBlock
        frequency="M"
        upcoming
        min={0}
        pad={2}
        rows={rows.map((r) => ({ date: r.date, values: { election: r.election, calm: r.calm, two: r.twoOutcomes } }))}
        series={[
          { key: "election", label: "Como en la previa de 2025", color: MAIN_COLOR },
          { key: "calm", label: "Como en el último año", color: REFERENCE_COLOR },
          { key: "two", label: "Futuro contra REM" },
        ]}
        summary={`Probabilidad acumulada de que el dólar oficial toque el techo de la banda, por vencimiento de futuros. Hasta el ${formatDateAR(last.date)}: ${probability(last.calm)} con la volatilidad del último año y ${probability(last.election)} con la de la previa electoral de 2025.`}
        caption="Probabilidad de tocar el techo de la banda hasta cada vencimiento, en %"
        format={(value) => (value < 0.1 ? "<0,1%" : probability(value))}
        tick={pctTick}
      />
      <HowItWorks>
        Tocar es llegar al techo en algún momento hasta esa fecha, aunque después baje: es la cuenta de una opción de barrera. El resultado
        depende sobre todo de la volatilidad, por eso van dos casos: la del último año, {vol(volatilityPct)}, y esa misma hasta el{" "}
        {formatDateAR(electionFromISO)} y desde ahí {vol(PREVIOUS_ELECTION.volatility.pct)}, la de las {PREVIOUS_ELECTION.volatility.sessions} ruedas
        previas a la elección de octubre de 2025. Los futuros incluyen un premio por riesgo, así que la probabilidad implícita suele dar más alta
        que la real. La cuenta no contempla un salto de un día para el otro ni un cambio del esquema.
      </HowItWorks>
      <HowItWorks>
        Futuro contra REM: cuánto peso hay que darle al techo, y el resto al dólar del REM, para que el promedio dé el futuro. No usa volatilidad
        y mira solo dónde termina.
        {assumptionText && ` El techo todavía no publicado sube con ${assumptionText}.`}
      </HowItWorks>
    </MacroCard>
  );
}
