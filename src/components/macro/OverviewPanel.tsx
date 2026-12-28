"use client";

import { Monitor, RefreshCw } from "lucide-react";
import type { FuturesOrigin } from "@/components/macro/BandCard";
import { EconomyTable } from "@/components/macro/EconomyTable";
import { ElectionPanel } from "@/components/macro/ElectionPanel";
import { ExpectationsTable } from "@/components/macro/ExpectationsTable";
import { MarketTable } from "@/components/macro/MarketTable";
import { SourceIssue } from "@/components/macro/parts";
import { PesoMaturitiesPanel } from "@/components/macro/PesoMaturitiesPanel";
import { ReleasesPanel } from "@/components/macro/ReleasesPanel";
import { SameTermPanel } from "@/components/macro/SameTermPanel";
import type { MacroTopicId } from "@/components/macro/sections";
import { TopicNav } from "@/components/macro/TopicNav";
import type { AgendaRow } from "@/engine/macro/agendaRows";
import type { FamilyImpact, ShockInputs } from "@/engine/macro/bondImpact";
import type { SeriesStatus } from "@/engine/macro/boardStatus";
import type { DeskMarketRow, EconomyRow } from "@/engine/macro/desk";
import type { ElectionReading } from "@/engine/macro/election";
import type { ExpectationMonth } from "@/engine/macro/expectations";
import type { OverviewGroup } from "@/engine/macro/overviewTable";
import type { AuctionReading, PesoMaturities } from "@/engine/macro/pesoDebt";
import type { SameTermRow } from "@/engine/macro/sameTerm";
import { formatDateAR } from "@/lib/format";
import { formatDateTimeAR } from "@/lib/macro/formatMacro";
import type { MacroCalendar, MacroPoint } from "@/types/macro";

const BUTTON = "cursor-pointer rounded-lg border border-[var(--border-hairline)] text-[0.8125rem] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]";

/** De qué día son los futuros. */
export const describeFutures = (origin: FuturesOrigin, dateISO: string) =>
  `${origin === "vivo" ? "Ajustes de Matba Rofex" : "Futuros guardados"} del ${formatDateAR(dateISO)}.`;
export const STORED_FUTURES = "Matba Rofex no responde: van los futuros guardados.";

/** Lo que comparten el monitoreo general y la pantalla de mesa. */
export interface OverviewPanelProps {
  /** La tabla Mercado del monitoreo general. */
  marketTable: readonly OverviewGroup[];
  /** Los renglones de la pantalla de mesa, de donde sale la tabla anterior. */
  deskRows: readonly DeskMarketRow[];
  economy: readonly EconomyRow[];
  agenda: readonly AgendaRow[];
  calendar: MacroCalendar;
  agendaUntil: string;
  /** Dólares del Tesoro en el BCRA: con eso paga los vencimientos de la agenda. */
  treasuryUsd: MacroPoint | null;
  expectations: readonly ExpectationMonth[];
  /** Tasa fija, CER y dólar linked que vencen el mismo día. */
  sameTerm: readonly SameTermRow[];
  /** Qué paga cada mercado antes y después del voto. null cuando la elección ya pasó. */
  election: ElectionReading | null;
  /** Rueda de los precios de los bonos. */
  priceDate: string;
  /** Lo que el Tesoro tiene que pagar en pesos, por mes. */
  pesoDebt: PesoMaturities;
  /** null si no hay ninguna cargada. */
  lastAuction: AuctionReading | null;
  /** Falta cargar un resultado más nuevo. */
  auctionIssue: string | null;
  /** Lo que gana o pierde cada familia con el movimiento de un mes común. */
  impact: { families: readonly FamilyImpact[]; inputs: ShockInputs; nextIpcMonth: string };
  futuresDate: string;
  futuresOrigin: FuturesOrigin;
  calendarIssue: string | null;
  todayISO: string;
  statuses: readonly SeriesStatus[];
  updatedAt: string;
  isLoading: boolean;
  /** Qué falla: la última actualización o alguna fuente de los indicadores. */
  notice: string | null;
  /** Falló la última actualización: lo que se ve es de `updatedAt`. */
  isStale: boolean;
  onRefresh: () => void;
  onOpen: (topic: MacroTopicId, cardId?: string) => void;
  onOpenDesk: () => void;
}

/**
 * Lo primero que se ve de Macro: qué se movió, qué sale, qué descuenta el mercado y qué viene. Tiene que
 * alcanzar sin entrar a ningún tema, y sin una oración que resuma el día. Son siete tarjetas: para sumar
 * una hay que sacar otra (`macroOverviewTable.test.ts`).
 */
export function OverviewPanel(props: OverviewPanelProps) {
  const { futuresDate, futuresOrigin, notice, onOpen } = props;
  const futuresNote = describeFutures(futuresOrigin, futuresDate);
  // Cada tarjeta es su propio contenedor: así usa la versión angosta, igual que en el celular.
  const third = `@container @2xl:col-span-12 ${props.election ? "@4xl:col-span-4" : "@4xl:col-span-6"}`;

  return (
    <section id="macro-general" aria-labelledby="macro-general-titulo" className="min-w-0">
      <Header {...props} />
      <TopicNav topic={null} onOpen={onOpen} />
      {notice && (
        <div className="-mt-1 mb-2.5 empty:hidden">
          <SourceIssue text={notice} />
        </div>
      )}
      <div className="grid grid-cols-1 gap-3 @2xl:grid-cols-12">
        <MarketTable groups={props.marketTable} onOpen={onOpen} className="@2xl:col-span-12 @4xl:col-span-8 @4xl:self-start" />
        <div className="flex min-w-0 flex-col gap-3 @2xl:col-span-12 @4xl:col-span-4">
          <ReleasesPanel
            rows={props.agenda}
            calendar={props.calendar}
            untilISO={props.agendaUntil}
            todayISO={props.todayISO}
            treasuryUsd={props.treasuryUsd}
            issue={props.calendarIssue}
            onOpen={() => onOpen("proximos")}
            onOpenImpact={() => onOpen("bonos")}
          />
          <EconomyTable rows={props.economy} onOpen={onOpen} className="flex-1" />
        </div>
        <ExpectationsTable
          months={props.expectations}
          futuresNote={futuresNote}
          issue={futuresOrigin === "respaldo" ? STORED_FUTURES : null}
          className="@2xl:col-span-12"
        />
        <SameTermPanel rows={props.sameTerm} priceDate={props.priceDate} futuresNote={futuresNote} onOpen={() => onOpen("empates")} className={third} />
        {props.election && (
          <ElectionPanel reading={props.election} priceDate={props.priceDate} futuresNote={futuresNote} onOpen={() => onOpen("eleccion")} className={third} />
        )}
        <PesoMaturitiesPanel
          debt={props.pesoDebt}
          auction={props.lastAuction}
          auctionIssue={props.auctionIssue}
          onOpen={() => onOpen("tesoro")}
          className={third}
        />
      </div>
    </section>
  );
}

function Header(props: OverviewPanelProps) {
  return (
    <div className="mb-1 flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
      <h2 id="macro-general-titulo" tabIndex={-1} className="outline-none text-lg font-semibold leading-snug text-[var(--ink-primary)]">
        Monitoreo general
      </h2>
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={props.onOpenDesk}
          title="Todo Macro a la vista, para un monitor grande"
          className={`hidden min-h-8 items-center gap-1.5 px-2.5 lg:inline-flex ${BUTTON}`}
        >
          <Monitor aria-hidden className="h-3.5 w-3.5" />
          Pantalla de mesa
        </button>
        <DataStatus {...props} />
      </div>
    </div>
  );
}

/** Cuántas series están al día, que lleva a las fuentes, y el botón para actualizar. */
export function DataStatus({
  statuses,
  updatedAt,
  isStale,
  isLoading,
  onRefresh,
  onOpen,
}: Pick<OverviewPanelProps, "statuses" | "updatedAt" | "isStale" | "isLoading" | "onRefresh" | "onOpen">) {
  const fresh = statuses.filter((s) => s.freshness.state === "al día").length;
  const allFresh = fresh === statuses.length;
  return (
    <>
      <button type="button" onClick={() => onOpen("series")} className={`inline-flex min-h-8 items-center gap-2 whitespace-nowrap px-2.5 ${BUTTON}`}>
        <span
          aria-hidden
          className={`h-2 w-2 rounded-full ${allFresh && !isStale ? "bg-[var(--signal-pos)]" : fresh > 0 ? "bg-[var(--signal-warn)]" : "bg-[var(--signal-neg)]"}`}
        />
        {isStale ? `Datos del ${formatDateTimeAR(updatedAt)}` : allFresh ? `${statuses.length} series al día` : `${fresh} de ${statuses.length} series al día`}
      </button>
      <button
        type="button"
        onClick={onRefresh}
        disabled={isLoading}
        aria-label="Actualizar los datos macro"
        title={`Consultado el ${formatDateTimeAR(updatedAt)}`}
        className={`inline-flex h-8 w-8 items-center justify-center disabled:cursor-default disabled:opacity-50 ${BUTTON}`}
      >
        <RefreshCw aria-hidden className={`h-3.5 w-3.5 ${isLoading ? "motion-safe:animate-spin" : ""}`} />
      </button>
    </>
  );
}
