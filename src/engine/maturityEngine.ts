import { addDays, format, parseISO } from "date-fns";
import { adjustFollowingBusinessDay } from "@/lib/calendarAR";
import { diffCalendarDays, getSettlementDateTPlus1 } from "@/engine/dcfEngine";
import type { BondCatalogItem, MaturitiesAnalytics, MaturityYearBucket, PaymentScheduleRow } from "@/types/turbonos";

export type DollarDebtFilter = "ALL" | "ARG" | "NY" | "BOPREAL";

function matchesFilter(bond: BondCatalogItem, filter: DollarDebtFilter): boolean {
  if (filter === "ALL") return true;
  if (filter === "BOPREAL") return bond.type === "BOPREAL";
  return bond.type === "HARD_DOLLAR" && (bond.law === "NY") === (filter === "NY");
}

/**
 * Pagos en dólares de los bonos del catálogo por lo que hay en circulación, desde la próxima
 * liquidación. Los de la deuda en pesos salen de `listPayments`, que usa las valuaciones.
 */
export function computeMaturitiesAnalytics(params: {
  catalog: readonly BondCatalogItem[];
  /** Valor nominal en circulación, en millones. */
  outstandingVnoUsdM: Readonly<Record<string, number>>;
  valuationDateISO: string;
  lawFilter: DollarDebtFilter;
}): MaturitiesAnalytics {
  const { catalog, outstandingVnoUsdM, valuationDateISO, lawFilter } = params;
  const settlementDate = getSettlementDateTPlus1(valuationDateISO);
  const cutoff12m = format(addDays(parseISO(`${settlementDate}T12:00:00`), 365), "yyyy-MM-dd");

  const byYearMap = new Map<number, { capital: number; interest: number }>();
  const scheduleRows: PaymentScheduleRow[] = [];
  let totalCapitalUsdM = 0;
  let totalInterestUsdM = 0;
  let next12mUsdM = 0;
  let lastPaymentDate: string | null = null;

  for (const bond of catalog) {
    if (bond.type !== "HARD_DOLLAR" && bond.type !== "BOPREAL") continue;
    if (!matchesFilter(bond, lawFilter)) continue;
    const stockVnoM = outstandingVnoUsdM[bond.ticker] ?? 0;
    for (const cf of bond.cashflows) {
      const payDate = adjustFollowingBusinessDay(cf.date);
      if (diffCalendarDays(settlementDate, payDate) <= 0) continue;
      const capital = stockVnoM * ((cf.amortization ?? 0) / 100);
      const interest = stockVnoM * ((cf.interest ?? 0) / 100);
      scheduleRows.push({
        date: payDate,
        contractualDate: cf.date,
        ticker: bond.ticker,
        isBopreal: bond.type === "BOPREAL",
        stockAmountUsdM: stockVnoM > 0 ? capital + interest : null,
      });
      if (stockVnoM === 0) continue;

      const year = Number(payDate.slice(0, 4));
      const bucket = byYearMap.get(year) ?? { capital: 0, interest: 0 };
      byYearMap.set(year, { capital: bucket.capital + capital, interest: bucket.interest + interest });
      totalCapitalUsdM += capital;
      totalInterestUsdM += interest;
      if (payDate <= cutoff12m) next12mUsdM += capital + interest;
      if (lastPaymentDate === null || payDate > lastPaymentDate) lastPaymentDate = payDate;
    }
  }

  const byYear: MaturityYearBucket[] = [...byYearMap]
    .sort((a, b) => a[0] - b[0])
    .map(([year, { capital, interest }]) => ({ year, capitalUsdM: capital, interestUsdM: interest, totalUsdM: capital + interest }));
  scheduleRows.sort((a, b) => a.date.localeCompare(b.date) || a.ticker.localeCompare(b.ticker));

  return { byYear, scheduleRows, totalCapitalUsdM, totalInterestUsdM, next12mUsdM, lastPaymentDate };
}
