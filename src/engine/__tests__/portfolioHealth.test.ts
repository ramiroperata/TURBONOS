import { describe, expect, it } from "vitest";
import { evaluatePortfolioHealth } from "@/engine/portfolio/health";
import type { DataQualityMeta } from "@/types/portfolioV2";

const HEALTHY_QUALITY: DataQualityMeta = {
  asOfDate: "2026-12-23",
  coveragePct: 100,
  pricedCount: 5,
  missingPriceIds: [],
  staleIds: [],
  missingFxEventIds: [],
  missingCostIds: [],
  priceReturnOnlyIds: [],
  negativeCashAccounts: [],
  excludedByReason: {},
  reconciliationDiff: 0,
  resultGaps: [],
};

describe("evaluatePortfolioHealth (RFC Fase 1 §6)", () => {
  it("marca ok en los 8 indicadores cuando la cartera está sana, persistente y con respaldo reciente", () => {
    const report = evaluatePortfolioHealth({
      quality: HEALTHY_QUALITY,
      storageStatus: "persisted",
      backupAgeDays: 5,
      lastWriteError: null,
    });
    expect(report.overallStatus).toBe("ok");
    expect(report.okCount).toBe(8);
    expect(report.warnCount).toBe(0);
    expect(report.errorCount).toBe(0);
  });

  it("cubre los umbrales warn y error en cobertura, stale, FX faltante, caja negativa, historia y reconciliación", () => {
    const warnReport = evaluatePortfolioHealth({
      quality: {
        ...HEALTHY_QUALITY,
        coveragePct: 92,
        staleIds: ["BONO:X1"],
        missingFxEventIds: ["ev-1"],
        priceReturnOnlyIds: ["EQ:GGAL"],
      },
      staleSharePct: 5,
      missingHistoryIds: ["stocks:NEW"],
      missingHistoryNavPct: 10,
      storageStatus: "temporary",
      backupAgeDays: 45,
    });
    expect(warnReport.overallStatus).toBe("warn");
    expect(warnReport.errorCount).toBe(0);
    expect(warnReport.indicators.find((i) => i.id === "live_price_coverage")?.severity).toBe("warn");
    expect(warnReport.indicators.find((i) => i.id === "stale_prices")?.severity).toBe("warn");
    expect(warnReport.indicators.find((i) => i.id === "missing_historical_fx")?.severity).toBe("warn");
    expect(warnReport.indicators.find((i) => i.id === "missing_history_series")?.severity).toBe("warn");
    expect(warnReport.indicators.find((i) => i.id === "equity_price_return_only")?.severity).toBe("warn");
    expect(warnReport.indicators.find((i) => i.id === "local_persistence_backup")?.severity).toBe("warn");

    const errorReport = evaluatePortfolioHealth({
      quality: {
        ...HEALTHY_QUALITY,
        coveragePct: 80,
        missingPriceIds: ["ON:ILIQ1"],
        staleIds: ["A", "B", "C"],
        negativeCashAccounts: [{ accountId: "a-1", currency: "ARS", balance: -500_000 }],
        reconciliationDiff: 1.5,
      },
      staleSharePct: 12,
      missingHistoryIds: ["stocks:MISSING"],
      missingHistoryNavPct: 25,
      lastWriteError: "QuotaExceededError",
    });
    expect(errorReport.overallStatus).toBe("error");
    expect(errorReport.indicators.find((i) => i.id === "live_price_coverage")?.severity).toBe("error");
    expect(errorReport.indicators.find((i) => i.id === "stale_prices")?.severity).toBe("error");
    expect(errorReport.indicators.find((i) => i.id === "negative_cash")?.severity).toBe("error");
    expect(errorReport.indicators.find((i) => i.id === "missing_history_series")?.severity).toBe("error");
    expect(errorReport.indicators.find((i) => i.id === "local_persistence_backup")?.severity).toBe("error");
    expect(errorReport.indicators.find((i) => i.id === "nav_reconciliation")?.severity).toBe("error");
  });
});
