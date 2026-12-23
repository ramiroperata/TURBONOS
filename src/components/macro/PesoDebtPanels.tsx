"use client";

import { AuctionTable } from "@/components/macro/AuctionTable";
import { shortDate } from "@/components/macro/ElectionPanel";
import { OverviewCard } from "@/components/macro/overviewParts";
import { SourceIssue } from "@/components/macro/parts";
import { PesoMaturitiesChart, pesoText } from "@/components/macro/PesoMaturitiesChart";
import { PanelFigures } from "@/components/macro/TopicPanels";
import { ELECTION } from "@/data/macro/election";
import type { AuctionReading, PesoMaturities } from "@/engine/macro/pesoDebt";
import { formatNumberAR } from "@/lib/format";
import { formatDayMonth, NBSP } from "@/lib/macro/formatMacro";

const billions = (value: number) => `$${NBSP}${formatNumberAR(value, 2)}${NBSP}bill.`;

/** En la pantalla general: los pesos que vencen por mes. */
export function PesoMaturitiesPanel({ debt, onOpen, className }: { debt: PesoMaturities; onOpen: () => void; className?: string }) {
  const { months, next, untilElection, twelveMonths } = debt;
  return (
    <OverviewCard id="macro-panel-tesoro" title="Pesos que vencen del Tesoro" note="Por mes, en billones" onOpen={onOpen} className={className}>
      {months.length === 0 ? (
        <p className="flex min-h-40 flex-1 items-center justify-center px-6 text-center text-[0.8125rem] text-[var(--ink-secondary)]">
          Faltan los flujos de los bonos en pesos para hacer la cuenta.
        </p>
      ) : (
        <>
          <PanelFigures
            figures={[
              ...(next
                ? [
                    {
                      label: `Vence el ${formatDayMonth(next.date)}`,
                      value: pesoText({ amountM: next.amountM ?? 0, estimated: next.estimated }),
                      hint: next.payments.length > 2 ? `${next.payments[0].ticker} y ${next.payments.length - 1} más` : next.payments.map((p) => p.ticker).join(" y "),
                    },
                  ]
                : []),
              ...(untilElection ? [{ label: "Hasta la elección", value: pesoText(untilElection), hint: `Se vota el ${shortDate(ELECTION.firstRound)}` }] : []),
              { label: "En 12 meses", value: pesoText(twelveMonths), hint: `Hasta el ${shortDate(twelveMonths.until)}` },
            ]}
          />
          <div className="mt-3 flex min-h-0 flex-1 flex-col">
            <PesoMaturitiesChart months={months} height="min-h-44" />
          </div>
        </>
      )}
    </OverviewCard>
  );
}

/** En la pantalla general: cómo salió la última licitación. */
export function LastAuctionPanel({
  reading,
  priceDate,
  issue,
  onOpen,
  className,
}: {
  reading: AuctionReading;
  /** Rueda de los precios de los bonos. */
  priceDate: string;
  issue: string | null;
  onOpen: () => void;
  className?: string;
}) {
  const { auction, rolloverPct, bidToCover, rows } = reading;
  return (
    <OverviewCard id="macro-panel-licitacion" title={`Licitación del ${formatDayMonth(auction.date)}`} note={`Liquidó el ${formatDayMonth(auction.settlementDate)}`} onOpen={onOpen} className={className}>
      {issue && <SourceIssue text={issue} />}
      <PanelFigures
        figures={[
          { label: "Vencía", value: billions(auction.maturingBillionsArs), hint: "" },
          { label: "Adjudicó", value: billions(auction.awardedBillionsArs), hint: `Ofertas: ${formatNumberAR(bidToCover, 2)}x` },
          { label: "Renovó", value: `${formatNumberAR(rolloverPct, 0)}%`, hint: "" },
        ]}
      />
      <div className="mt-2">
        <AuctionTable rows={rows} priceDate={priceDate} />
      </div>
    </OverviewCard>
  );
}
