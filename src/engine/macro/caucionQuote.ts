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
 * La caución para mostrar. Con la rueda abierta manda el libro de IOL. Si no, la de 1 día que la app
 * guardó en esa rueda: después del cierre, ArgentinaDatos trae puntas para la siguiente. Sin una guardada
 * de ese día, va lo que publique, con su plazo. null si no hay nada: no se estima.
 */
export function readCaucion(rates: CaucionRates | null, history: readonly MarketHistoryPoint[]): CaucionQuote | null {
  const shortest = rates?.shortest ?? null;
  const saved = history.findLast((h) => h.caucion1dTna !== null);
  if (shortest && (rates?.source === "iol" || !saved || !shortest.date || saved.date < shortest.date)) {
    const { days, tna, date } = shortest;
    const source = rates?.source === "iol" ? "IOL" : "ArgentinaDatos";
    return { days, tna, when: date ? `${formatDayMonth(date)}, ${source}` : source, date };
  }
  return saved ? { days: 1, tna: saved.caucion1dTna!, when: `${formatDayMonth(saved.date)}, guardada en rueda`, date: saved.date } : null;
}
