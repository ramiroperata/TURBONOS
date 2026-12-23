"use client";

import { OVERVIEW_TH, OverviewCard } from "@/components/macro/overviewParts";
import { ELECTION } from "@/data/macro/election";
import type { ElectionMarket, ElectionMarketId, ElectionReading, Stretch } from "@/engine/macro/election";
import { formatDateAR, formatNumberAR } from "@/lib/format";
import { formatDayMonth } from "@/lib/macro/formatMacro";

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

/** En la pantalla general: qué paga cada mercado hasta el voto, cruzándolo y después. */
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
  /** En la pantalla de mesa: un renglón por mercado y la nota corta. */
  dense?: boolean;
  onOpen: () => void;
  className?: string;
}) {
  const markets = ROWS.flatMap((id) => reading.markets.find((m) => m.id === id) ?? []);
  const hasData = markets.some((m) => m.before || m.crossing);
  const hasThin = markets.some((m) => [m.before, m.crossing, m.after].some((s) => s && isThinStretch(s)));
  // Un mercado sin nada que venza antes de la primera vuelta arranca en lo que vence antes del balotaje.
  const between = markets.flatMap((m) => (m.before && m.before.to.date > ELECTION.firstRound ? [{ id: m.id, end: m.before.to }] : []))[0];
  return (
    <OverviewCard
      id="macro-panel-eleccion"
      title={dense ? `Elección del ${shortDate(ELECTION.firstRound)}` : "Antes y después de la elección"}
      note={dense ? undefined : `Se vota el ${formatDateAR(ELECTION.firstRound)}`}
      onOpen={onOpen}
      className={className}
    >
      {!hasData ? (
        <p className="py-6 text-center text-[0.8125rem] text-[var(--ink-secondary)]">Faltan los precios de los bonos y de los futuros para hacer la cuenta.</p>
      ) : (
        <>
          <table className="w-full table-fixed border-collapse">
            <caption className="sr-only">Tasa de cada mercado hasta la elección, en el tramo que la cruza y en el siguiente</caption>
            <colgroup>
              <col className="w-[28%]" />
            </colgroup>
            <thead>
              <tr className="border-b border-[var(--border-strong)]">
                <th scope="col" className={`${OVERVIEW_TH} text-left`}>
                  <span className="sr-only">Mercado</span>
                </th>
                {(dense ? ["Hasta", "Cruza", "Después"] : ["Hasta el voto", "Cruza el voto", "Después"]).map((title) => (
                  <th key={title} scope="col" className={`${OVERVIEW_TH} pl-2 text-right align-bottom leading-tight`}>
                    {title}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {markets.map((m) => (
                <tr key={m.id} className="border-b border-[var(--border-hairline)] last:border-b-0">
                  <th scope="row" className={`${dense ? "py-0.5" : "py-1.5"} text-left align-top text-sm font-normal leading-snug text-[var(--ink-primary)]`}>
                    {ELECTION_MARKETS[m.id].label}
                    {dense && m.id === "cer" && " real"}
                    {!dense && <span className="block text-xs text-[var(--ink-secondary)]">{ELECTION_MARKETS[m.id].unit}</span>}
                  </th>
                  <StretchCell market={m} stretch={m.before} dense={dense} />
                  <StretchCell market={m} stretch={m.crossing} dense={dense} strong />
                  <StretchCell market={m} stretch={m.after} dense={dense} />
                </tr>
              ))}
            </tbody>
          </table>
          {dense ? (
            <p className="mt-auto pt-2 text-xs leading-snug text-[var(--ink-secondary)]">
              Dólar futuro y Lecaps, % mensual; el resto, TEA.{hasThin && " * Poco operado."} Precios del {formatDayMonth(priceDate)}.
            </p>
          ) : (
            <p className="mt-auto pt-3 text-xs leading-snug text-[var(--ink-secondary)]">
              Cada columna es la tasa de ese tramo solo, no el promedio desde hoy. El que cruza va del último vencimiento anterior al{" "}
              {formatDayMonth(ELECTION.firstRound)} al primero posterior al balotaje
              {between && `; en ${ELECTION_MARKETS[between.id].label} arranca en el ${between.end.label}, que vence entre las dos vueltas`}. Las tasas incluyen
              premio por riesgo y por plazo. Precios medios del {formatDayMonth(priceDate)}. {futuresNote}
            </p>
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
  if (dense) {
    return (
      <td className="whitespace-nowrap py-0.5 pl-1.5 text-right leading-tight">
        {stretch ? (
          <>
            <span className={`font-mono text-[0.8125rem] tabular-nums text-[var(--ink-primary)] ${strong ? "font-semibold" : ""}`}>{ratePct(id, stretch.ratePct)}</span>
            <span className="block text-xs leading-tight text-[var(--ink-secondary)]">
              {stretch.to.label}
              {isThinStretch(stretch) && "*"}
            </span>
          </>
        ) : (
          <span className="text-xs text-[var(--ink-secondary)]">{points.length > 0 ? ELECTION_MARKETS[id].none : "Sin precio"}</span>
        )}
      </td>
    );
  }
  if (!stretch) {
    return (
      <td className="py-1.5 pl-2 text-right align-top text-[0.8125rem] text-[var(--ink-muted)]">
        —<span className="block text-xs text-[var(--ink-secondary)]">{points.length > 0 ? ELECTION_MARKETS[id].none : "Sin precio"}</span>
      </td>
    );
  }
  return (
    <td className="py-1.5 pl-2 text-right align-top">
      <span className={`font-mono text-[0.8125rem] tabular-nums text-[var(--ink-primary)] ${strong ? "font-semibold" : ""}`}>{ratePct(id, stretch.ratePct)}</span>
      <span className="block text-xs leading-snug text-[var(--ink-secondary)]">
        <span className="whitespace-nowrap">a {stretch.to.label}</span>
        {id !== "futuros" && <> <span className="whitespace-nowrap">{shortDate(stretch.to.date)}</span></>}
      </span>
      {isThinStretch(stretch) && <span className="block text-xs text-[var(--signal-warn)]">Poco operado</span>}
    </td>
  );
}
