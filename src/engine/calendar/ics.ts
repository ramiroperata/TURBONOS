import { CATEGORY_LABEL } from "@/engine/calendar/profiles";
import { escapeIcsText, foldIcsLine, nextIsoDay } from "@/lib/icsExport";
import type { CalendarEvent } from "@/types/calendar";

const compact = (iso: string) => iso.replace(/-/g, "");
/** Buenos Aires no cambia la hora: siempre UTC-3. */
const utcStamp = (ms: number) => new Date(ms).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
const instant = (date: string, time: string) => Date.parse(`${date}T${time}:00-03:00`);

const STATUS = { CONFIRMADO: "CONFIRMED", TENTATIVO: "TENTATIVE", ESTIMADO: "TENTATIVE", CANCELADO: "CANCELLED" } as const;
const FIRMNESS = { CONFIRMADO: "", TENTATIVO: " (tentativo)", ESTIMADO: " (estimado)", CANCELADO: " (cancelado)" } as const;

/** Los eventos en iCalendar (RFC 5545). El identificador es estable: volver a importarlo actualiza, no duplica. */
export function buildCalendarIcs(events: readonly CalendarEvent[], generatedAt: Date): string {
  const stamp = utcStamp(generatedAt.getTime());
  const lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//TURBONOS//Calendario Financiero//ES", "CALSCALE:GREGORIAN", "METHOD:PUBLISH", "X-WR-CALNAME:TURBONOS · Calendario financiero"];
  for (const e of events) {
    const when =
      e.time && !e.endDate
        ? [`DTSTART:${utcStamp(instant(e.date, e.time))}`, `DTEND:${utcStamp(instant(e.date, e.time) + 30 * 60_000)}`]
        : [`DTSTART;VALUE=DATE:${compact(e.date)}`, `DTEND;VALUE=DATE:${compact(nextIsoDay(e.endDate ?? e.date))}`];
    const text = [e.description, e.operational, e.confirmationNote, ...(e.facts ?? []).map((f) => `${f.label}: ${f.value}`), `Fuente: ${e.source.name}${e.source.url ? ` ${e.source.url}` : ""}`];
    lines.push(
      "BEGIN:VEVENT",
      `UID:turbonos-cal-${e.id}@turbonos`,
      `DTSTAMP:${stamp}`,
      ...when,
      `SUMMARY:${escapeIcsText(e.title + FIRMNESS[e.confirmation])}`,
      `DESCRIPTION:${escapeIcsText(text.filter(Boolean).join("\n"))}`,
      `CATEGORIES:${escapeIcsText(CATEGORY_LABEL[e.category])}`,
      `STATUS:${STATUS[e.confirmation]}`,
      "TRANSP:TRANSPARENT",
      "END:VEVENT"
    );
  }
  lines.push("END:VCALENDAR");
  return lines.map(foldIcsLine).join("\r\n") + "\r\n";
}
