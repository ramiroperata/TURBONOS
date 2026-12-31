import { describe, expect, it } from "vitest";
import { buildPortfolioExtraCashflows, type StockDividendFeed } from "@/engine/portfolio/upcomingIncome";
import type { DividendNotice } from "@/types/equityData";
import type { BookHolding } from "@/types/portfolio";
import type { OpenCaucionState } from "@/types/portfolioV2";

const TODAY = "2026-12-31";

function caucion(p: Partial<OpenCaucionState> = {}): OpenCaucionState {
  return {
    caucionId: "c-1",
    eventId: "ev-1",
    accountId: "acc-1",
    currency: "ARS",
    principal: 100_000,
    tnaPct: 36.5,
    termDays: 10,
    openDate: "2026-12-28",
    maturityDate: "2027-01-07",
    elapsedDays: 3,
    expectedGrossInterest: 1_000,
    accruedInterest: 300,
    carryingValue: 100_300,
    ...p,
  };
}

function stockHolding(symbol: string, quantity: number, name = symbol): BookHolding {
  return {
    key: `stock:${symbol}`,
    symbol,
    name,
    holdingClass: "stock",
    quantity,
    species: null,
    currency: "ARS",
    price: 1000,
    priceUnit: 1,
    priceSource: "live",
    priceDate: TODAY,
    priceEstimatedFrom: null,
    valueArs: quantity * 1000,
    valueUsd: quantity,
    weightPct: 10,
    costArs: null,
    costUsd: null,
    pnlArs: null,
    pnlArsPct: null,
    pnlUsd: null,
    pnlUsdPct: null,
    dayChangePct: null,
    dayPnlArs: null,
    dayPnlUsd: null,
    yieldPct: null,
    yieldLabel: null,
    modifiedDuration: null,
    feedKey: `stocks:${symbol}`,
    fromTrades: false,
    positionId: null,
    missingLiveFx: false,
  } as unknown as BookHolding;
}

function notice(p: Partial<DividendNotice> = {}): DividendNotice {
  return {
    id: "n-1",
    filedDate: "2026-12-20",
    resolutionDate: "2026-12-20",
    recordDate: "2027-01-08",
    exDate: "2027-01-07",
    exDateVerified: true,
    exDateSource: "record",
    paymentDate: "2027-01-12",
    kind: "cash",
    currency: "ARS",
    amountPerShare: 50,
    totalAmount: null,
    capitalPct: null,
    status: "verified",
    issue: null,
    url: "https://www.cnv.gov.ar/SitioWeb/HechosRelevantes/1",
    ...p,
  };
}

describe("buildPortfolioExtraCashflows", () => {
  it("clasifica cauciones vencidas, de hoy y futuras en ARS y USD", () => {
    const result = buildPortfolioExtraCashflows({
      holdings: [],
      openCauciones: [
        caucion({ caucionId: "c-late", eventId: "ev-late", maturityDate: "2026-12-29", currency: "ARS", principal: 50_000, expectedGrossInterest: 500 }),
        caucion({ caucionId: "c-today", eventId: "ev-today", maturityDate: TODAY, currency: "USD_MEP", principal: 2_000, expectedGrossInterest: 20 }),
        caucion({ caucionId: "c-60", eventId: "ev-60", maturityDate: "2027-02-15", currency: "USD_CCL", principal: 1_000, expectedGrossInterest: 15 }),
        caucion({ caucionId: "c-far", eventId: "ev-far", maturityDate: "2027-06-01", currency: "ARS", principal: 200_000, expectedGrossInterest: 10_000 }),
      ],
      todayISO: TODAY,
      dividendsForSymbol: () => ({ notices: [], updatedISO: "2026-12-30" }),
    });

    expect(result.cauciones.map((c) => c.caucionId)).toEqual(["c-late", "c-today", "c-60", "c-far"]);
    expect(result.cauciones[0]).toMatchObject({ isOverdue: true, isDueToday: false, currency: "ARS", totalAmount: 50_500 });
    expect(result.cauciones[1]).toMatchObject({ isOverdue: false, isDueToday: true, currency: "USD", totalAmount: 2_020 });
    expect(result.cauciones[2]).toMatchObject({ currency: "USD", totalAmount: 1_015 });
    expect(result.caucionWindows.next30Days).toEqual({ arsTotal: 50_500, usdTotal: 2_020, count: 2 });
    expect(result.caucionWindows.next90Days).toEqual({ arsTotal: 50_500, usdTotal: 3_035, count: 3 });
    expect(result.caucionWindows.next12Months).toEqual({ arsTotal: 260_500, usdTotal: 3_035, count: 4 });
  });

  it("suma dividendos verificados CNV sobre la tenencia agregada y omite no verificados o pasados", () => {
    const feeds: Record<string, StockDividendFeed> = {
      YPFD: {
        updatedISO: "2026-12-28",
        notices: [
          notice({ id: "cash-ars", paymentDate: "2027-01-15", exDate: "2027-01-12", currency: "ARS", amountPerShare: 120 }),
          notice({ id: "in-kind", paymentDate: "2027-02-01", kind: "in_kind", amountPerShare: 10 }),
          notice({ id: "missing-amt", paymentDate: "2027-02-10", amountPerShare: null }),
          notice({ id: "quarantined", paymentDate: "2027-01-20", status: "quarantined", amountPerShare: 999 }),
          notice({ id: "pdf", paymentDate: "2027-01-21", status: "pdf_only", amountPerShare: 999 }),
          notice({ id: "past", paymentDate: "2026-12-01", exDate: "2026-11-28", amountPerShare: 50 }),
        ],
      },
      GGAL: {
        updatedISO: "2026-12-30",
        notices: [
          notice({ id: "ex-only", paymentDate: null, exDate: "2027-03-10", exDateVerified: true, currency: "USD", amountPerShare: 0.5 }),
          notice({ id: "ex-unverified", paymentDate: null, exDate: "2027-01-05", exDateVerified: false, currency: "USD", amountPerShare: 2 }),
        ],
      },
    };

    const result = buildPortfolioExtraCashflows({
      holdings: [
        stockHolding("YPFD", 10, "YPF"),
        stockHolding("ypfd", 5, "YPF"),
        stockHolding("GGAL", 100, "Galicia"),
        { ...stockHolding("AAPL", 4, "Apple"), holdingClass: "cedear" } as unknown as BookHolding,
      ],
      openCauciones: [],
      todayISO: TODAY,
      dividendsForSymbol: (symbol) => feeds[symbol] ?? { notices: [], updatedISO: "" },
    });

    expect(result.hasLocalStocks).toBe(true);
    expect(result.hasCedears).toBe(true);
    expect(result.dividendsUpdatedISO).toBe("2026-12-30");
    expect(result.dividends.map((d) => d.id)).toEqual([
      "YPFD-cash-ars",
      "YPFD-in-kind",
      "YPFD-missing-amt",
      "GGAL-ex-only",
    ]);
    expect(result.dividends[0]).toMatchObject({ shares: 15, estimatedTotal: 1_800, sortDate: "2027-01-15" });
    expect(result.dividends[1].estimatedTotal).toBeNull();
    expect(result.dividends[2].estimatedTotal).toBeNull();
    expect(result.dividends[3]).toMatchObject({ shares: 100, estimatedTotal: 50, sortDate: "2027-03-10", currency: "USD" });
    expect(result.dividendWindows.next30Days).toEqual({ arsTotal: 1_800, usdTotal: 0, count: 1 });
    expect(result.dividendWindows.next90Days).toEqual({ arsTotal: 1_800, usdTotal: 50, count: 2 });
    expect(result.dividendWindows.next12Months).toEqual({ arsTotal: 1_800, usdTotal: 50, count: 2 });
  });
});
