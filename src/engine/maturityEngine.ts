import { addDays, format, parseISO } from "date-fns";
import { adjustFollowingBusinessDay } from "@/lib/calendarAR";
import { diffCalendarDays, getSettlementDateTPlus1 } from "@/engine/dcfEngine";
import type {
  BondCatalogItem,
  BondType,
  BondValuation,
  MaturitiesAnalytics,
  MaturityYearBucket,
  PaymentScheduleRow,
  UpcomingPaymentGroup,
} from "@/types/turbonos";

function familyDisplayLabel(type: BondType): string {
  switch (type) {
    case "HARD_DOLLAR":
      return "Soberanos";
    case "BOPREAL":
      return "BOPREAL";
    case "FIXED":
      return "Tasa Fija";
    case "CER":
      return "CER";
    case "TAMAR":
      return "TAMAR";
    case "DUAL_CER_TAMAR":
    case "DUAL_TAMAR_DL":
      return "Duales";
    case "DOLLAR_LINKED":
      return "Dólar Linked";
  }
}

export function computeMaturitiesAnalytics(params: {
  catalog: BondCatalogItem[];
  valuations: BondValuation[];
  outstandingVnoUsdM: Record<string, number>;
  valuationDateISO: string;
  lawFilter: "ALL" | "ARG" | "NY" | "BOPREAL";
}): MaturitiesAnalytics {
  const {
    catalog,
    valuations,
    outstandingVnoUsdM,
    valuationDateISO,
    lawFilter,
  } = params;

  const settlementDate = getSettlementDateTPlus1(valuationDateISO);
  const cutoff12m = format(
    addDays(parseISO(`${settlementDate}T12:00:00`), 365),
    "yyyy-MM-dd"
  );

  const byYearMap = new Map<number, { capital: number; interest: number }>();
  const upcomingMap = new Map<
    string,
    { capital: number; interest: number; tickers: Set<string> }
  >();

  let totalCapitalUsdM = 0;
  let totalInterestUsdM = 0;
  let next12mUsdM = 0;
  let lastPaymentDate: string | null = null;
  let bondCount = 0;

  const valByTicker = new Map(valuations.map((v) => [v.bond.ticker, v]));
  const scheduleRows: PaymentScheduleRow[] = [];

  for (const bond of catalog) {
    const isUsd = bond.type === "HARD_DOLLAR" || bond.type === "BOPREAL";
    const famLabel = familyDisplayLabel(bond.type);
    const val = valByTicker.get(bond.ticker);

    if (isUsd) {
      const matchesLaw =
        lawFilter === "ALL" ||
        (lawFilter === "BOPREAL" && bond.type === "BOPREAL") ||
        (lawFilter === "ARG" &&
          bond.type === "HARD_DOLLAR" &&
          bond.law !== "NY") ||
        (lawFilter === "NY" &&
          bond.type === "HARD_DOLLAR" &&
          bond.law === "NY");

      const stockVnoM = outstandingVnoUsdM[bond.ticker] ?? 0;
      if (matchesLaw && stockVnoM > 0) {
        bondCount += 1;
      }

      let remResidual = bond.residualPct ?? 100;
      for (const cf of bond.cashflows) {
        const payDate = adjustFollowingBusinessDay(cf.date);
        if (diffCalendarDays(settlementDate, payDate) <= 0) continue;

        const amort = cf.amortization ?? 0;
        const coupon = cf.interest ?? 0;
        const total = cf.amount ?? amort + coupon;
        const residualBefore = cf.residualBefore ?? remResidual;
        remResidual = Math.max(0, residualBefore - amort);

        const capUsdM = stockVnoM * (amort / 100);
        const intUsdM = stockVnoM * (coupon / 100);
        const totUsdM = capUsdM + intUsdM;

        if (matchesLaw && stockVnoM > 0) {
          const year = Number(payDate.slice(0, 4));
          const bucket = byYearMap.get(year) ?? { capital: 0, interest: 0 };
          bucket.capital += capUsdM;
          bucket.interest += intUsdM;
          byYearMap.set(year, bucket);

          const up = upcomingMap.get(payDate) ?? {
            capital: 0,
            interest: 0,
            tickers: new Set<string>(),
          };
          up.capital += capUsdM;
          up.interest += intUsdM;
          up.tickers.add(bond.ticker);
          upcomingMap.set(payDate, up);

          totalCapitalUsdM += capUsdM;
          totalInterestUsdM += intUsdM;
          if (payDate <= cutoff12m) {
            next12mUsdM += totUsdM;
          }
          if (lastPaymentDate === null || payDate > lastPaymentDate) {
            lastPaymentDate = payDate;
          }
        }

        scheduleRows.push({
          date: payDate,
          contractualDate: cf.date,
          ticker: bond.ticker,
          familyLabel: famLabel,
          law: bond.law ?? "ARG",
          currency: "USD",
          residualPct: residualBefore,
          couponPer100: coupon,
          amortizationPer100: amort,
          totalPer100: total,
          stockAmountUsdM: stockVnoM > 0 ? totUsdM : null,
        });
      }
    } else if (val) {
      // Residual en unidades contractuales (VN real en CER, USD en DL, VN en el resto):
      // nominalPrincipal ya viene indexado en pesos y saturaba el residual en 100%.
      const contractualAmort = (contractualDate: string): number => {
        const cf = bond.cashflows.find((c) => c.date === contractualDate);
        if (!cf) return 0;
        if (cf.realAmortization !== undefined) return cf.realAmortization;
        if (cf.usdAmortization !== undefined) return cf.usdAmortization;
        if (cf.usdAmount !== undefined) return Math.max(0, cf.usdAmount - (cf.usdInterest ?? 0));
        if (cf.amortization !== undefined) return cf.amortization;
        return Math.max(0, (cf.amount ?? 0) - (cf.interest ?? 0));
      };
      let runningPrincipal = val.projectedFlows.reduce(
        (s, f) => s + contractualAmort(f.date),
        0
      );
      for (const pf of val.projectedFlows) {
        const payDate = pf.paymentDate ?? pf.date;
        const residual = runningPrincipal > 0 ? runningPrincipal : bond.residualPct ?? 100;
        runningPrincipal = Math.max(0, runningPrincipal - contractualAmort(pf.date));
        scheduleRows.push({
          date: payDate,
          contractualDate: pf.date,
          ticker: bond.ticker,
          familyLabel: famLabel,
          law: bond.law ?? "ARG",
          currency: "ARS",
          residualPct: Math.min(100, residual),
          couponPer100: pf.nominalCoupon,
          amortizationPer100: pf.nominalPrincipal,
          totalPer100: pf.nominalAmount,
          stockAmountUsdM: null,
        });
      }
    }
  }

  const byYear: MaturityYearBucket[] = Array.from(byYearMap.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([year, val]) => ({
      year,
      capitalUsdM: val.capital,
      interestUsdM: val.interest,
      totalUsdM: val.capital + val.interest,
    }));

  const upcomingUsd: UpcomingPaymentGroup[] = Array.from(upcomingMap.entries())
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([date, val]) => ({
      date,
      capitalUsdM: val.capital,
      interestUsdM: val.interest,
      totalUsdM: val.capital + val.interest,
      tickers: Array.from(val.tickers).sort(),
    }));

  scheduleRows.sort(
    (a, b) => a.date.localeCompare(b.date) || a.ticker.localeCompare(b.ticker)
  );

  return {
    byYear,
    upcomingUsd,
    scheduleRows,
    totalCapitalUsdM,
    totalInterestUsdM,
    next12mUsdM,
    lastPaymentDate,
    bondCount,
  };
}
