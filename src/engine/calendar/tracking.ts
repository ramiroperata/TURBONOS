import { addDays } from "@/engine/calendar/dates";
import type { CalendarChange, CalendarEvent, OfficialHoliday } from "@/types/calendar";

/**
 * Seguimiento de cambios: compara lo que dice hoy cada fuente automática con lo último que se leyó de
 * ella. Una fecha que falta solo cuenta como baja si la fuente respondió y llega hasta ese día; una
 * fuente caída no cambia ni borra nada.
 */

/** Lo que trajo una fuente. */
export interface SourceBatch {
  id: string;
  /** false: no respondió y los eventos salen de lo guardado en el repositorio. */
  live: boolean;
  events: CalendarEvent[];
  /** Hasta qué fecha publica. Más adelante, que algo falte no quiere decir que se haya cancelado. */
  until: string | null;
}

export interface TrackedEvent {
  event: CalendarEvent;
  /** true si alguna vez vino de la fuente, no del repositorio. */
  live: boolean;
}

export interface CalendarSnapshot {
  savedAt: string;
  sources: Record<string, { until: string | null; events: Record<string, TrackedEvent> }>;
  /** Últimos feriados oficiales que se pudieron leer. */
  holidays?: { years: number[]; days: OfficialHoliday[] };
}

export interface TrackingResult {
  events: CalendarEvent[];
  snapshot: CalendarSnapshot;
  changes: number;
}

/** Cuánto se guarda un evento que ya pasó. */
const KEEP_DAYS = 45;
const MAX_HISTORY = 8;

const withChange = (event: CalendarEvent, history: readonly CalendarChange[], change: CalendarChange | null): CalendarEvent => ({
  ...event,
  history: [...history, ...(change ? [change] : [])].slice(-MAX_HISTORY),
});

function changeOf(before: CalendarEvent, now: CalendarEvent, seenAt: string): CalendarChange | null {
  const sourceUrl = now.source.url ?? undefined;
  if (before.confirmation === "CANCELADO") return { kind: "ALTA", from: null, to: now.date, seenAt, sourceUrl };
  if (before.date !== now.date) return { kind: "FECHA", from: before.date, to: now.date, seenAt, sourceUrl };
  // Pasar de "sin hora" a una hora es completar el dato, no cambiarlo.
  if (before.time && now.time && before.time !== now.time) return { kind: "HORA", from: before.time, to: now.time, seenAt, sourceUrl };
  return null;
}

export function trackChanges(previous: CalendarSnapshot | null, batches: readonly SourceBatch[], todayISO: string, nowISO: string): TrackingResult {
  let changes = 0;
  const all: CalendarEvent[] = [];
  const sources: CalendarSnapshot["sources"] = {};
  const oldest = addDays(todayISO, -KEEP_DAYS);

  for (const batch of batches) {
    const before = previous?.sources[batch.id];
    const tracked: Record<string, TrackedEvent> = {};
    const count = (change: CalendarChange | null) => {
      if (change) changes++;
      return change;
    };

    for (const event of batch.events) {
      const prev = before?.events[event.id];
      if (!prev) {
        // Lo que aparece más allá de lo que la fuente cubría es calendario nuevo, no una novedad.
        const isNew = batch.live && before?.until && event.date <= before.until && event.date >= todayISO;
        const change = isNew ? count({ kind: "ALTA", from: null, to: event.date, seenAt: nowISO, sourceUrl: event.source.url ?? undefined }) : null;
        tracked[event.id] = { event: withChange(event, event.history, change), live: batch.live };
      } else if (batch.live) {
        tracked[event.id] = { event: withChange(event, prev.event.history, count(changeOf(prev.event, event, nowISO))), live: true };
      } else {
        // Sin la fuente, lo último que se leyó de ella vale más que lo guardado en el repositorio.
        tracked[event.id] = prev.live ? prev : { event: withChange(event, prev.event.history, null), live: false };
      }
    }
    for (const [id, prev] of Object.entries(before?.events ?? {})) {
      // Lo que solo estaba en el repositorio y ya no está, se corrigió ahí.
      if (tracked[id] || !(batch.live || prev.live)) continue;
      const wasDropped = batch.live && batch.until !== null && prev.event.date <= batch.until && prev.event.date >= todayISO;
      if (wasDropped && prev.event.confirmation !== "CANCELADO") {
        const change = count({ kind: "BAJA", from: prev.event.date, to: null, seenAt: nowISO, sourceUrl: prev.event.source.url ?? undefined });
        const event: CalendarEvent = {
          ...prev.event,
          confirmation: "CANCELADO",
          confirmationNote: "La fuente la sacó de su calendario. Puede tener otra fecha sin publicar.",
          checkedAt: nowISO,
        };
        tracked[id] = { event: withChange(event, prev.event.history, change), live: true };
      } else tracked[id] = prev;
    }
    all.push(...Object.values(tracked).map((t) => t.event));
    sources[batch.id] = {
      until: batch.live ? batch.until : (before?.until ?? null),
      events: Object.fromEntries(Object.entries(tracked).filter(([, t]) => t.event.date >= oldest)),
    };
  }
  return { events: all, snapshot: { savedAt: nowISO, sources }, changes };
}

/** true si cambió de fecha o de hora desde que se publicó. */
export const isRescheduled = (event: CalendarEvent) =>
  event.confirmation !== "CANCELADO" && event.history.some((c) => c.kind === "FECHA" || c.kind === "HORA");
