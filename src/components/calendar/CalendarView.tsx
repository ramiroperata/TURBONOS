"use client";

import { useMemo, useState } from "react";
import { CalendarPlus, ChevronLeft, ChevronRight, TriangleAlert } from "lucide-react";
import { CalendarFiltersBar } from "@/components/calendar/CalendarFiltersBar";
import { EventList, MonthGrid, WeekGrid, YearGrid } from "@/components/calendar/calendarGrids";
import { longDay, monthTitle, Panel, shortDay } from "@/components/calendar/calendarParts";
import { readPlace, writePlace, type CalendarMode, type CalendarPlace } from "@/components/calendar/calendarUrl";
import { DayCard } from "@/components/calendar/DayCard";
import { EventDialog } from "@/components/calendar/EventDialog";
import { buildPaymentEvents } from "@/components/calendar/paymentEvents";
import { SourcesPanel } from "@/components/calendar/SourcesPanel";
import { useCalendar } from "@/components/calendar/useCalendar";
import { Segmented } from "@/components/macro/parts";
import { addDays, lastDayOfMonth, mondayOf } from "@/engine/calendar/dates";
import { sortEvents, type Range } from "@/engine/calendar/events";
import { eventsOn, filterEvents, NO_FILTERS } from "@/engine/calendar/filters";
import { buildHighlights } from "@/engine/calendar/highlights";
import { buildCalendarIcs } from "@/engine/calendar/ics";
import { findNewHolidays, getDayStatus } from "@/engine/calendar/marketStatus";
import type { CalendarResponse } from "@/types/calendar";
import type { BondCatalogItem, BondValuation, CorporateBondItem } from "@/types/turbonos";

const MODES: ReadonlyArray<{ value: CalendarMode; label: string }> = [
  { value: "proximos", label: "Próximos" },
  { value: "dia", label: "Día" },
  { value: "semana", label: "Semana" },
  { value: "mes", label: "Mes" },
  { value: "ano", label: "Año" },
];

const UPCOMING_DAYS = 30;

interface CalendarViewProps {
  todayISO: string;
  valuations: readonly BondValuation[];
  catalog: readonly BondCatalogItem[];
  corporates: readonly CorporateBondItem[];
  onSelectBond: (ticker: string) => void;
}

export function CalendarView(props: CalendarViewProps) {
  const { calendar, failed, refresh } = useCalendar();
  if (calendar) return <CalendarBoard {...props} calendar={calendar} failed={failed} />;
  if (!failed) return <div aria-busy="true" aria-label="Cargando el calendario" className="h-96 motion-safe:animate-pulse rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-panel)]" />;
  return (
    <Panel>
      <h2 className="text-lg font-medium text-[var(--ink-primary)]">No se pudo cargar el calendario</h2>
      <button type="button" onClick={() => void refresh()} className="accent-solid mt-4 min-h-9 cursor-pointer rounded-lg px-4 text-sm font-semibold">
        Probar de nuevo
      </button>
    </Panel>
  );
}

const shiftMonths = (iso: string, n: number) => {
  const month = new Date(Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1 + n, 1)).toISOString().slice(0, 7);
  const last = lastDayOfMonth(month);
  const same = `${month}-${iso.slice(8)}`;
  return same > last ? last : same;
};

const STEP: Readonly<Record<CalendarMode, (iso: string, n: number) => string>> = {
  proximos: (iso, n) => addDays(iso, n * UPCOMING_DAYS),
  dia: addDays,
  semana: (iso, n) => addDays(iso, 7 * n),
  mes: shiftMonths,
  ano: (iso, n) => shiftMonths(iso, 12 * n),
};
const STEP_NAME: Readonly<Record<CalendarMode, string>> = { proximos: "30 días", dia: "Día", semana: "Semana", mes: "Mes", ano: "Año" };

function periodTitle(mode: CalendarMode, date: string): string {
  switch (mode) {
    case "proximos":
      return `Del ${shortDay(date)} al ${shortDay(addDays(date, UPCOMING_DAYS - 1))}`;
    case "dia":
      return longDay(date);
    case "semana":
      return `Semana del ${shortDay(mondayOf(date))}`;
    case "mes":
      return monthTitle(date);
    case "ano":
      return date.slice(0, 4);
  }
}

/** Primer y último día que se ven: es también lo que se exporta. */
function periodRange(mode: CalendarMode, date: string): Range {
  switch (mode) {
    case "proximos":
      return { from: date, until: addDays(date, UPCOMING_DAYS - 1) };
    case "dia":
      return { from: date, until: date };
    case "semana":
      return { from: mondayOf(date), until: addDays(mondayOf(date), 6) };
    case "mes":
      return { from: `${date.slice(0, 7)}-01`, until: lastDayOfMonth(date.slice(0, 7)) };
    case "ano":
      return { from: `${date.slice(0, 4)}-01-01`, until: `${date.slice(0, 4)}-12-31` };
  }
}

function CalendarBoard({ todayISO, valuations, catalog, corporates, onSelectBond, calendar, failed }: CalendarViewProps & { calendar: CalendarResponse; failed: boolean }) {
  const [place, setPlace] = useState<CalendarPlace>(() => readPlace(new URLSearchParams(window.location.search)));
  const [filters, setFilters] = useState(NO_FILTERS);
  const [areSourcesOpen, setAreSourcesOpen] = useState(false);

  // El calendario cubre este año y el que viene.
  const range = useMemo<Range>(() => ({ from: `${todayISO.slice(0, 4)}-01-01`, until: `${Number(todayISO.slice(0, 4)) + 1}-12-31` }), [todayISO]);
  const clamp = (iso: string) => (iso < range.from ? range.from : iso > range.until ? range.until : iso);
  const date = clamp(place.date ?? todayISO);
  const { mode } = place;

  const go = (patch: Partial<CalendarPlace>) => {
    const next = { ...place, ...patch };
    if (next.date === todayISO) next.date = null;
    setPlace(next);
    const url = new URL(window.location.href);
    writePlace(url.searchParams, next);
    window.history.replaceState(window.history.state, "", url);
  };

  const added = useMemo(() => findNewHolidays(calendar.holidays.days), [calendar.holidays.days]);
  const events = useMemo(
    () => sortEvents([...calendar.events, ...buildPaymentEvents({ valuations, catalog, corporates, range, added, todayISO })]),
    [calendar.events, valuations, catalog, corporates, range, added, todayISO]
  );
  const { next, critical } = useMemo(() => buildHighlights(events, todayISO), [events, todayISO]);
  const filtered = useMemo(() => filterEvents(events, filters), [events, filters]);

  const period = periodRange(mode, date);
  const inPeriod = filtered.filter((e) => (e.endDate ?? e.date) >= period.from && e.date <= period.until);
  const open = place.eventId ? (events.find((e) => e.id === place.eventId) ?? null) : null;
  const down = calendar.sources.filter((s) => s.ok === false);
  const canStep = (n: number) => clamp(STEP[mode](date, n)) !== date;

  const openEvent = (eventId: string) => go({ eventId });
  const openDay = (iso: string) => go({ mode: "dia", date: clamp(iso) });
  const exportIcs = () => {
    const url = URL.createObjectURL(new Blob([buildCalendarIcs(inPeriod, new Date())], { type: "text/calendar;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = `turbonos-calendario-${period.from}.ics`;
    link.click();
    URL.revokeObjectURL(url);
  };

  const grid = { date, todayISO, events: inPeriod, added, onOpenEvent: openEvent, onOpenDay: openDay };
  const iconButton =
    "flex h-9 w-9 cursor-pointer items-center justify-center rounded-lg border border-[var(--border-hairline)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] disabled:cursor-default disabled:opacity-40";

  return (
    <div className="grid min-w-0 gap-4">
      {(failed || down.length > 0) && (
        <p className="flex items-start gap-2 rounded-lg bg-[var(--signal-warn-soft)] px-3 py-2 text-[0.8125rem] leading-snug text-[var(--ink-primary)]">
          <TriangleAlert aria-hidden className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--signal-warn)]" />
          <span>
            {failed
              ? "No se pudo actualizar: se muestra lo último que se cargó."
              : `No ${down.length > 1 ? "respondieron" : "respondió"}: ${down.map((s) => s.name.split(",")[0]).join(", ")}. Sus fechas son las últimas guardadas y pueden haber cambiado.`}{" "}
            <button type="button" onClick={() => setAreSourcesOpen(true)} className="cursor-pointer underline underline-offset-4">
              Ver las fuentes
            </button>
          </span>
        </p>
      )}

      <div className="grid gap-4 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <DayCard status={getDayStatus(date, added)} isToday={date === todayISO} />
        <Panel>
          <h3 className="text-[0.9375rem] font-semibold text-[var(--ink-primary)]">Lo que viene</h3>
          <ul className="mt-1.5 divide-y divide-[var(--border-hairline)]">
            {next.map(({ key, label, event }) => (
              <li key={key}>
                {event ? (
                  <button type="button" onClick={() => openEvent(event.id)} className="flex w-full cursor-pointer items-baseline justify-between gap-3 rounded py-2 text-left hover:bg-[var(--surface-hover)]">
                    <span className="min-w-0">
                      <span className="block text-[0.8125rem] text-[var(--ink-secondary)]">{label}</span>
                      <span className="block text-sm leading-snug text-[var(--ink-primary)]">{event.title}</span>
                    </span>
                    <span className="shrink-0 text-right font-mono text-[0.8125rem] tabular-nums text-[var(--ink-primary)]">
                      {shortDay(event.date)}
                      {event.time && <span className="block text-[var(--ink-secondary)]">{event.time}</span>}
                    </span>
                  </button>
                ) : (
                  <p className="py-2 text-sm text-[var(--ink-primary)]">
                    <span className="block text-[0.8125rem] text-[var(--ink-secondary)]">{label}</span>
                    {key === "licitacion" ? "Todavía no hay fecha publicada." : "Sin fecha conocida."}
                  </p>
                )}
              </li>
            ))}
          </ul>
          <h4 className="mt-3 text-[0.8125rem] text-[var(--ink-secondary)]">De importancia crítica en los próximos 30 días</h4>
          {critical.length === 0 ? (
            <p className="text-sm text-[var(--ink-primary)]">Ninguno.</p>
          ) : (
            <ul className="mt-1 grid gap-1">
              {critical.map((e) => (
                <li key={e.id}>
                  <button type="button" onClick={() => openEvent(e.id)} className="flex w-full cursor-pointer items-baseline gap-2 text-left text-sm text-[var(--ink-primary)] hover:underline">
                    <span className="shrink-0 font-mono text-[0.8125rem] tabular-nums text-[var(--signal-neg)]">{shortDay(e.date)}</span>
                    {e.title}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </Panel>
      </div>

      <Panel>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <Segmented label="Vista del calendario" options={MODES} value={mode} onChange={(value) => go({ mode: value })} />
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" aria-label={`${STEP_NAME[mode]} anterior`} disabled={!canStep(-1)} onClick={() => go({ date: clamp(STEP[mode](date, -1)) })} className={iconButton}>
              <ChevronLeft aria-hidden className="h-4 w-4" />
            </button>
            <h3 aria-live="polite" className="min-w-40 text-center text-[0.9375rem] font-semibold text-[var(--ink-primary)]">
              {periodTitle(mode, date)}
            </h3>
            <button type="button" aria-label={`${STEP_NAME[mode]} siguiente`} disabled={!canStep(1)} onClick={() => go({ date: clamp(STEP[mode](date, 1)) })} className={iconButton}>
              <ChevronRight aria-hidden className="h-4 w-4" />
            </button>
            {date !== todayISO && (
              <button type="button" onClick={() => go({ date: null })} className="min-h-9 cursor-pointer rounded-lg border border-[var(--border-hairline)] px-3 text-[0.8125rem] text-[var(--ink-primary)] hover:bg-[var(--surface-hover)]">
                Hoy
              </button>
            )}
            <button
              type="button"
              onClick={exportIcs}
              disabled={inPeriod.length === 0}
              title="Descarga lo que estás viendo, con los filtros puestos, para importar en Google Calendar, Outlook o Apple"
              className="inline-flex min-h-9 cursor-pointer items-center gap-1.5 rounded-lg border border-[var(--border-hairline)] px-3 text-[0.8125rem] text-[var(--ink-primary)] hover:bg-[var(--surface-hover)] disabled:cursor-default disabled:opacity-40"
            >
              <CalendarPlus aria-hidden className="h-4 w-4" />
              Exportar .ics
            </button>
          </div>
        </div>
        <div className="mt-3 border-t border-[var(--border-hairline)] pt-3">
          <CalendarFiltersBar events={events} filters={filters} onChange={setFilters} />
        </div>
        <p className="mb-2 mt-3 text-[0.8125rem] text-[var(--ink-secondary)]" role="status">
          {inPeriod.length === 0 ? "Ningún evento con estos filtros en este período." : inPeriod.length === 1 ? "1 evento" : `${inPeriod.length} eventos`}. Horas de Buenos Aires; “—” es sin hora informada.
        </p>
        {mode === "proximos" && <EventList {...grid} />}
        {mode === "dia" && <EventList {...grid} events={eventsOn(inPeriod, date).map((e) => (e.date < date ? { ...e, date } : e))} />}
        {mode === "semana" && <WeekGrid {...grid} />}
        {mode === "mes" && <MonthGrid {...grid} />}
        {mode === "ano" && <YearGrid {...grid} />}
      </Panel>

      <Panel>
        <button type="button" aria-expanded={areSourcesOpen} onClick={() => setAreSourcesOpen(!areSourcesOpen)} className="flex w-full cursor-pointer items-center justify-between text-left text-sm text-[var(--ink-primary)]">
          Fuentes, última consulta y horarios
          <ChevronRight aria-hidden className={`h-4 w-4 text-[var(--ink-secondary)] transition-transform ${areSourcesOpen ? "rotate-90" : ""}`} />
        </button>
        {areSourcesOpen && (
          <div className="mt-4">
            <SourcesPanel sources={calendar.sources} tracking={calendar.tracking} />
          </div>
        )}
      </Panel>

      {open && (
        <EventDialog
          key={open.id}
          event={open}
          onClose={() => go({ eventId: null })}
          onSelectTicker={(ticker) => {
            go({ eventId: null });
            onSelectBond(ticker);
          }}
        />
      )}
    </div>
  );
}
