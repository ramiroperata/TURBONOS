"use client";

import { VENUES } from "@/engine/calendar/marketStatus";
import { CONFIRMATION_LABEL, longDay, Panel, shortDay, STATUS_COLOR, STATUS_LABEL, VENUE_LABEL, VENUE_STATE } from "@/components/calendar/calendarParts";
import { SourceLink } from "@/components/SourceLink";
import type { DayStatus } from "@/types/calendar";

const answer = (value: boolean | null) => (value === null ? "Sin confirmar" : value ? "Sí" : "No");

/** Qué se puede hacer ese día y por qué, con cada infraestructura por separado. */
export function DayCard({ status, isToday }: { status: DayStatus; isToday: boolean }) {
  const { settlement } = status;
  const isWeekend = status.kind === "FIN_DE_SEMANA";
  const rows = [
    { label: "Negociar y concertar", value: `${answer(status.canTrade)}${status.restrictedHours ? `, ${status.restrictedHours}` : ""}` },
    { label: "Liquidar", value: answer(status.canSettle) },
    ...(settlement
      ? [
          { label: "Contado inmediato", value: settlement.ci ? "liquida ese mismo día" : "no hay" },
          { label: "Lo concertado a 24 hs", value: settlement.h24 ? `liquida el ${shortDay(settlement.h24)}` : "liquidación sin confirmar" },
        ]
      : []),
  ];
  return (
    <Panel>
      <p className="text-[0.8125rem] text-[var(--ink-secondary)]">
        {isToday ? "Hoy, " : ""}
        {isToday ? longDay(status.date).toLowerCase() : longDay(status.date)}
      </p>
      <h3 className="mt-0.5 flex flex-wrap items-center gap-x-2 text-lg font-semibold leading-snug text-[var(--ink-primary)]">
        <span aria-hidden className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ backgroundColor: STATUS_COLOR[status.kind] }} />
        {STATUS_LABEL[status.kind]}
        {status.reason && <span className="font-normal text-[var(--ink-secondary)]">· {status.reason}</span>}
      </h3>
      {!isWeekend && (
        <>
          <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-2.5 text-sm sm:grid-cols-4">
            {rows.map(({ label, value }) => (
              <div key={label}>
                <dt className="text-[0.8125rem] leading-snug text-[var(--ink-secondary)]">{label}</dt>
                <dd className="font-medium text-[var(--ink-primary)]">{value}</dd>
              </div>
            ))}
          </dl>
          {status.delayed.length > 0 && (
            <p className="mt-3 rounded-lg bg-[var(--signal-warn-soft)] px-2.5 py-1.5 text-[0.8125rem] leading-snug text-[var(--ink-primary)]">
              Lo concertado a 24 hs el {status.delayed.map((d) => shortDay(d.tradeDate)).join(" y el ")} liquida recién el {shortDay(status.delayed[0].settles)}.
            </p>
          )}
          <ul className="mt-3 grid gap-x-6 border-t border-[var(--border-hairline)] pt-1.5 sm:grid-cols-2">
            {VENUES.map((venue) => {
              const v = status.venues[venue];
              const state = VENUE_STATE[v.state];
              return (
                <li key={venue} className="py-1.5 text-[0.8125rem] leading-snug">
                  <p className="relative pl-4 text-[var(--ink-primary)]">
                    <span aria-hidden className="absolute left-0 top-1.5 h-2 w-2 rounded-full" style={{ backgroundColor: state.color }} />
                    <span className="font-medium">{VENUE_LABEL[venue]}:</span> {(v.hours ?? state.label).toLowerCase().replace("mep", "MEP")}
                  </p>
                  <p className="pl-4 text-[var(--ink-secondary)]">
                    {v.note && `${v.note} `}
                    {v.confirmation !== "CONFIRMADO" && v.state !== "PENDIENTE" && `${CONFIRMATION_LABEL[v.confirmation]}. `}
                    <SourceLink {...v.source} />
                  </p>
                </li>
              );
            })}
          </ul>
        </>
      )}
      {isWeekend && <p className="mt-2 text-sm text-[var(--ink-secondary)]">No hay rueda ni liquidación.</p>}
    </Panel>
  );
}
