"use client";

import { OverviewCard } from "@/components/macro/overviewParts";
import { SourceIssue } from "@/components/macro/parts";
import { PesoMaturitiesChart } from "@/components/macro/PesoMaturitiesChart";
import type { AuctionReading, PesoMaturities } from "@/engine/macro/pesoDebt";
import { formatNumberAR } from "@/lib/format";
import { formatDayMonth, NBSP } from "@/lib/macro/formatMacro";

/** En la pantalla general: los pesos que vencen por mes, y una línea de cómo salió la última licitación. */
export function PesoMaturitiesPanel({
  debt,
  auction,
  auctionIssue,
  onOpen,
  className,
}: {
  debt: PesoMaturities;
  /** null si no hay ninguna cargada. */
  auction: AuctionReading | null;
  /** Falta cargar un resultado más nuevo. */
  auctionIssue: string | null;
  onOpen: () => void;
  className?: string;
}) {
  return (
    <OverviewCard id="macro-panel-tesoro" title="Pesos que vencen del Tesoro" note="Billones por mes" onOpen={onOpen} className={className}>
      {debt.months.length === 0 ? (
        <p className="flex min-h-40 flex-1 items-center justify-center px-6 text-center text-[0.8125rem] text-[var(--ink-secondary)]">
          Faltan los flujos de los bonos en pesos para hacer la cuenta.
        </p>
      ) : (
        <PesoMaturitiesChart months={debt.months} height="min-h-52" />
      )}
      {auctionIssue && <SourceIssue text={auctionIssue} />}
      {auction && (
        <p className="mt-2 border-t border-[var(--border-hairline)] pt-2 text-[0.8125rem] leading-snug text-[var(--ink-secondary)]">
          Licitación del {formatDayMonth(auction.auction.date)}:{" "}
          <span className="font-semibold text-[var(--ink-primary)]">renovó {formatNumberAR(auction.rolloverPct, 0)}%</span> de ${NBSP}
          {formatNumberAR(auction.auction.maturingBillionsArs, 2)}
          {NBSP}bill.
        </p>
      )}
    </OverviewCard>
  );
}
