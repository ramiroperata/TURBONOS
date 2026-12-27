import type { BondCatalogItem, ProvincialBondItem } from "@/types/turbonos";

/** subType de un provincial llevado al esquema de bonos: lo separa de los soberanos hard dollar. */
export const PROVINCIAL_SUBTYPE = "PROVINCIAL";

type ScheduledProvincial = ProvincialBondItem & Required<Pick<ProvincialBondItem, "maturityDate" | "cashflows">>;
const hasSchedule = (p: ProvincialBondItem): p is ScheduledProvincial => p.cashflows !== undefined && p.maturityDate !== undefined;

/**
 * Provinciales con los flujos del documento de emisión cargados: los únicos con TIR y los que entran a Cartera como
 * bonos. Todos los cargados pagan en dólares.
 */
export function provincialBondsWithSchedule(catalog: readonly ProvincialBondItem[]): BondCatalogItem[] {
  return catalog.filter(hasSchedule).map((p) => ({
    ticker: p.ticker,
    ...(p.tickerMEP ? { tickerMEP: p.tickerMEP } : {}),
    ...(p.tickerCCL ? { tickerCCL: p.tickerCCL } : {}),
    name: p.name,
    type: "HARD_DOLLAR",
    subType: PROVINCIAL_SUBTYPE,
    currency: "USD",
    ...(p.law ? { law: p.law } : {}),
    // La tasa cambia por escalones: va en cada flujo y no en `couponTNA`.
    ...(p.issueDate ? { issueDate: p.issueDate } : {}),
    maturityDate: p.maturityDate,
    dayCount: p.dayCount ?? "30/360",
    priceUnit: 100,
    cashflows: p.cashflows,
  }));
}
