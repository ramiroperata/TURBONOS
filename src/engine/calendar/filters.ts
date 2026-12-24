import { impactRank } from "@/engine/calendar/impact";
import { isRescheduled } from "@/engine/calendar/tracking";
import type { CalendarCategory, CalendarEvent, Confirmation, ImpactLevel, InstrumentTag, MarketTag } from "@/types/calendar";

/** Vacío: no filtra por ese criterio. Dentro de un criterio alcanza con una coincidencia; entre criterios, todas. */
export interface CalendarFilters {
  categories: readonly CalendarCategory[];
  orgs: readonly string[];
  markets: readonly MarketTag[];
  instruments: readonly InstrumentTag[];
  confirmations: ReadonlyArray<Confirmation | "MODIFICADO">;
  minImpact: ImpactLevel;
  query: string;
}

export const NO_FILTERS: CalendarFilters = {
  categories: [],
  orgs: [],
  markets: [],
  instruments: [],
  confirmations: [],
  minImpact: "BAJO",
  query: "",
};

const plain = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
const any = <T>(wanted: readonly T[], has: readonly T[]) => wanted.length === 0 || wanted.some((w) => has.includes(w));

export function filterEvents(events: readonly CalendarEvent[], f: CalendarFilters): CalendarEvent[] {
  const words = plain(f.query).split(/\s+/).filter(Boolean);
  return events.filter((e) => {
    if (!any(f.categories, [e.category]) || !any(f.orgs, [e.org]) || !any(f.markets, e.markets) || !any(f.instruments, e.instruments)) return false;
    if (impactRank(e.impact.level) < impactRank(f.minImpact)) return false;
    if (!any(f.confirmations, [e.confirmation, ...(isRescheduled(e) ? (["MODIFICADO"] as const) : [])])) return false;
    if (words.length === 0) return true;
    const text = plain([e.title, e.description, e.org, e.subcategory, ...(e.tickers ?? []), ...e.instruments].join(" "));
    return words.every((w) => text.includes(w));
  });
}

/** Cuántos criterios están puestos. */
export const countFilters = (f: CalendarFilters) =>
  f.categories.length + f.orgs.length + f.markets.length + f.instruments.length + f.confirmations.length + (f.minImpact === "BAJO" ? 0 : 1) + (f.query.trim() ? 1 : 0);

/** Los eventos de un día, incluidos los que duran varios. */
export const eventsOn = (events: readonly CalendarEvent[], iso: string) => events.filter((e) => e.date <= iso && (e.endDate ?? e.date) >= iso);
