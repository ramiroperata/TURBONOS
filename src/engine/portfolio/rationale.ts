/**
 * Por qué se hizo una operación, qué haría cambiar de idea y cuándo revisarla. Es una anotación: no entra en
 * ninguna cuenta, así que se puede cambiar sin anular la operación.
 */
import { resolveActiveEvents } from "@/engine/portfolio/events";
import { formatDateAR } from "@/lib/format";
import { isValidIsoDate } from "@/lib/isoDate";
import type { PortfolioEvent, TradeRationale } from "@/types/portfolioV2";

export const RATIONALE_MAX_LENGTH = 280;

/** Lo que se escribe en la pantalla: vacío es sin dato. */
export interface RationaleDraft {
  reason: string;
  invalidation: string;
  reviewDate: string;
}

export const draftOf = (r: TradeRationale | undefined): RationaleDraft => ({
  reason: r?.reason ?? "",
  invalidation: r?.invalidation ?? "",
  reviewDate: r?.reviewDate ?? "",
});

const textOf = (v: unknown) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, RATIONALE_MAX_LENGTH).trim() : "");

/** Solo lo que está completo y se puede leer. null: no queda nada. */
export function cleanRationale(raw: unknown): TradeRationale | null {
  if (typeof raw !== "object" || raw === null) return null;
  const { reason, invalidation, reviewDate } = raw as Record<string, unknown>;
  const out: TradeRationale = {
    ...(textOf(reason) ? { reason: textOf(reason) } : {}),
    ...(textOf(invalidation) ? { invalidation: textOf(invalidation) } : {}),
    ...(isValidIsoDate(reviewDate) ? { reviewDate } : {}),
  };
  return Object.keys(out).length > 0 ? out : null;
}

/** Una fecha que ya pasó solo se acepta si es la que estaba guardada. */
export function readRationaleDraft(
  draft: RationaleDraft,
  todayISO: string,
  saved?: TradeRationale
): { ok: true; rationale: TradeRationale | null } | { ok: false; error: string } {
  const { reviewDate } = draft;
  if (reviewDate !== "" && reviewDate !== saved?.reviewDate && (!isValidIsoDate(reviewDate) || reviewDate < todayISO)) {
    return { ok: false, error: `La fecha para revisarla tiene que ser del ${formatDateAR(todayISO)} en adelante.` };
  }
  return { ok: true, rationale: cleanRationale(draft) };
}

export type DecisionEvent = Extract<PortfolioEvent, { type: "BUY" | "SELL" | "TRANSFER_IN" }>;

/** Lo que se decidió: compras, ventas y tenencias cargadas sin fecha. Un depósito o un cobro no llevan motivo. */
export const isDecision = (ev: PortfolioEvent): ev is DecisionEvent =>
  ev.reversesEventId === null && ev.source !== "system_flow" && (ev.type === "BUY" || ev.type === "SELL" || (ev.type === "TRANSFER_IN" && ev.snapshot === true));

/** El papel, sin la especie: AL30 y AL30D son el mismo. */
export const paperOf = (ev: DecisionEvent): string => ev.instrument.underlyingId.slice(ev.instrument.underlyingId.indexOf(":") + 1);

/** "compra de AL30". */
export const decisionName = (ev: DecisionEvent): string => `${ev.type === "BUY" ? "compra" : ev.type === "SELL" ? "venta" : "tenencia"} de ${paperOf(ev)}`;

/** Cuántas compras y ventas vigentes tienen el motivo escrito. */
export function rationaleCoverage(events: readonly PortfolioEvent[]): { withReason: number; total: number } {
  const trades = resolveActiveEvents(events).active.filter((ev) => isDecision(ev) && ev.type !== "TRANSFER_IN");
  return { withReason: trades.filter((ev) => ev.rationale?.reason).length, total: trades.length };
}

/**
 * Lo que hay que revisar hasta `untilISO`, también lo atrasado, de la fecha más vieja a la más nueva. Una compra
 * de algo que ya no se tiene no se revisa; una venta sí, aunque el papel ya no esté.
 */
export function pendingReviews(events: readonly PortfolioEvent[], heldSymbols: ReadonlySet<string>, untilISO: string): Array<{ event: DecisionEvent; date: string }> {
  return resolveActiveEvents(events)
    .active.flatMap((event) => {
      const date = event.rationale?.reviewDate;
      if (!date || date > untilISO || !isDecision(event)) return [];
      return event.type === "SELL" || heldSymbols.has(paperOf(event)) ? [{ event, date }] : [];
    })
    .sort((a, b) => a.date.localeCompare(b.date));
}
