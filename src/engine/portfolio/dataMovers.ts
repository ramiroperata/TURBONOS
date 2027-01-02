/**
 * Qué dato puede mover la cartera: el próximo IPC, la próxima licitación y la próxima decisión de la Fed,
 * al lado de lo que mide `macro/bondImpact.ts`. Solo el IPC junta fecha y número, porque el REM dice cuánto
 * se suele errar. El dólar, la tasa y el riesgo país tienen número y no fecha. La licitación y la Fed tienen
 * fecha y no número: no hay una sorpresa medida.
 */
import { PESOS } from "@/engine/calendar/profiles";
import { heldAssets, touchedBy } from "@/engine/portfolio/radar";
import type { ImpactFactor, PortfolioImpact } from "@/engine/macro/bondImpact";
import type { CalendarEvent } from "@/types/calendar";
import type { PortfolioBook } from "@/types/portfolio";
import type { BondCatalogItem } from "@/types/turbonos";

export type DatedEventKind = "ipc" | "licitacion" | "fed";

export interface DatedEvent {
  kind: DatedEventKind;
  event: CalendarEvent;
}

const IPC_ID = /^macro-ipc-(\d{4}-\d{2})$/;

/** El mes que mide (yyyy-MM). null si no es el IPC. */
export const ipcMonthOf = (e: Pick<CalendarEvent, "id">): string | null => IPC_ID.exec(e.id)?.[1] ?? null;

function kindOf(e: CalendarEvent): DatedEventKind | null {
  if (ipcMonthOf(e)) return "ipc";
  if (e.category === "TESORO" && e.subcategory === "Licitación") return "licitacion";
  return e.id.startsWith("global-fomc-") && !e.id.startsWith("global-fomc-estrategia-") ? "fed" : null;
}

/**
 * El próximo de cada tipo, desde hoy inclusive y por fecha. El IPC que ya se publicó no va, aunque sea de hoy.
 * `lastIpcMonth`: último mes publicado, null si no se sabe.
 */
export function nextDatedEvents(events: readonly CalendarEvent[], todayISO: string, lastIpcMonth: string | null): DatedEvent[] {
  const next = new Map<DatedEventKind, CalendarEvent>();
  for (const event of events) {
    const kind = kindOf(event);
    if (!kind || event.confirmation === "CANCELADO" || event.date < todayISO) continue;
    const month = ipcMonthOf(event);
    if (month && lastIpcMonth && month <= lastIpcMonth) continue;
    const current = next.get(kind);
    if (!current || event.date < current.date) next.set(kind, event);
  }
  return [...next].map(([kind, event]) => ({ kind, event })).sort((a, b) => a.event.date.localeCompare(b.event.date));
}

/** Un evento sin número, con las tenencias a las que puede tocar. */
export interface TouchingEvent extends DatedEvent {
  symbols: string[];
  /** Cuánto pesan en la cartera, en %. null: ninguna tiene precio. */
  weightPct: number | null;
}

/** Las licitaciones y la Fed que tocan algo de lo que se tiene. */
export function touchingEvents(events: readonly DatedEvent[], book: Pick<PortfolioBook, "holdings">, catalog: readonly BondCatalogItem[]): TouchingEvent[] {
  const bonds = new Map(catalog.map((b) => [b.ticker, b]));
  const held = heldAssets(book.holdings);
  return events.flatMap((e) => {
    const touched = e.kind === "ipc" ? null : touchedBy(e.event, held, bonds);
    return touched ? [{ ...e, ...touched }] : [];
  });
}

/** Si hay algún bono al que una licitación en pesos pueda tocar. */
export const hasPesoBonds = (book: Pick<PortfolioBook, "holdings">, catalog: readonly BondCatalogItem[]): boolean =>
  touchedBy({ instruments: PESOS }, heldAssets(book.holdings), new Map(catalog.map((b) => [b.ticker, b]))) !== null;

export interface FactorEffect {
  /** Plata ganada o perdida, en la moneda de la medición. */
  value: number;
  /** Sobre lo que se pudo medir, en %. */
  pct: number;
  /** Las tenencias que lo explican, de mayor a menor. */
  drivers: string[];
}

/** Una tenencia que mueve menos que esta parte del resultado no lo explica. */
const MIN_SHARE = 0.01;

/** Lo que le hace a la cartera un solo movimiento. null si no se pudo medir ninguna tenencia. */
export function factorEffect(impact: PortfolioImpact | null, factor: ImpactFactor): FactorEffect | null {
  if (!impact || !(impact.value > 0)) return null;
  const size = (h: PortfolioImpact["holdings"][number]) => Math.abs(h.byFactor[factor]);
  const gross = impact.holdings.reduce((sum, h) => sum + size(h), 0);
  return {
    value: impact.byFactor[factor],
    pct: (impact.byFactor[factor] / impact.value) * 100,
    drivers: impact.holdings
      .filter((h) => gross > 0 && size(h) / gross >= MIN_SHARE)
      .sort((a, b) => size(b) - size(a))
      .map((h) => (h.holdingClass === "cash" ? h.name : h.symbol)),
  };
}

/** Qué parte de lo medido no tiene una relación con la inflación ni con la tasa en pesos, en %: todo lo que no es bono, ON ni efectivo. */
export function outsideRatesPct(impact: PortfolioImpact): number {
  if (!(impact.value > 0)) return 0;
  const outside = impact.holdings.filter((h) => h.holdingClass !== "bond" && h.holdingClass !== "on" && h.holdingClass !== "cash");
  return (outside.reduce((sum, h) => sum + h.value, 0) / impact.value) * 100;
}
