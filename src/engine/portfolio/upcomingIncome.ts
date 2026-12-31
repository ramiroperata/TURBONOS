/**
 * Próximos vencimientos de cauciones abiertas y dividendos verificados de acciones locales (CNV).
 * Módulo puro: sin React ni red. Nunca inventa montos ni mezcla el capital de una caución con
 * los cupones contractuales de bonos y ONs.
 */
import { addDays } from "@/engine/calendar/dates";
import type { DividendCurrency, DividendNotice } from "@/types/equityData";
import type { BookHolding } from "@/types/portfolio";
import type { CashCurrency, OpenCaucionState } from "@/types/portfolioV2";

export interface StockDividendFeed {
  notices: readonly DividendNotice[];
  updatedISO: string;
}

export interface UpcomingCaucionCashflow {
  eventId: string;
  caucionId: string;
  accountId: string;
  openDate: string;
  maturityDate: string;
  termDays: number;
  tnaPct: number;
  cashCurrency: CashCurrency;
  currency: "ARS" | "USD";
  principal: number;
  expectedInterest: number;
  totalAmount: number;
  isOverdue: boolean;
  isDueToday: boolean;
}

export interface UpcomingDividendCashflow {
  id: string;
  symbol: string;
  name: string;
  shares: number;
  exDate: string | null;
  exDateVerified: boolean;
  paymentDate: string | null;
  sortDate: string;
  kind: "cash" | "in_kind";
  currency: DividendCurrency;
  amountPerShare: number | null;
  /** Solo en dividendos en efectivo en ARS o USD con monto por acción conocido. */
  estimatedTotal: number | null;
  source: "CNV";
  url: string;
  updatedISO: string;
}

export interface ExtraCashflowWindowTotals {
  arsTotal: number;
  usdTotal: number;
  count: number;
}

export interface PortfolioExtraCashflows {
  cauciones: UpcomingCaucionCashflow[];
  dividends: UpcomingDividendCashflow[];
  hasLocalStocks: boolean;
  hasCedears: boolean;
  dividendsUpdatedISO: string | null;
  caucionWindows: {
    next30Days: ExtraCashflowWindowTotals;
    next90Days: ExtraCashflowWindowTotals;
    next12Months: ExtraCashflowWindowTotals;
  };
  dividendWindows: {
    next30Days: ExtraCashflowWindowTotals;
    next90Days: ExtraCashflowWindowTotals;
    next12Months: ExtraCashflowWindowTotals;
  };
}

function emptyWindow(): ExtraCashflowWindowTotals {
  return { arsTotal: 0, usdTotal: 0, count: 0 };
}

function addToWindow(target: ExtraCashflowWindowTotals, currency: "ARS" | "USD", amount: number): void {
  if (currency === "USD") target.usdTotal += amount;
  else target.arsTotal += amount;
  target.count += 1;
}

export function buildPortfolioExtraCashflows({
  holdings,
  openCauciones,
  todayISO,
  dividendsForSymbol,
}: {
  holdings: readonly BookHolding[];
  openCauciones: readonly OpenCaucionState[];
  todayISO: string;
  dividendsForSymbol: (symbol: string) => StockDividendFeed;
}): PortfolioExtraCashflows {
  const cut30 = addDays(todayISO, 30);
  const cut90 = addDays(todayISO, 90);
  const cut12m = addDays(todayISO, 365);

  const cauciones: UpcomingCaucionCashflow[] = openCauciones
    .map((c): UpcomingCaucionCashflow => {
      const currency: "ARS" | "USD" = c.currency === "ARS" ? "ARS" : "USD";
      return {
        eventId: c.eventId,
        caucionId: c.caucionId,
        accountId: c.accountId,
        openDate: c.openDate,
        maturityDate: c.maturityDate,
        termDays: c.termDays,
        tnaPct: c.tnaPct,
        cashCurrency: c.currency,
        currency,
        principal: c.principal,
        expectedInterest: c.expectedGrossInterest,
        totalAmount: c.principal + c.expectedGrossInterest,
        isOverdue: c.maturityDate < todayISO,
        isDueToday: c.maturityDate === todayISO,
      };
    })
    .sort((a, b) => a.maturityDate.localeCompare(b.maturityDate) || a.eventId.localeCompare(b.eventId));

  const caucionWindows = {
    next30Days: emptyWindow(),
    next90Days: emptyWindow(),
    next12Months: emptyWindow(),
  };
  for (const c of cauciones) {
    // Las vencidas o que vencen hoy entran en las ventanas cortas porque el cobro ya corresponde.
    if (c.maturityDate <= cut30) addToWindow(caucionWindows.next30Days, c.currency, c.totalAmount);
    if (c.maturityDate <= cut90) addToWindow(caucionWindows.next90Days, c.currency, c.totalAmount);
    if (c.maturityDate <= cut12m) addToWindow(caucionWindows.next12Months, c.currency, c.totalAmount);
  }

  const stockShares = new Map<string, { shares: number; name: string }>();
  let hasCedears = false;
  for (const h of holdings) {
    if (!(h.quantity > 0)) continue;
    if (h.holdingClass === "cedear") {
      hasCedears = true;
      continue;
    }
    if (h.holdingClass !== "stock") continue;
    const symbol = h.symbol.trim().toUpperCase();
    if (!symbol) continue;
    const prev = stockShares.get(symbol);
    stockShares.set(symbol, {
      shares: (prev?.shares ?? 0) + h.quantity,
      name: prev?.name || h.name || symbol,
    });
  }

  const dividends: UpcomingDividendCashflow[] = [];
  let dividendsUpdatedISO: string | null = null;
  for (const [symbol, { shares, name }] of stockShares) {
    const info = dividendsForSymbol(symbol);
    if (info.updatedISO && (!dividendsUpdatedISO || info.updatedISO > dividendsUpdatedISO)) {
      dividendsUpdatedISO = info.updatedISO;
    }
    for (const notice of info.notices) {
      if (notice.status !== "verified") continue;
      const hasUpcomingPayment = notice.paymentDate !== null && notice.paymentDate >= todayISO;
      const hasUpcomingEx = notice.exDate !== null && notice.exDateVerified && notice.exDate >= todayISO;
      if (!hasUpcomingPayment && !hasUpcomingEx) continue;

      const sortDate = hasUpcomingPayment ? notice.paymentDate! : notice.exDate!;
      const canEstimate =
        notice.kind === "cash" &&
        notice.amountPerShare !== null &&
        notice.amountPerShare > 0 &&
        (notice.currency === "ARS" || notice.currency === "USD");
      dividends.push({
        id: `${symbol}-${notice.id}`,
        symbol,
        name,
        shares,
        exDate: notice.exDate,
        exDateVerified: notice.exDateVerified,
        paymentDate: notice.paymentDate,
        sortDate,
        kind: notice.kind,
        currency: notice.currency,
        amountPerShare: notice.amountPerShare,
        estimatedTotal: canEstimate ? notice.amountPerShare! * shares : null,
        source: "CNV",
        url: notice.url,
        updatedISO: info.updatedISO,
      });
    }
  }
  dividends.sort((a, b) => a.sortDate.localeCompare(b.sortDate) || a.symbol.localeCompare(b.symbol) || a.id.localeCompare(b.id));

  const dividendWindows = {
    next30Days: emptyWindow(),
    next90Days: emptyWindow(),
    next12Months: emptyWindow(),
  };
  for (const d of dividends) {
    if (d.estimatedTotal === null || d.sortDate < todayISO) continue;
    if (d.currency !== "ARS" && d.currency !== "USD") continue;
    if (d.sortDate <= cut30) addToWindow(dividendWindows.next30Days, d.currency, d.estimatedTotal);
    if (d.sortDate <= cut90) addToWindow(dividendWindows.next90Days, d.currency, d.estimatedTotal);
    if (d.sortDate <= cut12m) addToWindow(dividendWindows.next12Months, d.currency, d.estimatedTotal);
  }

  return {
    cauciones,
    dividends,
    hasLocalStocks: stockShares.size > 0,
    hasCedears,
    dividendsUpdatedISO,
    caucionWindows,
    dividendWindows,
  };
}
