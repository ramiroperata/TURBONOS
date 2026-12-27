import type { IssuerFiling } from "@/engine/issuerCredit";
import type { CompanyEvent } from "@/types/equity";

/** Una novedad de la empresa: lo que publicó en la CNV o un balance que presentó. */
export interface TimelineItem extends Omit<CompanyEvent, "kind"> {
  kind: CompanyEvent["kind"] | "balance";
  /** Cierre del balance. */
  closeISO?: string;
}

/** Las novedades de la CNV y los balances en una sola lista, lo último primero. Los balances anteriores a `sinceISO` no van. */
export function companyTimeline(events: readonly CompanyEvent[], filings: ReadonlyArray<Pick<IssuerFiling, "closeISO" | "filedISO" | "filingId" | "url">>, sinceISO: string): TimelineItem[] {
  const balances = filings
    .filter((f) => f.filedISO >= sinceISO)
    .map((f): TimelineItem => ({ id: `balance-${f.filingId}`, kind: "balance", date: f.filedISO, time: null, title: null, category: null, url: f.url, closeISO: f.closeISO }));
  return [...events, ...balances].sort((a, b) => b.date.localeCompare(a.date) || (b.time ?? "").localeCompare(a.time ?? "") || b.id.localeCompare(a.id));
}
