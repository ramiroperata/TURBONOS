import { addDays } from "@/engine/calendar/dates";
import type { DividendNotice } from "@/types/equityData";

/** Lo próximo que se sabe de un papel, con su fecha. */
export interface NextEvent {
  kind: "ex" | "payment" | "balance";
  date: string;
  /** Del balance: el cierre que falta presentar. */
  closeISO?: string;
  /** El plazo ya pasó y el balance no está cargado. */
  isLate?: boolean;
  /** La fecha sale de una cuenta, no de un aviso. */
  isEstimated?: boolean;
  url?: string;
}

export interface DueBalance {
  /** El cierre que falta presentar. */
  closeISO: string;
  /** Último día para presentarlo. */
  dueISO: string;
  /** La fecha de cierre se dedujo de la del año anterior. */
  isEstimated?: boolean;
}

/**
 * Plazo de la SEC para una empresa grande (large accelerated filer): 40 días corridos el 10-Q y 60 el 10-K.
 * Fuente: instrucción general A de los formularios 10-Q y 10-K.
 */
const US_DAYS = { "10-Q": 40, "10-K": 60 } as const;
const YEAR_WEEKS_DAYS = 364;

/**
 * El balance que sigue de una empresa de EE.UU., a partir del que presentó un año antes para ese mismo trimestre. Si
 * cerró a fin de mes, el cierre es la misma fecha; si su ejercicio va por semanas, 52 semanas después.
 */
export function nextUsBalance({ closeISO: before, form }: { closeISO: string; form: string }): DueBalance {
  const isMonthEnd = addDays(before, 1).endsWith("-01");
  const [year, month] = before.split("-").map(Number);
  const closeISO = isMonthEnd ? new Date(Date.UTC(year + 1, month, 0)).toISOString().slice(0, 10) : addDays(before, YEAR_WEEKS_DAYS);
  return { closeISO, dueISO: addDays(closeISO, form === "10-K" ? US_DAYS["10-K"] : US_DAYS["10-Q"]), isEstimated: true };
}

/** Un ejercicio de 53 semanas corre el cierre una semana: hasta ahí un plazo estimado no está vencido. */
const ESTIMATE_MARGIN_DAYS = 7;

/** Lo que viene, de lo más cercano a lo más lejano. Un balance que ya venció va igual: es lo que falta. */
export function nextEvents({ sessionISO, notices, balance }: { sessionISO: string; notices: readonly DividendNotice[]; balance: DueBalance | null }): NextEvent[] {
  const paid = notices.flatMap((n): NextEvent[] => [
    ...(n.exDate && n.exDateVerified && n.exDate > sessionISO ? [{ kind: "ex" as const, date: n.exDate, url: n.url }] : []),
    ...(n.paymentDate && n.paymentDate > sessionISO ? [{ kind: "payment" as const, date: n.paymentDate, url: n.url }] : []),
  ]);
  const isLate = balance !== null && sessionISO > (balance.isEstimated ? addDays(balance.dueISO, ESTIMATE_MARGIN_DAYS) : balance.dueISO);
  const due: NextEvent[] = balance ? [{ kind: "balance", date: balance.dueISO, closeISO: balance.closeISO, ...(isLate && { isLate }), ...(balance.isEstimated && { isEstimated: true }) }] : [];
  return [...paid, ...due].sort((a, b) => a.date.localeCompare(b.date));
}
