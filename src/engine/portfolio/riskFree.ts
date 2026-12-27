import { BENCHMARK_PRESETS, benchmarkReturns, type ReturnPanel } from "@/engine/portfolio/returnPanel";
import type { PortfolioReturns } from "@/engine/portfolio/returnSeries";
import { computeRiskAdjustedMetrics, type RiskAdjustedMetrics } from "@/engine/portfolio/twr";
import { formatDateAR, formatPct } from "@/lib/format";
import type { BaseCurrency } from "@/types/portfolioV2";
import type { UstCurve } from "@/types/turbonos";

const SESSIONS = 252;
const TAMAR = BENCHMARK_PRESETS.find((b) => b.id === "tamar")!;
const UST_YEARS = 0.25;

export interface RiskAdjusted {
  /** null: falta la tasa libre de riesgo, y sin ella Sharpe y Sortino no significan nada. */
  metrics: RiskAdjustedMetrics | null;
  /** Qué tasa se usó, con su fecha. */
  riskFree: string;
}

/** Sharpe, Sortino y Calmar contra la tasa sin riesgo de la moneda en que se mide. */
export function riskAdjusted(base: BaseCurrency, daily: PortfolioReturns["daily"], panel: ReturnPanel, ust: UstCurve | null): RiskAdjusted {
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
  const point = ust?.points.find((p) => Math.abs(p.years - UST_YEARS) < 0.01);
  if (!ust || !point) return { metrics: null, riskFree: "sin dato del Tesoro de EE.UU. a 3 meses" };
  return {
    metrics: computeRiskAdjustedMetrics(returns, (1 + point.yieldPct / 100) ** (1 / SESSIONS) - 1),
    riskFree: `Tesoro de EE.UU. a 3 meses, ${formatPct(point.yieldPct, 2)} al ${formatDateAR(ust.asOfDate)}${ust.source === "STATIC_FALLBACK" ? " (dato de respaldo)" : ""}`,
  };
}
