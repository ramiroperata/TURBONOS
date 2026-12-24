"use client";

import { addDays, dayRange, isWeekend, lastDayOfMonth, mondayOf } from "@/engine/calendar/dates";
import { eventsOn } from "@/engine/calendar/filters";
import { impactRank } from "@/engine/calendar/impact";
import { getDayStatus, type NewHolidays } from "@/engine/calendar/marketStatus";
import { CATEGORY_STYLE, EventRow, longDay, monthName, shortDay, STATUS_COLOR, STATUS_LABEL, STATUS_SHORT } from "@/components/calendar/calendarParts";
import type { CalendarEvent, DayStatusKind } from "@/types/calendar";

interface GridProps {
  /** Día elegido: define la semana, el mes o el año que se ve. */
  date: string;
  todayISO: string;
  events: readonly CalendarEvent[];
  added: NewHolidays;
  onOpenEvent: (id: string) => void;
  onOpenDay: (iso: string) => void;
}

const WEEKDAYS = ["Lun", "Mar", "Mié", "Jue", "Vie", "Sáb", "Dom"];
const byImpact = (a: CalendarEvent, b: CalendarEvent) => b.impact.total - a.impact.total || (a.time ?? "99").localeCompare(b.time ?? "99");
const count = (n: number) => (n === 1 ? "1 evento" : `${n} eventos`);

function StatusTag({ kind, className = "" }: { kind: DayStatusKind; className?: string }) {
  if (!STATUS_SHORT[kind]) return null;
  return (
    <span className={`text-xs font-medium leading-tight ${className}`} style={{ color: STATUS_COLOR[kind] }}>
      {STATUS_SHORT[kind]}
    </span>
  );
}

const MAX_IN_CELL = 3;

export function MonthGrid({ date, todayISO, events, added, onOpenEvent, onOpenDay }: GridProps) {
  const month = date.slice(0, 7);
  const last = lastDayOfMonth(month);
  const days = dayRange(mondayOf(`${month}-01`), addDays(mondayOf(last), 6));
  return (
    <div className="grid grid-cols-7 overflow-hidden rounded-xl border border-[var(--border-hairline)] bg-[var(--border-hairline)] gap-px sm:grid-cols-[repeat(5,minmax(0,1fr))_repeat(2,minmax(0,0.45fr))]">
      {WEEKDAYS.map((name) => (
        <div key={name} aria-hidden className="bg-[var(--surface-panel)] px-1.5 py-1.5 text-center text-xs text-[var(--ink-secondary)] sm:text-left">
          {name}
        </div>
      ))}
      {days.map((iso) => {
        const inMonth = iso.startsWith(month);
        const { kind } = getDayStatus(iso, added);
        // El estado del día ya dice que no hay rueda: el evento se ve al abrirlo.
        const all = eventsOn(events, iso).toSorted(byImpact);
        const listed = all.filter((e) => e.category !== "MERCADO");
        const shown = listed.slice(0, listed.length > MAX_IN_CELL ? MAX_IN_CELL - 1 : MAX_IN_CELL);
        return (
          <div key={iso} className={`relative flex min-h-16 min-w-0 flex-col gap-0.5 p-1 sm:min-h-28 sm:p-1.5 ${isWeekend(iso) ? "bg-[var(--surface-canvas)]" : "bg-[var(--surface-panel)]"} ${inMonth ? "" : "[&>*]:opacity-45"}`}>
            <button
              type="button"
              onClick={() => onOpenDay(iso)}
              aria-current={iso === todayISO ? "date" : undefined}
              aria-label={`${longDay(iso)}. ${STATUS_LABEL[kind]}. ${count(all.length)}`}
              className="flex cursor-pointer flex-col items-center gap-x-1.5 rounded text-left before:absolute before:inset-0 hover:before:bg-[var(--overlay-scrim)]/10 sm:flex-row sm:flex-wrap"
            >
              <span
                className={`inline-flex h-6 min-w-6 items-center justify-center rounded-full px-1 font-mono text-[0.8125rem] tabular-nums ${
                  iso === todayISO ? "bg-[var(--brand-accent)] font-semibold text-[var(--brand-ink-on)]" : "text-[var(--ink-primary)]"
                }`}
              >
                {Number(iso.slice(8))}
              </span>
              <StatusTag kind={kind} className="hidden sm:inline" />
              {STATUS_SHORT[kind] && <span aria-hidden className="h-1 w-6 rounded-full sm:hidden" style={{ backgroundColor: STATUS_COLOR[kind] }} />}
            </button>
            <div aria-hidden className="mt-0.5 flex flex-wrap justify-center gap-0.5 sm:hidden">
              {listed.slice(0, 6).map((e) => (
                <span key={e.id} className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: CATEGORY_STYLE[e.category].color }} />
              ))}
            </div>
            <ul className="hidden min-w-0 flex-col gap-0.5 sm:flex">
              {!isWeekend(iso) &&
                shown.map((e) => (
                  <li key={e.id} className="min-w-0">
                    <button
                      type="button"
                      onClick={() => onOpenEvent(e.id)}
                      title={e.title}
                      className="relative flex w-full cursor-pointer items-center gap-1 rounded px-1 py-0.5 text-left text-xs leading-tight text-[var(--ink-primary)] hover:bg-[var(--surface-hover)]"
                    >
                      <span aria-hidden className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ backgroundColor: CATEGORY_STYLE[e.category].color }} />
                      <span className={`truncate ${impactRank(e.impact.level) >= 2 ? "font-semibold" : ""} ${e.confirmation === "CANCELADO" ? "line-through" : ""}`}>{e.title}</span>
                    </button>
                  </li>
                ))}
              {!isWeekend(iso) && listed.length > shown.length && <li className="px-1 text-xs text-[var(--ink-secondary)]">y {listed.length - shown.length} más</li>}
              {isWeekend(iso) && listed.length > 0 && <li className="px-1 text-xs text-[var(--ink-secondary)]">{count(listed.length)}</li>}
            </ul>
          </div>
        );
      })}
    </div>
  );
}

export function WeekGrid({ date, todayISO, events, added, onOpenEvent, onOpenDay }: GridProps) {
  const monday = mondayOf(date);
  // El fin de semana entra solo si tiene algo, como una elección.
  const days = dayRange(monday, addDays(monday, 6)).filter((iso) => !isWeekend(iso) || eventsOn(events, iso).some((e) => e.category !== "MERCADO"));
  return (
    <div className="grid gap-3 lg:auto-cols-fr lg:grid-flow-col">
      {days.map((iso) => {
        const { kind } = getDayStatus(iso, added);
        const list = eventsOn(events, iso);
        return (
          <section key={iso} aria-label={longDay(iso)} className={`min-w-0 rounded-xl border bg-[var(--surface-panel)] p-3 ${iso === todayISO ? "border-[var(--brand-accent)]" : "border-[var(--border-hairline)]"}`}>
            <button type="button" onClick={() => onOpenDay(iso)} className="flex w-full cursor-pointer flex-wrap items-baseline justify-between gap-x-2 text-left">
              <span className="text-sm font-semibold text-[var(--ink-primary)] first-letter:uppercase">{shortDay(iso)}</span>
              <StatusTag kind={kind} />
            </button>
            {list.length === 0 && <p className="mt-2 text-[0.8125rem] text-[var(--ink-secondary)]">Sin eventos.</p>}
            <ul className="mt-2 grid gap-1">
              {list.map((e) => (
                <li key={e.id}>
                  <button
                    type="button"
                    onClick={() => onOpenEvent(e.id)}
                    className="block w-full cursor-pointer rounded-md border-l-2 bg-[var(--surface-subtle)] px-2 py-1.5 text-left hover:bg-[var(--surface-hover)]"
                    style={{ borderColor: CATEGORY_STYLE[e.category].color }}
                  >
                    {e.time && <span className="block font-mono text-xs tabular-nums text-[var(--ink-secondary)]">{e.time}</span>}
                    <span className={`block text-[0.8125rem] leading-snug text-[var(--ink-primary)] ${impactRank(e.impact.level) >= 2 ? "font-semibold" : ""} ${e.confirmation === "CANCELADO" ? "line-through" : ""}`}>
                      {e.title}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        );
      })}
    </div>
  );
}

export function StatusLegend({ kinds }: { kinds: readonly DayStatusKind[] }) {
  return (
    <ul className="flex flex-wrap gap-x-4 gap-y-1 text-[0.8125rem] text-[var(--ink-secondary)]">
      {kinds.map((kind) => (
        <li key={kind} className="inline-flex items-center gap-1.5">
          <span aria-hidden className="h-2.5 w-2.5 rounded-[3px]" style={{ backgroundColor: STATUS_COLOR[kind] }} />
          {STATUS_LABEL[kind]}
        </li>
      ))}
      <li className="inline-flex items-center gap-1.5">
        <span aria-hidden className="h-1 w-1 rounded-full bg-[var(--ink-primary)]" />
        Evento de importancia alta o crítica
      </li>
    </ul>
  );
}

export function YearGrid({ date, todayISO, events, added, onOpenDay }: Omit<GridProps, "onOpenEvent">) {
  const year = date.slice(0, 4);
  const months = Array.from({ length: 12 }, (_, i) => `${year}-${String(i + 1).padStart(2, "0")}`);
  const strong = new Set(events.filter((e) => e.category !== "MERCADO" && impactRank(e.impact.level) >= 2).map((e) => e.date));
  return (
    <div className="grid gap-4">
      <StatusLegend kinds={["SIN_RUEDA", "RUEDA_SIN_LIQUIDACION", "PENDIENTE"]} />
      <div className="grid gap-x-6 gap-y-5 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
        {months.map((month) => {
          const days = dayRange(`${month}-01`, lastDayOfMonth(month));
          const lead = (new Date(`${month}-01`).getUTCDay() + 6) % 7;
          return (
            <section key={month} aria-label={monthName(`${month}-01`)}>
              <h4 className="mb-1.5 text-sm font-semibold text-[var(--ink-primary)]">{monthName(`${month}-01`)}</h4>
              <div className="grid grid-cols-7 gap-0.5">
                {Array.from({ length: lead }, (_, i) => (
                  <span key={i} />
                ))}
                {days.map((iso) => {
                  const { kind, reason } = getDayStatus(iso, added);
                  const special = STATUS_SHORT[kind] !== "";
                  const label = [longDay(iso), STATUS_LABEL[kind], reason].filter(Boolean).join(". ");
                  return (
                    <button
                      key={iso}
                      type="button"
                      onClick={() => onOpenDay(iso)}
                      title={label}
                      aria-label={strong.has(iso) ? `${label}. Con eventos de importancia alta` : label}
                      aria-current={iso === todayISO ? "date" : undefined}
                      className={`relative flex h-8 cursor-pointer items-center justify-center rounded font-mono text-xs tabular-nums hover:bg-[var(--surface-hover)] ${
                        special ? "font-semibold" : isWeekend(iso) ? "text-[var(--ink-muted)]" : "text-[var(--ink-primary)]"
                      } ${iso === todayISO ? "outline-2 outline-[var(--brand-accent)]" : ""}`}
                      style={special ? { color: STATUS_COLOR[kind], backgroundColor: `color-mix(in srgb, ${STATUS_COLOR[kind]} 20%, transparent)` } : undefined}
                    >
                      {Number(iso.slice(8))}
                      {strong.has(iso) && <span aria-hidden className="absolute bottom-1 h-1 w-1 rounded-full bg-[var(--ink-primary)]" />}
                    </button>
                  );
                })}
              </div>
            </section>
          );
        })}
      </div>
    </div>
  );
}

/** Lista por día. Los que duran varios van en el primero. */
export function EventList({ events, todayISO, added, onOpenEvent, onOpenDay }: Omit<GridProps, "date">) {
  const byDay = new Map<string, CalendarEvent[]>();
  for (const e of events) byDay.set(e.date, [...(byDay.get(e.date) ?? []), e]);
  return (
    <ol className="divide-y divide-[var(--border-hairline)]">
      {[...byDay].map(([iso, list]) => {
        const { kind } = getDayStatus(iso, added);
        return (
          <li key={iso} className="grid gap-x-4 py-2 md:grid-cols-[11rem_minmax(0,1fr)]">
            <button type="button" onClick={() => onOpenDay(iso)} className="flex cursor-pointer flex-wrap items-baseline gap-x-2 self-start px-2 pt-2 text-left md:block">
              <span className="block text-sm font-semibold text-[var(--ink-primary)]">
                {iso === todayISO ? "Hoy, " : ""}
                <span className={iso === todayISO ? "" : "inline-block first-letter:uppercase"}>{shortDay(iso)}</span>
              </span>
              <StatusTag kind={kind} />
            </button>
            <ul>
              {list.map((e) => (
                <li key={e.id}>
                  <EventRow event={e} onOpen={onOpenEvent} />
                </li>
              ))}
            </ul>
          </li>
        );
      })}
    </ol>
  );
}
