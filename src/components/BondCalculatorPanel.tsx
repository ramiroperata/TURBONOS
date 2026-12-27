"use client";

import { buildLinearAxis } from "@/lib/axisTicks";
import { useMemo, useState, type ReactNode } from "react";
import {
  Calculator,
  LineChart as LineChartIcon,
  RefreshCw,
  RotateCcw,
  TrendingUp,
} from "lucide-react";
import {
  CartesianGrid,
  ComposedChart,
  Line,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import type {
  BondCatalogItem,
  BondHistoryStats,
  BondValuation,
  CalculatorSpecies,
  HistoricalPoint,
  LiveFxSnapshot,
  MarketQuote,
  RemDefaults,
  ScenarioAssumptions,
  SensitivityMode,
  TickerOverride,
  UsdPriceBasis,
  ArsYieldMetric,
  UsdYieldConvention,
} from "@/types/turbonos";
import {
  buildCalculatorContext,
  computeCalculatorSnapshot,
  computeHorizonReturn,
  computeReinvestmentScenarios,
  computeSensitivityGrid,
  getAvailableSpecies,
} from "@/engine/bondCalculator";
import { MIN_REAL_POINTS_FOR_STATS } from "@/engine/historyEngine";
import {
  formatDateAR,
  formatMoney,
  formatNumberAR,
  formatPct,
  formatShortDateAR,
} from "@/lib/format";
import { AfterPaint } from "./AfterPaint";
import { NumericInput } from "./NumericInput";
import { historyDisplayForType, isArsNominalType } from "@/engine/yieldDisplay";
import { ArsMetricToggle } from "./ArsMetricToggle";
import { HistoricalYieldChart } from "./HistoricalYieldChart";

interface BondCalculatorPanelProps {
  valuation: BondValuation;
  catalog: BondCatalogItem[];
  rem: RemDefaults;
  globalScenario: ScenarioAssumptions;
  tickerOverride: TickerOverride | undefined;
  quotes: Record<string, MarketQuote>;
  liveFx: LiveFxSnapshot;
  usdPriceBasis?: UsdPriceBasis;
  usdYieldConvention: UsdYieldConvention;
  onChangeUsdYieldConvention?: (conv: UsdYieldConvention) => void;
  arsYieldMetric?: ArsYieldMetric;
  onChangeArsYieldMetric?: (metric: ArsYieldMetric) => void;
  spreadVsCurveBps?: number | null;
  bondHistoryStats?: BondHistoryStats | null;
  bondHistorySeries?: HistoricalPoint[];
  initialSpecies?: CalculatorSpecies;
  layout?: "drawer" | "page";
  onSelectBond: (ticker: string) => void;
  /** Reemplaza la tarjeta de diagnóstico DCF (las ONs no se comparan contra el VP soberano). */
  diagnosticCard?: ReactNode;
  /** Especies con precio. Si viene, las demás no se pueden elegir y no se parte de un precio teórico (ONs). */
  pricedSpecies?: readonly CalculatorSpecies[];
}

const SPECIES_LABELS: Record<CalculatorSpecies, string> = {
  mep: "MEP (USD)",
  ccl: "Cable (CCL)",
  ars: "Pesos (ARS)",
};

const NOMINAL_PRESETS = [1_000, 10_000, 100_000, 1_000_000];
const STEP_BPS_PRESETS = [25, 50, 100, 200];
const STEP_PRICE_PRESETS = [2, 5, 10];
const HORIZON_PRESETS = [30, 90, 180, 365];

interface CustomInputState {
  mode: "price" | "yield";
  value: number;
}

interface ChartDatum {
  xLabel: string;
  exactPrice: number;
  approxPrice: number;
  isBase: boolean;
  yieldPct: number;
  deltaBps: number;
  deltaPricePct: number;
  convexityDiff: number;
  pnlPosition: number;
}

interface CustomDotProps {
  cx?: number;
  cy?: number;
  payload?: ChartDatum;
}

function renderBaseHighlightDot(props: CustomDotProps) {
  const { cx, cy, payload } = props;
  if (typeof cx !== "number" || typeof cy !== "number" || !payload) {
    return <g key="empty-dot" />;
  }
  if (payload.isBase) {
    return (
      <circle
        key={`dot-base-${payload.xLabel}`}
        cx={cx}
        cy={cy}
        r={5}
        fill="var(--surface-panel)"
        stroke="var(--ink-primary)"
        strokeWidth={2.5}
      />
    );
  }
  return (
    <circle
      key={`dot-${payload.xLabel}`}
      cx={cx}
      cy={cy}
      r={2.5}
      fill="var(--ink-primary)"
      stroke="var(--surface-panel)"
      strokeWidth={1}
    />
  );
}

function formatCompactNominal(n: number): string {
  return new Intl.NumberFormat("es-AR", { maximumFractionDigits: 0 }).format(n);
}

function formatMoneyRounded(
  val: number,
  currency: "ARS" | "USD",
  showSign = false
): string {
  const sign = showSign && val > 0.5 ? "+" : val < -0.5 ? "-" : "";
  const prefix = currency === "USD" ? "US$" : "$";
  const rounded = Math.round(Math.abs(val));
  return `${sign}${prefix}${new Intl.NumberFormat("es-AR", {
    maximumFractionDigits: 0,
  }).format(rounded)}`;
}

function formatPnlSmart(val: number, currency: "ARS" | "USD"): string {
  if (Math.abs(val) < 0.01) {
    return currency === "USD" ? "US$0" : "$0";
  }
  if (Math.abs(val) >= 100) {
    return formatMoneyRounded(val, currency, true);
  }
  return formatMoney(val, currency, true, 2);
}

function BondCalculatorInner({
  valuation,
  catalog,
  rem,
  globalScenario,
  tickerOverride,
  quotes,
  liveFx,
  usdPriceBasis = "mep",
  usdYieldConvention,
  onChangeUsdYieldConvention,
  arsYieldMetric = "tna",
  onChangeArsYieldMetric,
  spreadVsCurveBps = null,
  bondHistoryStats = null,
  bondHistorySeries,
  initialSpecies,
  layout = "drawer",
  onSelectBond,
  diagnosticCard,
  pricedSpecies,
}: BondCalculatorPanelProps) {
  const { bond } = valuation;
  const availableSpecies = useMemo(() => getAvailableSpecies(bond), [bond]);
  const isSelectable = (sp: CalculatorSpecies) => availableSpecies.includes(sp) && (pricedSpecies?.includes(sp) ?? true);
  const defaultSpecies: CalculatorSpecies =
    [initialSpecies, usdPriceBasis].find((sp) => sp !== undefined && isSelectable(sp)) ??
    availableSpecies.find(isSelectable) ??
    availableSpecies[0];

  const [chosenSpecies, setSpecies] = useState<CalculatorSpecies>(defaultSpecies);
  // Si la especie elegida se quedó sin precio en una actualización, vuelve a una que lo tenga.
  const species = isSelectable(chosenSpecies) ? chosenSpecies : defaultSpecies;
  const [localConvention, setLocalConvention] =
    useState<UsdYieldConvention>(usdYieldConvention);
  const [customInput, setCustomInput] = useState<CustomInputState | null>(null);
  const [nominalVN, setNominalVN] = useState<number>(10_000);
  const [sensitivityMode, setSensitivityMode] =
    useState<SensitivityMode>("yield");
  const [stepBps, setStepBps] = useState<number>(100);
  const [stepPricePct, setStepPricePct] = useState<number>(5);
  const [horizonDays, setHorizonDays] = useState<number>(() =>
    Math.min(90, Math.max(15, valuation.daysToMaturity || 90))
  );
  const [toPut, setToPut] = useState(true);
  const [customTargetPrice, setCustomTargetPrice] = useState<number | null>(
    null
  );

  const effectiveConvention: UsdYieldConvention = onChangeUsdYieldConvention
    ? usdYieldConvention
    : localConvention;

  const isUsdBond = bond.type === "HARD_DOLLAR" || bond.type === "BOPREAL";

  const context = useMemo(
    () =>
      buildCalculatorContext({
        valuation,
        rem,
        globalScenario,
        tickerOverride,
        species,
        quotes,
        liveFx,
        toPut,
      }),
    [valuation, rem, globalScenario, tickerOverride, species, quotes, liveFx, toPut]
  );

  const snapshot = useMemo(
    () =>
      computeCalculatorSnapshot({
        context,
        input:
          customInput?.mode === "yield"
            ? { inputMode: "yield", displayYieldPct: customInput.value }
            : {
                inputMode: "price",
                pricePer100: customInput?.value ?? context.marketPriceForSpecies,
              },
        nominalVN,
        usdYieldConvention: effectiveConvention,
        arsYieldMetric,
      }),
    [context, customInput, nominalVN, effectiveConvention, arsYieldMetric]
  );

  const sensitivityRows = useMemo(
    () =>
      computeSensitivityGrid({
        snapshot,
        pricingFlows: context.pricingFlows,
        mode: sensitivityMode,
        stepBps,
        stepPricePct,
      }),
    [snapshot, context.pricingFlows, sensitivityMode, stepBps, stepPricePct]
  );

  const reinvestment = useMemo(
    () =>
      computeReinvestmentScenarios({
        snapshot,
        pricingFlows: context.pricingFlows,
      }),
    [snapshot, context.pricingFlows]
  );

  const horizon = useMemo(
    () =>
      computeHorizonReturn({
        snapshot,
        nominalFlows: context.nominalFlows,
        pricingFlows: context.pricingFlows,
        settlementDate: context.settlementDate,
        horizonDays,
        targetPrice: customTargetPrice,
      }),
    [snapshot, context, horizonDays, customTargetPrice]
  );

  const isSimulated = customInput !== null;
  const historyDisplay = historyDisplayForType(bond.type, effectiveConvention, arsYieldMetric);
  const currency = snapshot.currency;
  const priceDecimals = currency === "USD" ? 2 : 2;
  const smallDecimals = currency === "USD" ? 4 : 2;

  const chartData: ChartDatum[] = useMemo(
    () =>
      sensitivityRows.map((row) => ({
        xLabel:
          sensitivityMode === "yield"
            ? `${formatNumberAR(row.yieldPct, 2)}%`
            : `${row.deltaPricePct > 0 ? "+" : ""}${formatNumberAR(row.deltaPricePct, 0)}%`,
        exactPrice: Number(row.exactPrice.toFixed(2)),
        approxPrice: Number(row.approxPrice.toFixed(2)),
        isBase: row.isBase,
        yieldPct: row.yieldPct,
        deltaBps: row.deltaBps,
        deltaPricePct: row.deltaPricePct,
        convexityDiff: row.convexityDiff,
        pnlPosition: row.pnlPosition,
      })),
    [sensitivityRows, sensitivityMode]
  );

  const maxBarAmount = useMemo(
    () => Math.max(1, ...snapshot.payback.bars.map((b) => b.amount)),
    [snapshot.payback.bars]
  );

  const yAxis = useMemo(() => {
    const values = chartData.flatMap((d) =>
      sensitivityMode === "yield"
        ? [d.exactPrice, d.approxPrice]
        : [d.exactPrice]
    );
    const span = values.length > 0 ? Math.max(...values) - Math.min(...values) : 0;
    return buildLinearAxis(values, { pad: Math.max(0.25, span * 0.12), min: 0 });
  }, [chartData, sensitivityMode]);

  const sortedCatalog = useMemo(
    () => [...catalog].sort((a, b) => a.ticker.localeCompare(b.ticker)),
    [catalog]
  );

  const handleSpeciesChange = (next: CalculatorSpecies) => {
    setSpecies(next);
    setCustomInput(null);
    setCustomTargetPrice(null);
  };

  const handleConventionChange = (next: UsdYieldConvention) => {
    if (onChangeUsdYieldConvention) {
      onChangeUsdYieldConvention(next);
    } else {
      setLocalConvention(next);
    }
    setCustomInput(null);
  };

  const handleResetToMarket = () => {
    setCustomInput(null);
    setCustomTargetPrice(null);
  };

  return (
    <div className="space-y-4">
      {/* 3.1 Franja de Diagnóstico Inmediato + Payback visual */}
      <div
        id="bond-diagnostic-strip"
        className={`grid grid-cols-1 gap-3 ${
          layout === "page" ? "lg:grid-cols-3" : "sm:grid-cols-3"
        }`}
      >
        {/* Card 1: Próximo cobro inmediato */}
        <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-panel)] p-3.5 shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
          <div className="text-[0.625rem] font-semibold uppercase tracking-wider text-[var(--ink-muted)]">
            Próximo cobro
          </div>
          {snapshot.payback.nextPaymentDays !== null &&
          snapshot.payback.nextPaymentRecoveryPer100 !== null ? (
            <>
              <div className="mt-1 text-sm font-semibold leading-snug text-[var(--ink-primary)]">
                en{" "}
                <span className="font-mono font-bold text-[var(--brand-accent)]">
                  {snapshot.payback.nextPaymentDays} días
                </span>
                :{" "}
                <span className="font-mono">
                  {snapshot.quoteTicker}
                </span>{" "}
                devuelve{" "}
                <span className="font-mono font-bold text-emerald-700">
                  {formatMoney(
                    snapshot.payback.nextPaymentRecoveryPer100,
                    currency
                  )}
                </span>{" "}
                de cada {currency === "USD" ? "US$" : "$"}100 de hoy
              </div>
              <div className="mt-1.5 font-mono text-[0.6875rem] text-[var(--ink-muted)]">
                {formatDateAR(snapshot.payback.nextPaymentDate ?? "")} ·{" "}
                {formatMoney(
                  snapshot.payback.nextPaymentForPosition,
                  currency,
                  false,
                  currency === "USD" ? 2 : 0
                )}{" "}
                s/ {formatCompactNominal(snapshot.nominalVN)} VN
              </div>
            </>
          ) : (
            <div className="mt-1 text-xs text-[var(--ink-muted)]">
              Sin pagos futuros posteriores a T+1.
            </div>
          )}
        </div>

        {/* Card 2: Mini-gráfico visual de Payback de flujos */}
        <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-panel)] p-3.5 shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[0.625rem] font-semibold uppercase tracking-wider text-[var(--ink-muted)]">
              Payback de flujos
            </span>
            {snapshot.payback.totalReturnPer100Invested !== null && (
              <span className="font-mono text-[0.625rem] font-semibold text-emerald-700">
                {formatMoney(
                  snapshot.payback.totalReturnPer100Invested,
                  currency
                )}{" "}
                / 100
              </span>
            )}
          </div>

          {snapshot.payback.bars.length > 0 ? (
            <div className="mt-2">
              <div className="flex h-11 items-end gap-1">
                {snapshot.payback.bars.slice(0, 14).map((bar) => {
                  const totalPct = Math.max(
                    12,
                    Math.round((bar.amount / maxBarAmount) * 100)
                  );
                  const profitShare =
                    bar.amount > 0 ? (bar.profitAmount / bar.amount) * 100 : 0;
                  const recoveryShare = 100 - profitShare;

                  return (
                    <div
                      key={`${bar.date}-${bar.label}`}
                      title={`${formatDateAR(bar.paymentDate)} · Flujo ${formatMoney(bar.amount, currency)} (Recup. ${formatMoney(bar.recoveryAmount, currency)} · Gan. ${formatMoney(bar.profitAmount, currency)})`}
                      className="flex h-full flex-1 flex-col justify-end"
                    >
                      <div
                        className="flex w-full flex-col justify-end overflow-hidden rounded-t-[2px]"
                        style={{ height: `${totalPct}%` }}
                      >
                        {profitShare > 0.5 && (
                          <div
                            className="w-full bg-emerald-600"
                            style={{ height: `${profitShare}%` }}
                          />
                        )}
                        {recoveryShare > 0.5 && (
                          <div
                            className={`w-full ${
                              bar.isFirst ? "bg-[var(--brand-accent)]" : "bg-[var(--border-strong)]"
                            }`}
                            style={{ height: `${recoveryShare}%` }}
                          />
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
              <div className="mt-1.5 flex items-center justify-between text-[0.625rem] text-[var(--ink-muted)]">
                <span className="font-mono">
                  {snapshot.payback.paybackDate
                    ? `Recuperás: ${formatShortDateAR(snapshot.payback.paybackDate)} (${formatNumberAR(snapshot.payback.paybackYears, 1)}a)`
                    : "Al vencimiento"}
                </span>
                <span className="flex items-center gap-2">
                  <span className="inline-flex items-center gap-1">
                    <span className="h-2 w-2 rounded-[2px] bg-[var(--border-strong)]" />
                    recup.
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <span className="h-2 w-2 rounded-[2px] bg-emerald-600" />
                    gan.
                  </span>
                </span>
              </div>
            </div>
          ) : (
            <div className="mt-2 text-xs text-[var(--ink-muted)]">Sin flujos.</div>
          )}
        </div>

        {/* Card 3: Valor relativo & DCF */}
        {diagnosticCard ?? (
          <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-panel)] p-3.5 shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[0.625rem] font-semibold uppercase tracking-wider text-[var(--ink-muted)]">
                Diagnóstico DCF
              </span>
              {spreadVsCurveBps !== null && (
                <span
                  className={`rounded border px-1.5 py-0.5 font-mono text-[0.625rem] font-semibold tabular-nums ${
                    spreadVsCurveBps > 5
                      ? "border-emerald-200 bg-emerald-50 text-emerald-800"
                      : spreadVsCurveBps < -5
                        ? "border-rose-200 bg-rose-50 text-rose-800"
                        : "border-[var(--border-hairline)] bg-[var(--surface-subtle)] text-[var(--ink-secondary)]"
                  }`}
                >
                  vs Curva {spreadVsCurveBps > 0 ? "+" : ""}
                  {Math.round(spreadVsCurveBps)} pb
                </span>
              )}
            </div>
            <div className="mt-1.5 grid grid-cols-2 gap-2 text-xs">
              <div>
                <div className="text-[0.625rem] text-[var(--ink-muted)]">VP Modelo</div>
                <div className="font-mono font-bold tabular-nums text-[var(--ink-primary)]">
                  {formatMoney(
                    valuation.presentValue,
                    valuation.displayCurrency
                  )}
                </div>
              </div>
              <div>
                <div className="text-[0.625rem] text-[var(--ink-muted)]">Edge Long / Ask</div>
                <div
                  className={`font-mono font-bold tabular-nums ${
                    valuation.isExecutableArbitrage
                      ? "text-emerald-700"
                      : "text-[var(--ink-muted)]"
                  }`}
                >
                  {valuation.longEdgePct !== null
                    ? formatPct(valuation.longEdgePct, 2, true)
                    : "—"}
                </div>
              </div>
            </div>
            <div className="mt-1 font-mono text-[0.625rem] text-[var(--ink-muted)]">
              Desc. {formatPct(valuation.effectiveDiscountRateTEA, 2)} TEA · Vto.{" "}
              {formatDateAR(bond.maturityDate)}
            </div>
          </div>
        )}
      </div>

      {/* Percentil 1A y VaR 95% vs GGAL */}
      {bondHistoryStats && (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-panel)] p-3.5 shadow-[0_1px_2px_rgba(15,23,42,0.03)] space-y-2">
            <div className="flex items-center justify-between gap-2 text-[0.625rem] font-semibold uppercase tracking-wider text-[var(--ink-muted)]">
              <span>Percentil de rendimiento (1A)</span>
              <span className="font-mono text-[var(--ink-muted)]">
                {bondHistoryStats.realPoints > 0
                  ? `${bondHistoryStats.realPoints} ruedas guardadas`
                  : "Sin ruedas guardadas"}
              </span>
            </div>
            {bondHistoryStats.percentile1Y !== null &&
            bondHistoryStats.minYield1Y !== null &&
            bondHistoryStats.maxYield1Y !== null ? (
              <>
                <div className="text-xs font-medium text-[var(--ink-primary)]">
                  <strong
                    className={
                      bondHistoryStats.percentile1Y >= 70
                        ? "text-emerald-700"
                        : bondHistoryStats.percentile1Y <= 30
                          ? "text-rose-700"
                          : "text-[var(--ink-primary)]"
                    }
                  >
                    {bondHistoryStats.percentile1Y >= 70
                      ? "Barato"
                      : bondHistoryStats.percentile1Y <= 30
                        ? "Caro"
                        : "En rango"}
                  </strong>
                  : rinde más que el{" "}
                  <span className="font-mono font-bold">
                    {Math.round(bondHistoryStats.percentile1Y)}%
                  </span>{" "}
                  del año
                </div>
                <div className="space-y-1">
                  <div className="relative h-2 w-full rounded-full bg-gradient-to-r from-amber-200 via-[var(--border-hairline)] to-emerald-400">
                    <div
                      className="absolute top-1/2 h-3.5 w-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-[var(--ink-primary)] bg-[var(--surface-panel)] shadow-xs"
                      style={{ left: `${bondHistoryStats.percentile1Y}%` }}
                      title={`Hoy: ${formatPct(bondHistoryStats.currentYield, 2)}`}
                    />
                  </div>
                  <div className="flex justify-between font-mono text-[0.625rem] text-[var(--ink-muted)] tabular-nums">
                    <span>Mín. {formatPct(bondHistoryStats.minYield1Y, 2)}</span>
                    <span>Máx. {formatPct(bondHistoryStats.maxYield1Y, 2)}</span>
                  </div>
                </div>
              </>
            ) : (
              <div className="text-xs text-[var(--ink-muted)]">
                Historia insuficiente ({bondHistoryStats.realPoints}/{MIN_REAL_POINTS_FOR_STATS} ruedas). Se activa a medida que se guardan los cierres diarios.
              </div>
            )}
          </div>

          <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-panel)] p-3.5 shadow-[0_1px_2px_rgba(15,23,42,0.03)] space-y-1.5">
            <div className="text-[0.625rem] font-semibold uppercase tracking-wider text-[var(--ink-muted)]">
              Riesgo diario · VaR 95% (1A)
            </div>
            {bondHistoryStats.var95DailyPct !== null ? (
              <>
                <div className="text-xs text-[var(--ink-primary)] leading-relaxed">
                  En el último año, uno de cada veinte días el{" "}
                  <strong className="font-mono">{valuation.quoteTicker}</strong> cayó más que{" "}
                  <strong className="font-mono text-rose-700">
                    {formatPct(bondHistoryStats.var95DailyPct, 2)}
                  </strong>
                  .
                </div>
                <div className="font-mono text-[0.6875rem] text-[var(--ink-muted)] tabular-nums">
                  Ref. GGAL:{" "}
                  <strong className="text-[var(--ink-secondary)]">
                    {formatPct(bondHistoryStats.ggalVar95DailyPct, 1)}
                  </strong>
                </div>
              </>
            ) : (
              <div className="text-xs text-[var(--ink-muted)]">
                Sin retornos reales suficientes ({bondHistoryStats.realPoints}/{MIN_REAL_POINTS_FOR_STATS} ruedas).
              </div>
            )}
          </div>
        </div>
      )}

      {/* 3.2 Calculadora Bidireccional de Bonos */}
      <section
        id="bond-calculator-card"
        className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-panel)] p-4 shadow-[0_1px_2px_rgba(15,23,42,0.03)] space-y-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Calculator className="h-4 w-4 text-[var(--brand-accent)]" />
            <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--ink-primary)]">
              Calculadora de Bonos
            </h3>
            <span
              className={`rounded px-1.5 py-0.5 font-mono text-[0.625rem] font-semibold ${
                isSimulated
                  ? "bg-amber-100 text-amber-800"
                  : context.hasLiveQuote
                    ? "bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200"
                    : "bg-[var(--surface-muted)] text-[var(--ink-secondary)]"
              }`}
            >
              {isSimulated
                ? "Simulado"
                : context.hasLiveQuote
                  ? "Mercado"
                  : "VP Modelo"}
            </span>
            {snapshot.fxApplied !== null && (
              <span className="rounded bg-[var(--surface-muted)] px-1.5 py-0.5 font-mono text-[0.625rem] text-[var(--ink-secondary)]">
                TC MEP ${formatNumberAR(snapshot.fxApplied, 2)}
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {isUsdBond && (
              <div
                className="inline-flex items-center rounded-md border border-[var(--border-hairline)] bg-[var(--surface-subtle)] p-0.5 text-[0.625rem]"
                role="group"
                aria-label="Convención de TIR USD"
              >
                <button
                  id="calc-conv-tea"
                  type="button"
                  onClick={() => handleConventionChange("tea")}
                  className={`rounded px-2 py-0.5 font-mono font-semibold transition-colors cursor-pointer ${
                    effectiveConvention === "tea"
                      ? "bg-[var(--brand-accent)] text-[var(--brand-ink-on)]"
                      : "text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
                  }`}
                >
                  TEA (IAMC)
                </button>
                <button
                  id="calc-conv-sa"
                  type="button"
                  onClick={() => handleConventionChange("sa")}
                  className={`rounded px-2 py-0.5 font-mono font-semibold transition-colors cursor-pointer ${
                    effectiveConvention === "sa"
                      ? "bg-[var(--brand-accent)] text-[var(--brand-ink-on)]"
                      : "text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
                  }`}
                >
                  Semestral (Bloomberg)
                </button>
              </div>
            )}

            {onChangeArsYieldMetric && isArsNominalType(bond.type) && currency === "ARS" && (
              <ArsMetricToggle
                value={arsYieldMetric}
                onChange={(m) => {
                  onChangeArsYieldMetric(m);
                  if (customInput?.mode === "yield") setCustomInput(null);
                }}
                idPrefix="calc-ars"
              />
            )}

            {context.putHorizon && (
              <div
                className="flex items-center rounded-md border border-[var(--border-hairline)] bg-[var(--surface-subtle)] p-0.5 text-[0.6875rem] font-semibold"
                role="group"
                aria-label="Hasta cuándo se mide la tasa"
              >
                {[
                  { value: true, label: `Al put ${formatDateAR(context.putHorizon.date).slice(3)}` },
                  { value: false, label: `A vencimiento ${bond.maturityDate.slice(0, 4)}` },
                ].map((o) => (
                  <button
                    key={o.label}
                    type="button"
                    aria-pressed={toPut === o.value}
                    onClick={() => {
                      setToPut(o.value);
                      if (customInput?.mode === "yield") setCustomInput(null);
                    }}
                    className={`cursor-pointer rounded px-2 py-0.5 transition-colors ${
                      toPut === o.value
                        ? "bg-[var(--brand-soft)] text-[var(--brand-accent)]"
                        : "text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
                    }`}
                  >
                    {o.label}
                  </button>
                ))}
              </div>
            )}

            {isSimulated && (
              <button
                id="btn-calc-reset-market"
                type="button"
                onClick={handleResetToMarket}
                className="inline-flex items-center gap-1 rounded-md border border-[var(--border-hairline)] bg-[var(--surface-panel)] px-2 py-1 text-[0.6875rem] font-medium text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] cursor-pointer"
              >
                <RotateCcw className="h-3 w-3" />
                Usar precio mercado
              </button>
            )}
          </div>
        </div>

        {/* Inputs bidireccionales */}
        <div
          className={`grid grid-cols-2 gap-3 ${
            layout === "page" ? "md:grid-cols-5" : "sm:grid-cols-3"
          }`}
        >
          {/* Bono */}
          <div className="space-y-1">
            <label
              htmlFor="calc-bond-select"
              className="block text-[0.625rem] font-semibold uppercase tracking-wider text-[var(--ink-muted)]"
            >
              Bono
            </label>
            <select
              id="calc-bond-select"
              value={bond.ticker}
              onChange={(e) => onSelectBond(e.target.value)}
              className="w-full rounded-md border border-[var(--border-hairline)] bg-[var(--surface-subtle)] px-2.5 py-2 font-mono text-sm font-bold text-[var(--ink-primary)] focus:border-[var(--brand-accent)] focus:bg-[var(--surface-panel)] focus:outline-none focus:ring-2 focus:ring-[var(--brand-accent)]/20 cursor-pointer"
            >
              {sortedCatalog.map((item) => (
                <option key={item.ticker} value={item.ticker}>
                  {item.ticker}
                </option>
              ))}
            </select>
          </div>

          {/* Especie */}
          <div className="space-y-1">
            <label
              htmlFor="calc-species-select"
              className="block text-[0.625rem] font-semibold uppercase tracking-wider text-[var(--ink-muted)]"
            >
              Especie
            </label>
            {availableSpecies.length > 1 ? (
              <select
                id="calc-species-select"
                value={species}
                onChange={(e) =>
                  handleSpeciesChange(e.target.value as CalculatorSpecies)
                }
                className="w-full rounded-md border border-[var(--border-hairline)] bg-[var(--surface-subtle)] px-2.5 py-2 font-mono text-sm font-semibold text-[var(--ink-primary)] focus:border-[var(--brand-accent)] focus:bg-[var(--surface-panel)] focus:outline-none focus:ring-2 focus:ring-[var(--brand-accent)]/20 cursor-pointer"
              >
                {availableSpecies.map((sp) => (
                  <option key={sp} value={sp} disabled={!isSelectable(sp)}>
                    {SPECIES_LABELS[sp]}
                    {isSelectable(sp) ? "" : " · sin precio"}
                  </option>
                ))}
              </select>
            ) : (
              <div className="flex h-[2.375rem] items-center rounded-md border border-[var(--border-hairline)] bg-[var(--surface-subtle)] px-2.5 font-mono text-sm font-semibold text-[var(--ink-secondary)]">
                ARS
              </div>
            )}
          </div>

          {/* Precio ⇄ */}
          <div className="space-y-1">
            <label
              htmlFor="calc-price-input"
              className="block text-[0.625rem] font-semibold uppercase tracking-wider text-[var(--ink-muted)]"
            >
              Precio {snapshot.quoteTicker}
            </label>
            <NumericInput
              id="calc-price-input"
              value={snapshot.pricePer100}
              decimals={priceDecimals}
              min={0.01}
              highlighted={customInput?.mode === "price"}
              highlightTone="custom"
              onChange={(val) => {
                if (val !== undefined && val > 0) {
                  setCustomInput({ mode: "price", value: val });
                }
              }}
              className="px-2.5 py-2 text-sm font-bold"
            />
          </div>

          {/* ⇄ TIR % */}
          <div className="space-y-1">
            <label
              htmlFor="calc-yield-input"
              className="block text-[0.625rem] font-semibold uppercase tracking-wider text-[var(--ink-muted)]"
            >
              {snapshot.yieldLabel}
            </label>
            <NumericInput
              id="calc-yield-input"
              value={snapshot.yieldSolved ? snapshot.displayYieldPct : undefined}
              placeholder={snapshot.yieldSolved ? undefined : "—"}
              decimals={2}
              min={-90}
              max={500}
              suffix="%"
              highlighted={customInput?.mode === "yield"}
              highlightTone="custom"
              onChange={(val) => {
                if (val !== undefined) {
                  setCustomInput({ mode: "yield", value: val });
                }
              }}
              className="px-2.5 py-2 text-sm font-bold"
            />
          </div>

          {/* Nominal */}
          <div className="col-span-2 space-y-1 sm:col-span-1">
            <div className="flex items-center justify-between gap-1">
              <label
                htmlFor="calc-nominal-input"
                className="text-[0.625rem] font-semibold uppercase tracking-wider text-[var(--ink-muted)]"
              >
                Nominal (VN)
              </label>
            </div>
            <NumericInput
              id="calc-nominal-input"
              value={nominalVN}
              decimals={0}
              min={1}
              max={1_000_000_000}
              onChange={(val) => {
                if (val !== undefined && val > 0) setNominalVN(Math.round(val));
              }}
              className="px-2.5 py-2 text-sm font-bold"
            />
            <div className="flex flex-wrap gap-1 pt-0.5">
              {NOMINAL_PRESETS.map((preset) => (
                <button
                  key={preset}
                  type="button"
                  onClick={() => setNominalVN(preset)}
                  className={`rounded px-1.5 py-0.5 font-mono text-[0.625rem] transition-colors cursor-pointer ${
                    nominalVN === preset
                      ? "bg-[var(--brand-accent)] text-[var(--brand-ink-on)] font-semibold"
                      : "bg-[var(--surface-muted)] text-[var(--ink-muted)] hover:bg-[var(--surface-hover)]"
                  }`}
                >
                  {preset >= 1_000_000
                    ? `${preset / 1_000_000}M`
                    : `${preset / 1_000}k`}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Tira técnica viva */}
        <div className="grid grid-cols-3 gap-2 border-t border-[var(--border-hairline)] pt-3 sm:grid-cols-6">
          <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-subtle)] px-2.5 py-2">
            <div className="text-[0.625rem] text-[var(--ink-muted)]">Paridad</div>
            <div className="font-mono text-sm font-bold tabular-nums text-[var(--ink-primary)]">
              {snapshot.parityPct !== null
                ? formatPct(snapshot.parityPct, 2)
                : "—"}
            </div>
          </div>
          <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-subtle)] px-2.5 py-2">
            <div className="text-[0.625rem] text-[var(--ink-muted)]">Duration Mac.</div>
            <div className="font-mono text-sm font-bold tabular-nums text-[var(--ink-primary)]">
              {snapshot.macaulayDuration !== null
                ? `${formatNumberAR(snapshot.macaulayDuration, 2)}a`
                : "—"}
            </div>
          </div>
          <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-subtle)] px-2.5 py-2">
            <div className="text-[0.625rem] text-[var(--ink-muted)]">Duration Mod.</div>
            <div className="font-mono text-sm font-bold tabular-nums text-[var(--ink-primary)]">
              {snapshot.modifiedDuration !== null
                ? `${formatNumberAR(snapshot.modifiedDuration, 2)}a`
                : "—"}
            </div>
          </div>
          <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-subtle)] px-2.5 py-2">
            <div className="text-[0.625rem] text-[var(--ink-muted)]">Convexidad</div>
            <div className="font-mono text-sm font-bold tabular-nums text-[var(--ink-primary)]">
              {snapshot.convexity !== null
                ? formatNumberAR(snapshot.convexity, 2)
                : "—"}
            </div>
          </div>
          <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-subtle)] px-2.5 py-2">
            <div className="text-[0.625rem] text-[var(--ink-muted)]">DV01</div>
            <div className="font-mono text-sm font-bold tabular-nums text-[var(--ink-primary)]">
              {snapshot.dv01 !== null
                ? formatMoney(snapshot.dv01, currency, false, Math.abs(snapshot.dv01) < 0.1 ? 4 : smallDecimals)
                : "—"}
            </div>
          </div>
          <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-subtle)] px-2.5 py-2">
            <div className="text-[0.625rem] text-[var(--ink-muted)]">Interés Corrido</div>
            <div className="font-mono text-sm font-bold tabular-nums text-[var(--ink-primary)]">
              {formatMoney(
                snapshot.accruedInterest,
                currency,
                false,
                smallDecimals
              )}
            </div>
          </div>
        </div>

        {/* Resumen operativo */}
        <div className="flex flex-wrap items-center justify-between gap-2 text-[0.6875rem] text-[var(--ink-muted)]">
          <div className="flex flex-wrap items-center gap-3 font-mono tabular-nums">
            <span>
              Inversión inicial:{" "}
              <strong className="text-[var(--ink-primary)]">
                {formatMoney(
                  snapshot.investmentAmount,
                  currency,
                  false,
                  currency === "USD" ? 2 : 0
                )}
              </strong>
            </span>
            <span>
              Clean:{" "}
              <strong className="text-[var(--ink-secondary)]">
                {formatMoney(snapshot.cleanPrice, currency)}
              </strong>
            </span>
            <span>
              TEM:{" "}
              <strong className="text-[var(--ink-secondary)]">
                {formatPct(snapshot.yieldSolved ? snapshot.temPct : null, 2)}
              </strong>
            </span>
            {isArsNominalType(bond.type) && currency === "ARS" && (
              <>
                <span>
                  TNA:{" "}
                  <strong className="text-[var(--ink-secondary)]">
                    {formatPct(snapshot.yieldSolved ? snapshot.tnaPct : null, 2)}
                  </strong>
                </span>
                <span>
                  TEA:{" "}
                  <strong className="text-[var(--ink-secondary)]">
                    {formatPct(snapshot.yieldSolved ? snapshot.yieldTeaPct : null, 2)}
                  </strong>
                </span>
              </>
            )}
            {snapshot.currentYieldPct !== null && (
              <span>
                Current yield:{" "}
                <strong className="text-[var(--ink-secondary)]">
                  {formatPct(snapshot.currentYieldPct, 2)}
                </strong>
              </span>
            )}
          </div>
          {isUsdBond && (
            <span className="font-mono text-[0.625rem] text-[var(--ink-muted)]">
              TEA {formatPct(snapshot.yieldSolved ? snapshot.yieldTeaPct : null, 2)} · Semestral{" "}
              {formatPct(snapshot.yieldSolved ? snapshot.yieldSaPct : null, 2)}
            </span>
          )}
        </div>
      </section>

      {/* 3.3 Sensibilidad y Convexidad */}
      <section
        id="bond-sensitivity-card"
        className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-panel)] p-4 shadow-[0_1px_2px_rgba(15,23,42,0.03)] space-y-3"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2.5">
            <h3 className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-[var(--ink-primary)]">
              <LineChartIcon className="h-4 w-4 text-[var(--brand-accent)]" />
              Sensibilidad y Convexidad
            </h3>

            <div
              className="inline-flex items-center rounded-md border border-[var(--border-hairline)] bg-[var(--surface-subtle)] p-0.5 text-[0.6875rem]"
              role="group"
              aria-label="Modo de sensibilidad"
            >
              <button
                id="sens-mode-yield"
                type="button"
                onClick={() => setSensitivityMode("yield")}
                className={`rounded px-2.5 py-1 font-medium transition-colors cursor-pointer ${
                  sensitivityMode === "yield"
                    ? "bg-[var(--surface-panel)] text-[var(--ink-primary)] shadow-xs"
                    : "text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
                }`}
              >
                si cambia la tasa
              </button>
              <button
                id="sens-mode-price"
                type="button"
                onClick={() => setSensitivityMode("price")}
                className={`rounded px-2.5 py-1 font-medium transition-colors cursor-pointer ${
                  sensitivityMode === "price"
                    ? "bg-[var(--surface-panel)] text-[var(--ink-primary)] shadow-xs"
                    : "text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
                }`}
              >
                si cambia el precio
              </button>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--ink-muted)]">
            <span>de a</span>
            {sensitivityMode === "yield" ? (
              <>
                <div className="w-16">
                  <NumericInput
                    id="sens-step-bps"
                    value={stepBps}
                    decimals={0}
                    min={5}
                    max={1000}
                    onChange={(val) => {
                      if (val !== undefined && val >= 5) setStepBps(Math.round(val));
                    }}
                    className="px-2 py-1 text-center text-xs font-bold"
                  />
                </div>
                <span>pb</span>
                <div className="hidden gap-1 sm:flex">
                  {STEP_BPS_PRESETS.map((p) => (
                    <button
                      key={p}
                      type="button"
                      onClick={() => setStepBps(p)}
                      className={`rounded px-1.5 py-0.5 font-mono text-[0.625rem] cursor-pointer ${
                        stepBps === p
                          ? "bg-[var(--brand-accent)] text-[var(--brand-ink-on)]"
                          : "bg-[var(--surface-muted)] text-[var(--ink-muted)] hover:bg-[var(--surface-hover)]"
                      }`}
                    >
                      {p}
                    </button>
                  ))}
                </div>
              </>
            ) : (
              <>
                <div className="w-16">
                  <NumericInput
                    id="sens-step-price"
                    value={stepPricePct}
                    decimals={1}
                    min={0.5}
                    max={25}
                    suffix="%"
                    onChange={(val) => {
                      if (val !== undefined && val >= 0.5) setStepPricePct(val);
                    }}
                    className="px-2 py-1 text-center text-xs font-bold"
                  />
                </div>
                <div className="hidden gap-1 sm:flex">
                  {STEP_PRICE_PRESETS.map((p) => (
                    <button
                      key={p}
                      type="button"
                      onClick={() => setStepPricePct(p)}
                      className={`rounded px-1.5 py-0.5 font-mono text-[0.625rem] cursor-pointer ${
                        stepPricePct === p
                          ? "bg-[var(--brand-accent)] text-[var(--brand-ink-on)]"
                          : "bg-[var(--surface-muted)] text-[var(--ink-muted)] hover:bg-[var(--surface-hover)]"
                      }`}
                    >
                      {p}%
                    </button>
                  ))}
                </div>
              </>
            )}
          </div>
        </div>

        <div
          className={`grid grid-cols-1 gap-4 ${
            layout === "page" ? "lg:grid-cols-12" : ""
          }`}
        >
          {/* Gráfico dual precio exacto vs duration lineal */}
          <div className={layout === "page" ? "lg:col-span-6" : ""}>
            <div className="h-[15rem] w-full">
              <AfterPaint>
                <ResponsiveContainer width="100%" height="100%">
                  <ComposedChart
                    data={chartData}
                    margin={{ top: 12, right: 16, left: 6, bottom: 6 }}
                  >
                    <CartesianGrid
                      strokeDasharray="3 3"
                      vertical={false}
                      stroke="var(--border-hairline)"
                    />
                    <XAxis
                      dataKey="xLabel"
                      tick={{
                        fontSize: "0.625rem",
                        fill: "var(--ink-muted)",
                        fontFamily: "var(--font-mono)",
                      }}
                      tickLine={false}
                      axisLine={{ stroke: "var(--border-strong)" }}
                    />
                    <YAxis
                      orientation="right"
                      domain={yAxis.domain}
                      ticks={yAxis.ticks}
                      tick={{
                        fontSize: "0.625rem",
                        fill: "var(--ink-muted)",
                        fontFamily: "var(--font-mono)",
                      }}
                      tickLine={false}
                      axisLine={false}
                      tickFormatter={(v: number) => formatNumberAR(v, yAxis.decimals)}
                    />
                    <Tooltip
                      content={({ active, payload }) => {
                        if (!active || !payload || payload.length === 0) return null;
                        const d = payload[0].payload as ChartDatum;
                        return (
                          <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-panel)] px-3 py-2 text-xs shadow-md font-mono tabular-nums">
                            <div className="flex items-center justify-between gap-4 border-b border-[var(--border-hairline)] pb-1 font-bold text-[var(--ink-primary)]">
                              <span>TIR {formatPct(d.yieldPct, 2)}</span>
                              <span className="text-[0.625rem] text-[var(--ink-muted)]">
                                {d.deltaBps > 0 ? "+" : ""}
                                {Math.round(d.deltaBps)} pb
                              </span>
                            </div>
                            <div className="mt-1 space-y-0.5">
                              <div className="flex justify-between gap-4 text-[var(--ink-primary)]">
                                <span>Precio DCF</span>
                                <span className="font-bold">
                                  {formatMoney(d.exactPrice, currency)}
                                </span>
                              </div>
                              {sensitivityMode === "yield" && (
                                <div className="flex justify-between gap-4 text-[var(--ink-muted)]">
                                  <span>Según duration</span>
                                  <span>
                                    {formatMoney(d.approxPrice, currency)} (
                                    {formatNumberAR(d.convexityDiff, 2)})
                                  </span>
                                </div>
                              )}
                              <div
                                className={`flex justify-between gap-4 border-t border-[var(--border-hairline)] pt-1 font-bold ${
                                  d.pnlPosition > 0.5
                                    ? "text-emerald-700"
                                    : d.pnlPosition < -0.5
                                      ? "text-rose-700"
                                      : "text-[var(--ink-secondary)]"
                                }`}
                              >
                                <span>s/ {formatCompactNominal(snapshot.nominalVN)}</span>
                                <span>{formatPnlSmart(d.pnlPosition, currency)}</span>
                              </div>
                            </div>
                          </div>
                        );
                      }}
                    />
                    {sensitivityMode === "yield" && (
                      <Line
                        type="monotone"
                        dataKey="approxPrice"
                        name="según la duration"
                        stroke="var(--ink-muted)"
                        strokeWidth={1.5}
                        strokeDasharray="4 4"
                        dot={false}
                        isAnimationActive={false}
                      />
                    )}
                    <Line
                      type="monotone"
                      dataKey="exactPrice"
                      name="el precio"
                      stroke="var(--ink-primary)"
                      strokeWidth={2}
                      dot={renderBaseHighlightDot}
                      activeDot={{ r: 5, fill: "var(--brand-accent)" }}
                      isAnimationActive={false}
                    />
                  </ComposedChart>
                </ResponsiveContainer>
              </AfterPaint>
            </div>
            <div className="mt-1 flex items-center justify-center gap-4 text-[0.6875rem] text-[var(--ink-muted)]">
              <span className="inline-flex items-center gap-1.5">
                <span className="h-0.5 w-4 bg-[var(--brand-accent)]" />
                el precio
              </span>
              {sensitivityMode === "yield" && (
                <span className="inline-flex items-center gap-1.5">
                  <span className="h-0 w-4 border-t-2 border-dashed border-[var(--ink-muted)]" />
                  según la duration
                </span>
              )}
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-full border-2 border-[var(--ink-primary)] bg-[var(--surface-panel)]" />
                hoy
              </span>
            </div>
          </div>

          {/* Tabla P&L sobre nominales */}
          <div
            className={`overflow-x-auto ${
              layout === "page" ? "lg:col-span-6" : ""
            }`}
          >
            <table className="w-full border-collapse text-right text-xs font-mono tabular-nums max-sm:[&_:is(td,th)]:px-1">
              <thead>
                <tr className="border-b border-[var(--border-hairline)] text-[0.625rem] font-sans font-semibold uppercase tracking-wider text-[var(--ink-muted)]">
                  {sensitivityMode === "yield" ? (
                    <>
                      <th className="py-1.5 px-2 text-left">{snapshot.yieldLabel}</th>
                      <th className="py-1.5 px-2">Precio</th>
                      <th className="py-1.5 px-2">Δ %</th>
                      <th className="py-1.5 px-2" title="Precio y cambio con la fórmula −duration modificada × cambio de tasa">
                        Según duration
                      </th>
                      <th className="py-1.5 px-2">
                        Resultado s/ {formatCompactNominal(snapshot.nominalVN)}
                      </th>
                    </>
                  ) : (
                    <>
                      <th className="py-1.5 px-2 text-left">Precio</th>
                      <th className="py-1.5 px-2">Δ %</th>
                      <th className="py-1.5 px-2">{snapshot.yieldLabel}</th>
                      <th className="py-1.5 px-2">Δ pb</th>
                      <th className="py-1.5 px-2">
                        Resultado s/ {formatCompactNominal(snapshot.nominalVN)}
                      </th>
                    </>
                  )}
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-hairline)]">
                {sensitivityRows.map((row) => (
                  <tr
                    key={`${row.deltaBps}-${row.deltaPricePct}`}
                    className={
                      row.isBase
                        ? "bg-[var(--surface-muted)] font-bold text-[var(--ink-primary)]"
                        : "hover:bg-[var(--surface-hover)]"
                    }
                  >
                    {sensitivityMode === "yield" ? (
                      <>
                        <td className="py-1.5 px-2 text-left font-semibold text-[var(--ink-primary)]">
                          {formatPct(row.yieldPct, 2)}
                        </td>
                        <td className="py-1.5 px-2 font-bold text-[var(--ink-primary)]">
                          {formatNumberAR(row.exactPrice, 2)}
                        </td>
                        <td className="py-1.5 px-2 text-[var(--ink-secondary)]">
                          {row.isBase ? "0,00%" : formatPct(row.deltaPricePct, 2, true)}
                        </td>
                        <td className="py-1.5 px-2 text-[var(--ink-muted)]">
                          <span className="hidden sm:inline">{formatNumberAR(row.approxPrice, 2)} · </span>
                          {formatPct(row.approxPricePct, 2, true)}
                        </td>
                        <td
                          className={`py-1.5 px-2 font-bold ${
                            row.isBase
                              ? "text-[var(--ink-secondary)]"
                              : row.pnlPosition > 0
                                ? "text-emerald-700"
                                : "text-rose-700"
                          }`}
                        >
                          {row.isBase
                            ? currency === "USD"
                              ? "US$0"
                              : "$0"
                            : formatPnlSmart(row.pnlPosition, currency)}
                        </td>
                      </>
                    ) : (
                      <>
                        <td className="py-1.5 px-2 text-left font-semibold text-[var(--ink-primary)]">
                          {formatNumberAR(row.exactPrice, 2)}
                        </td>
                        <td className="py-1.5 px-2 text-[var(--ink-secondary)]">
                          {row.isBase
                            ? "0,0%"
                            : formatPct(row.deltaPricePct, 1, true)}
                        </td>
                        <td className="py-1.5 px-2 font-semibold text-[var(--ink-primary)]">
                          {formatPct(row.yieldPct, 2)}
                        </td>
                        <td className="py-1.5 px-2 text-[var(--ink-muted)]">
                          {row.isBase
                            ? "0 pb"
                            : `${row.deltaBps > 0 ? "+" : ""}${Math.round(row.deltaBps)} pb`}
                        </td>
                        <td
                          className={`py-1.5 px-2 font-bold ${
                            row.isBase
                              ? "text-[var(--ink-secondary)]"
                              : row.pnlPosition > 0
                                ? "text-emerald-700"
                                : "text-rose-700"
                          }`}
                        >
                          {row.isBase
                            ? currency === "USD"
                              ? "US$0"
                              : "$0"
                            : formatPnlSmart(row.pnlPosition, currency)}
                        </td>
                      </>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </section>

      {/* 3.4 Riesgo de Reinversión y Simulador de Salida (Horizon Return) */}
      <div
        className={`grid grid-cols-1 gap-4 ${
          layout === "page" ? "md:grid-cols-2" : "sm:grid-cols-2"
        }`}
      >
        {/* Card A: Según lo que hagas con lo cobrado */}
        <section
          id="bond-reinvestment-card"
          className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-panel)] p-4 shadow-[0_1px_2px_rgba(15,23,42,0.03)] space-y-3"
        >
          <div>
            <h3 className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-[var(--ink-primary)]">
              <RefreshCw className="h-3.5 w-3.5 text-[var(--brand-accent)]" />
              Según lo que hagas con lo cobrado
            </h3>
            <p className="mt-1 text-xs text-[var(--ink-muted)]">
              {reinvestment.isBullet
                ? "Bono bullet (pago único): no tiene riesgo de reinversión de cupones intermedios."
                : `La TIR supone volver a poner cada pago al ${formatPct(snapshot.displayYieldPct, 2)}.`}
            </p>
          </div>

          <table className="w-full border-collapse text-xs">
            <thead>
              <tr className="border-b border-[var(--border-hairline)] text-[0.625rem] font-semibold uppercase tracking-wider text-[var(--ink-muted)]">
                <th className="py-1.5 pr-2 text-left">Con cada pago</th>
                <th className="py-1.5 px-2 text-right">
                  {currency === "USD" ? "US$" : "$"}100 terminan en
                </th>
                <th className="py-1.5 pl-2 text-right">El bono rinde</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border-hairline)]">
              {reinvestment.rows.map((row) => (
                <tr
                  key={row.label}
                  className={
                    row.isBaseTir
                      ? "bg-[var(--surface-muted)] font-bold text-[var(--ink-primary)]"
                      : "text-[var(--ink-secondary)]"
                  }
                >
                  <td className="py-2 pr-2 font-medium">{row.label}</td>
                  <td className="py-2 px-2 text-right font-mono tabular-nums">
                    {formatMoney(row.terminalValuePer100, currency)}
                  </td>
                  <td className="py-2 pl-2 text-right font-mono font-bold tabular-nums text-[var(--ink-primary)]">
                    {formatPct(row.realizedYieldPct, 2)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>

        {/* Card B: Si llega a un precio en N días (Horizon Return) */}
        <section
          id="bond-horizon-card"
          className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-panel)] p-4 shadow-[0_1px_2px_rgba(15,23,42,0.03)] space-y-3"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-[var(--ink-primary)]">
              <TrendingUp className="h-3.5 w-3.5 text-[var(--brand-accent)]" />
              Si llega a un precio
            </h3>
            {customTargetPrice !== null && (
              <button
                type="button"
                onClick={() => setCustomTargetPrice(null)}
                className="text-[0.625rem] font-medium text-[var(--brand-accent)] hover:underline cursor-pointer"
              >
                A TIR constante
              </button>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--ink-secondary)]">
            <span>a {currency === "USD" ? "US$" : "$"}</span>
            <div className="w-24">
              <NumericInput
                id="horizon-target-price"
                value={
                  horizon.isPastMaturity
                    ? 0
                    : customTargetPrice ?? horizon.defaultConstantYieldPrice
                }
                decimals={2}
                min={0}
                highlighted={customTargetPrice !== null}
                highlightTone="custom"
                onChange={(val) => {
                  if (val !== undefined && val >= 0) setCustomTargetPrice(val);
                }}
                className="px-2 py-1 text-xs font-bold"
              />
            </div>
            <span>en</span>
            <div className="w-16">
              <NumericInput
                id="horizon-days-input"
                value={horizonDays}
                decimals={0}
                min={1}
                max={7300}
                onChange={(val) => {
                  if (val !== undefined && val >= 1) {
                    setHorizonDays(Math.round(val));
                  }
                }}
                className="px-2 py-1 text-center text-xs font-bold"
              />
            </div>
            <span>días</span>
            <span className="font-mono text-[0.625rem] text-[var(--ink-muted)]">
              ({formatDateAR(horizon.exitDateISO)})
            </span>
          </div>

          <div className="flex flex-wrap gap-1">
            {HORIZON_PRESETS.filter(
              (d) => valuation.daysToMaturity === 0 || d <= valuation.daysToMaturity
            ).map((d) => (
              <button
                key={d}
                type="button"
                onClick={() => {
                  setHorizonDays(d);
                  setCustomTargetPrice(null);
                }}
                className={`rounded px-2 py-0.5 font-mono text-[0.625rem] cursor-pointer ${
                  horizonDays === d
                    ? "bg-[var(--brand-accent)] text-[var(--brand-ink-on)] font-semibold"
                    : "bg-[var(--surface-muted)] text-[var(--ink-muted)] hover:bg-[var(--surface-hover)]"
                }`}
              >
                {d}d
              </button>
            ))}
          </div>

          <table className="w-full border-collapse text-xs">
            <thead>
              <tr className="border-b border-[var(--border-hairline)] text-[0.625rem] font-semibold uppercase tracking-wider text-[var(--ink-muted)]">
                <th className="py-1.5 pr-2 text-left">Lo que te queda</th>
                <th className="py-1.5 pl-2 text-right">
                  Sobre {formatCompactNominal(snapshot.nominalVN)}
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border-hairline)] font-mono tabular-nums">
              <tr>
                <td className="py-1.5 pr-2 font-sans text-[var(--ink-secondary)]">
                  por precio
                  {horizon.exitImpliedYieldPct !== null && (
                    <span className="ml-1 font-mono text-[0.625rem] text-[var(--ink-muted)]">
                      (TIR salida {formatPct(horizon.exitImpliedYieldPct, 1)})
                    </span>
                  )}
                </td>
                <td
                  className={`py-1.5 pl-2 text-right font-semibold ${
                    horizon.pricePnl > 0.5
                      ? "text-emerald-700"
                      : horizon.pricePnl < -0.5
                        ? "text-rose-700"
                        : "text-[var(--ink-secondary)]"
                  }`}
                >
                  {formatPnlSmart(horizon.pricePnl, currency)}
                </td>
              </tr>
              <tr>
                <td className="py-1.5 pr-2 font-sans text-[var(--ink-secondary)]">
                  lo que cobrás en el plazo
                  {horizon.couponsCount > 0 && (
                    <span className="ml-1 font-mono text-[0.625rem] text-[var(--ink-muted)]">
                      ({horizon.couponsCount}{" "}
                      {horizon.couponsCount === 1 ? "pago" : "pagos"})
                    </span>
                  )}
                </td>
                <td
                  className={`py-1.5 pl-2 text-right font-semibold ${
                    horizon.couponsCollected > 0
                      ? "text-emerald-700"
                      : "text-[var(--ink-muted)]"
                  }`}
                >
                  {horizon.couponsCollected > 0
                    ? formatPnlSmart(horizon.couponsCollected, currency)
                    : currency === "USD"
                      ? "US$0"
                      : "$0"}
                </td>
              </tr>
              <tr className="bg-[var(--surface-subtle)] font-bold">
                <td className="py-1.5 pr-2 font-sans text-[var(--ink-primary)]">total</td>
                <td
                  className={`py-1.5 pl-2 text-right ${
                    horizon.totalPnl > 0.5
                      ? "text-emerald-700"
                      : horizon.totalPnl < -0.5
                        ? "text-rose-700"
                        : "text-[var(--ink-secondary)]"
                  }`}
                >
                  {formatPnlSmart(horizon.totalPnl, currency)}
                </td>
              </tr>
              <tr className="font-bold">
                <td className="py-1.5 pr-2 font-sans text-[var(--ink-primary)]">
                  retorno
                </td>
                <td className="py-1.5 pl-2 text-right">
                  <span
                    className={
                      horizon.simpleReturnPct > 0.01
                        ? "text-emerald-700"
                        : horizon.simpleReturnPct < -0.01
                          ? "text-rose-700"
                          : "text-[var(--ink-secondary)]"
                    }
                  >
                    {formatPct(horizon.simpleReturnPct, 2, true)}
                  </span>
                  {horizon.annualizedTeaPct !== null &&
                    horizon.horizonDays < 3650 && (
                      <span className="ml-1.5 text-[0.625rem] font-normal text-[var(--ink-muted)]">
                        ({formatPct(horizon.annualizedTeaPct, 1)} TEA)
                      </span>
                    )}
                </td>
              </tr>
            </tbody>
          </table>
        </section>
      </div>

      {bondHistorySeries && (
        <HistoricalYieldChart
          title={`Histórico · ${bond.tickerMEP ?? valuation.quoteTicker}`}
          tickers={[bond.ticker]}
          defaultSelected={[bond.ticker]}
          seriesByTicker={{ [bond.ticker]: bondHistorySeries }}
          statsByTicker={
            bondHistoryStats ? { [bond.ticker]: bondHistoryStats } : undefined
          }
          metricLabel={context.putHorizon ? `${historyDisplay.label} al put` : historyDisplay.label}
          storedUnit={historyDisplay.storedUnit}
          displayUnit={historyDisplay.displayUnit}
          singleMode
          defaultRange="3M"
        />
      )}
    </div>
  );
}

export function BondCalculatorPanel(props: BondCalculatorPanelProps) {
  return (
    <BondCalculatorInner
      key={`${props.valuation.bond.ticker}-${props.initialSpecies ?? "default"}`}
      {...props}
    />
  );
}
