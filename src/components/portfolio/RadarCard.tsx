"use client";

import { useMemo, useState } from "react";
import { isTotalKnown } from "@/engine/portfolio/book";
import { buildRadarEvents, type RadarEvent } from "@/engine/portfolio/radar";
import { formatMoney, formatPct } from "@/lib/format";
import { corporateActionsOf } from "@/lib/equity/catalog";
import { formatDayMonth } from "@/lib/macro/formatMacro";
import type { CalendarResponse } from "@/types/calendar";
import type { CorporateUpcomingItem } from "@/types/corporateRadar";
import type { PortfolioTabProps } from "./context";
import { Card, EmptyChart, Segmented } from "./ui";

const HORIZONS = [
  { value: "30", label: "30 días" },
  { value: "90", label: "90 días" },
] as const;
type Horizon = (typeof HORIZONS)[number]["value"];

const EVENTS_SHOWN = 6;
const NAMES_SHOWN = 4;
const NO_UPCOMING: readonly CorporateUpcomingItem[] = [];

const namesOf = (list: readonly string[]) =>
  list.length > NAMES_SHOWN ? `${list.slice(0, NAMES_SHOWN).join(", ")} y ${list.length - NAMES_SHOWN} más` : list.join(", ");

const LINK = "underline decoration-[var(--border-strong)] underline-offset-4 hover:text-[var(--ink-primary)]";

function EventRow({ event: e, isTotalKnown }: { event: RadarEvent; isTotalKnown: boolean }) {
  const weight = e.weightPct === null ? "sin precio" : isTotalKnown ? `${formatPct(e.weightPct, 1)} de la cartera` : "";
  const showTouched = e.kind === "calendar" || e.kind === "balance";
  return (
    <li className="flex gap-3 py-2 text-[0.8125rem]">
      <span className="w-14 shrink-0 font-mono tabular-nums text-[var(--ink-secondary)]">
        {formatDayMonth(e.date)}
        {e.time && <span className="block text-xs">{e.time}</span>}
      </span>
      <div className="min-w-0 flex-1">
        <p className="flex flex-wrap items-baseline justify-between gap-x-3">
          <span className="font-medium text-[var(--ink-primary)]">
            {e.title}
            {e.isTentative && <span className="font-normal text-[var(--ink-secondary)]"> · fecha sin confirmar</span>}
          </span>
          {e.amount && (
            <span className="font-mono tabular-nums text-[var(--ink-primary)]">{formatMoney(e.amount.value, e.amount.currency, false, e.amount.currency === "USD" ? 2 : 0)}</span>
          )}
        </p>
        {e.note && <p className="text-xs leading-snug text-[var(--ink-secondary)]">{e.note}</p>}
        <p className="text-xs leading-snug text-[var(--ink-secondary)]">
          {showTouched && `Toca a ${namesOf(e.symbols)}${weight ? ": " : ""}`}
          {weight}
          {e.source && (
            <>
              {(weight || showTouched) && " · "}
              {e.source.url ? (
                <a href={e.source.url} target="_blank" rel="noreferrer" className={LINK}>
                  {e.source.name}
                </a>
              ) : (
                e.source.name
              )}
            </>
          )}
        </p>
      </div>
    </li>
  );
}

/** Qué viene para lo que se tiene. */
export function RadarCard({
  book,
  catalog,
  todayISO,
  corporateUpcoming = NO_UPCOMING,
  calendar,
  failed,
  hiddenIds,
}: Pick<PortfolioTabProps, "book" | "catalog"> & {
  todayISO: string;
  corporateUpcoming?: readonly CorporateUpcomingItem[];
  /** null mientras no llega. */
  calendar: CalendarResponse | null;
  failed: boolean;
  /** Eventos del calendario que ya muestra la tarjeta de arriba. */
  hiddenIds: ReadonlySet<string>;
}) {
  const [horizon, setHorizon] = useState<Horizon>("30");
  const [showAll, setShowAll] = useState(false);
  const isKnown = isTotalKnown(book);
  const calendarEvents = useMemo(() => (calendar?.events ?? []).filter((e) => !hiddenIds.has(e.id)), [calendar, hiddenIds]);

  const events = useMemo(
    () =>
      buildRadarEvents({
        book,
        catalog,
        events: calendarEvents,
        actionsOf: corporateActionsOf,
        corporateUpcoming,
        todayISO,
        days: Number(horizon),
      }),
    [book, catalog, calendarEvents, corporateUpcoming, todayISO, horizon]
  );

  return (
    <Card
      id="pf-radar"
      title="Lo que viene"
      note="Cobros, vencimientos, balances, dividendos y fechas que tocan a lo que tenés."
      controls={<Segmented<Horizon> label="Hasta cuándo mirar" options={HORIZONS} value={horizon} onChange={setHorizon} />}
    >
      {!calendar && (
        <p role="status" className="mt-1 text-xs text-[var(--ink-secondary)]">
          {failed ? "No llegó el calendario: faltan los feriados, los balances y los datos macro." : "Cargando el calendario…"}
        </p>
      )}
      {events.length > 0 ? (
        <ul className="divide-y divide-[var(--border-hairline)]">
          {(showAll ? events : events.slice(0, EVENTS_SHOWN)).map((e) => (
            <EventRow key={e.id} event={e} isTotalKnown={isKnown} />
          ))}
        </ul>
      ) : (
        calendar && <EmptyChart text={`Nada con fecha conocida en los próximos ${horizon} días.`} />
      )}
      {events.length > EVENTS_SHOWN && (
        <button
          type="button"
          onClick={() => setShowAll((v) => !v)}
          className={`inline-flex min-h-8 cursor-pointer items-center text-[0.8125rem] text-[var(--ink-secondary)] ${LINK}`}
        >
          {showAll ? "Ver menos" : `Ver los ${events.length}`}
        </button>
      )}
    </Card>
  );
}
