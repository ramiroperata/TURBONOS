import { MACRO_CATALOG, type MacroCatalogEntry, type MacroSeriesId } from "@/data/macro/catalog";
import { assessFreshness, type Freshness } from "@/engine/macro/freshness";
import type { MacroSeriesPoints } from "@/engine/macro/reservesBridge";
import { formatDateTimeAR } from "@/lib/macro/formatMacro";
import type { MacroBoardResponse, MacroSeriesPayload } from "@/types/macro";

export function boardPoints(board: MacroBoardResponse): MacroSeriesPoints {
  return Object.fromEntries(MACRO_CATALOG.map(({ id }) => [id, board.series[id]?.points ?? []])) as unknown as MacroSeriesPoints;
}

export interface SeriesStatus {
  def: MacroCatalogEntry;
  payload: MacroSeriesPayload;
  freshness: Freshness;
}

export function listSeriesStatus(board: MacroBoardResponse, todayISO: string): SeriesStatus[] {
  return MACRO_CATALOG.flatMap((def) => {
    const payload = board.series[def.id];
    return payload ? [{ def, payload, freshness: assessFreshness(def, payload.points, todayISO, board.calendar.events) }] : [];
  });
}

/**
 * Qué falla en las fuentes de una tarjeta, en una oración. null si todas respondieron.
 * Nunca se calla: un dato guardado que parece de hoy engaña más que un hueco.
 */
export function describeSourceIssue(board: MacroBoardResponse, ids: readonly MacroSeriesId[]): string | null {
  const down = ids.map((id) => board.series[id]).filter((s) => s && s.origin !== "vivo");
  if (down.length === 0) return null;
  const why = down.find((s) => s.error)?.error ?? "La fuente no responde";
  const saved = down.flatMap((s) => (s.checkedAt ? [s.checkedAt] : [])).sort();
  const missing = down.some((s) => s.origin === "sin datos");
  const parts = [`${why}.`];
  if (saved.length > 0) parts.push(`Mostramos lo guardado el ${formatDateTimeAR(saved[0])}.`);
  else if (down.some((s) => s.origin === "guardado")) parts.push("Mostramos los datos que ya estaban cargados en TURBONOS.");
  if (missing) parts.push(saved.length > 0 ? "Lo que falta no estaba guardado." : "Todavía no hay nada guardado.");
  return parts.join(" ");
}
