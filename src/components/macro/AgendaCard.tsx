"use client";

import { useState } from "react";
import { agendaIssue, AgendaTable, auctionGap, ExchangeNote, LINK } from "@/components/macro/AgendaTable";
import { EmptyChart, MacroCard, Segmented } from "@/components/macro/parts";
import { CALENDAR_PAGES, indecCalendarUrl } from "@/data/macro/releases";
import cronograma from "@/data/macro/treasury_calendar.json";
import usdStock from "@/data/outstanding_usd.json";
import arsStock from "@/data/outstanding_ars.json";
import type { AgendaRow } from "@/engine/macro/agendaRows";
import { formatDateAR } from "@/lib/format";
import type { MacroCalendar, MacroPoint } from "@/types/macro";
import { HowItWorks } from "@/components/macro/TrendBlock";

type Filter = "todo" | "datos" | "deuda" | "feriados";
const FILTERS: ReadonlyArray<{ value: Filter; label: string }> = [
  { value: "todo", label: "Todo" },
  { value: "datos", label: "Datos" },
  { value: "deuda", label: "Deuda" },
  { value: "feriados", label: "Feriados" },
];
const KINDS: Readonly<Record<Filter, ReadonlyArray<AgendaRow["kind"]>>> = {
  todo: ["dato", "licitacion", "pago", "feriado"],
  datos: ["dato"],
  deuda: ["licitacion", "pago"],
  feriados: ["feriado"],
};

export function AgendaCard({
  rows,
  calendar,
  todayISO,
  untilISO,
  awaiting,
  treasuryUsd,
  onOpenImpact,
  className,
}: {
  rows: readonly AgendaRow[];
  calendar: MacroCalendar;
  todayISO: string;
  /** Hasta dónde llega la lista. */
  untilISO: string;
  /** Títulos de la lista a los que les falta sumar un canje con el BCRA. */
  awaiting: readonly string[];
  /** Dólares del Tesoro en el BCRA. */
  treasuryUsd: MacroPoint | null;
  onOpenImpact: () => void;
  className?: string;
}) {
  const [filter, setFilter] = useState<Filter>("todo");
  const [showAll, setShowAll] = useState(false);
  const picked = rows.filter((row) => KINDS[filter].includes(row.kind));
  const others = picked.filter((row) => !row.main).length;
  const gap = auctionGap(calendar, untilISO);
  const shows = (kind: AgendaRow["kind"]) => KINDS[filter].includes(kind);
  const { bcra: bcraUntil, hacienda: haciendaUntil } = calendar.coverage;
  return (
    <MacroCard
      id="macro-agenda"
      title="Agenda"
      note={`Datos, licitaciones, pagos y feriados hasta el ${formatDateAR(untilISO)}. Hora de Buenos Aires.`}
      controls={
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={onOpenImpact}
            className="inline-flex min-h-8 cursor-pointer items-center rounded-lg border border-[var(--border-hairline)] px-2.5 text-[0.8125rem] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
          >
            Qué bonos mueve cada dato
          </button>
          <Segmented label="Qué mostrar en la agenda" value={filter} onChange={setFilter} options={FILTERS} />
        </div>
      }
      issue={agendaIssue(calendar)}
      className={className}
    >
      {picked.length === 0 ? (
        <EmptyChart text="No hay nada con fecha hasta fin del mes que viene." />
      ) : (
        <AgendaTable rows={picked.filter((row) => showAll || row.main)} todayISO={todayISO} treasuryUsd={treasuryUsd} size="completa" />
      )}
      {others > 0 && (
        <button
          type="button"
          onClick={() => setShowAll((v) => !v)}
          className="mt-2 inline-flex min-h-8 cursor-pointer items-center self-start text-[0.8125rem] text-[var(--ink-secondary)] underline decoration-[var(--border-strong)] underline-offset-4 hover:text-[var(--ink-primary)]"
        >
          {showAll ? "Ver sólo lo principal" : `Ver ${others} más: ${filter === "datos" ? "salarios, industria, mayoristas y otros" : filter === "deuda" ? "pagos chicos" : "datos secundarios y pagos chicos"}`}
        </button>
      )}
      <div className="mt-auto space-y-1.5 pt-3 text-[0.8125rem] empty:hidden leading-snug text-[var(--ink-secondary)]">
        {gap && shows("licitacion") && (
          <p>
            {gap}: la próxima aparece cuando el Tesoro publica el <Source href={cronograma.sourceUrl}>cronograma</Source> nuevo o el{" "}
            <Source href={CALENDAR_PAGES.tesoro}>llamado</Source>, unos dos días hábiles antes.
          </p>
        )}
        {shows("dato") && (
          <HowItWorks>
            REM es la mediana de la última encuesta; en la balanza comercial, la de exportaciones menos la de importaciones. Bonos, la inflación que
            descuentan los precios. Fechas del <Source href={indecCalendarUrl(untilISO.slice(0, 7))}>INDEC</Source>, de{" "}
            <Source href={CALENDAR_PAGES.hacienda}>Hacienda</Source>
            {haciendaUntil !== null && haciendaUntil < todayISO && ", que todavía no anunció la del próximo resultado fiscal,"} y del{" "}
            <Source href={CALENDAR_PAGES.bcra}>BCRA</Source>
            {bcraUntil !== null && bcraUntil < untilISO && `, que todavía no anunció las suyas después del ${formatDateAR(bcraUntil)}, tampoco la del próximo REM`}.
          </HowItWorks>
        )}
        {shows("pago") && (
          <HowItWorks>
            Pagos: capital e intereses de todo lo que hay en circulación según la <Source href={CALENDAR_PAGES.tesoro}>Secretaría de Finanzas</Source>,
            también lo que tienen el BCRA y otros organismos, al {formatDateAR(arsStock._metadata.through)} en pesos y al{" "}
            {formatDateAR(usdStock._metadata.sources.tesoro.asOf)} en dólares. Sin los Globales en euros ni los organismos internacionales.
            <ExchangeNote tickers={awaiting} /> ≈ es
            estimado: falta publicar el CER, la TAMAR o el dólar de ese pago.
          </HowItWorks>
        )}
        {shows("feriado") && <HowItWorks>Días sin rueda: feriados nacionales, los bancarios del BCRA y el calendario de BYMA.</HowItWorks>}
      </div>
    </MacroCard>
  );
}

function Source({ href, children }: { href: string; children: string }) {
  return (
    <a href={href} target="_blank" rel="noreferrer" className={LINK}>
      {children}
    </a>
  );
}
