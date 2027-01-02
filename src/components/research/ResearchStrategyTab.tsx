"use client";

import { useDeferredValue, useMemo, useState } from "react";
import { FileSpreadsheet, SlidersHorizontal } from "lucide-react";
import { HISTORICAL_CRISES } from "@/data/research/presets";
import { evaluateCrises } from "@/engine/research/backtestAnalytics";
import { runParameterSensitivity } from "@/engine/research/sensitivity";
import { buildStrategyComparison, strategyUsesDefensive, strategyWarmupDays } from "@/engine/research/strategies";
import { formatDateAR, formatMoney, formatNumberAR } from "@/lib/format";
import { exportStrategyXlsx } from "@/lib/research/exportResearch";
import { groupOf, GROUPS, labelOf, specOf, type LabSettings } from "@/lib/research/lab";
import {
  CASH_ASSET_ID,
  type BacktestResult,
  type CovarianceMethod,
  type OptimizedPortfolioKind,
  type PortfolioMetrics,
  type ResearchAssetId,
  type SensitivityCell,
  type SensitivityGrid,
  type SensitivityMetric,
  type StrategyBacktestResult,
  type StrategyBaseWeightsMode,
  type StrategyConfig,
  type StrategyKind,
  type StrategyRebalanceFreq,
  type WalkForwardWindowType,
} from "@/types/research";
import { HowItWorks } from "../macro/TrendBlock";
import { NumericInput } from "../NumericInput";
import { Card, DataTable, EmptyChart, Figures, Legend, Segmented, SignedNumber, TableToggle, type DataColumn, type Figure } from "../portfolio/ui";
import { legendOf, ResearchSeriesChart, ResearchWeightsAreaChart, rowsOf, type ChartRow, type ChartSeries } from "./ResearchCharts";
import { KINDS, type OptimizerSettings } from "./ResearchOptimizerTab";
import { BENCHMARK_COLOR, BUTTON, Field, FIELD, NameWithDot, Notices, num, NUMBER_FIELD, orNoData, pct, type ResearchTabProps } from "./shared";

const STRATEGIES: ReadonlyArray<{ value: StrategyKind; label: string; help: string }> = [
  {
    value: "walk_forward",
    label: "Walk-Forward",
    help: "Re-optimiza los pesos en cada corte usando solo el historial previo, respetando tus límites de Optimización.",
  },
  {
    value: "momentum",
    label: "Momentum",
    help: "Elige los K activos con mejor retorno reciente. Con filtro absoluto, lo que no supera al refugio se deriva allí.",
  },
  {
    value: "trend_sma",
    label: "Tendencia (SMA)",
    help: "Mantiene el peso base si el precio está sobre su media móvil simple y lo pasa al refugio si cae por debajo.",
  },
  {
    value: "inverse_vol",
    label: "Volatilidad inversa",
    help: "Asigna peso proporcional a la inversa de la volatilidad reciente, respetando el tope máximo por activo.",
  },
  {
    value: "vol_target",
    label: "Control de vol.",
    help: "Escala la cartera base hacia abajo cuando la volatilidad reciente supera el objetivo, sin apalancamiento (tope 100%).",
  },
];

const FREQS: ReadonlyArray<{ value: StrategyRebalanceFreq; label: string }> = [
  { value: "monthly", label: "Mensual" },
  { value: "quarterly", label: "Trimestral" },
  { value: "annual", label: "Anual" },
];

const WINDOWS: ReadonlyArray<{ value: WalkForwardWindowType; label: string }> = [
  { value: "rolling", label: "Móvil" },
  { value: "expanding", label: "Acumulada" },
];

const BASE_WEIGHTS: ReadonlyArray<{ value: StrategyBaseWeightsMode; label: string }> = [
  { value: "portfolio", label: "Cartera activa" },
  { value: "equal", label: "Partes iguales" },
];

const OPTIMIZER_OPTIONS: ReadonlyArray<{ value: OptimizedPortfolioKind; label: string }> = KINDS.map(({ kind, name }) => ({
  value: kind,
  label: name,
}));

const IN_SAMPLE_COLOR = "var(--signal-warn)";
const EQUAL_COLOR = "var(--data-series-4)";
const FIXED_COLOR = "var(--data-series-3)";

type GrowthMode = "twr" | "capital";
type DetailView = "attribution" | "history";

interface KpiRow {
  label: string;
  read: (m: PortfolioMetrics, extra: { finalValue: number; netContributed: number; turnover: number | null; costs: number; fees: number; xirr: number | null; rebalances: number }) => string;
}

const KPIS: readonly KpiRow[] = [
  { label: "Valor final", read: (_, e) => formatMoney(e.finalValue, "USD", false, 0) },
  { label: "Retorno total", read: (m) => orNoData(m.totalReturn, (v) => pct(v, 1, true)) },
  { label: "CAGR", read: (m) => orNoData(m.cagr, (v) => pct(v)) },
  { label: "Volatilidad", read: (m) => orNoData(m.volatility, (v) => pct(v)) },
  { label: "Sharpe", read: (m) => orNoData(m.sharpe, num) },
  { label: "Caída máxima", read: (m) => orNoData(m.maxDrawdown, (v) => pct(v)) },
  { label: "Rotación anual", read: (_, e) => orNoData(e.turnover, (v) => pct(v)) },
];

const MORE: readonly KpiRow[] = [
  { label: "XIRR inversor", read: (_, e) => orNoData(e.xirr, (v) => pct(v)) },
  { label: "Sortino", read: (m) => orNoData(m.sortino, num) },
  { label: "Calmar", read: (m) => orNoData(m.calmar, num) },
  { label: "Omega", read: (m) => orNoData(m.omega, num) },
  { label: "VaR 95% (1 rueda)", read: (m) => orNoData(m.var95, (v) => pct(v, 2)) },
  { label: "CVaR 95%", read: (m) => orNoData(m.cvar95, (v) => pct(v, 2)) },
  { label: "Capital puesto", read: (_, e) => formatMoney(e.netContributed, "USD", false, 0) },
  { label: "Costos rebalanceo", read: (_, e) => formatMoney(e.costs, "USD", false, 0) },
  { label: "Costos TER", read: (_, e) => formatMoney(e.fees, "USD", false, 0) },
  { label: "Rebalanceos", read: (_, e) => formatNumberAR(e.rebalances, 0) },
];

function summarizeWeights(weights: Readonly<Record<string, number>>): string {
  const parts = Object.entries(weights)
    .filter(([, w]) => w >= 0.005)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 4)
    .map(([id, w]) => `${id === CASH_ASSET_ID ? "Efectivo" : labelOf(id)} ${formatNumberAR(w * 100, 0)}%`);
  const extra = Object.values(weights).filter((w) => w >= 0.005).length - parts.length;
  return extra > 0 ? `${parts.join(" · ")} +${extra}` : parts.join(" · ");
}

function extraOf(r: BacktestResult | StrategyBacktestResult) {
  return {
    finalValue: r.finalValue,
    netContributed: r.netContributed,
    turnover: r.turnoverAnnualized,
    costs: r.totalCostsPaid,
    fees: r.totalAnnualFeesPaid,
    xirr: r.investorXirr,
    rebalances: r.rebalanceCount,
  };
}

const SENS_METRICS: ReadonlyArray<{ value: SensitivityMetric; label: string }> = [
  { value: "sharpe", label: "Sharpe OOS" },
  { value: "cagr", label: "CAGR" },
  { value: "maxDrawdown", label: "Caída máx." },
];

function sensitivityCellValue(cell: SensitivityCell, metric: SensitivityMetric): string {
  if (!cell.valid) return "s/d";
  if (metric === "sharpe") return orNoData(cell.sharpe, num);
  if (metric === "cagr") return orNoData(cell.cagr, (v) => pct(v, 1));
  return orNoData(cell.maxDrawdown, (v) => pct(v, 1));
}

function sensitivityCellClass(cell: SensitivityCell, metric: SensitivityMetric, grid: SensitivityGrid): string {
  if (!cell.valid) return "border-[var(--border-hairline)] bg-[var(--surface-subtle)] text-[var(--ink-muted)]";
  if (metric === "sharpe") {
    if (cell.sharpe === null) return "border-[var(--border-hairline)] bg-[var(--surface-subtle)] text-[var(--ink-muted)]";
    if (cell.sharpe > 0) return "border-[var(--border-hairline)] bg-[var(--signal-pos-soft)] text-[var(--signal-pos)]";
    if (cell.sharpe < 0) return "border-[var(--border-hairline)] bg-[var(--signal-neg-soft)] text-[var(--signal-neg)]";
    return "border-[var(--border-hairline)] bg-[var(--surface-muted)] text-[var(--ink-primary)]";
  }
  if (metric === "cagr") {
    if (cell.cagr === null) return "border-[var(--border-hairline)] bg-[var(--surface-subtle)] text-[var(--ink-muted)]";
    if (cell.cagr > 0) return "border-[var(--border-hairline)] bg-[var(--signal-pos-soft)] text-[var(--signal-pos)]";
    if (cell.cagr < 0) return "border-[var(--border-hairline)] bg-[var(--signal-neg-soft)] text-[var(--signal-neg)]";
    return "border-[var(--border-hairline)] bg-[var(--surface-muted)] text-[var(--ink-primary)]";
  }
  const dds = grid.cells.flat().flatMap((c) => (c.valid && c.maxDrawdown !== null ? [c.maxDrawdown] : []));
  if (cell.maxDrawdown === null || dds.length === 0) return "border-[var(--border-hairline)] bg-[var(--surface-subtle)] text-[var(--ink-muted)]";
  const worst = Math.min(...dds);
  const best = Math.max(...dds);
  const span = best - worst;
  if (span < 1e-6) return "border-[var(--border-hairline)] bg-[var(--surface-muted)] text-[var(--ink-primary)]";
  const norm = (cell.maxDrawdown - worst) / span;
  if (norm >= 0.66) return "border-[var(--border-hairline)] bg-[var(--signal-pos-soft)] text-[var(--signal-pos)]";
  if (norm <= 0.33) return "border-[var(--border-hairline)] bg-[var(--signal-neg-soft)] text-[var(--signal-neg)]";
  return "border-[var(--border-hairline)] bg-[var(--surface-muted)] text-[var(--ink-primary)]";
}

function formatDeltaPp(delta: number | null, suffix = " pp"): string | undefined {
  if (delta === null || !Number.isFinite(delta)) return undefined;
  return `${delta >= 0 ? "+" : ""}${formatNumberAR(delta * 100, 1)}${suffix} vs fija`;
}

export function ResearchStrategyTab({
  active,
  activeDataset,
  benchmark,
  riskFreeHistory,
  isLoading,
  settings,
  config,
  onConfig,
  optimizer,
  covarianceMethod,
  onOpenOptimizer,
}: ResearchTabProps & {
  settings: LabSettings;
  config: StrategyConfig;
  onConfig: (patch: Partial<StrategyConfig>) => void;
  optimizer: OptimizerSettings;
  covarianceMethod: CovarianceMethod;
  onOpenOptimizer: () => void;
}) {
  const [growthMode, setGrowthMode] = useState<GrowthMode>("twr");
  const [isLog, setIsLog] = useState(false);
  const [asTable, setAsTable] = useState(false);
  const [showMore, setShowMore] = useState(false);
  const [detailView, setDetailView] = useState<DetailView>("attribution");
  const [sensMetric, setSensMetric] = useState<SensitivityMetric>("sharpe");
  const [sensState, setSensState] = useState<{ key: string; grid: SensitivityGrid } | null>(null);

  const deferredConfig = useDeferredValue(config);
  const deferredOptimizer = useDeferredValue(optimizer);

  const activeIds = useMemo(() => activeDataset?.assetIds ?? [], [activeDataset]);
  const effectiveDefValue = activeIds.includes(config.defensiveAssetId as ResearchAssetId) ? config.defensiveAssetId : CASH_ASSET_ID;
  const usesDef = strategyUsesDefensive(config);
  const strategyInfo = STRATEGIES.find((s) => s.value === config.kind)!;

  const comparison = useMemo(() => {
    if (!activeDataset) return null;
    const constraints = {
      minWeight: deferredOptimizer.minPct / 100,
      maxWeight: deferredOptimizer.maxPct / 100,
      maxWeightByAsset: {},
      groupCaps: GROUPS.flatMap((g) => {
        const cap = deferredOptimizer.groupPct[g.id];
        const ids = activeDataset.assetIds.filter((id) => groupOf(id) === g.id);
        return cap === undefined || ids.length === 0 ? [] : [{ name: g.label, assetIds: ids, maxWeight: cap / 100 }];
      }),
      covarianceMethod,
      expectedReturnMode: "historical" as const,
    };
    const portfolioWeights = Object.fromEntries(active.portfolio.weights.map((w) => [w.id, w.pct / 100]));
    return buildStrategyComparison({
      dataset: activeDataset,
      config: deferredConfig,
      capital: {
        initialCapital: settings.initialCapital,
        periodicContribution: settings.contributionFreq === "none" ? 0 : settings.periodicContribution,
        contributionFreq: settings.contributionFreq,
        transactionCostBps: settings.transactionCostBps,
        annualFeeBps: settings.annualFeeBps,
      },
      riskFree: riskFreeHistory,
      portfolioWeights,
      constraints,
      benchmarkReturns: benchmark?.returns ?? null,
      activeSpec: specOf(active.portfolio, settings),
    });
  }, [activeDataset, active.portfolio, settings, deferredConfig, deferredOptimizer, covarianceMethod, riskFreeHistory, benchmark]);

  const series = useMemo(() => {
    if (!comparison) return [] as Array<ChartSeries & { result: BacktestResult | StrategyBacktestResult }>;
    const list: Array<ChartSeries & { result: BacktestResult | StrategyBacktestResult }> = [
      {
        key: "strat",
        name: "Estrategia (OOS)",
        color: active.color,
        isDashed: false,
        points: comparison.strategy.points,
        result: comparison.strategy,
      },
    ];
    if (comparison.activeFixed) {
      list.push({
        key: "fixed",
        name: active.portfolio.name || "Cartera fija",
        color: FIXED_COLOR,
        isDashed: false,
        points: comparison.activeFixed.points,
        result: comparison.activeFixed,
      });
    }
    if (comparison.equalWeight) {
      list.push({
        key: "eq",
        name: "1/N",
        color: EQUAL_COLOR,
        isDashed: false,
        points: comparison.equalWeight.points,
        result: comparison.equalWeight,
      });
    }
    if (comparison.inSample) {
      list.push({
        key: "is",
        name: "In-Sample",
        color: IN_SAMPLE_COLOR,
        isDashed: true,
        points: comparison.inSample.points,
        result: comparison.inSample,
      });
    }
    if (comparison.benchmark) {
      list.push({
        key: "bench",
        name: benchmark?.label ?? "Benchmark",
        color: BENCHMARK_COLOR,
        isDashed: true,
        points: comparison.benchmark.points,
        result: comparison.benchmark,
      });
    }
    return list;
  }, [comparison, active.color, active.portfolio.name, benchmark?.label]);

  const growthRows = useMemo(
    () => rowsOf(series, (pts, _, i) => (growthMode === "capital" ? pts[i].value : pts[i].twrIndex * 100)),
    [series, growthMode]
  );
  const canUseLog = useMemo(
    () => growthRows.every((r) => series.every((s) => r[s.key] === null || (typeof r[s.key] === "number" && (r[s.key] as number) > 0))),
    [growthRows, series]
  );
  const effectiveLog = isLog && canUseLog;

  const underwater = useMemo(
    () => rowsOf(series, (pts, from, i) => pts.slice(from, i + 1).reduce((min, p) => Math.min(min, p.drawdown), 0) * 100),
    [series]
  );

  const crisisMatrix = useMemo(() => {
    const bySeries = series.map((s) =>
      evaluateCrises(
        s.points.map((p) => p.date),
        s.result.dailyReturns,
        HISTORICAL_CRISES
      )
    );
    return HISTORICAL_CRISES.map((crisis, idx) => ({ crisis, cells: bySeries.map((rows) => rows[idx]) }));
  }, [series]);

  const activeGroupCaps = GROUPS.filter((g) => optimizer.groupPct[g.id] !== undefined && activeIds.some((id) => groupOf(id) === g.id));
  const neededWarmup = strategyWarmupDays(config);
  const minAssets = config.kind === "trend_sma" || config.kind === "vol_target" ? 1 : 2;
  const availableReturns = activeDataset ? activeDataset.dates.length - 1 : 0;
  const emptyReason =
    !activeDataset || activeIds.length < minAssets
      ? minAssets === 2
        ? "Hacen falta al menos dos activos con historia en la cartera elegida."
        : "Hacen falta activos con historia en la cartera elegida."
      : isLoading
        ? "Bajando la historia de precios…"
        : `Hacen falta al menos ${neededWarmup + 20} ruedas en común (${neededWarmup} de calentamiento + 20 fuera de muestra). Hoy hay ${formatNumberAR(availableReturns, 0)}.`;

  const configCard = (
    <Card
      id="inv-est-config"
      title="Configuración de la estrategia"
      note={`${strategyInfo.label} · sobre los ${activeIds.length} activos de ${active.portfolio.name || "la cartera elegida"}`}
    >
      <div className="grid gap-3 @2xl:grid-cols-2 @5xl:grid-cols-4">
        <div className="min-w-0 @2xl:col-span-2 @5xl:col-span-2">
          <span className="mb-1 block text-xs text-[var(--ink-secondary)]">Estrategia</span>
          <div className="max-w-full overflow-x-auto">
            <div className="w-max">
              <Segmented label="Estrategia" value={config.kind} onChange={(kind) => onConfig({ kind })} options={STRATEGIES.map(({ value, label }) => ({ value, label }))} />
            </div>
          </div>
        </div>
        <div className="min-w-0">
          <span className="mb-1 block text-xs text-[var(--ink-secondary)]">Frecuencia de decisión</span>
          <div className="max-w-full overflow-x-auto">
            <div className="w-max">
              <Segmented label="Frecuencia" value={config.rebalanceFreq} onChange={(rebalanceFreq) => onConfig({ rebalanceFreq })} options={FREQS} />
            </div>
          </div>
        </div>
        {usesDef && (
          <Field label="Refugio defensivo">
            <select
              value={effectiveDefValue}
              onChange={(e) => onConfig({ defensiveAssetId: e.target.value as StrategyConfig["defensiveAssetId"] })}
              className={FIELD}
            >
              <option value={CASH_ASSET_ID}>Efectivo US$ (0%)</option>
              {activeIds.map((id) => (
                <option key={id} value={id}>
                  {labelOf(id)}
                </option>
              ))}
            </select>
          </Field>
        )}

        {config.kind === "walk_forward" && (
          <>
            <Field label="Modelo de optimización">
              <select
                value={config.optimizerKind}
                onChange={(e) => onConfig({ optimizerKind: e.target.value as OptimizedPortfolioKind })}
                className={FIELD}
              >
                {OPTIMIZER_OPTIONS.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Ventana de entrenamiento (ruedas)">
              <NumericInput
                value={config.trainDays}
                onChange={(v) => v !== undefined && onConfig({ trainDays: Math.round(v) })}
                min={60}
                max={1260}
                decimals={0}
                className={NUMBER_FIELD}
              />
            </Field>
            <Field label="Tipo de ventana">
              <Segmented label="Ventana" value={config.windowType} onChange={(windowType) => onConfig({ windowType })} options={WINDOWS} />
            </Field>
            <div className="flex min-w-0 flex-col justify-end rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-subtle)] px-2.5 py-1.5 text-xs text-[var(--ink-secondary)]">
              <span className="text-[var(--ink-primary)]">
                Límites: {formatNumberAR(optimizer.minPct, 0)}%–{formatNumberAR(optimizer.maxPct, 0)}% · {covarianceMethod === "ledoit_wolf" ? "Ledoit-Wolf" : "Muestral"}
              </span>
              {activeGroupCaps.length > 0 && (
                <span>
                  Topes: {activeGroupCaps.map((g) => `${g.label} ${formatNumberAR(optimizer.groupPct[g.id]!, 0)}%`).join(", ")}
                </span>
              )}
              <button
                type="button"
                onClick={onOpenOptimizer}
                className="mt-1 inline-flex w-fit cursor-pointer items-center gap-1 text-xs font-medium text-[var(--ink-primary)] underline decoration-[var(--border-strong)] underline-offset-4 hover:text-[var(--brand-accent)]"
              >
                <SlidersHorizontal aria-hidden className="h-3.5 w-3.5" />
                Editar límites
              </button>
            </div>
          </>
        )}

        {config.kind === "momentum" && (
          <>
            <Field label="Ventana de momentum (ruedas)">
              <NumericInput
                value={config.momentumLookback}
                onChange={(v) => v !== undefined && onConfig({ momentumLookback: Math.round(v) })}
                min={20}
                max={504}
                decimals={0}
                className={NUMBER_FIELD}
              />
            </Field>
            <Field label="Activos ganadores (K)">
              <NumericInput
                value={config.momentumTopK}
                onChange={(v) => v !== undefined && onConfig({ momentumTopK: Math.round(v) })}
                min={1}
                max={Math.max(1, activeIds.length)}
                decimals={0}
                className={NUMBER_FIELD}
              />
            </Field>
            <div className="flex items-end pb-1.5">
              <label className="inline-flex min-h-9 cursor-pointer items-center gap-2 text-[0.8125rem] text-[var(--ink-primary)]">
                <input
                  type="checkbox"
                  checked={config.absoluteFilter}
                  onChange={(e) => onConfig({ absoluteFilter: e.target.checked })}
                  className="h-3.5 w-3.5 cursor-pointer accent-[var(--brand-accent)]"
                />
                <span>Filtro absoluto (Dual Momentum)</span>
              </label>
            </div>
          </>
        )}

        {config.kind === "trend_sma" && (
          <>
            <Field label="Media móvil simple (ruedas)">
              <NumericInput
                value={config.smaDays}
                onChange={(v) => v !== undefined && onConfig({ smaDays: Math.round(v) })}
                min={20}
                max={400}
                decimals={0}
                className={NUMBER_FIELD}
              />
            </Field>
            <Field label="Pesos base">
              <Segmented label="Pesos base" value={config.baseWeightsMode} onChange={(baseWeightsMode) => onConfig({ baseWeightsMode })} options={BASE_WEIGHTS} />
            </Field>
          </>
        )}

        {config.kind === "inverse_vol" && (
          <>
            <Field label="Ventana de volatilidad (ruedas)">
              <NumericInput
                value={config.volWindowDays}
                onChange={(v) => v !== undefined && onConfig({ volWindowDays: Math.round(v) })}
                min={20}
                max={504}
                decimals={0}
                className={NUMBER_FIELD}
              />
            </Field>
            <Field label="Tope máximo por activo">
              <NumericInput
                value={config.maxWeightCap * 100}
                onChange={(v) => v !== undefined && onConfig({ maxWeightCap: v / 100 })}
                min={10}
                max={100}
                decimals={0}
                suffix="%"
                className={NUMBER_FIELD}
              />
            </Field>
          </>
        )}

        {config.kind === "vol_target" && (
          <>
            <Field label="Volatilidad objetivo anual">
              <NumericInput
                value={config.targetVolAnnual * 100}
                onChange={(v) => v !== undefined && onConfig({ targetVolAnnual: v / 100 })}
                min={2}
                max={60}
                decimals={1}
                comma
                suffix="%"
                className={NUMBER_FIELD}
              />
            </Field>
            <Field label="Ventana de volatilidad (ruedas)">
              <NumericInput
                value={config.volWindowDays}
                onChange={(v) => v !== undefined && onConfig({ volWindowDays: Math.round(v) })}
                min={20}
                max={504}
                decimals={0}
                className={NUMBER_FIELD}
              />
            </Field>
            <Field label="Pesos base">
              <Segmented label="Pesos base" value={config.baseWeightsMode} onChange={(baseWeightsMode) => onConfig({ baseWeightsMode })} options={BASE_WEIGHTS} />
            </Field>
          </>
        )}
      </div>

      <HowItWorks>
        <p>{strategyInfo.help}</p>
        <p>
          Sin sesgo de futuro: cada decisión al cierre usa solo precios y retornos disponibles hasta ese día, paga el costo de rebalanceo configurado y
          empieza a regir en la rueda siguiente. El efectivo virtual en dólares rinde 0% (nunca se proyecta la tasa UST 3M de hoy hacia atrás).
        </p>
      </HowItWorks>
    </Card>
  );

  if (!comparison) {
    return (
      <div className="@container space-y-3">
        {configCard}
        <Card id="inv-est-vacio" title="Resultado fuera de muestra" note={strategyInfo.label}>
          <EmptyChart text={emptyReason} />
        </Card>
      </div>
    );
  }

  const { strategy, activeFixed, equalWeight, inSample, sharpeGap } = comparison;
  const dates = [strategy.startDate, strategy.endDate];
  const oosReturns = strategy.dailyReturns.length;
  const hasFlows = settings.contributionFreq !== "none" && settings.periodicContribution !== 0;

  const figures: Figure[] = [
    {
      label: "Período OOS",
      value: `${formatDateAR(dates[0])} → ${formatDateAR(dates[1])}`,
      hint: `${formatNumberAR(oosReturns, 0)} ruedas · ${formatNumberAR(strategy.warmupDays, 0)} de calentamiento`,
      help: "Tramo real fuera de muestra. Las primeras ruedas se reservan como calentamiento para calcular la primera señal.",
    },
    {
      label: "CAGR estrategia",
      value: orNoData(strategy.metrics.cagr, (v) => pct(v)),
      hint: activeFixed?.metrics.cagr != null && strategy.metrics.cagr != null ? formatDeltaPp(strategy.metrics.cagr - activeFixed.metrics.cagr) : undefined,
      help: "Tasa anual compuesta (ACT/365) del período fuera de muestra, neta de costos de rebalanceo y TER.",
    },
    {
      label: "Sharpe OOS",
      value: orNoData(strategy.metrics.sharpe, num),
      hint:
        config.kind === "walk_forward" && inSample?.metrics.sharpe != null && sharpeGap != null
          ? `In-Sample ${num(inSample.metrics.sharpe)} (${sharpeGap >= 0 ? "+" : ""}${num(sharpeGap)})`
          : equalWeight?.metrics.sharpe != null && strategy.metrics.sharpe != null
            ? `1/N ${num(equalWeight.metrics.sharpe)}`
            : undefined,
      help:
        config.kind === "walk_forward"
          ? "La brecha OOS − In-Sample mide cuánto se degrada la optimización fuera de muestra frente a ajustarla una sola vez mirando todo el tramo."
          : "Exceso anualizado sobre la tasa sin riesgo de cada rueda, dividido la volatilidad anualizada.",
    },
    {
      label: "Caída máxima",
      value: orNoData(strategy.metrics.maxDrawdown, (v) => pct(v)),
      hint:
        activeFixed?.metrics.maxDrawdown != null && strategy.metrics.maxDrawdown != null
          ? formatDeltaPp(strategy.metrics.maxDrawdown - activeFixed.metrics.maxDrawdown)
          : undefined,
      help: "Peor retroceso desde un máximo previo dentro del período fuera de muestra.",
    },
    usesDef && strategy.avgDefensiveWeight !== null
      ? {
          label: "Tiempo en refugio",
          value: pct(strategy.avgDefensiveWeight, 1),
          hint: labelOf(activeIds.includes(config.defensiveAssetId as ResearchAssetId) ? config.defensiveAssetId : CASH_ASSET_ID),
          help: "Peso medio asignado al activo defensivo durante todo el tramo fuera de muestra.",
        }
      : {
          label: "Rotación anual",
          value: orNoData(strategy.turnoverAnnualized, (v) => pct(v)),
          hint: `${formatNumberAR(strategy.rebalanceCount, 0)} rebalanceos`,
          help: "Fracción promedio de la cartera que se rota por año (una sola punta).",
        },
    {
      label: "Última señal",
      value: formatDateAR(strategy.latestSignal.date),
      hint: summarizeWeights(strategy.latestSignal.weights),
      help: "Asignación que la regla arroja al último cierre disponible. Es solo un resultado del modelo histórico, no una recomendación de inversión.",
    },
  ];

  const kpiRows = hasFlows ? [KPIS[0], MORE[0], ...KPIS.slice(1)] : KPIS;
  const moreRows = hasFlows ? MORE.slice(1) : MORE;

  const kpiColumns: DataColumn<KpiRow>[] = [
    {
      key: "label",
      header: "Medida",
      align: "left",
      className: "whitespace-nowrap pr-2",
      cell: (k) => <span className="whitespace-nowrap">{k.label}</span>,
    },
    ...series.map(
      (s): DataColumn<KpiRow> => ({
        key: s.key,
        header: (
          <span className="inline-flex max-w-28 justify-end text-right leading-tight">
            <NameWithDot color={s.color} name={s.name} isDashed={s.isDashed} />
          </span>
        ),
        className: "whitespace-nowrap px-2",
        cell: (k) => k.read(s.result.metrics, extraOf(s.result)),
      })
    ),
  ];

  const pointColumns: DataColumn<ChartRow>[] = [
    { key: "date", header: "Fecha", align: "left", className: "whitespace-nowrap", cell: (r) => formatDateAR(r.date) },
    ...series.map(
      (s): DataColumn<ChartRow> => ({
        key: s.key,
        header: s.name,
        className: "whitespace-nowrap",
        cell: (r) =>
          growthMode === "capital"
            ? orNoData(r[s.key] as number | null, (v) => formatMoney(v, "USD", false, 0))
            : num(r[s.key] as number | null, 1),
      })
    ),
  ];
  const yearEnds = growthRows.filter((r, i) => i === growthRows.length - 1 || growthRows[i + 1].date.slice(0, 4) !== r.date.slice(0, 4)).toReversed();
  const warnings = [...strategy.warnings, ...strategy.metrics.warnings];
  const historyRows = strategy.rebalanceHistory.toReversed();

  const sensKey = JSON.stringify({
    kind: config.kind,
    opt: config.optimizerKind,
    win: config.windowType,
    def: effectiveDefValue,
    base: config.baseWeightsMode,
    abs: config.absoluteFilter,
    cap: config.maxWeightCap,
    activeIds,
    start: activeDataset?.dates[0],
    end: activeDataset?.dates.at(-1),
    rf: riskFreeHistory?.dates.at(-1),
    bps: settings.transactionCostBps,
    ter: settings.annualFeeBps,
    min: optimizer.minPct,
    max: optimizer.maxPct,
    groups: optimizer.groupPct,
    cov: covarianceMethod,
    portWeights: active.portfolio.weights,
  });
  const activeGrid = sensState && sensState.key === sensKey ? sensState.grid : null;
  const isGridStale = sensState !== null && sensState.key !== sensKey;
  const computeSensitivity = () => {
    if (!activeDataset) return;
    const constraints = {
      minWeight: optimizer.minPct / 100,
      maxWeight: optimizer.maxPct / 100,
      maxWeightByAsset: {},
      groupCaps: GROUPS.flatMap((g) => {
        const cap = optimizer.groupPct[g.id];
        const ids = activeDataset.assetIds.filter((id) => groupOf(id) === g.id);
        return cap === undefined || ids.length === 0 ? [] : [{ name: g.label, assetIds: ids, maxWeight: cap / 100 }];
      }),
      covarianceMethod,
      expectedReturnMode: "historical" as const,
    };
    const grid = runParameterSensitivity({
      dataset: activeDataset,
      config,
      capital: {
        initialCapital: settings.initialCapital,
        periodicContribution: settings.contributionFreq === "none" ? 0 : settings.periodicContribution,
        contributionFreq: settings.contributionFreq,
        transactionCostBps: settings.transactionCostBps,
        annualFeeBps: settings.annualFeeBps,
      },
      riskFree: riskFreeHistory,
      portfolioWeights: Object.fromEntries(active.portfolio.weights.map((w) => [w.id, w.pct / 100])),
      constraints,
      benchmarkReturns: benchmark?.returns ?? null,
    });
    setSensState({ key: sensKey, grid });
  };

  return (
    <div className="@container space-y-3">
      {configCard}

      <Card
        id="inv-est-resumen"
        title="Resumen fuera de muestra"
        note={`${strategyInfo.label} · ${active.portfolio.name || "Cartera activa"}`}
        controls={
          <button
            type="button"
            title="Descargar resumen OOS, evolución, atribución y rebalanceos en Excel"
            onClick={() =>
              exportStrategyXlsx({
                comparison,
                strategyLabel: strategyInfo.label,
                activeName: active.portfolio.name || "Cartera activa",
                benchmarkLabel: benchmark?.label ?? null,
                settings,
                riskFreeHistory,
              })
            }
            className={BUTTON}
          >
            <FileSpreadsheet aria-hidden className="h-4 w-4" />
            Exportar .xlsx
          </button>
        }
      >
        <Figures items={figures} />
      </Card>

      <div className="grid gap-3 @5xl:grid-cols-12">
        <Card
          id="inv-est-evolucion"
          className="@5xl:col-span-7"
          title={growthMode === "capital" ? "Capital fuera de muestra (US$)" : "Evolución fuera de muestra"}
          note={`Del ${formatDateAR(dates[0])} al ${formatDateAR(dates[1])}. Benchmark sin costos ni TER.`}
          controls={
            <div className="flex flex-wrap items-center gap-2">
              <Segmented
                label="Curva"
                value={growthMode}
                onChange={setGrowthMode}
                options={[
                  { value: "twr", label: "Base 100" },
                  { value: "capital", label: "Capital US$" },
                ]}
              />
              <button
                type="button"
                aria-pressed={effectiveLog}
                disabled={!canUseLog}
                title={canUseLog ? "Escala logarítmica para comparar cambios porcentuales iguales" : "Requiere valores mayores que cero"}
                onClick={() => setIsLog((v) => !v)}
                className={`min-h-8 cursor-pointer rounded-md border px-2 text-xs transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
                  effectiveLog
                    ? "border-[var(--border-strong)] bg-[var(--surface-muted)] font-medium text-[var(--ink-primary)]"
                    : "border-[var(--border-hairline)] text-[var(--ink-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--ink-primary)]"
                }`}
              >
                Log
              </button>
            </div>
          }
        >
          <Legend items={legendOf(series)} />
          {asTable ? (
            <DataTable caption="Valores fuera de muestra al cierre de cada año" columns={pointColumns} rows={yearEnds} rowKey={(r) => r.date} minHeight="min-h-72" />
          ) : (
            <ResearchSeriesChart
              label={growthMode === "capital" ? "Evolución del capital fuera de muestra en dólares" : "Evolución fuera de muestra en base 100"}
              series={series}
              rows={growthRows}
              decimals={growthMode === "capital" ? 0 : 1}
              prefix={growthMode === "capital" ? "US$" : ""}
              reference={growthMode === "twr" ? 100 : undefined}
              logScale={effectiveLog}
              className="min-h-72"
            />
          )}
          <TableToggle shown={asTable} onToggle={() => setAsTable(!asTable)} />
          <HowItWorks>
            Todas las series comparadas arrancan en el mismo día (después del calentamiento). En Walk-Forward, la línea punteada In-Sample ajusta los
            pesos una sola vez mirando todo el período OOS: la diferencia entre ambas muestra el sesgo de sobreajuste.
          </HowItWorks>
        </Card>

        <Card id="inv-est-comparacion" className="@5xl:col-span-5" title="Comparación fuera de muestra" note="Mismas fechas, costos y aportes.">
          <div className="min-w-0 overflow-x-auto">
            <DataTable
              caption="Métricas de la estrategia frente a referencias en el tramo OOS"
              columns={kpiColumns}
              rows={showMore ? [...kpiRows, ...moreRows] : kpiRows}
              rowKey={(k) => k.label}
            />
          </div>
          <TableToggle shown={false} tableLabel={showMore ? "Ver menos medidas" : "Ver más medidas"} onToggle={() => setShowMore(!showMore)} />
          <Notices items={warnings} />
        </Card>

        <Card id="inv-est-caidas" className="@5xl:col-span-6" title="Caídas desde el máximo" note="Retroceso porcentual en la ventana fuera de muestra.">
          <Legend items={legendOf(series)} />
          <ResearchSeriesChart label="Caídas desde el máximo fuera de muestra" series={series} rows={underwater} decimals={1} suffix="%" max={0} />
        </Card>

        <Card id="inv-est-crisis" className="@5xl:col-span-6" title="Crisis históricas (OOS)" note="Retorno acumulado y peor caída dentro de cada ventana.">
          <div className="min-w-0 overflow-x-auto">
            <DataTable
              caption="Desempeño en crisis históricas cubiertas fuera de muestra"
              rows={crisisMatrix}
              rowKey={(row) => row.crisis.id}
              columns={[
                {
                  key: "crisis",
                  header: "Crisis",
                  align: "left",
                  className: "whitespace-nowrap",
                  cell: (row) => (
                    <span title={row.crisis.note}>
                      <span className="font-medium text-[var(--ink-primary)]">{row.crisis.label}</span>
                      <span className="block text-xs text-[var(--ink-secondary)]">
                        {formatDateAR(row.crisis.from)} → {formatDateAR(row.crisis.to)}
                      </span>
                    </span>
                  ),
                },
                ...series.map((s, sIdx): DataColumn<(typeof crisisMatrix)[number]> => ({
                  key: s.key,
                  header: <NameWithDot color={s.color} name={s.name} isDashed={s.isDashed} />,
                  className: "whitespace-nowrap",
                  cell: (row) => {
                    const cell = row.cells[sIdx];
                    if (!cell?.covered || cell.totalReturn === null) {
                      return <span className="text-xs text-[var(--ink-muted)]">fuera de rango</span>;
                    }
                    return (
                      <span className="inline-flex flex-col items-end">
                        <SignedNumber value={cell.totalReturn * 100} decimals={1} />
                        <span className="text-xs text-[var(--ink-secondary)]">mín. {orNoData(cell.maxDrawdown, (v) => pct(v))}</span>
                      </span>
                    );
                  },
                })),
              ]}
            />
          </div>
          <HowItWorks>Una crisis aparece solo si el tramo fuera de muestra cubre su inicio (con hasta 10 días de margen) y al menos 10 ruedas.</HowItWorks>
        </Card>

        <Card
          id="inv-est-asignacion"
          className="@5xl:col-span-12"
          title="Asignación dinámica y atribución"
          note={strategyInfo.label}
          controls={
            <div className="max-w-full overflow-x-auto">
              <div className="w-max">
                <Segmented
                  label="Detalle"
                  value={detailView}
                  onChange={setDetailView}
                  options={[
                    { value: "attribution", label: "Atribución (Carino)" },
                    { value: "history", label: "Historial de rebalanceos" },
                  ]}
                />
              </div>
            </div>
          }
        >
          <div className="grid gap-4 @5xl:grid-cols-12">
            <div className="min-w-0 @5xl:col-span-5">
              <ResearchWeightsAreaChart
                dates={strategy.points.map((p) => p.date)}
                assetIds={strategy.assetIds}
                weightSeries={strategy.weightSeries}
                name={strategyInfo.label}
              />
            </div>
            <div className="min-w-0 overflow-x-auto @5xl:col-span-7">
              {detailView === "attribution" ? (
                <DataTable
                  caption="Atribución Carino de retorno y caída por activo en la estrategia"
                  rows={strategy.assetAttribution}
                  rowKey={(a) => a.assetId}
                  columns={[
                    { key: "asset", header: "Activo", align: "left", className: "whitespace-nowrap", cell: (a) => labelOf(a.assetId) },
                    { key: "avg", header: "Medio", className: "whitespace-nowrap", cell: (a) => pct(a.averageWeight, 1) },
                    { key: "final", header: "Final", className: "whitespace-nowrap", cell: (a) => pct(a.finalWeight, 1) },
                    {
                      key: "ret",
                      header: "Ret. activo",
                      className: "whitespace-nowrap",
                      cell: (a) => (a.assetTotalReturn === null ? "—" : <SignedNumber value={a.assetTotalReturn * 100} decimals={1} />),
                    },
                    {
                      key: "contrib",
                      header: "Aporte ret.",
                      className: "whitespace-nowrap",
                      cell: (a) => <SignedNumber value={a.returnContribution * 100} decimals={1} />,
                    },
                    {
                      key: "dd",
                      header: "Peor caída",
                      className: "whitespace-nowrap",
                      cell: (a) =>
                        a.worstDrawdownContribution === null ? "—" : <SignedNumber value={a.worstDrawdownContribution * 100} decimals={1} />,
                    },
                  ]}
                />
              ) : (
                <div tabIndex={0} role="region" aria-label="Historial de rebalanceos" className="macro-scroll max-h-72 min-w-0 overflow-auto">
                  <DataTable
                    caption="Decisiones ejecutadas por la estrategia (más recientes primero)"
                    rows={historyRows}
                    rowKey={(ev) => ev.date}
                    columns={[
                      { key: "date", header: "Fecha", align: "left", className: "whitespace-nowrap pr-3", cell: (ev) => formatDateAR(ev.date) },
                      {
                        key: "turnover",
                        header: "Rotación",
                        className: "whitespace-nowrap px-3",
                        cell: (ev) => (ev.turnover === 0 ? "—" : pct(ev.turnover, 1)),
                      },
                      {
                        key: "weights",
                        header: "Asignación",
                        align: "left",
                        className: "pl-3",
                        cell: (ev) => (
                          <span className="inline-flex flex-wrap items-center gap-1.5 text-xs">
                            <span>{summarizeWeights(ev.weights)}</span>
                            {ev.usedFallback && (
                              <span className="rounded bg-[var(--signal-warn-soft)] px-1.5 py-0.5 text-[0.6875rem] font-medium text-[var(--signal-warn)]">
                                Respaldo
                              </span>
                            )}
                          </span>
                        ),
                      },
                    ]}
                  />
                </div>
              )}
            </div>
          </div>
          <HowItWorks>
            La atribución Carino suma el retorno bruto fuera de muestra antes de descontar costos y TER. El historial registra cada fecha de decisión, la
            rotación de una punta y los pesos resultantes (incluyendo efectivo al 0% cuando aplica).
          </HowItWorks>
        </Card>

        <Card
          id="inv-est-sensibilidad"
          className="@5xl:col-span-12"
          title="Estabilidad de parámetros"
          note={
            activeGrid
              ? `${strategyInfo.label} · ${activeGrid.validCount} de ${activeGrid.totalCells} combinaciones válidas. Tocá una celda para aplicarla.`
              : `Evalúa una grilla 2D de parámetros para ${strategyInfo.label} bajo demanda.`
          }
          controls={
            <div className="flex flex-wrap items-center gap-2">
              {activeGrid && (
                <div className="max-w-full overflow-x-auto">
                  <div className="w-max">
                    <Segmented label="Métrica de sensibilidad" value={sensMetric} onChange={setSensMetric} options={SENS_METRICS} />
                  </div>
                </div>
              )}
              <button type="button" onClick={computeSensitivity} className={BUTTON}>
                {activeGrid ? "Recalcular mapa" : isGridStale ? "Recalcular para esta configuración" : "Calcular mapa"}
              </button>
            </div>
          }
        >
          {!activeGrid ? (
            <EmptyChart
              text={
                isGridStale
                  ? "Cambiaron la estrategia, los activos o los costos. Recalculá el mapa para actualizar la grilla."
                  : "Hacé clic en «Calcular mapa» para probar combinaciones vecinas de parámetros sin bloquear la pantalla."
              }
            />
          ) : (
            <>
              <Figures
                items={[
                  {
                    label: "Sharpe mediano",
                    value: orNoData(activeGrid.medianSharpe, num),
                    hint:
                      activeGrid.minSharpe !== null && activeGrid.maxSharpe !== null
                        ? `Rango: ${num(activeGrid.minSharpe)} a ${num(activeGrid.maxSharpe)}`
                        : undefined,
                  },
                  {
                    label: "CAGR mediano",
                    value: orNoData(activeGrid.medianCagr, (v) => pct(v, 1)),
                    hint:
                      activeGrid.minCagr !== null && activeGrid.maxCagr !== null
                        ? `Rango: ${pct(activeGrid.minCagr, 1)} a ${pct(activeGrid.maxCagr, 1)}`
                        : undefined,
                  },
                  {
                    label: "Celdas con Sharpe > 0",
                    value: orNoData(activeGrid.positiveSharpePct, (v) => pct(v, 0)),
                    hint: `${activeGrid.validCount}/${activeGrid.totalCells} con historia suficiente`,
                  },
                ]}
              />
              <div className="min-w-0 overflow-x-auto">
                <table className="w-full border-separate border-spacing-1">
                  <caption className="sr-only">
                    Sensibilidad de {strategyInfo.label}: {activeGrid.rowLabel} contra {activeGrid.colLabel}
                  </caption>
                  <thead>
                    <tr className="text-xs font-medium text-[var(--ink-secondary)]">
                      <th scope="col" className="whitespace-nowrap px-2 py-1 text-left font-medium">
                        {activeGrid.rowLabel} \ {activeGrid.colLabel}
                      </th>
                      {activeGrid.cols.map((col) => (
                        <th key={col} scope="col" className="whitespace-nowrap px-2 py-1 text-center font-medium">
                          {col}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {activeGrid.cells.map((row, rIdx) => (
                      <tr key={activeGrid.rows[rIdx]}>
                        <th scope="row" className="whitespace-nowrap px-2 py-1 text-left text-xs font-medium text-[var(--ink-secondary)]">
                          {activeGrid.rows[rIdx]}
                        </th>
                        {row.map((cell) => {
                          const isCurrentNow = Object.entries(cell.patch).every(([k, v]) => {
                            const cur = config[k as keyof StrategyConfig];
                            return typeof v === "number" && typeof cur === "number" ? Math.abs(cur - v) < 1e-6 : cur === v;
                          });
                          return (
                            <td key={`${rIdx}-${cell.colIndex}`} className="p-0">
                              <button
                                type="button"
                                disabled={!cell.valid}
                                aria-pressed={isCurrentNow}
                                title={
                                  cell.valid
                                    ? `Sharpe ${orNoData(cell.sharpe, num)} · CAGR ${orNoData(cell.cagr, (v) => pct(v, 1))} · Caída máx. ${orNoData(cell.maxDrawdown, (v) => pct(v, 1))} · Rotación ${orNoData(cell.turnover, (v) => pct(v, 1))}`
                                    : "Sin historia suficiente para esta combinación"
                                }
                                onClick={() => onConfig(cell.patch)}
                                className={`min-h-10 w-full min-w-18 cursor-pointer rounded-md border px-2 py-1.5 font-mono text-xs tabular-nums transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${sensitivityCellClass(cell, sensMetric, activeGrid)} ${
                                  isCurrentNow ? "ring-2 ring-[var(--brand-accent)]" : "hover:border-[var(--border-strong)]"
                                }`}
                              >
                                {sensitivityCellValue(cell, sensMetric)}
                              </button>
                            </td>
                          );
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
          <HowItWorks>
            Una regla robusta mantiene resultados parejos en toda una meseta de parámetros vecinos. Si solo una celda aislada se destaca, probablemente
            sea sobreajuste al pasado. Hacé clic en cualquier celda válida para cargarla arriba.
          </HowItWorks>
        </Card>
      </div>
    </div>
  );
}
