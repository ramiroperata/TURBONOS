import { addDays } from "@/engine/calendar/dates";
import { impactRank } from "@/engine/calendar/impact";
import type { CalendarEvent } from "@/types/calendar";

/** Lo primero que se mira al abrir: el próximo evento de cada tipo, desde hoy. */
export interface Highlight {
  key: string;
  label: string;
  event: CalendarEvent | null;
}

const CRITICAL_DAYS = 30;

export function buildHighlights(events: readonly CalendarEvent[], todayISO: string): { next: Highlight[]; critical: CalendarEvent[] } {
  const ahead = events.filter((e) => (e.endDate ?? e.date) >= todayISO && e.confirmation !== "CANCELADO").toSorted((a, b) => a.date.localeCompare(b.date) || (a.time ?? "99").localeCompare(b.time ?? "99"));
  const first = (test: (e: CalendarEvent) => boolean) => ahead.find(test) ?? null;
  return {
    next: [
      { key: "sin-rueda", label: "Próximo día sin rueda", event: first((e) => e.category === "MERCADO" && e.subcategory === "Sin rueda") },
      { key: "sin-liquidacion", label: "Próxima rueda sin liquidación", event: first((e) => e.category === "MERCADO" && e.subcategory === "Rueda sin liquidación") },
      { key: "licitacion", label: "Próxima licitación del Tesoro", event: first((e) => e.category === "TESORO" && e.subcategory === "Licitación") },
      { key: "dato", label: "Próximo dato económico", event: first((e) => e.category === "MACRO" && impactRank(e.impact.level) >= 1) },
      { key: "pago", label: "Próximo pago de deuda", event: first((e) => e.category === "PAGOS" && e.subcategory !== "Fecha de registro") },
    ],
    critical: ahead.filter((e) => e.impact.level === "CRITICO" && e.date <= addDays(todayISO, CRITICAL_DAYS)),
  };
}
