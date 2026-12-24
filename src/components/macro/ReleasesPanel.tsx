"use client";

import { ChevronRight } from "lucide-react";
import { AgendaTable, auctionGap } from "@/components/macro/AgendaTable";
import { OverviewCard } from "@/components/macro/overviewParts";
import type { AgendaRow } from "@/engine/macro/agendaRows";
import type { MacroCalendar, MacroPoint } from "@/types/macro";

/** Unas tres semanas: hasta el próximo IPC. Al lado de Mercado no entran más sin estirar la pantalla. */
export const UPCOMING = 8;
/** En la pantalla de mesa, unas tres semanas. Con un aviso de las fuentes van menos, para seguir entrando. */
const UPCOMING_DENSE = 9;
const UPCOMING_DENSE_WITH_ISSUE = 7;

/** Lo que viene, por fecha. */
export function ReleasesPanel({
  rows,
  calendar,
  untilISO,
  todayISO,
  treasuryUsd = null,
  issue,
  dense = false,
  className,
  onOpen,
  onOpenImpact,
}: {
  rows: readonly AgendaRow[];
  calendar: MacroCalendar;
  /** Hasta dónde llega la agenda. */
  untilISO: string;
  todayISO: string;
  /** Dólares del Tesoro en el BCRA, para poner al lado de lo que vence. */
  treasuryUsd?: MacroPoint | null;
  issue: string | null;
  /** En la pantalla de mesa: renglones más bajos. */
  dense?: boolean;
  className?: string;
  onOpen: () => void;
  onOpenImpact?: () => void;
}) {
  const next = rows.filter((row) => row.main).slice(0, dense ? (issue ? UPCOMING_DENSE_WITH_ISSUE : UPCOMING_DENSE) : UPCOMING);
  return (
    <OverviewCard id="macro-resumen-datos" title="Agenda" note={auctionGap(calendar, untilISO) && "Licitaciones: sin fecha oficial"} issue={issue} onOpen={onOpen} className={className}>
      {next.length === 0 ? (
        <p className="py-3 text-[0.8125rem] text-[var(--ink-secondary)]">No hay nada con fecha para las próximas semanas.</p>
      ) : (
        <AgendaTable rows={next} todayISO={todayISO} treasuryUsd={treasuryUsd} size={dense ? "mesa" : "panel"} />
      )}
      {onOpenImpact && (
        <button
          type="button"
          onClick={(event) => {
            // El panel entero abre la agenda: este botón, no.
            event.stopPropagation();
            onOpenImpact();
          }}
          className="mt-auto inline-flex cursor-pointer items-center gap-1 self-start pt-2 text-[0.8125rem] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
        >
          Qué bonos mueve cada dato
          <ChevronRight aria-hidden className="h-3.5 w-3.5" />
        </button>
      )}
    </OverviewCard>
  );
}
