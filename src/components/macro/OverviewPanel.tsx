"use client";

import { Monitor, RefreshCw } from "lucide-react";
import { BandChart, type FuturesOrigin } from "@/components/macro/BandCard";
import { ElectionPanel } from "@/components/macro/ElectionPanel";
import { ExpectationsTable } from "@/components/macro/ExpectationsTable";
import { ImpactPanel } from "@/components/macro/ImpactPanel";
import { MarketTable } from "@/components/macro/MarketTable";
import { SourceIssue } from "@/components/macro/parts";
import { LastAuctionPanel, PesoMaturitiesPanel } from "@/components/macro/PesoDebtPanels";
import { ReleasesPanel } from "@/components/macro/ReleasesPanel";
import { SameTermPanel } from "@/components/macro/SameTermPanel";
import type { MacroTopicId } from "@/components/macro/sections";
import {
  ActivityPanelChart,
  InflationPanelChart,
  PesosPanelChart,
  PurchasesPanelChart,
  RiskPanelChart,
  TopicPanel,
  TradePanelChart,
} from "@/components/macro/TopicPanels";
import type { LiveCountryRisk } from "@/engine/curveAnalyticsEngine";
import type { AgendaRow } from "@/engine/macro/agendaRows";
import type { FamilyImpact, ShockInputs } from "@/engine/macro/bondImpact";
import type { SeriesStatus } from "@/engine/macro/boardStatus";
import { toTimestamp, type BandChartRow } from "@/engine/macro/chartRows";
import type { ElectionReading } from "@/engine/macro/election";
import type { ExpectationMonth } from "@/engine/macro/expectations";
import type { GlobalRow } from "@/engine/macro/globalContext";
import type { BondRow } from "@/engine/macro/marketBonds";
import type { MarketRow } from "@/engine/macro/overview";
import type { Panel, PanelId } from "@/engine/macro/panels";
import type { AuctionReading, PesoMaturities } from "@/engine/macro/pesoDebt";
import type { MacroSeriesPoints } from "@/engine/macro/reservesBridge";
import type { SameTermRow } from "@/engine/macro/sameTerm";
import type { SurpriseRow } from "@/engine/macro/surprise";
import { formatDateAR } from "@/lib/format";
import { formatDateTimeAR } from "@/lib/macro/formatMacro";
import type { MacroCalendar } from "@/types/macro";

const BUTTON = "cursor-pointer rounded-lg border border-[var(--border-hairline)] text-[0.8125rem] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]";

/** De qué día son los futuros. */
export const describeFutures = (origin: FuturesOrigin, dateISO: string) =>
  `${origin === "vivo" ? "Ajustes de Matba Rofex" : "Futuros guardados"} del ${formatDateAR(dateISO)}.`;
export const STORED_FUTURES = "Matba Rofex no responde: van los futuros guardados.";

export interface OverviewPanelProps {
  series: MacroSeriesPoints;
  market: readonly MarketRow[];
  /** Van en la tabla de mercado, igual que los del contexto global. La pantalla de mesa no tiene lugar para sumarlos. */
  bondRows: readonly BondRow[];
  globalRows: readonly GlobalRow[];
  agenda: readonly AgendaRow[];
  calendar: MacroCalendar;
  agendaUntil: string;
  latest: readonly SurpriseRow[];
  expectations: readonly ExpectationMonth[];
  panels: Record<PanelId, Panel>;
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
  /** Dólar, banda y futuros. Vacía si no se puede dibujar la banda. */
  bandRows: BandChartRow[];
  futuresDate: string;
  futuresOrigin: FuturesOrigin;
  calendarIssue: string | null;
  /** Riesgo país de la rueda en curso. null si ya se publicó. */
  liveRisk: LiveCountryRisk | null;
  /** Rueda de los precios de los bonos. */
  session: string;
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
 * Lo primero que se ve de Macro. Tiene que alcanzar sin entrar a ningún tema: qué se movió, qué
 * sale, qué descuenta el mercado y cómo viene cada tema. Sin una oración que resuma el día.
 */
export function OverviewPanel(props: OverviewPanelProps) {
  const { series, panels, bandRows, futuresDate, futuresOrigin, liveRisk, session, notice, onOpen } = props;
  const futuresNote = describeFutures(futuresOrigin, futuresDate);
  const latestFx = bandRows.findLast((r) => r.official !== null);
  const third = "@2xl:col-span-6 @4xl:col-span-4";
  const topic = (id: PanelId) => ({ id: `macro-panel-${id}`, panel: panels[id], onOpen: () => onOpen(id), className: third });

  return (
    <section id="macro-general" aria-labelledby="macro-general-titulo" className="min-w-0">
      <Header {...props} />
      {notice && (
        <div className="mb-2.5 empty:hidden">
          <SourceIssue text={notice} />
        </div>
      )}
      <div className="grid grid-cols-1 gap-3 @2xl:grid-cols-12">
        <MarketTable rows={[...props.market, ...props.bondRows, ...props.globalRows]} onOpen={onOpen} className="@2xl:col-span-12 @4xl:col-span-8" />
        <ReleasesPanel
          rows={props.agenda}
          latest={props.latest}
          calendar={props.calendar}
          untilISO={props.agendaUntil}
          todayISO={props.todayISO}
          issue={props.calendarIssue}
          onOpen={() => onOpen("proximos")}
          className="@2xl:col-span-12 @4xl:col-span-4"
        />
        <ExpectationsTable
          months={props.expectations}
          futuresNote={futuresNote}
          issue={futuresOrigin === "respaldo" ? STORED_FUTURES : null}
          className="@2xl:col-span-12"
        />
        <SameTermPanel rows={props.sameTerm} priceDate={props.priceDate} futuresNote={futuresNote} onOpen={() => onOpen("empates")} className="@2xl:col-span-12" />
        {props.election && (
          <ElectionPanel
            reading={props.election}
            priceDate={props.priceDate}
            futuresNote={futuresNote}
            onOpen={() => onOpen("eleccion")}
            className="@2xl:col-span-12 @4xl:col-span-7"
          />
        )}
        <TopicPanel
          {...topic("dolar")}
          title="Dólar y bandas"
          empty="Faltan datos del BCRA para dibujar la banda."
          className={`@2xl:col-span-12 ${props.election ? "@4xl:col-span-5" : ""}`}
        >
          {latestFx && (
            <BandChart
              rows={bandRows}
              todayTs={toTimestamp(latestFx.date)}
              hasEstimate={bandRows.some((r) => r.estimated && !r.published)}
              height="min-h-48"
            />
          )}
        </TopicPanel>
        <PesoMaturitiesPanel
          debt={props.pesoDebt}
          onOpen={() => onOpen("tesoro")}
          className={`@2xl:col-span-12 ${props.lastAuction ? "@4xl:col-span-7" : ""}`}
        />
        {props.lastAuction && (
          <LastAuctionPanel
            reading={props.lastAuction}
            priceDate={props.priceDate}
            issue={props.auctionIssue}
            onOpen={() => onOpen("tesoro")}
            className="@2xl:col-span-12 @4xl:col-span-5"
          />
        )}
        <ImpactPanel {...props.impact} onOpen={() => onOpen("bonos")} className="@2xl:col-span-12" />
        <TopicPanel {...topic("inflacion")} title="Inflación" empty="Faltan datos del IPC para mostrar.">
          <InflationPanelChart series={series} />
        </TopicPanel>
        <TopicPanel {...topic("reservas")} title="Reservas: compras del BCRA" empty="Faltan las compras del BCRA.">
          <PurchasesPanelChart series={series} />
        </TopicPanel>
        <TopicPanel {...topic("liquidez")} title="Liquidez" empty="Falta el saldo de los bancos en el BCRA.">
          <PesosPanelChart series={series} />
        </TopicPanel>
        <TopicPanel {...topic("riesgo")} title="Riesgo país" empty="Falta el riesgo país.">
          <RiskPanelChart series={series} liveBps={liveRisk?.bps ?? null} liveDate={session} />
        </TopicPanel>
        <TopicPanel {...topic("comercio")} title="Balanza comercial" empty="Faltan datos del INDEC para mostrar la balanza.">
          <TradePanelChart series={series} />
        </TopicPanel>
        <TopicPanel {...topic("actividad")} title="Actividad (EMAE)" empty="Faltan datos del INDEC para mostrar la actividad.">
          <ActivityPanelChart series={series} />
        </TopicPanel>
      </div>
    </section>
  );
}

function Header(props: OverviewPanelProps) {
  return (
    <div className="mb-2.5 flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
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
