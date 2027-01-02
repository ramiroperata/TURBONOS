import { BENCHMARK_PRESETS, benchmarkReturns, type ReturnPanel } from "@/engine/portfolio/returnPanel";
import type { PortfolioReturns } from "@/engine/portfolio/returnSeries";
import { averageRate, dailyRiskFree, isCovered, type RiskFreeHistory } from "@/engine/riskFreeHistory";
import { computeRiskAdjustedMetrics, type RiskAdjustedMetrics } from "@/engine/portfolio/twr";
import { formatPct } from "@/lib/format";
import type { BaseCurrency } from "@/types/portfolioV2";

const TAMAR = BENCHMARK_PRESETS.find((b) => b.id === "tamar")!;

export interface RiskAdjusted {
  /** null: falta la tasa libre de riesgo, y sin ella Sharpe y Sortino no significan nada. */
  metrics: RiskAdjustedMetrics | null;
  /** Qué tasa se usó. */
  riskFree: string;
}

/** Sharpe, Sortino y Calmar contra la tasa sin riesgo de la moneda en que se mide. */
export function riskAdjusted(base: BaseCurrency, daily: PortfolioReturns["daily"], panel: ReturnPanel, ust: RiskFreeHistory | null): RiskAdjusted {
  const returns = daily.map((d) => d.value);
  if (base === "REAL_CER" || base === "REAL_IPC") return { metrics: computeRiskAdjustedMetrics(returns, 0), riskFree: "0% real" };
  if (base === "ARS") {
    const rates = benchmarkReturns(panel, TAMAR, "ARS");
    const both = daily.flatMap((d) => (rates[d.index] === null ? [] : [{ r: d.value, rf: rates[d.index]! }]));
    // Una rueda sin TAMAR no se completa con cero: con pocas no hay ratio.
    const isEnough = both.length >= daily.length * 0.95 && both.length > 0;
    return {
      metrics: isEnough ? computeRiskAdjustedMetrics(both.map((b) => b.r), both.map((b) => b.rf)) : null,
      riskFree: isEnough ? "TAMAR de cada rueda" : "sin dato de TAMAR",
    };
  }
  // Cada retorno va con la tasa de la rueda anterior, que es la que se conocía al empezar.
  const bases = [...daily.map((d) => panel.dates[Math.max(0, d.index - 1)]), ""];
  const rates = dailyRiskFree(ust, bases);
  if (!isCovered(rates)) return { metrics: null, riskFree: "sin dato del Tesoro de EE.UU. a 3 meses" };
  return {
    metrics: computeRiskAdjustedMetrics(returns, rates),
    riskFree: `Tesoro de EE.UU. a 3 meses de cada rueda, ${formatPct(averageRate(ust, bases)! * 100, 2)} en promedio`,
  };
}
