import { formatDayMonth } from "@/lib/macro/formatMacro";
import type { CaucionRates, MarketHistoryPoint } from "@/types/turbonos";

/** La caución más corta con cotización: no todas las noches hay a 1 día. */
export interface CaucionQuote {
  days: number;
  /** TNA %. */
  tna: number;
  /** Fecha y fuente, ya escritas. */
  when: string;
  /** Rueda de la cotización. null si la fuente no la dice. */
  date: string | null;
}

export const caucionLabel = (days: number) => `Caución a ${days} día${days === 1 ? "" : "s"}`;

/**
 * La caución para mostrar: la de la última rueda o, si la fuente ya pasó a una rueda que no abrió, el
 * último cierre a 1 día que guardó la app. null si no hay ninguna de las dos: no se estima.
 */
export function readCaucion(rates: CaucionRates | null, history: readonly MarketHistoryPoint[]): CaucionQuote | null {
  if (rates?.shortest) {
    const { days, tna, date } = rates.shortest;
    const source = rates.source === "iol" ? "IOL" : "ArgentinaDatos";
    return { days, tna, when: date ? `${formatDayMonth(date)}, ${source}` : source, date };
  }
  const saved = history.findLast((h) => h.caucion1dTna !== null);
  return saved ? { days: 1, tna: saved.caucion1dTna!, when: `${formatDayMonth(saved.date)}, cierre guardado`, date: saved.date } : null;
}
