"use client";

import { useMemo, useState } from "react";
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
  HistoryApiResponse,
  LiveFxSnapshot,
  MarketQuote,
  RemDefaults,
  ScenarioAssumptions,
  SensitivityMode,
  TickerOverride,
  UsdPriceBasis,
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
import { NumericInput } from "./NumericInput";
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
  spreadVsCurveBps?: number | null;
  bondHistoryStats?: BondHistoryStats | null;
  bondHistorySeries?: HistoricalPoint[];
  historyBackend?: HistoryApiResponse["backend"];
  historySnapshotDays?: number;
  initialSpecies?: CalculatorSpecies;
  layout?: "drawer" | "page";
  onSelectBond: (ticker: string) => void;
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
        fill="#FFFFFF"
        stroke="#0F172A"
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
      fill="#0F172A"
      stroke="#FFFFFF"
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
  spreadVsCurveBps = null,
  bondHistoryStats = null,
  bondHistorySeries,
  historyBackend = "reference_seed",
  historySnapshotDays = 0,
  initialSpecies,
  layout = "drawer",
  onSelectBond,
}: BondCalculatorPanelProps) {
  const { bond } = valuation;
  const availableSpecies = useMemo(() => getAvailableSpecies(bond), [bond]);
  const defaultSpecies: CalculatorSpecies = useMemo(() => {
    if (initialSpecies && availableSpecies.includes(initialSpecies)) {
      return initialSpecies;
    }
    if (availableSpecies.includes(usdPriceBasis)) {
      return usdPriceBasis;
    }
    return availableSpecies[0];
  }, [availableSpecies, initialSpecies, usdPriceBasis]);

  const [species, setSpecies] = useState<CalculatorSpecies>(defaultSpecies);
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
      }),
    [valuation, rem, globalScenario, tickerOverride, species, quotes, liveFx]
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
      }),
    [context, customInput, nominalVN, effectiveConvention]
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
  const currency = snapshot.currency;
  const priceDecimals = currency === "USD" ? 2 : 2;
  const smallDecimals = currency === "USD" ? 4 : 2;

  const chartData: ChartDatum[] = useMemo(
    () =>
      sensitivityRows.map((row) => ({
        xLabel:
          sensitivityMode === "yield"
            ? `${formatNumberAR(row.yieldPct, 1)}%`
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

  const yDomain = useMemo(() => {
    if (chartData.length === 0) return [0, 100] as [number, number];
    const values = chartData.flatMap((d) =>
      sensitivityMode === "yield"
        ? [d.exactPrice, d.approxPrice]
        : [d.exactPrice]
    );
    const minVal = Math.min(...values);
    const maxVal = Math.max(...values);
    const pad = Math.max(0.25, (maxVal - minVal) * 0.12);
    return [Math.max(0, minVal - pad), maxVal + pad] as [number, number];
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
        <div className="rounded-xl border border-slate-200/90 bg-white p-3.5 shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
          <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
            Próximo cobro
          </div>
          {snapshot.payback.nextPaymentDays !== null &&
          snapshot.payback.nextPaymentRecoveryPer100 !== null ? (
            <>
              <div className="mt-1 text-sm font-semibold leading-snug text-slate-900">
                en{" "}
                <span className="font-mono font-bold text-[#0F4C81]">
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
              <div className="mt-1.5 font-mono text-[11px] text-slate-500">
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
            <div className="mt-1 text-xs text-slate-500">
              Sin pagos futuros posteriores a T+1.
            </div>
          )}
        </div>

        {/* Card 2: Mini-gráfico visual de Payback de flujos */}
        <div className="rounded-xl border border-slate-200/90 bg-white p-3.5 shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
              Payback de flujos
            </span>
            {snapshot.payback.totalReturnPer100Invested !== null && (
              <span className="font-mono text-[10px] font-semibold text-emerald-700">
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
                              bar.isFirst ? "bg-slate-900" : "bg-slate-300"
                            }`}
                            style={{ height: `${recoveryShare}%` }}
                          />
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
              <div className="mt-1.5 flex items-center justify-between text-[10px] text-slate-500">
                <span className="font-mono">
                  {snapshot.payback.paybackDate
                    ? `Recuperás: ${formatShortDateAR(snapshot.payback.paybackDate)} (${formatNumberAR(snapshot.payback.paybackYears, 1)}a)`
                    : "Al vencimiento"}
                </span>
                <span className="flex items-center gap-2">
                  <span className="inline-flex items-center gap-1">
                    <span className="h-2 w-2 rounded-[2px] bg-slate-300" />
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
            <div className="mt-2 text-xs text-slate-400">Sin flujos.</div>
          )}
        </div>

        {/* Card 3: Valor relativo & DCF */}
        <div className="rounded-xl border border-slate-200/90 bg-white p-3.5 shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
              Diagnóstico DCF
            </span>
            {spreadVsCurveBps !== null && (
              <span
                className={`rounded border px-1.5 py-0.5 font-mono text-[10px] font-semibold tabular-nums ${
                  spreadVsCurveBps > 5
                    ? "border-emerald-200 bg-emerald-50 text-emerald-800"
                    : spreadVsCurveBps < -5
                      ? "border-rose-200 bg-rose-50 text-rose-800"
                      : "border-slate-200 bg-slate-50 text-slate-600"
                }`}
              >
                vs Curva {spreadVsCurveBps > 0 ? "+" : ""}
                {Math.round(spreadVsCurveBps)} pb
              </span>
            )}
          </div>
          <div className="mt-1.5 grid grid-cols-2 gap-2 text-xs">
            <div>
              <div className="text-[10px] text-slate-400">VP Modelo</div>
              <div className="font-mono font-bold tabular-nums text-slate-900">
                {formatMoney(
                  valuation.presentValue,
                  valuation.displayCurrency
                )}
              </div>
            </div>
            <div>
              <div className="text-[10px] text-slate-400">Edge Long / Ask</div>
              <div
                className={`font-mono font-bold tabular-nums ${
                  valuation.isExecutableArbitrage
                    ? "text-emerald-700"
                    : "text-slate-500"
                }`}
              >
                {valuation.longEdgePct !== null
                  ? formatPct(valuation.longEdgePct, 2, true)
                  : "—"}
              </div>
            </div>
          </div>
          <div className="mt-1 font-mono text-[10px] text-slate-400">
            Desc. {formatPct(valuation.effectiveDiscountRateTEA, 2)} TEA · Vto.{" "}
            {formatDateAR(bond.maturityDate)}
          </div>
        </div>
      </div>

      {/* Percentil 1A y VaR 95% vs GGAL */}
      {bondHistoryStats && (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="rounded-xl border border-slate-200/90 bg-white p-3.5 shadow-[0_1px_2px_rgba(15,23,42,0.03)] space-y-2">
            <div className="flex items-center justify-between gap-2 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
              <span>Percentil de rendimiento (1A)</span>
              <span className="font-mono text-slate-500">
                {bondHistoryStats.realPoints > 0
                  ? `${bondHistoryStats.realPoints} ruedas reales`
                  : "Sin historia real"}
              </span>
            </div>
            {bondHistoryStats.percentile1Y !== null &&
            bondHistoryStats.minYield1Y !== null &&
            bondHistoryStats.maxYield1Y !== null ? (
              <>
                <div className="text-xs font-medium text-slate-800">
                  <strong
                    className={
                      bondHistoryStats.percentile1Y >= 70
                        ? "text-emerald-700"
                        : bondHistoryStats.percentile1Y <= 30
                          ? "text-rose-700"
                          : "text-slate-900"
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
                  <div className="relative h-2 w-full rounded-full bg-gradient-to-r from-amber-200 via-slate-200 to-emerald-400">
                    <div
                      className="absolute top-1/2 h-3.5 w-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-slate-900 bg-white shadow-xs"
                      style={{ left: `${bondHistoryStats.percentile1Y}%` }}
                      title={`Hoy: ${formatPct(bondHistoryStats.currentYield, 2)}`}
                    />
                  </div>
                  <div className="flex justify-between font-mono text-[10px] text-slate-500 tabular-nums">
                    <span>Mín. {formatPct(bondHistoryStats.minYield1Y, 2)}</span>
                    <span>Máx. {formatPct(bondHistoryStats.maxYield1Y, 2)}</span>
                  </div>
                </div>
              </>
            ) : (
              <div className="text-xs text-slate-400">
                Sin historia real suficiente ({bondHistoryStats.realPoints}/{MIN_REAL_POINTS_FOR_STATS} ruedas). Se activa cuando el Cron diario acumule snapshots.
              </div>
            )}
          </div>

          <div className="rounded-xl border border-slate-200/90 bg-white p-3.5 shadow-[0_1px_2px_rgba(15,23,42,0.03)] space-y-1.5">
            <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
              Riesgo diario · VaR 95% (1A)
            </div>
            {bondHistoryStats.var95DailyPct !== null ? (
              <>
                <div className="text-xs text-slate-800 leading-relaxed">
                  En el último año, uno de cada veinte días el{" "}
                  <strong className="font-mono">{valuation.quoteTicker}</strong> cayó más que{" "}
                  <strong className="font-mono text-rose-700">
                    {formatPct(bondHistoryStats.var95DailyPct, 2)}
                  </strong>
                  .
                </div>
                <div className="font-mono text-[11px] text-slate-500 tabular-nums">
                  Ref. GGAL:{" "}
                  <strong className="text-slate-700">
                    {formatPct(bondHistoryStats.ggalVar95DailyPct, 1)}
                  </strong>
                </div>
              </>
            ) : (
              <div className="text-xs text-slate-400">
                Sin retornos reales suficientes ({bondHistoryStats.realPoints}/{MIN_REAL_POINTS_FOR_STATS} ruedas).
              </div>
            )}
          </div>
        </div>
      )}

      {/* 3.2 Calculadora Bidireccional de Bonos */}
      <section
        id="bond-calculator-card"
        className="rounded-xl border border-slate-200/90 bg-white p-4 shadow-[0_1px_2px_rgba(15,23,42,0.03)] space-y-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Calculator className="h-4 w-4 text-[#0F4C81]" />
            <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-800">
              Calculadora de Bonos
            </h3>
            <span
              className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold ${
                isSimulated
                  ? "bg-amber-100 text-amber-800"
                  : context.hasLiveQuote
                    ? "bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200"
                    : "bg-slate-100 text-slate-600"
              }`}
            >
              {isSimulated
                ? "Simulado"
                : context.hasLiveQuote
                  ? "Mercado"
                  : "VP Modelo"}
            </span>
            {snapshot.fxApplied !== null && (
              <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] text-slate-600">
                TC MEP ${formatNumberAR(snapshot.fxApplied, 2)}
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {isUsdBond && (
              <div
                className="inline-flex items-center rounded-md border border-slate-200 bg-slate-50 p-0.5 text-[10px]"
                role="group"
                aria-label="Convención de TIR USD"
              >
                <button
                  id="calc-conv-tea"
                  type="button"
                  onClick={() => handleConventionChange("tea")}
                  className={`rounded px-2 py-0.5 font-mono font-semibold transition-colors cursor-pointer ${
                    effectiveConvention === "tea"
                      ? "bg-[#0F4C81] text-white"
                      : "text-slate-500 hover:text-slate-800"
                  }`}
                >
                  IAMC TEA
                </button>
                <button
                  id="calc-conv-sa"
                  type="button"
                  onClick={() => handleConventionChange("sa")}
                  className={`rounded px-2 py-0.5 font-mono font-semibold transition-colors cursor-pointer ${
                    effectiveConvention === "sa"
                      ? "bg-[#0F4C81] text-white"
                      : "text-slate-500 hover:text-slate-800"
                  }`}
                >
                  Bloomberg S.A.
                </button>
              </div>
            )}

            {isSimulated && (
              <button
                id="btn-calc-reset-market"
                type="button"
                onClick={handleResetToMarket}
                className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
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
              className="block text-[10px] font-semibold uppercase tracking-wider text-slate-500"
            >
              Bono
            </label>
            <select
              id="calc-bond-select"
              value={bond.ticker}
              onChange={(e) => onSelectBond(e.target.value)}
              className="w-full rounded-md border border-slate-200 bg-slate-50/70 px-2.5 py-2 font-mono text-sm font-bold text-slate-900 focus:border-[#0F4C81] focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#0F4C81]/20 cursor-pointer"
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
              className="block text-[10px] font-semibold uppercase tracking-wider text-slate-500"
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
                className="w-full rounded-md border border-slate-200 bg-slate-50/70 px-2.5 py-2 font-mono text-sm font-semibold text-slate-900 focus:border-[#0F4C81] focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#0F4C81]/20 cursor-pointer"
              >
                {availableSpecies.map((sp) => (
                  <option key={sp} value={sp}>
                    {SPECIES_LABELS[sp]}
                  </option>
                ))}
              </select>
            ) : (
              <div className="flex h-[38px] items-center rounded-md border border-slate-200/80 bg-slate-50 px-2.5 font-mono text-sm font-semibold text-slate-600">
                ARS
              </div>
            )}
          </div>

          {/* Precio ⇄ */}
          <div className="space-y-1">
            <label
              htmlFor="calc-price-input"
              className="block text-[10px] font-semibold uppercase tracking-wider text-slate-500"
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
              className="block text-[10px] font-semibold uppercase tracking-wider text-slate-500"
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
                className="text-[10px] font-semibold uppercase tracking-wider text-slate-500"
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
                  className={`rounded px-1.5 py-0.5 font-mono text-[10px] transition-colors cursor-pointer ${
                    nominalVN === preset
                      ? "bg-[#0F4C81] text-white font-semibold"
                      : "bg-slate-100 text-slate-500 hover:bg-slate-200"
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
        <div className="grid grid-cols-3 gap-2 border-t border-slate-100 pt-3 sm:grid-cols-6">
          <div className="rounded-lg border border-slate-200/80 bg-slate-50/70 px-2.5 py-2">
            <div className="text-[10px] text-slate-400">Paridad</div>
            <div className="font-mono text-sm font-bold tabular-nums text-slate-900">
              {snapshot.parityPct !== null
                ? formatPct(snapshot.parityPct, 2)
                : "—"}
            </div>
          </div>
          <div className="rounded-lg border border-slate-200/80 bg-slate-50/70 px-2.5 py-2">
            <div className="text-[10px] text-slate-400">Duration Mac.</div>
            <div className="font-mono text-sm font-bold tabular-nums text-slate-900">
              {snapshot.macaulayDuration !== null
                ? `${formatNumberAR(snapshot.macaulayDuration, 2)}a`
                : "—"}
            </div>
          </div>
          <div className="rounded-lg border border-slate-200/80 bg-slate-50/70 px-2.5 py-2">
            <div className="text-[10px] text-slate-400">Duration Mod.</div>
            <div className="font-mono text-sm font-bold tabular-nums text-slate-900">
              {snapshot.modifiedDuration !== null
                ? `${formatNumberAR(snapshot.modifiedDuration, 2)}a`
                : "—"}
            </div>
          </div>
          <div className="rounded-lg border border-slate-200/80 bg-slate-50/70 px-2.5 py-2">
            <div className="text-[10px] text-slate-400">Convexidad</div>
            <div className="font-mono text-sm font-bold tabular-nums text-slate-900">
              {snapshot.convexity !== null
                ? formatNumberAR(snapshot.convexity, 2)
                : "—"}
            </div>
          </div>
          <div className="rounded-lg border border-slate-200/80 bg-slate-50/70 px-2.5 py-2">
            <div className="text-[10px] text-slate-400">DV01</div>
            <div className="font-mono text-sm font-bold tabular-nums text-slate-900">
              {snapshot.dv01 !== null
                ? formatMoney(snapshot.dv01, currency, false, smallDecimals)
                : "—"}
            </div>
          </div>
          <div className="rounded-lg border border-slate-200/80 bg-slate-50/70 px-2.5 py-2">
            <div className="text-[10px] text-slate-400">Interés Corrido</div>
            <div className="font-mono text-sm font-bold tabular-nums text-slate-900">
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
        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500">
          <div className="flex flex-wrap items-center gap-3 font-mono tabular-nums">
            <span>
              Inversión inicial:{" "}
              <strong className="text-slate-900">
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
              <strong className="text-slate-700">
                {formatMoney(snapshot.cleanPrice, currency)}
              </strong>
            </span>
            <span>
              TEM:{" "}
              <strong className="text-slate-700">
                {formatPct(snapshot.yieldSolved ? snapshot.temPct : null, 2)}
              </strong>
            </span>
            {snapshot.currentYieldPct !== null && (
              <span>
                CY:{" "}
                <strong className="text-slate-700">
                  {formatPct(snapshot.currentYieldPct, 2)}
                </strong>
              </span>
            )}
          </div>
          {isUsdBond && (
            <span className="font-mono text-[10px] text-slate-400">
              TEA {formatPct(snapshot.yieldSolved ? snapshot.yieldTeaPct : null, 2)} · S.A.{" "}
              {formatPct(snapshot.yieldSolved ? snapshot.yieldSaPct : null, 2)}
            </span>
          )}
        </div>
      </section>

      {/* 3.3 Sensibilidad y Convexidad */}
      <section
        id="bond-sensitivity-card"
        className="rounded-xl border border-slate-200/90 bg-white p-4 shadow-[0_1px_2px_rgba(15,23,42,0.03)] space-y-3"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2.5">
            <h3 className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-slate-800">
              <LineChartIcon className="h-4 w-4 text-[#0F4C81]" />
              Sensibilidad y Convexidad
            </h3>

            <div
              className="inline-flex items-center rounded-md border border-slate-200 bg-slate-50 p-0.5 text-[11px]"
              role="group"
              aria-label="Modo de sensibilidad"
            >
              <button
                id="sens-mode-yield"
                type="button"
                onClick={() => setSensitivityMode("yield")}
                className={`rounded px-2.5 py-1 font-medium transition-colors cursor-pointer ${
                  sensitivityMode === "yield"
                    ? "bg-white text-slate-900 shadow-xs"
                    : "text-slate-500 hover:text-slate-800"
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
                    ? "bg-white text-slate-900 shadow-xs"
                    : "text-slate-500 hover:text-slate-800"
                }`}
              >
                si cambia el precio
              </button>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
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
                      className={`rounded px-1.5 py-0.5 font-mono text-[10px] cursor-pointer ${
                        stepBps === p
                          ? "bg-[#0F4C81] text-white"
                          : "bg-slate-100 text-slate-500 hover:bg-slate-200"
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
                      className={`rounded px-1.5 py-0.5 font-mono text-[10px] cursor-pointer ${
                        stepPricePct === p
                          ? "bg-[#0F4C81] text-white"
                          : "bg-slate-100 text-slate-500 hover:bg-slate-200"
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
            <div className="h-[240px] w-full">
              <ResponsiveContainer width="100%" height="100%">
                <ComposedChart
                  data={chartData}
                  margin={{ top: 12, right: 16, left: 0, bottom: 6 }}
                >
                  <CartesianGrid
                    strokeDasharray="3 3"
                    vertical={false}
                    stroke="#E2E8F0"
                  />
                  <XAxis
                    dataKey="xLabel"
                    tick={{
                      fontSize: 10,
                      fill: "#64748B",
                      fontFamily: "var(--font-mono)",
                    }}
                    tickLine={false}
                    axisLine={{ stroke: "#CBD5E1" }}
                  />
                  <YAxis
                    orientation="right"
                    domain={yDomain}
                    tick={{
                      fontSize: 10,
                      fill: "#64748B",
                      fontFamily: "var(--font-mono)",
                    }}
                    tickLine={false}
                    axisLine={false}
                    tickFormatter={(v: number) =>
                      currency === "USD"
                        ? formatNumberAR(v, 0)
                        : formatNumberAR(v, 0)
                    }
                  />
                  <Tooltip
                    content={({ active, payload }) => {
                      if (!active || !payload || payload.length === 0) return null;
                      const d = payload[0].payload as ChartDatum;
                      return (
                        <div className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs shadow-md font-mono tabular-nums">
                          <div className="flex items-center justify-between gap-4 border-b border-slate-100 pb-1 font-bold text-slate-900">
                            <span>TIR {formatPct(d.yieldPct, 2)}</span>
                            <span className="text-[10px] text-slate-400">
                              {d.deltaBps > 0 ? "+" : ""}
                              {Math.round(d.deltaBps)} pb
                            </span>
                          </div>
                          <div className="mt-1 space-y-0.5">
                            <div className="flex justify-between gap-4 text-slate-900">
                              <span>Precio DCF</span>
                              <span className="font-bold">
                                {formatMoney(d.exactPrice, currency)}
                              </span>
                            </div>
                            {sensitivityMode === "yield" && (
                              <div className="flex justify-between gap-4 text-slate-500">
                                <span>Según duration</span>
                                <span>
                                  {formatMoney(d.approxPrice, currency)} (
                                  {formatNumberAR(d.convexityDiff, 2)})
                                </span>
                              </div>
                            )}
                            <div
                              className={`flex justify-between gap-4 border-t border-slate-100 pt-1 font-bold ${
                                d.pnlPosition > 0.5
                                  ? "text-emerald-700"
                                  : d.pnlPosition < -0.5
                                    ? "text-rose-700"
                                    : "text-slate-600"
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
                      stroke="#64748B"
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
                    stroke="#0F172A"
                    strokeWidth={2}
                    dot={renderBaseHighlightDot}
                    activeDot={{ r: 5, fill: "#0F4C81" }}
                    isAnimationActive={false}
                  />
                </ComposedChart>
              </ResponsiveContainer>
            </div>
            <div className="mt-1 flex items-center justify-center gap-4 text-[11px] text-slate-500">
              <span className="inline-flex items-center gap-1.5">
                <span className="h-0.5 w-4 bg-slate-900" />
                el precio
              </span>
              {sensitivityMode === "yield" && (
                <span className="inline-flex items-center gap-1.5">
                  <span className="h-0 w-4 border-t-2 border-dashed border-slate-500" />
                  según la duration
                </span>
              )}
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-full border-2 border-slate-900 bg-white" />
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
            <table className="w-full border-collapse text-right text-xs font-mono tabular-nums">
              <thead>
                <tr className="border-b border-slate-200 text-[10px] font-sans font-semibold uppercase tracking-wider text-slate-400">
                  {sensitivityMode === "yield" ? (
                    <>
                      <th className="py-1.5 px-2 text-left">TIR</th>
                      <th className="py-1.5 px-2">Precio</th>
                      <th className="py-1.5 px-2">Según aprox.</th>
                      <th className="py-1.5 px-2">
                        Resultado s/ {formatCompactNominal(snapshot.nominalVN)}
                      </th>
                    </>
                  ) : (
                    <>
                      <th className="py-1.5 px-2 text-left">Precio</th>
                      <th className="py-1.5 px-2">Δ %</th>
                      <th className="py-1.5 px-2">TIR</th>
                      <th className="py-1.5 px-2">Δ pb</th>
                      <th className="py-1.5 px-2">
                        Resultado s/ {formatCompactNominal(snapshot.nominalVN)}
                      </th>
                    </>
                  )}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {sensitivityRows.map((row) => (
                  <tr
                    key={`${row.deltaBps}-${row.deltaPricePct}`}
                    className={
                      row.isBase
                        ? "bg-slate-100/90 font-bold text-slate-900"
                        : "hover:bg-slate-50/70"
                    }
                  >
                    {sensitivityMode === "yield" ? (
                      <>
                        <td className="py-1.5 px-2 text-left font-semibold text-slate-800">
                          {formatPct(row.yieldPct, 2)}
                        </td>
                        <td className="py-1.5 px-2 font-bold text-slate-900">
                          {formatNumberAR(row.exactPrice, 2)}
                        </td>
                        <td className="py-1.5 px-2 text-slate-500">
                          {formatNumberAR(row.approxPrice, 2)}
                          {!row.isBase && Math.abs(row.convexityDiff) >= 0.01 && (
                            <span className="ml-1 text-[10px] text-slate-400">
                              ({formatNumberAR(row.convexityDiff, 2)})
                            </span>
                          )}
                        </td>
                        <td
                          className={`py-1.5 px-2 font-bold ${
                            row.isBase
                              ? "text-slate-600"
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
                        <td className="py-1.5 px-2 text-left font-semibold text-slate-900">
                          {formatNumberAR(row.exactPrice, 2)}
                        </td>
                        <td className="py-1.5 px-2 text-slate-600">
                          {row.isBase
                            ? "0,0%"
                            : formatPct(row.deltaPricePct, 1, true)}
                        </td>
                        <td className="py-1.5 px-2 font-semibold text-slate-800">
                          {formatPct(row.yieldPct, 2)}
                        </td>
                        <td className="py-1.5 px-2 text-slate-500">
                          {row.isBase
                            ? "0 pb"
                            : `${row.deltaBps > 0 ? "+" : ""}${Math.round(row.deltaBps)} pb`}
                        </td>
                        <td
                          className={`py-1.5 px-2 font-bold ${
                            row.isBase
                              ? "text-slate-600"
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
          className="rounded-xl border border-slate-200/90 bg-white p-4 shadow-[0_1px_2px_rgba(15,23,42,0.03)] space-y-3"
        >
          <div>
            <h3 className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-slate-800">
              <RefreshCw className="h-3.5 w-3.5 text-[#0F4C81]" />
              Según lo que hagas con lo cobrado
            </h3>
            <p className="mt-1 text-xs text-slate-500">
              {reinvestment.isBullet
                ? "Bono bullet (pago único): no tiene riesgo de reinversión de cupones intermedios."
                : `La TIR supone volver a poner cada pago al ${formatPct(snapshot.displayYieldPct, 2)}.`}
            </p>
          </div>

          <table className="w-full border-collapse text-xs">
            <thead>
              <tr className="border-b border-slate-200 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                <th className="py-1.5 pr-2 text-left">Con cada pago</th>
                <th className="py-1.5 px-2 text-right">
                  {currency === "USD" ? "US$" : "$"}100 terminan en
                </th>
                <th className="py-1.5 pl-2 text-right">El bono rinde</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {reinvestment.rows.map((row) => (
                <tr
                  key={row.label}
                  className={
                    row.isBaseTir
                      ? "bg-slate-100/90 font-bold text-slate-900"
                      : "text-slate-700"
                  }
                >
                  <td className="py-2 pr-2 font-medium">{row.label}</td>
                  <td className="py-2 px-2 text-right font-mono tabular-nums">
                    {formatMoney(row.terminalValuePer100, currency)}
                  </td>
                  <td className="py-2 pl-2 text-right font-mono font-bold tabular-nums text-slate-900">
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
          className="rounded-xl border border-slate-200/90 bg-white p-4 shadow-[0_1px_2px_rgba(15,23,42,0.03)] space-y-3"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-slate-800">
              <TrendingUp className="h-3.5 w-3.5 text-[#0F4C81]" />
              Si llega a un precio
            </h3>
            {customTargetPrice !== null && (
              <button
                type="button"
                onClick={() => setCustomTargetPrice(null)}
                className="text-[10px] font-medium text-[#0F4C81] hover:underline cursor-pointer"
              >
                A TIR constante
              </button>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs text-slate-600">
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
            <span className="font-mono text-[10px] text-slate-400">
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
                className={`rounded px-2 py-0.5 font-mono text-[10px] cursor-pointer ${
                  horizonDays === d
                    ? "bg-[#0F4C81] text-white font-semibold"
                    : "bg-slate-100 text-slate-500 hover:bg-slate-200"
                }`}
              >
                {d}d
              </button>
            ))}
          </div>

          <table className="w-full border-collapse text-xs">
            <thead>
              <tr className="border-b border-slate-200 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                <th className="py-1.5 pr-2 text-left">Lo que te queda</th>
                <th className="py-1.5 pl-2 text-right">
                  Sobre {formatCompactNominal(snapshot.nominalVN)}
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 font-mono tabular-nums">
              <tr>
                <td className="py-1.5 pr-2 font-sans text-slate-600">
                  por precio
                  {horizon.exitImpliedYieldPct !== null && (
                    <span className="ml-1 font-mono text-[10px] text-slate-400">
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
                        : "text-slate-600"
                  }`}
                >
                  {formatPnlSmart(horizon.pricePnl, currency)}
                </td>
              </tr>
              <tr>
                <td className="py-1.5 pr-2 font-sans text-slate-600">
                  lo que cobrás en el plazo
                  {horizon.couponsCount > 0 && (
                    <span className="ml-1 font-mono text-[10px] text-slate-400">
                      ({horizon.couponsCount}{" "}
                      {horizon.couponsCount === 1 ? "pago" : "pagos"})
                    </span>
                  )}
                </td>
                <td
                  className={`py-1.5 pl-2 text-right font-semibold ${
                    horizon.couponsCollected > 0
                      ? "text-emerald-700"
                      : "text-slate-500"
                  }`}
                >
                  {horizon.couponsCollected > 0
                    ? formatPnlSmart(horizon.couponsCollected, currency)
                    : currency === "USD"
                      ? "US$0"
                      : "$0"}
                </td>
              </tr>
              <tr className="bg-slate-50 font-bold">
                <td className="py-1.5 pr-2 font-sans text-slate-900">total</td>
                <td
                  className={`py-1.5 pl-2 text-right ${
                    horizon.totalPnl > 0.5
                      ? "text-emerald-700"
                      : horizon.totalPnl < -0.5
                        ? "text-rose-700"
                        : "text-slate-700"
                  }`}
                >
                  {formatPnlSmart(horizon.totalPnl, currency)}
                </td>
              </tr>
              <tr className="font-bold">
                <td className="py-1.5 pr-2 font-sans text-slate-900">
                  retorno
                </td>
                <td className="py-1.5 pl-2 text-right">
                  <span
                    className={
                      horizon.simpleReturnPct > 0.01
                        ? "text-emerald-700"
                        : horizon.simpleReturnPct < -0.01
                          ? "text-rose-700"
                          : "text-slate-700"
                    }
                  >
                    {formatPct(horizon.simpleReturnPct, 2, true)}
                  </span>
                  {horizon.annualizedTeaPct !== null &&
                    horizon.horizonDays < 3650 && (
                      <span className="ml-1.5 text-[10px] font-normal text-slate-400">
                        ({formatPct(horizon.annualizedTeaPct, 1)} TEA)
                      </span>
                    )}
                </td>
              </tr>
            </tbody>
          </table>
        </section>
      </div>

      {bondHistorySeries && bondHistorySeries.length > 0 && (
        <HistoricalYieldChart
          title={`Histórico · ${valuation.quoteTicker}`}
          tickers={[bond.ticker]}
          defaultSelected={[bond.ticker]}
          seriesByTicker={{ [bond.ticker]: bondHistorySeries }}
          statsByTicker={
            bondHistoryStats ? { [bond.ticker]: bondHistoryStats } : undefined
          }
          backend={historyBackend}
          snapshotDays={historySnapshotDays}
          metricLabel={
            bond.type === "FIXED"
              ? "TEM"
              : bond.type === "CER"
                ? "TIR Real"
                : bond.type === "DOLLAR_LINKED"
                  ? "TIR A3500"
                  : "TIR TEA"
          }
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
