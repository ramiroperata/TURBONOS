import { adjustFollowingBusinessDay } from "@/lib/calendarAR";
import type { BaseCashFlow, BondCatalogItem, CorporateBondItem, RetiredCorporateBond } from "@/types/turbonos";

/** subType de una ON llevada al esquema de bonos: la separa de los soberanos hard dollar. */
export const CORPORATE_SUBTYPE = "ON";

function monthsBefore(iso: string, months: number): string {
  const [y, m, d] = iso.split("-").map(Number);
  const total = y * 12 + (m - 1) - months;
  const year = Math.floor(total / 12);
  const month = total - year * 12;
  const day = Math.min(d, new Date(Date.UTC(year, month + 1, 0)).getUTCDate());
  return new Date(Date.UTC(year, month, day)).toISOString().slice(0, 10);
}

/**
 * Flujos contractuales c/100 VN: los del cronograma cargado o, si la ON no lo tiene, los de
 * un bullet armado con los datos de cabecera. En el bullet se listan los cupones
 * posteriores a `afterISO` y siempre el vencimiento.
 */
export function corporateContractualCashflows(item: CorporateBondItem, afterISO: string): BaseCashFlow[] {
  if (item.cashflows) return item.cashflows;
  const residual = item.residualPct ?? 100;
  const stepMonths = Math.max(1, Math.round(12 / Math.max(1, item.paymentsPerYear)));
  const interest = (residual * item.couponTnaPct) / 100 / item.paymentsPerYear;
  const dates = [item.maturityDate];
  for (let k = 1; ; k++) {
    const d = monthsBefore(item.maturityDate, k * stepMonths);
    // Se incluye el cupón contractual del propio día o previo cercano: un pago Following puede caer después.
    if (monthsBefore(afterISO, 1) >= d) break;
    dates.push(d);
  }
  return dates.reverse().map((date) => {
    const amortization = date === item.maturityDate ? residual : 0;
    return { date, interest, amortization, amount: interest + amortization, residualBefore: residual };
  });
}

/** ON en el esquema de los motores (dcfEngine, cartera): hard dollar con subtipo ON. */
export function corporateToBondCatalogItem(item: CorporateBondItem, afterISO = item.maturityDate): BondCatalogItem {
  return {
    ticker: item.ticker,
    ...(item.tickerMEP ? { tickerMEP: item.tickerMEP } : {}),
    ...(item.tickerCCL ? { tickerCCL: item.tickerCCL } : {}),
    name: `ON ${item.issuer} ${item.maturityDate.slice(0, 4)}`,
    type: "HARD_DOLLAR",
    subType: CORPORATE_SUBTYPE,
    currency: "USD",
    law: item.law,
    ...(item.issueDate ? { issueDate: item.issueDate } : {}),
    maturityDate: item.maturityDate,
    couponTNA: item.couponTnaPct / 100,
    residualPct: item.residualPct ?? 100,
    dayCount: item.dayCount ?? "30/360",
    priceUnit: 100,
    ...(item.recordDateLagBdays !== undefined ? { recordDateLagBdays: item.recordDateLagBdays } : {}),
    ...(item.recordDateLagCalendarDays !== undefined ? { recordDateLagCalendarDays: item.recordDateLagCalendarDays } : {}),
    cashflows: corporateContractualCashflows(item, afterISO),
  };
}

/** ONs con cronograma verificado, listas para dcfEngine y Cartera. */
export function corporateBondsWithSchedule(catalog: CorporateBondItem[]): BondCatalogItem[] {
  return catalog.filter((c) => c.cashflows !== undefined).map((c) => corporateToBondCatalogItem(c));
}

/** true si el último pago (Following) ya se hizo: la ON no tiene nada más para cobrar. */
export function isCorporateMatured(item: Pick<CorporateBondItem, "maturityDate">, todayISO: string): boolean {
  return adjustFollowingBusinessDay(item.maturityDate) <= todayISO;
}

/**
 * ONs fuera de circulación, de la más reciente a la más vieja: las cargadas como vencidas o
 * rescatadas y las del catálogo que vencieron después de cargarlas.
 */
export function listRetiredCorporates(
  catalog: CorporateBondItem[],
  retired: RetiredCorporateBond[],
  todayISO: string
): RetiredCorporateBond[] {
  const matured = catalog
    .filter((c) => isCorporateMatured(c, todayISO))
    .map((c): RetiredCorporateBond => ({
      ticker: c.ticker,
      issuer: c.issuer,
      status: "MATURED",
      endedOn: c.maturityDate,
      source: "Cronograma del catálogo",
    }));
  return [...retired, ...matured].sort((a, b) => b.endedOn.localeCompare(a.endedOn));
}
