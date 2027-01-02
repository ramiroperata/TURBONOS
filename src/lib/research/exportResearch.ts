/**
 * Exportación a Excel (.xlsx) multi-hoja para Investigación y Estrategias.
 * Reutiliza `writeXlsx` (sin dependencias extra). Importante: `format: "pct"` en `xlsxWriter.ts`
 * espera puntos porcentuales (12,5 para 12,5%).
 */
import { averageRate, type RiskFreeHistory } from "@/engine/riskFreeHistory";
import { HISTORICAL_CRISES } from "@/data/research/presets";
import { evaluateCrises } from "@/engine/research/backtestAnalytics";
import type { StrategyComparison } from "@/engine/research/strategies";
import { getTodayBuenosAiresISO } from "@/engine/dcfEngine";
import { triggerBlobDownload } from "@/lib/exportCsv";
import { labelOf, type LabSettings } from "@/lib/research/lab";
import { writeXlsx, XLSX_TYPE, type Sheet, type SheetCell } from "@/lib/xlsxWriter";
import {
  CASH_ASSET_ID,
  type AlignedDataset,
  type BacktestResult,
  type StrategyBacktestResult,
} from "@/types/research";

export interface ResearchExportRun {
  name: string;
  result: BacktestResult;
}

const text = (value: string): SheetCell => ({ value, format: "text" });
const bold = (value: string): SheetCell => ({ value, format: "bold" });
const title = (value: string): SheetCell => ({ value, format: "title" });
const header = (value: string): SheetCell => ({ value, format: "header" });
const dateCell = (value: string): SheetCell => ({ value, format: "date" });
const intCell = (value: number | null): SheetCell => (value === null || !Number.isFinite(value) ? text("") : { value: Math.round(value), format: "integer" });
const decCell = (value: number | null): SheetCell => (value === null || !Number.isFinite(value) ? text("") : { value, format: "decimal" });
const pctCell = (fraction: number | null): SheetCell =>
  fraction === null || !Number.isFinite(fraction) ? text("") : { value: fraction * 100, format: "pct" };

const MONTHS = ["Ene", "Feb", "Mar", "Abr", "May", "Jun", "Jul", "Ago", "Sep", "Oct", "Nov", "Dic"];

function summarizeWeightsText(weights: Readonly<Record<string, number>>): string {
  return Object.entries(weights)
    .filter(([, w]) => w >= 0.005)
    .sort((a, b) => b[1] - a[1])
    .map(([id, w]) => `${id === CASH_ASSET_ID ? "Efectivo US$ (0%)" : labelOf(id)} ${(w * 100).toFixed(1)}%`)
    .join(" · ");
}

function metricRowsOf(items: ReadonlyArray<{ name: string; result: BacktestResult | StrategyBacktestResult }>): SheetCell[][] {
  return items.map(({ name, result }) => [
    text(name),
    decCell(result.finalValue),
    decCell(result.netContributed),
    pctCell(result.metrics.totalReturn),
    pctCell(result.metrics.cagr),
    pctCell(result.investorXirr),
    pctCell(result.metrics.volatility),
    decCell(result.metrics.sharpe),
    decCell(result.metrics.sortino),
    decCell(result.metrics.calmar),
    pctCell(result.metrics.maxDrawdown),
    pctCell(result.turnoverAnnualized),
    intCell(result.rebalanceCount),
    decCell(result.totalCostsPaid),
    decCell(result.totalAnnualFeesPaid),
  ]);
}

const METRIC_HEADERS = [
  "Cartera",
  "Valor final (US$)",
  "Capital puesto (US$)",
  "Retorno total",
  "CAGR",
  "XIRR inversor",
  "Volatilidad",
  "Sharpe",
  "Sortino",
  "Calmar",
  "Caída máxima",
  "Rotación anual",
  "Rebalanceos",
  "Costos rebalanceo (US$)",
  "Costos TER (US$)",
].map(header);

export interface ResearchExportInput {
  runs: readonly ResearchExportRun[];
  activeName: string;
  activeResult: BacktestResult;
  benchmark: { label: string; result: BacktestResult } | null;
  settings: LabSettings;
  riskFreeHistory: RiskFreeHistory | null;
  dataset: AlignedDataset | null;
}

/** Los ratios usan la tasa de cada rueda: en la planilla va el promedio del período. */
function riskFreeRows(history: RiskFreeHistory | null, dates: readonly string[]): SheetCell[][] {
  const average = averageRate(history, dates);
  return [
    [bold("Tasa sin riesgo, promedio"), average === null ? text("Sin dato") : pctCell(average)],
    [bold("Fuente tasa sin riesgo"), text(average === null ? "Sin dato" : "Tesoro de EE.UU. a 3 meses, la de cada rueda")],
  ];
}

export function buildResearchWorkbookSheets(input: ResearchExportInput): Sheet[] {
  const { runs, activeName, activeResult, benchmark, settings, riskFreeHistory, dataset } = input;
  const allSeries = [...runs, ...(benchmark ? [{ name: benchmark.label, result: benchmark.result }] : [])];

  const summaryRows: SheetCell[][] = [
    [title("TURBONOS — Investigación de carteras")],
    [bold("Período común"), text(dataset?.effectiveStartDate && dataset?.effectiveEndDate ? `${dataset.effectiveStartDate} a ${dataset.effectiveEndDate}` : "Sin dato")],
    [bold("Ruedas comunes"), intCell(dataset?.tradingDays ?? null)],
    [bold("Capital inicial (US$)"), decCell(settings.initialCapital)],
    [bold("Aporte / retiro periódico (US$)"), decCell(settings.contributionFreq === "none" ? 0 : settings.periodicContribution)],
    [bold("Frecuencia de flujos"), text(settings.contributionFreq)],
    [bold("Costo por rebalanceo (pb)"), decCell(settings.transactionCostBps)],
    [bold("Costo anual TER (pb)"), decCell(settings.annualFeeBps)],
    ...riskFreeRows(riskFreeHistory, dataset?.dates ?? []),
    [],
    METRIC_HEADERS,
    ...metricRowsOf(allSeries),
  ];

  const attrRows: SheetCell[][] = [
    [
      header("Cartera"),
      header("Activo"),
      header("Peso objetivo"),
      header("Peso medio"),
      header("Peso final"),
      header("Retorno activo"),
      header("Aporte retorno (Carino)"),
      header("Aporte peor caída"),
    ],
    ...runs.flatMap(({ name, result }) =>
      result.assetAttribution.map((row) => [
        text(name),
        text(labelOf(row.assetId)),
        pctCell(row.targetWeight),
        pctCell(row.averageWeight),
        pctCell(row.finalWeight),
        pctCell(row.assetTotalReturn),
        pctCell(row.returnContribution),
        pctCell(row.worstDrawdownContribution),
      ])
    ),
  ];

  const basePoints = allSeries[0]?.result.points ?? [];
  const evoHeader: SheetCell[] = [
    header("Fecha"),
    ...allSeries.flatMap((s) => [header(`${s.name} (Base 100)`), header(`${s.name} (US$)`)]),
  ];
  const evoRows: SheetCell[][] = [
    evoHeader,
    ...basePoints.map((pt, idx) => [
      dateCell(pt.date),
      ...allSeries.flatMap((s) => {
        const p = s.result.points[idx];
        return p ? [decCell(p.twrIndex * 100), decCell(p.value)] : [text(""), text("")];
      }),
    ]),
  ];

  const monthlyRows: SheetCell[][] = [
    [title(`Retornos mensuales — ${activeName}`)],
    [header("Año"), header("Total"), ...MONTHS.map(header)],
    ...activeResult.calendar.map((row) => [
      intCell(row.year),
      pctCell(row.total),
      ...row.months.map((m) => pctCell(m)),
    ]),
  ];

  const crisesBySeries = allSeries.map((s) =>
    evaluateCrises(
      s.result.points.map((p) => p.date),
      s.result.dailyReturns,
      HISTORICAL_CRISES
    )
  );
  const crisisRows: SheetCell[][] = [
    [
      header("Crisis"),
      header("Desde"),
      header("Hasta"),
      ...allSeries.flatMap((s) => [header(`${s.name} Ret.`), header(`${s.name} Caída máx.`)]),
    ],
    ...HISTORICAL_CRISES.map((c, idx) => [
      text(c.label),
      dateCell(c.from),
      dateCell(c.to),
      ...crisesBySeries.flatMap((rows) => {
        const cell = rows[idx];
        return cell?.covered ? [pctCell(cell.totalReturn), pctCell(cell.maxDrawdown)] : [text("fuera de rango"), text("")];
      }),
    ]),
  ];

  return [
    { name: "Resumen", rows: summaryRows, widths: [28, 18, 18, 14, 12, 14, 13, 10, 10, 10, 14, 14, 12, 20, 16], frozenRows: 0 },
    { name: "Pesos y atribución", rows: attrRows, widths: [22, 22, 14, 14, 14, 15, 22, 18], frozenRows: 1 },
    { name: "Evolución", rows: evoRows, widths: [13, ...allSeries.flatMap(() => [18, 16])], frozenRows: 1 },
    { name: "Retornos mensuales", rows: monthlyRows, widths: [8, 12, ...MONTHS.map(() => 10)], frozenRows: 2 },
    { name: "Crisis", rows: crisisRows, widths: [24, 13, 13, ...allSeries.flatMap(() => [15, 17])], frozenRows: 1 },
  ];
}

export interface StrategyExportInput {
  comparison: StrategyComparison;
  strategyLabel: string;
  activeName: string;
  benchmarkLabel: string | null;
  settings: LabSettings;
  riskFreeHistory: RiskFreeHistory | null;
}

export function buildStrategyWorkbookSheets(input: StrategyExportInput): Sheet[] {
  const { comparison, strategyLabel, activeName, benchmarkLabel, settings, riskFreeHistory } = input;
  const { strategy, activeFixed, equalWeight, inSample, benchmark, sharpeGap, cagrGap } = comparison;
  const allSeries: Array<{ name: string; result: BacktestResult | StrategyBacktestResult }> = [
    { name: "Estrategia (OOS)", result: strategy },
    ...(activeFixed ? [{ name: activeName, result: activeFixed }] : []),
    ...(equalWeight ? [{ name: "1/N", result: equalWeight }] : []),
    ...(inSample ? [{ name: "In-Sample", result: inSample }] : []),
    ...(benchmark ? [{ name: benchmarkLabel ?? "Benchmark", result: benchmark }] : []),
  ];

  const summaryRows: SheetCell[][] = [
    [title(`TURBONOS — Estrategia: ${strategyLabel}`)],
    [bold("Período OOS"), text(`${strategy.startDate} a ${strategy.endDate}`)],
    [bold("Ruedas de calentamiento"), intCell(strategy.warmupDays)],
    [bold("Frecuencia de decisión"), text(strategy.config.rebalanceFreq)],
    [bold("Ventanas / respaldos"), text(`${strategy.totalWindows} / ${strategy.fallbackCount}`)],
    [bold("Brecha Sharpe (OOS - IS)"), decCell(sharpeGap)],
    [bold("Brecha CAGR (OOS - IS)"), pctCell(cagrGap)],
    [bold("Capital inicial (US$)"), decCell(settings.initialCapital)],
    [bold("Costo por rebalanceo (pb)"), decCell(settings.transactionCostBps)],
    [bold("Costo anual TER (pb)"), decCell(settings.annualFeeBps)],
    ...riskFreeRows(riskFreeHistory, strategy.points.map((p) => p.date)),
    [],
    METRIC_HEADERS,
    ...metricRowsOf(allSeries),
  ];

  const evoHeader: SheetCell[] = [
    header("Fecha"),
    ...allSeries.flatMap((s) => [header(`${s.name} (Base 100)`), header(`${s.name} (US$)`)]),
  ];
  const evoRows: SheetCell[][] = [
    evoHeader,
    ...strategy.points.map((pt, idx) => [
      dateCell(pt.date),
      ...allSeries.flatMap((s) => {
        const p = s.result.points[idx];
        return p ? [decCell(p.twrIndex * 100), decCell(p.value)] : [text(""), text("")];
      }),
    ]),
  ];

  const attrRows: SheetCell[][] = [
    [
      header("Activo"),
      header("Peso medio"),
      header("Peso final"),
      header("Retorno activo"),
      header("Aporte retorno (Carino)"),
      header("Aporte peor caída"),
    ],
    ...strategy.assetAttribution.map((row) => [
      text(labelOf(row.assetId)),
      pctCell(row.averageWeight),
      pctCell(row.finalWeight),
      pctCell(row.assetTotalReturn),
      pctCell(row.returnContribution),
      pctCell(row.worstDrawdownContribution),
    ]),
  ];

  const rebalRows: SheetCell[][] = [
    [header("Fecha"), header("Rotación"), header("Asignación"), header("Respaldo")],
    ...strategy.rebalanceHistory.map((ev) => [
      dateCell(ev.date),
      pctCell(ev.turnover),
      text(summarizeWeightsText(ev.weights)),
      text(ev.usedFallback ? "Sí" : "No"),
    ]),
  ];

  return [
    { name: "Resumen OOS", rows: summaryRows, widths: [28, 18, 18, 14, 12, 14, 13, 10, 10, 10, 14, 14, 12, 20, 16], frozenRows: 0 },
    { name: "Evolución OOS", rows: evoRows, widths: [13, ...allSeries.flatMap(() => [18, 16])], frozenRows: 1 },
    { name: "Atribución", rows: attrRows, widths: [22, 14, 14, 15, 22, 18], frozenRows: 1 },
    { name: "Rebalanceos", rows: rebalRows, widths: [13, 12, 52, 12], frozenRows: 1 },
  ];
}

export function exportResearchXlsx(input: ResearchExportInput): void {
  const bytes = writeXlsx(buildResearchWorkbookSheets(input));
  const filename = `turbonos-investigacion-${getTodayBuenosAiresISO()}.xlsx`;
  triggerBlobDownload(filename, new Blob([bytes], { type: XLSX_TYPE }));
}

export function exportStrategyXlsx(input: StrategyExportInput): void {
  const bytes = writeXlsx(buildStrategyWorkbookSheets(input));
  const filename = `turbonos-estrategia-${getTodayBuenosAiresISO()}.xlsx`;
  triggerBlobDownload(filename, new Blob([bytes], { type: XLSX_TYPE }));
}
