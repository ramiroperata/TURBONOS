"use client";

import { useMemo, useState, type ReactNode } from "react";
import { buildRadarEvents, evaluateRules, RULE_LIMITS, type RadarEvent, type RuleHit, type RuleId, type RuleReading } from "@/engine/portfolio/radar";
import { tagHoldings } from "@/engine/portfolio/allocation";
import { formatMoney, formatNumberAR, formatPct } from "@/lib/format";
import { corporateActionsOf } from "@/lib/equity/catalog";
import { formatDayMonth } from "@/lib/macro/formatMacro";
import { allocationReference } from "@/lib/portfolio/allocationReference";
import { companyOf } from "@/lib/portfolio/assetInfo";
import { groupMember } from "@/lib/portfolio/ownership";
import type { CalendarEvent } from "@/types/calendar";
import type { PortfolioTabProps } from "./context";
import { useCalendar } from "../calendar/useCalendar";
import { Card, EmptyChart, Segmented } from "./ui";

const HORIZONS = [
  { value: "30", label: "30 días" },
  { value: "90", label: "90 días" },
] as const;
type Horizon = (typeof HORIZONS)[number]["value"];

const EVENTS_SHOWN = 6;
const NAMES_SHOWN = 4;
const NO_EVENTS: readonly CalendarEvent[] = [];

const namesOf = (list: readonly string[]) =>
  list.length > NAMES_SHOWN ? `${list.slice(0, NAMES_SHOWN).join(", ")} y ${list.length - NAMES_SHOWN} más` : list.join(", ");

const LINK = "underline decoration-[var(--border-strong)] underline-offset-4 hover:text-[var(--ink-primary)]";

const pendingOf = (company: string) => {
  const member = groupMember(company);
  return member?.pending ? { text: member.pending, url: member.url } : null;
};

const RULES: Readonly<Record<RuleId, { title: string; limit: string; hit: (h: RuleHit) => ReactNode }>> = {
  group: {
    title: "Mucho en un mismo grupo económico",
    limit: `más del ${RULE_LIMITS.groupPct}% de la cartera`,
    hit: (h) => `${h.label}: ${formatPct(h.value, 1)}`,
  },
  position: {
    title: "Mucho en un solo papel",
    limit: `más del ${RULE_LIMITS.positionPct}% de la cartera`,
    hit: (h) => `${h.label}: ${formatPct(h.value, 1)}`,
  },
  payments: {
    title: "Mucho para reinvertir",
    limit: `cobros de más del ${RULE_LIMITS.paymentsPct}% de la cartera en ${RULE_LIMITS.paymentDays} días`,
    hit: (h) => `${h.label}: ${formatPct(h.value, 1)}`,
  },
  exit: {
    title: "Difícil de vender",
    limit: `más de ${RULE_LIMITS.exitSessions} ruedas tomando el ${RULE_LIMITS.volumeSharePct}% de lo operado`,
    hit: (h) => `${h.label}: ${formatNumberAR(h.value ?? 0, 1)} ruedas`,
  },
  move: {
    title: "Movimiento fuera de lo común",
    limit: `la última variación supera ${RULE_LIMITS.moveSigmas} desvíos de sus ${RULE_LIMITS.moveSessions} ruedas anteriores`,
    hit: (h) => `${h.label}: ${formatPct(h.value, 1, true)}, ${formatNumberAR(h.sigmas ?? 0, 1)} desvíos`,
  },
  control: {
    title: "Cambio de control pendiente",
    limit: "una venta firmada que no cerró, de una empresa que tenés",
    hit: (h) => (
      <>
        {h.label}: {h.text}{" "}
        {h.url && (
          <a href={h.url} target="_blank" rel="noreferrer" className={LINK}>
            Fuente
          </a>
        )}
      </>
    ),
  },
};

function EventRow({ event: e }: { event: RadarEvent }) {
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
          {e.kind === "calendar" && `Toca a ${namesOf(e.symbols)}: `}
          {e.weightPct === null ? "sin precio" : `${formatPct(e.weightPct, 1)} de la cartera`}
          {e.source && (
            <>
              {" · "}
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

function RuleRow({ rule }: { rule: RuleReading }) {
  const { title, limit, hit } = RULES[rule.id];
  const isMet = rule.hits.length > 0;
  const status = isMet ? "Se cumple" : rule.unread.length > 0 ? "Sin revisar del todo" : "No se cumple";
  return (
    <li className="py-2 text-[0.8125rem]">
      <p className="flex flex-wrap items-baseline justify-between gap-x-3">
        <span className="font-medium text-[var(--ink-primary)]">{title}</span>
        <span className={isMet ? "font-medium text-[var(--signal-warn)]" : "text-[var(--ink-secondary)]"}>{status}</span>
      </p>
      <p className="text-xs leading-snug text-[var(--ink-secondary)]">Regla: {limit}.</p>
      {isMet && (
        <ul className="mt-1 space-y-0.5 text-[var(--ink-primary)]">
          {rule.hits.map((h) => (
            <li key={h.label}>{hit(h)}</li>
          ))}
        </ul>
      )}
      {rule.unread.length > 0 && <p className="mt-0.5 text-xs leading-snug text-[var(--ink-secondary)]">Sin datos para revisar: {namesOf(rule.unread)}.</p>}
    </li>
  );
}

/** Qué viene para lo que se tiene, y qué reglas fijas se cumplen hoy. */
export function RadarCard({ book, history, catalog, todayISO }: Pick<PortfolioTabProps, "book" | "history" | "catalog"> & { todayISO: string }) {
  const [horizon, setHorizon] = useState<Horizon>("30");
  const [showAll, setShowAll] = useState(false);
  const { calendar, failed } = useCalendar();
  const calendarEvents = calendar?.events ?? NO_EVENTS;

  const events = useMemo(
    () => buildRadarEvents({ book, catalog, events: calendarEvents, actionsOf: corporateActionsOf, todayISO, days: Number(horizon) }),
    [book, catalog, calendarEvents, todayISO, horizon]
  );
  const rules = useMemo(
    () => evaluateRules({ book, rows: tagHoldings(book.holdings, allocationReference(catalog, book.dateISO)), panel: history.panel, companyOf, pendingOf, todayISO }),
    [book, catalog, history.panel, todayISO]
  );

  return (
    <Card
      id="pf-radar"
      title="Radar"
      note="Lo que viene para lo que tenés y las reglas que se cumplen hoy. Son fechas y umbrales fijos, no recomendaciones."
      controls={<Segmented<Horizon> label="Hasta cuándo mirar" options={HORIZONS} value={horizon} onChange={setHorizon} />}
    >
      <div className="grid gap-x-8 gap-y-5 lg:grid-cols-2">
        <section aria-labelledby="pf-radar-eventos" className="min-w-0">
          <h4 id="pf-radar-eventos" className="text-[0.8125rem] font-semibold text-[var(--ink-primary)]">
            Lo que viene
          </h4>
          {!calendar && (
            <p role="status" className="mt-1 text-xs text-[var(--ink-secondary)]">
              {failed ? "No llegó el calendario: faltan los feriados, los balances y los datos macro." : "Cargando el calendario…"}
            </p>
          )}
          {events.length > 0 ? (
            <ul className="divide-y divide-[var(--border-hairline)]">
              {(showAll ? events : events.slice(0, EVENTS_SHOWN)).map((e) => (
                <EventRow key={e.id} event={e} />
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
        </section>
        <section aria-labelledby="pf-radar-reglas" className="min-w-0">
          <h4 id="pf-radar-reglas" className="text-[0.8125rem] font-semibold text-[var(--ink-primary)]">
            Reglas
          </h4>
          <ul className="divide-y divide-[var(--border-hairline)]">
            {rules.map((r) => (
              <RuleRow key={r.id} rule={r} />
            ))}
          </ul>
        </section>
      </div>
    </Card>
  );
}
