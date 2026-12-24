"use client";

import { Folded, OVERVIEW_TH, OverviewCard } from "@/components/macro/overviewParts";
import { ELECTION } from "@/data/macro/election";
import type { ElectionMarket, ElectionMarketId, ElectionReading, Stretch } from "@/engine/macro/election";
import { formatNumberAR } from "@/lib/format";
import { formatDayMonth, NBSP } from "@/lib/macro/formatMacro";

export interface MarketText {
  label: string;
  /** En qué se mide la tasa. */
  unit: string;
  decimals: number;
  /** Qué falta cuando nada vence en un tramo. */
  none: string;
}

export const ELECTION_MARKETS: Record<ElectionMarketId, MarketText> = {
  futuros: { label: "Dólar futuro", unit: "suba, % mensual", decimals: 2, none: "Sin contrato" },
  lecaps: { label: "Lecaps", unit: "% mensual", decimals: 2, none: "Sin bono" },
  cer: { label: "CER", unit: "real, TEA", decimals: 1, none: "Sin bono" },
  linked: { label: "Dólar linked", unit: "en dólares, TEA", decimals: 1, none: "Sin bono" },
  mep: { label: "Bonares MEP", unit: "en dólares, TEA", decimals: 1, none: "Sin bono" },
  cable: { label: "Bonares cable", unit: "en dólares, TEA", decimals: 1, none: "Sin bono" },
};

export const ratePct = (id: ElectionMarketId, value: number) => `${formatNumberAR(value, ELECTION_MARKETS[id].decimals)}%`;

/** "30/09/27" */
export const shortDate = (dateISO: string) => `${formatDayMonth(dateISO)}/${dateISO.slice(2, 4)}`;

/** Con lo poco que se operó, el precio de una de las dos puntas del tramo es una referencia. */
export const isThinStretch = (stretch: Stretch) => stretch.to.thin || (stretch.from?.thin ?? false);

/** El cable queda para el detalle: el tramo da casi lo mismo que en MEP. */
const ROWS: readonly ElectionMarketId[] = ["futuros", "lecaps", "cer", "linked", "mep"];

/** Lo que cambia para que entre en un renglón: que son en MEP lo dice la nota. */
const NAME: Partial<Record<ElectionMarketId, string>> = { cer: "CER real", mep: "Bonares" };

/** Qué paga cada mercado hasta el voto, cruzándolo y después. En el monitoreo general y en la pantalla de mesa. */
export function ElectionPanel({
  reading,
  priceDate,
  futuresNote,
  dense = false,
  onOpen,
  className,
}: {
  reading: ElectionReading;
  /** Rueda de los precios de los bonos. */
  priceDate: string;
  futuresNote: string;
  /** En la pantalla de mesa: renglones más bajos y la nota corta. Con tres renglones de nota, la columna no entra a 1920 × 940. */
  dense?: boolean;
  onOpen: () => void;
  className?: string;
}) {
  const markets = ROWS.flatMap((id) => reading.markets.find((m) => m.id === id) ?? []);
  const hasData = markets.some((m) => m.before || m.crossing);
  const hasThin = markets.some((m) => [m.before, m.crossing, m.after].some((s) => s && isThinStretch(s)));
  // Un mercado sin nada que venza antes de la primera vuelta arranca en lo que vence antes del balotaje.
  const between = markets.flatMap((m) => (m.before && m.before.to.date > ELECTION.firstRound ? [{ id: m.id, end: m.before.to }] : []))[0];
  const lead = (
    <>
      Dólar futuro y Lecaps, % mensual; el resto, TEA. Debajo, {dense ? "el bono y los días" : "hasta qué bono y los días del tramo"}.{hasThin && " * Poco operado."} Precios del{" "}
      {formatDayMonth(priceDate)}.
    </>
  );
  return (
    <OverviewCard id="macro-panel-eleccion" title={`Elección del ${shortDate(ELECTION.firstRound)}`} onOpen={onOpen} className={className}>
      {!hasData ? (
        <p className="py-6 text-center text-[0.8125rem] text-[var(--ink-secondary)]">Faltan los precios de los bonos y de los futuros para hacer la cuenta.</p>
      ) : (
        <>
          <table className="w-full table-fixed border-collapse">
            <caption className="sr-only">Tasa de cada mercado hasta la elección, en el tramo que la cruza y en el siguiente, con los días de cada tramo</caption>
            <colgroup>
              <col className="w-[25%]" />
            </colgroup>
            <thead>
              <tr className="border-b border-[var(--border-strong)]">
                <th scope="col" className={`${OVERVIEW_TH} text-left`}>
                  <span className="sr-only">Mercado</span>
                </th>
                {["Hasta", "Cruza", "Después"].map((title) => (
                  <th key={title} scope="col" className={`${OVERVIEW_TH} pl-2 text-right align-bottom leading-tight`}>
                    {title}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {markets.map((m) => (
                <tr key={m.id} className="border-b border-[var(--border-hairline)] last:border-b-0">
                  <th scope="row" className={`${dense ? "py-0.5" : "py-1"} text-left align-top text-sm font-normal leading-snug text-[var(--ink-primary)]`}>
                    {NAME[m.id] ?? ELECTION_MARKETS[m.id].label}
                  </th>
                  <StretchCell market={m} stretch={m.before} dense={dense} />
                  <StretchCell market={m} stretch={m.crossing} dense={dense} strong />
                  <StretchCell market={m} stretch={m.after} dense={dense} />
                </tr>
              ))}
            </tbody>
          </table>
          {dense ? (
            <p className="mt-auto pt-2 text-xs leading-snug text-[var(--ink-secondary)]">{lead}</p>
          ) : (
            <Folded lead={lead}>
              Cada columna es la tasa de ese tramo solo, no el promedio desde hoy. El que cruza va del último vencimiento anterior al{" "}
              {formatDayMonth(ELECTION.firstRound)} al primero posterior al balotaje
              {between && `; en ${ELECTION_MARKETS[between.id].label} arranca en el ${between.end.label}, que vence entre las dos vueltas`}. Un tramo largo junta más
              meses que no son de la elección: la tasa de dos mercados se compara mirando los días. Bonares con su precio en MEP. Incluyen premio por riesgo y por plazo. {futuresNote}
            </Folded>
          )}
        </>
      )}
    </OverviewCard>
  );
}

function StretchCell({
  market: { id, points },
  stretch,
  dense,
  strong,
}: {
  market: ElectionMarket;
  stretch: Stretch | null;
  dense: boolean;
  strong?: boolean;
}) {
  return (
    <td className={`whitespace-nowrap pl-1.5 text-right align-top leading-tight ${dense ? "py-0.5" : "py-1"}`}>
      {stretch ? (
        <>
          <span className={`font-mono text-[0.8125rem] tabular-nums text-[var(--ink-primary)] ${strong ? "font-semibold" : ""}`}>{ratePct(id, stretch.ratePct)}</span>
          <span className="block text-xs leading-tight text-[var(--ink-secondary)]">
            {stretch.to.label}
            {isThinStretch(stretch) && "*"}, {formatNumberAR(stretch.days, 0)}
            <span aria-hidden className="@max-[20rem]:hidden">
              {NBSP}d
            </span>
            <span className="sr-only"> días</span>
          </span>
        </>
      ) : (
        <span className="text-xs text-[var(--ink-secondary)]">{points.length > 0 ? ELECTION_MARKETS[id].none : "Sin precio"}</span>
      )}
    </td>
  );
}
