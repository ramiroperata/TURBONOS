"use client";

import { useMemo, useState, useSyncExternalStore } from "react";
import {
  Activity,
  AlertTriangle,
  ArrowLeftRight,
  Compass,
  DollarSign,
  FlaskConical,
  Landmark,
  LineChart,
  ListChecks,
  Receipt,
  Repeat,
  Timer,
  Percent,
  TrendingUp,
} from "lucide-react";
import {
  Bar,
  CartesianGrid,
  Cell,
  ComposedChart,
  LabelList,
  Line,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { buildBarAxis } from "@/lib/axisTicks";
import type { DiscountCurveResolver } from "@/engine/dcfEngine";
import type {
  CurveCalibrationReport,
  BondCatalogItem,
  BondValuation,
  CorporateBondRow,
  ExecutionCostConfig,
  LiveFxSnapshot,
  MarketExtraApiResponse,
  MarketQuote,
  MonthlyMacroPoint,
  RemDefaults,
  RofexApiResponse,
  StrategiesAnalytics,
  StrategyFxBasis,
  SwitchSizingMode,
  SyntheticsRofexOverrides,
  UsdPriceBasis,
} from "@/types/turbonos";
import {
  findTopIntraFamilySwitches,
  oneWayCostBps,
  simulateBondSwitch,
} from "@/engine/executionEngine";
import {
  formatCompactVolume,
  formatDateAR,
  formatMoney,
  formatNumberAR,
  formatPct,
} from "@/lib/format";
import { useCaucionTakerMargin } from "./CaucionTakerMargin";
import { NumericInput } from "./NumericInput";
import { SyntheticsView } from "./SyntheticsView";
import { CostProfileSelector } from "./CostProfileSelector";
import { CanjeArbitragePanel, NetYieldPanel } from "./ExecutionPanels";
import { LeveragePanel } from "./RiskPanels";
import { CurvePortfolioPanel } from "./CurvePortfolioPanel";
import { MarketVsRemPanel, type MacroSeries } from "./MarketVsRemPanel";
import { CiVs24Calculator, PreTradeChecklist, StrategySignalsBoard } from "./DecisionPanels";
import { RelativeValuePanel } from "./RelativeValuePanel";
import { LegislationRuleEvidence } from "./SignalEvidence";
import { computeStrategySignals } from "@/engine/decisionEngine";
import {
  parseSignalThresholdOverrides,
  readRawSignalThresholds,
  subscribeStorage,
} from "@/lib/storage";
import { InfoTip } from "./InfoTip";
import { UntestedMark } from "./UntestedMark";
import { HeldMark, HeldPairMark, useHeldSuffix } from "./HeldMark";
import { OPTION_ON, SEGMENT_ON } from "./segmented";

const getServerNullThresholds = () => null;

interface StrategiesViewProps {
  analytics: StrategiesAnalytics;
  valuations: BondValuation[];
  catalog: BondCatalogItem[];
  quotes: Record<string, MarketQuote>;
  rofexData: RofexApiResponse;
  syntheticsOverrides: SyntheticsRofexOverrides;
  onUpdateSyntheticsOverrides: (next: SyntheticsRofexOverrides) => void;
  onResetSyntheticsOverrides: () => void;
  executionCosts: ExecutionCostConfig;
  onChangeExecutionCosts: (next: ExecutionCostConfig) => void;
  liveFx: LiveFxSnapshot;
  fxBasis: StrategyFxBasis;
  includeAllArs: boolean;
  customTargetFx12m: number | null;
  onChangeFxBasis: (basis: StrategyFxBasis) => void;
  onChangeIncludeAllArs: (val: boolean) => void;
  onChangeCustomTargetFx12m: (val: number | null) => void;
  onSelectBond: (ticker: string) => void;
  /** Lleva la rotación a Cartera, para verla sobre lo que se tiene. Sin `buyVN`, se compra con lo que entra. */
  onTryInPortfolio?: (rotation: { sell: string; buy: string; sellVN: number; buyVN?: number }) => void;
  marketExtra?: MarketExtraApiResponse | null;
  /** Riesgo país publicado o, sin él, la estimación en vivo. */
  embiBps?: number | null;
  valuationDateISO?: string;
  /** ONs corporativas con TIR (para el ranking de TIR neta). */
  corporateRows?: CorporateBondRow[];
  usdPriceBasis: UsdPriceBasis;
  defaultExecutionPricingMode?: "executable" | "mid";
  activeSubTab?: StrategyTab;
  onChangeSubTab?: (tab: StrategyTab) => void;
  /** Curvas de mercado, para el roll-down flujo por flujo. */
  marketCurve?: DiscountCurveResolver;
  /** Sendero mensual que descuentan los precios. */
  marketMonthly?: MonthlyMacroPoint[];
  /** REM vigente, con los datos macro del día. */
  surveyRem?: RemDefaults;
  /** Calibración de las curvas de descuento (checklist: aviso de curva degradada). */
  curveCalibration?: { ars?: CurveCalibrationReport; usd?: CurveCalibrationReport };
  /** Clases extra para la barra de pestañas (p. ej. ocultarla en desktop cuando el rail ya las lista). */
  tabsClassName?: string;
}

export type StrategyTab =
  | "signals"
  | "relative_value"
  | "bei"
  | "deval"
  | "carry"
  | "switch"
  | "plazos"
  | "canje"
  | "neta"
  | "caucion"
  | "curva"
  | "synthetics";

const QUICK_SWITCH_PAIRS: Array<{ sell: string; buy: string; label: string }> = [
  { sell: "AL30", buy: "GD30", label: "AL30→GD30" },
  { sell: "AL35", buy: "GD35", label: "AL35→GD35" },
  { sell: "TZX27", buy: "TX28", label: "TZX27→TX28" },
  { sell: "M10Y7", buy: "TMF27", label: "M10Y7→TMF27" },
];

function signalBadge(signal: "CER" | "DL" | "FIXED" | "NEUTRAL") {
  if (signal === "CER") {
    return (
      <span className="rounded bg-[var(--asset-cer)] px-1.5 py-0.5 font-mono text-[0.625rem] font-bold text-[var(--signal-ink-on)]">
        CER
      </span>
    );
  }
  if (signal === "DL") {
    return (
      <span className="rounded bg-[var(--asset-linked)] px-1.5 py-0.5 font-mono text-[0.625rem] font-bold text-[var(--signal-ink-on)]">
        DL
      </span>
    );
  }
  if (signal === "FIXED") {
    return (
      <span className="rounded bg-[var(--asset-fija)] px-1.5 py-0.5 font-mono text-[0.625rem] font-bold text-[var(--signal-ink-on)]">
        FIJA
      </span>
    );
  }
  return (
    <span className="rounded bg-[var(--surface-muted)] px-1.5 py-0.5 font-mono text-[0.625rem] font-medium text-[var(--ink-muted)]">
      NEUTRO
    </span>
  );
}

export function StrategiesView({
  analytics,
  valuations,
  catalog,
  quotes,
  rofexData,
  syntheticsOverrides,
  onUpdateSyntheticsOverrides,
  onResetSyntheticsOverrides,
  executionCosts,
  onChangeExecutionCosts,
  liveFx,
  fxBasis,
  includeAllArs,
  customTargetFx12m,
  onChangeFxBasis,
  onChangeIncludeAllArs,
  onChangeCustomTargetFx12m,
  onSelectBond,
  onTryInPortfolio,
  marketExtra = null,
  embiBps = null,
  valuationDateISO = new Date().toISOString().slice(0, 10),
  corporateRows = [],
  usdPriceBasis,
  defaultExecutionPricingMode = "executable",
  activeSubTab,
  onChangeSubTab,
  curveCalibration,
  marketCurve,
  marketMonthly,
  surveyRem,
  tabsClassName = "",
}: StrategiesViewProps) {
  const [internalSubTab, setInternalSubTab] = useState<StrategyTab>("signals");
  const subTab: StrategyTab = activeSubTab ?? internalSubTab;
  const setSubTab = (next: StrategyTab) => {
    setInternalSubTab(next);
    onChangeSubTab?.(next);
  };
  const heldSuffix = useHeldSuffix();
  const [sellTicker, setSellTicker] = useState("AL30");
  const [buyTicker, setBuyTicker] = useState("GD30");
  const [nominalSellVN, setNominalSellVN] = useState(100_000);
  const [sizingMode, setSizingMode] = useState<SwitchSizingMode>("cash_neutral");

  const sortedTickers = useMemo(
    () =>
      [...valuations]
        .sort((a, b) => a.bond.ticker.localeCompare(b.bond.ticker))
        .map((v) => ({
          ticker: v.bond.ticker,
          label: `${v.bond.ticker} (${v.displayCurrency})`,
        })),
    [valuations]
  );

  const sim = useMemo(() => {
    const sellVal = valuations.find((v) => v.bond.ticker === sellTicker);
    const buyVal = valuations.find((v) => v.bond.ticker === buyTicker);
    if (!sellVal || !buyVal || sellVal.bond.ticker === buyVal.bond.ticker) {
      return null;
    }
    return simulateBondSwitch({
      sellVal,
      buyVal,
      nominalSellVN,
      costs: executionCosts,
      liveFx,
      sizingMode,
    });
  }, [valuations, sellTicker, buyTicker, nominalSellVN, executionCosts, liveFx, sizingMode]);

  const benchmark = analytics.benchmark === "rem" ? "REM" : "escenario";
  const openBeiRows = useMemo(() => analytics.beiRows.filter((r) => !r.cerFixed), [analytics.beiRows]);
  const macroPanel = (initial: MacroSeries) =>
    marketMonthly && surveyRem ? (
      <MarketVsRemPanel key={initial} initial={initial} market={marketMonthly} rem={surveyRem} />
    ) : null;
  const beiAxis = useMemo(
    () => buildBarAxis(openBeiRows.slice(0, 16).flatMap((r) => [r.beiMonthlyPct, r.scenarioAvgIpcMonthlyPct])),
    [openBeiRows]
  );
  const devalAxis = useMemo(
    () => buildBarAxis(analytics.devalRows.flatMap((r) => [r.impliedDevalMonthlyPct, r.scenarioAvgDevalMonthlyPct])),
    [analytics]
  );

  const simSellVal = valuations.find((v) => v.bond.ticker === sellTicker) ?? null;
  const simBuyVal = valuations.find((v) => v.bond.ticker === buyTicker) ?? null;

  const rawSignalThresholds = useSyncExternalStore(subscribeStorage, readRawSignalThresholds, getServerNullThresholds);
  const signalThresholdOverrides = useMemo(
    () => parseSignalThresholdOverrides(rawSignalThresholds),
    [rawSignalThresholds]
  );

  const caucionTakerMarginPct = useCaucionTakerMargin();

  const strategySignals = useMemo(
    () =>
      computeStrategySignals({
        valuations,
        quotes: quotes ?? {},
        strategies: analytics,
        embiBps,
        embiIsEstimate: marketExtra?.embiBps == null,
        canjePct: liveFx.canjePct,
        caucion7dTna: marketExtra?.caucion.d7Tna ?? null,
        caucion30dTna: marketExtra?.caucion.d30Tna ?? null,
        caucionTakerMarginPct,
        thresholds: signalThresholdOverrides,
        costPerLegPct: oneWayCostBps(executionCosts) / 100,
      }),
    [valuations, quotes, analytics, marketExtra, embiBps, liveFx.canjePct, caucionTakerMarginPct, signalThresholdOverrides, executionCosts]
  );

  const topSwitches = useMemo(
    () => findTopIntraFamilySwitches(valuations, executionCosts, liveFx, 8),
    [valuations, executionCosts, liveFx]
  );

  const fxBasisLabel =
    fxBasis === "a3500"
      ? "Mayorista A3500"
      : fxBasis === "mep"
        ? "Dólar MEP"
        : "Dólar CCL";

  return (
    <section
      aria-label="Estrategias Cross-Curva"
      className="space-y-4"
    >
      {/* Navegación agrupada en 3 categorías claras */}
      <div className={`rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-panel)] p-3 shadow-[var(--shadow-card)] ${tabsClassName}`}>
        <div className="flex flex-col gap-2.5 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            {/* Grupo 1: Panorama */}
            <div className="flex items-center gap-1.5">
              <span className="text-[0.625rem] font-semibold uppercase tracking-[0.1em] text-[var(--ink-muted)]">
                Panorama
              </span>
              <button
                id="strat-tab-signals"
                type="button"
                onClick={() => setSubTab("signals")}
                className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-semibold transition-colors cursor-pointer ${
                  subTab === "signals"
                    ? "bg-[var(--brand-accent)] text-[var(--brand-ink-on)] shadow-xs"
                    : "bg-[var(--surface-subtle)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                }`}
              >
                <ListChecks className="h-3.5 w-3.5" />
                Semáforo
              </button>
            </div>

            <span className="hidden h-5 w-px bg-[var(--border-hairline)] xl:inline-block" />

            {/* Grupo 2: Curvas y Arbitrajes */}
            <div className="flex flex-wrap items-center gap-1">
              <span className="mr-1 text-[0.625rem] font-semibold uppercase tracking-[0.1em] text-[var(--ink-muted)]">
                Arbitrajes
              </span>
              {(
                [
                  { id: "relative_value" as const, label: "Valor relativo (Z)", icon: LineChart },
                  { id: "synthetics" as const, label: "Sintéticos (DL + ROFEX)", icon: Activity },
                  { id: "bei" as const, label: "Inflación (BEI)", icon: Percent },
                  { id: "deval" as const, label: "Deval. Implícita", icon: TrendingUp },
                  { id: "carry" as const, label: "Carry USD", icon: DollarSign },
                  { id: "canje" as const, label: "Canje C↔D", icon: Repeat },
                ] as const
              ).map(({ id, label, icon: Icon }) => (
                <button
                  key={id}
                  id={`strat-tab-${id}`}
                  type="button"
                  onClick={() => setSubTab(id)}
                  className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-semibold transition-colors cursor-pointer ${
                    subTab === id
                      ? "bg-[var(--brand-accent)] text-[var(--brand-ink-on)] shadow-xs"
                      : "text-[var(--ink-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--ink-primary)]"
                  }`}
                >
                  <Icon className="h-3.5 w-3.5" />
                  {label}
                </button>
              ))}
            </div>

            <span className="hidden h-5 w-px bg-[var(--border-hairline)] xl:inline-block" />

            {/* Grupo 3: Ejecución y Estructuras */}
            <div className="flex flex-wrap items-center gap-1">
              <span className="mr-1 text-[0.625rem] font-semibold uppercase tracking-[0.1em] text-[var(--ink-muted)]">
                Ejecución
              </span>
              {(
                [
                  { id: "switch" as const, label: "Switch", icon: ArrowLeftRight },
                  { id: "plazos" as const, label: "CI vs 24h", icon: Timer },
                  { id: "caucion" as const, label: "Caución", icon: Landmark },
                  { id: "neta" as const, label: "TIR Neta", icon: Receipt },
                  { id: "curva" as const, label: "Roll-Down y Estructuras", icon: LineChart },
                ] as const
              ).map(({ id, label, icon: Icon }) => (
                <button
                  key={id}
                  id={`strat-tab-${id}`}
                  type="button"
                  onClick={() => setSubTab(id)}
                  className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-semibold transition-colors cursor-pointer ${
                    subTab === id
                      ? "bg-[var(--brand-accent)] text-[var(--brand-ink-on)] shadow-xs"
                      : "text-[var(--ink-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--ink-primary)]"
                  }`}
                >
                  <Icon className="h-3.5 w-3.5" />
                  {label}
                </button>
              ))}
            </div>
          </div>

          <span className="hidden shrink-0 items-center gap-1.5 font-mono text-[0.6875rem] text-[var(--ink-muted)] 2xl:inline-flex">
            <Compass className="h-3.5 w-3.5" />
            Brecha {formatPct(analytics.currentBrechaPct, 1)} · Obj. 12m{" "}
            {formatPct(analytics.targetBrecha12mPct, 1)}
          </span>
        </div>
      </div>

      {/* SEMÁFORO DE ESTRATEGIAS */}
      {subTab === "signals" && (
        <StrategySignalsBoard
          signals={strategySignals}
          thresholdOverrides={signalThresholdOverrides}
          evidence={{
            legislacion: <LegislationRuleEvidence oneWayBps={oneWayCostBps(executionCosts)} quotes={quotes ?? {}} />,
          }}
        />
      )}
      {subTab === "relative_value" && (
        <RelativeValuePanel oneWayBps={oneWayCostBps(executionCosts)} quotes={quotes ?? {}} />
      )}

      {/* CONTADO INMEDIATO VS 24 HS */}
      {subTab === "plazos" && (
        <CiVs24Calculator
          catalog={catalog}
          valuations={valuations}
          quotes={quotes}
          caucion1dTna={marketExtra?.caucion.d1Tna ?? null}
          caucion7dTna={marketExtra?.caucion.d7Tna ?? null}
          caucionSource={marketExtra?.caucion.source ?? null}
          defaultCostPerLegPct={oneWayCostBps(executionCosts) / 100}
        />
      )}

      {/* CANJE C ↔ D */}
      {subTab === "canje" && (
        <CanjeArbitragePanel
          quotes={quotes ?? {}}
          catalog={valuations.map((v) => v.bond)}
          canjePct={liveFx.canjePct}
          defaultCostPerLegPct={oneWayCostBps(executionCosts) / 100}
        />
      )}

      {/* CURVA Y CARTERA */}
      {subTab === "curva" && (
        <CurvePortfolioPanel valuations={valuations} marketCurve={marketCurve} onSelectBond={onSelectBond} />
      )}

      {/* CAUCIÓN TOMADORA */}
      {subTab === "caucion" && (
        <LeveragePanel
          valuations={valuations}
          caucion7dTna={marketExtra?.caucion.d7Tna ?? null}
          caucion30dTna={marketExtra?.caucion.d30Tna ?? null}
          caucionSource={marketExtra?.caucion.source ?? null}
        />
      )}

      {/* TIR NETA DE IMPUESTOS */}
      {subTab === "neta" && (
        <NetYieldPanel
          valuations={valuations}
          corporateRows={corporateRows}
          usdPriceBasis={usdPriceBasis}
          caucion30dTna={marketExtra?.caucion.d30Tna ?? null}
        />
      )}

      {/* INFLACIÓN BREAKEVEN (BEI) */}
      {subTab === "bei" && (
        <div className="space-y-4">
          <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-panel)] px-4 py-3 shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
            <div className="text-[0.625rem] font-semibold uppercase tracking-wider text-[var(--ink-secondary)]">
              CER vs Curva Tasa Fija / Forward TAMAR
            </div>
            <p className="mt-0.5 text-sm font-semibold text-[var(--ink-primary)]">
              {analytics.headlineBei}
            </p>
          </div>
          {macroPanel("inflation")}

          <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-panel)] p-4 shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-[0.6875rem] text-[var(--ink-muted)]">
              <span className="font-semibold uppercase tracking-wider text-[var(--ink-secondary)]">
                Inflación implícita vs {benchmark} (%/mes promedio a su plazo)
              </span>
              <div className="flex items-center gap-3">
                <span className="inline-flex items-center gap-1.5">
                  <span className="h-2.5 w-2.5 rounded-xs bg-[var(--data-series-1)]/80" />
                  BEI implícita
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="h-0.5 w-3.5 border-t-2 border-dashed border-[var(--data-series-2)]" />
                  Inflación {benchmark}
                </span>
              </div>
            </div>

            {openBeiRows.length > 0 ? (
              <div className="h-[15rem] w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <ComposedChart
                    data={openBeiRows}
                    margin={{ top: 10, right: 16, left: -5, bottom: 4 }}
                  >
                    <CartesianGrid
                      strokeDasharray="3 3"
                      vertical={false}
                      stroke="var(--border-hairline)"
                    />
                    <XAxis
                      dataKey="ticker"
                      tick={{
                        fontSize: "0.625rem",
                        fill: "var(--ink-secondary)",
                        fontFamily: "var(--font-mono)",
                      }}
                      tickLine={false}
                      axisLine={{ stroke: "var(--border-strong)" }}
                    />
                    <YAxis
                      tick={{
                        fontSize: "0.625rem",
                        fill: "var(--ink-muted)",
                        fontFamily: "var(--font-mono)",
                      }}
                      tickLine={false}
                      axisLine={false}
                      domain={beiAxis.domain}
                      ticks={beiAxis.ticks}
                      tickFormatter={(v: number) => `${formatNumberAR(v, beiAxis.decimals)}%`}
                    />
                    <Tooltip
                      content={({ active, payload }) => {
                        if (!active || !payload || payload.length === 0) return null;
                        const row = payload[0].payload as (typeof analytics.beiRows)[number];
                        return (
                          <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-panel)] px-3 py-2 text-xs shadow-md font-mono tabular-nums">
                            <div className="font-bold text-[var(--ink-primary)]">
                              {row.ticker} · {row.horizonDays}d
                            </div>
                            <div className="mt-1 space-y-0.5">
                              <div className="flex justify-between gap-4 text-[var(--ink-primary)]">
                                <span>BEI implícita</span>
                                <span className="font-bold">
                                  {formatPct(row.beiMonthlyPct, 2)}/m
                                </span>
                              </div>
                              <div className="flex justify-between gap-4 text-[var(--brand-accent)]">
                                <span>Inflación {benchmark}</span>
                                <span className="font-bold">
                                  {formatPct(row.scenarioAvgIpcMonthlyPct, 2)}/m
                                </span>
                              </div>
                              <div className="flex justify-between gap-4 border-t border-[var(--border-hairline)] pt-1 text-[var(--ink-secondary)]">
                                <span>Ref. ARS ({row.fixedRefSource === "fixed_curve" ? "LECAP" : "TAMAR+"})</span>
                                <span>{formatPct(row.fixedRefTeaPct, 1)} TEA</span>
                              </div>
                            </div>
                          </div>
                        );
                      }}
                    />
                    <Bar
                      dataKey="beiMonthlyPct"
                      fill="var(--data-series-1)"
                      fillOpacity={0.78}
                      radius={[3, 3, 0, 0]}
                      maxBarSize={32}
                      isAnimationActive={false}
                    />
                    <Line
                      type="monotone"
                      dataKey="scenarioAvgIpcMonthlyPct"
                      stroke="var(--data-series-2)"
                      strokeWidth={2}
                      strokeDasharray="4 3"
                      dot={{ r: 3, fill: "var(--surface-panel)", stroke: "var(--data-series-2)", strokeWidth: 2, strokeDasharray: "none" }}
                      isAnimationActive={false}
                    />
                  </ComposedChart>
                </ResponsiveContainer>
              </div>
            ) : (
              <div className="flex h-[11.25rem] items-center justify-center text-xs text-[var(--ink-muted)]">
                Sin cotizaciones suficientes para graficar BEI.
              </div>
            )}
          </div>

          <div className="overflow-x-auto rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-panel)] shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
            <table className="w-full min-w-[48.75rem] border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-[var(--border-hairline)] bg-[var(--surface-subtle)] text-[0.625rem] font-semibold uppercase tracking-wider text-[var(--ink-muted)]">
                  <th className="px-4 py-2.5">Ticker</th>
                  <th className="px-2 py-2.5 text-right">Vto.</th>
                  <th
                    className="px-2 py-2.5 text-right"
                    title="Días al vencimiento. En los bonos que pagan cupones o amortizan, la duration: es el plazo al que se los compara."
                  >
                    Plazo (d)
                  </th>
                  <th className="px-2 py-2.5 text-right">TIR Real</th>
                  <th className="px-2 py-2.5 text-right">Ref. ARS TEA</th>
                  <th className="px-2 py-2.5 text-right">BEI (%/m)</th>
                  <th className="px-2 py-2.5 text-right">{benchmark} (%/m)</th>
                  <th className="px-2 py-2.5 text-right">Dif. (%/m)</th>
                  <th className="px-4 py-2.5 text-center">
                    Señal <UntestedMark />
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-hairline)] font-mono tabular-nums">
                {analytics.beiRows.map((row) => (
                  <tr
                    key={row.ticker}
                    onClick={() => onSelectBond(row.ticker)}
                    className="cursor-pointer transition-colors hover:bg-[var(--surface-hover)]"
                  >
                    <td className="whitespace-nowrap px-4 py-2.5 font-bold text-[var(--ink-primary)]">
                      {row.ticker} <HeldMark ticker={row.ticker} />
                    </td>
                    <td className="px-2 py-2.5 text-right text-[var(--ink-secondary)]">
                      {formatDateAR(row.maturityDate)}
                    </td>
                    <td className="px-2 py-2.5 text-right text-[var(--ink-muted)]">
                      {row.horizonDays}
                    </td>
                    <td className="px-2 py-2.5 text-right font-semibold text-[var(--ink-primary)]">
                      {formatPct(row.realTirPct, 2)}
                    </td>
                    <td className="px-2 py-2.5 text-right text-[var(--ink-secondary)]">
                      {formatPct(row.fixedRefTeaPct, 1)}
                      <span className="ml-1 rounded bg-[var(--surface-muted)] px-1 py-0.5 text-[0.625rem] text-[var(--ink-muted)]">
                        {row.fixedRefSource === "fixed_curve" ? "Fija" : "TAMAR"}
                      </span>
                    </td>
                    <td className="px-2 py-2.5 text-right font-bold text-[var(--ink-primary)]">
                      {formatPct(row.beiMonthlyPct, 2)}
                    </td>
                    <td className="px-2 py-2.5 text-right text-[var(--brand-accent)]">
                      {formatPct(row.scenarioAvgIpcMonthlyPct, 2)}
                    </td>
                    <td
                      className={`px-2 py-2.5 text-right font-semibold ${
                        row.gapMonthlyPct > 0.12
                          ? "text-[var(--ink-primary)]"
                          : row.gapMonthlyPct < -0.12
                            ? "text-[var(--brand-accent)]"
                            : "text-[var(--ink-muted)]"
                      }`}
                    >
                      {formatPct(row.gapMonthlyPct, 2, true)}
                    </td>
                    <td className="px-4 py-2.5 text-center">
                      {row.cerFixed ? (
                        <span
                          title="El CER que paga al vencimiento ya se publicó: es un papel a tasa fija y su implícita no dice nada de la inflación futura."
                          className="rounded bg-[var(--surface-muted)] px-1.5 py-0.5 font-mono text-[0.625rem] font-medium text-[var(--ink-muted)]"
                        >
                          CER YA FIJO
                        </span>
                      ) : (
                        signalBadge(row.signal)
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* DEVALUACIÓN IMPLÍCITA */}
      {subTab === "deval" && (
        <div className="space-y-4">
          <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-panel)] px-4 py-3 shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
            <div className="text-[0.625rem] font-semibold uppercase tracking-wider text-[var(--signal-warn)]">
              Dólar Linked vs Curva Tasa Fija / Forward TAMAR
            </div>
            <p className="mt-0.5 text-sm font-semibold text-[var(--ink-primary)]">
              {analytics.headlineDeval}
            </p>
          </div>
          {macroPanel("deval")}

          <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-panel)] p-4 shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-[0.6875rem] text-[var(--ink-muted)]">
              <span className="font-semibold uppercase tracking-wider text-[var(--ink-secondary)]">
                Devaluación A3500 implícita vs {benchmark} (%/mes)
              </span>
              <div className="flex items-center gap-3">
                <span className="inline-flex items-center gap-1.5">
                  <span className="h-2.5 w-2.5 rounded-xs bg-[var(--data-series-1)]/80" />
                  Deval. implícita
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="h-0.5 w-3.5 border-t-2 border-dashed border-[var(--data-series-2)]" />
                  A3500 {benchmark}
                </span>
              </div>
            </div>

            {analytics.devalRows.length > 0 ? (
              <div className="h-[15rem] w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <ComposedChart
                    data={analytics.devalRows}
                    margin={{ top: 10, right: 16, left: -5, bottom: 4 }}
                  >
                    <CartesianGrid
                      strokeDasharray="3 3"
                      vertical={false}
                      stroke="var(--border-hairline)"
                    />
                    <XAxis
                      dataKey="ticker"
                      tick={{
                        fontSize: "0.625rem",
                        fill: "var(--ink-secondary)",
                        fontFamily: "var(--font-mono)",
                      }}
                      tickLine={false}
                      axisLine={{ stroke: "var(--border-strong)" }}
                    />
                    <YAxis
                      tick={{
                        fontSize: "0.625rem",
                        fill: "var(--ink-muted)",
                        fontFamily: "var(--font-mono)",
                      }}
                      tickLine={false}
                      axisLine={false}
                      domain={devalAxis.domain}
                      ticks={devalAxis.ticks}
                      tickFormatter={(v: number) => `${formatNumberAR(v, devalAxis.decimals)}%`}
                    />
                    <Tooltip
                      content={({ active, payload }) => {
                        if (!active || !payload || payload.length === 0) return null;
                        const row = payload[0].payload as (typeof analytics.devalRows)[number];
                        return (
                          <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-panel)] px-3 py-2 text-xs shadow-md font-mono tabular-nums">
                            <div className="font-bold text-[var(--ink-primary)]">
                              {row.ticker} · {row.daysToMaturity}d
                            </div>
                            <div className="mt-1 space-y-0.5">
                              <div className="flex justify-between gap-4 text-[var(--signal-warn)]">
                                <span>Deval. implícita</span>
                                <span className="font-bold">
                                  {formatPct(row.impliedDevalMonthlyPct, 2)}/m
                                </span>
                              </div>
                              <div className="flex justify-between gap-4 text-[var(--brand-accent)]">
                                <span>A3500 {benchmark}</span>
                                <span className="font-bold">
                                  {formatPct(row.scenarioAvgDevalMonthlyPct, 2)}/m
                                </span>
                              </div>
                              <div className="flex justify-between gap-4 border-t border-[var(--border-hairline)] pt-1 text-[var(--ink-secondary)]">
                                <span>TC Implícito vto.</span>
                                <span>${formatNumberAR(row.impliedFxAtMaturity, 0)}</span>
                              </div>
                            </div>
                          </div>
                        );
                      }}
                    />
                    <Bar
                      dataKey="impliedDevalMonthlyPct"
                      fill="var(--data-series-1)"
                      fillOpacity={0.78}
                      radius={[3, 3, 0, 0]}
                      maxBarSize={36}
                      isAnimationActive={false}
                    />
                    <Line
                      type="monotone"
                      dataKey="scenarioAvgDevalMonthlyPct"
                      stroke="var(--data-series-2)"
                      strokeWidth={2}
                      strokeDasharray="4 3"
                      dot={{ r: 3, fill: "var(--surface-panel)", stroke: "var(--data-series-2)", strokeWidth: 2, strokeDasharray: "none" }}
                      isAnimationActive={false}
                    />
                  </ComposedChart>
                </ResponsiveContainer>
              </div>
            ) : (
              <div className="flex h-[11.25rem] items-center justify-center text-xs text-[var(--ink-muted)]">
                Sin cotizaciones Dollar Linked suficientes.
              </div>
            )}
          </div>

          <div className="overflow-x-auto rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-panel)] shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
            <table className="w-full min-w-[48.75rem] border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-[var(--border-hairline)] bg-[var(--surface-subtle)] text-[0.625rem] font-semibold uppercase tracking-wider text-[var(--ink-muted)]">
                  <th className="px-4 py-2.5">Ticker</th>
                  <th className="px-2 py-2.5 text-right">Vto.</th>
                  <th className="px-2 py-2.5 text-right">TIR A3500</th>
                  <th className="px-2 py-2.5 text-right">Ref. ARS TEA</th>
                  <th className="px-2 py-2.5 text-right">Deval. Impl. (%/m)</th>
                  <th className="px-2 py-2.5 text-right">TC Implícito</th>
                  <th className="px-2 py-2.5 text-right">TC {benchmark}</th>
                  <th className="px-4 py-2.5 text-center">
                    Señal <UntestedMark />
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-hairline)] font-mono tabular-nums">
                {analytics.devalRows.map((row) => (
                  <tr
                    key={row.ticker}
                    onClick={() => onSelectBond(row.ticker)}
                    className="cursor-pointer transition-colors hover:bg-[var(--surface-hover)]"
                  >
                    <td className="whitespace-nowrap px-4 py-2.5 font-bold text-[var(--ink-primary)]">
                      {row.ticker} <HeldMark ticker={row.ticker} />
                    </td>
                    <td className="px-2 py-2.5 text-right text-[var(--ink-secondary)]">
                      {formatDateAR(row.maturityDate)}
                    </td>
                    <td className="px-2 py-2.5 text-right font-semibold text-[var(--signal-warn)]">
                      {formatPct(row.usdOfficialTirPct, 2)}
                    </td>
                    <td className="px-2 py-2.5 text-right text-[var(--ink-secondary)]">
                      {formatPct(row.arsRefTeaPct, 1)}
                      <span className="ml-1 rounded bg-[var(--surface-muted)] px-1 py-0.5 text-[0.625rem] text-[var(--ink-muted)]">
                        {row.arsRefSource === "fixed_curve" ? "Fija" : "TAMAR"}
                      </span>
                    </td>
                    <td className="px-2 py-2.5 text-right font-bold text-[var(--ink-primary)]">
                      {formatPct(row.impliedDevalMonthlyPct, 2)}
                    </td>
                    <td className="px-2 py-2.5 text-right text-[var(--ink-secondary)]">
                      ${formatNumberAR(row.impliedFxAtMaturity, 0)}
                    </td>
                    <td className="px-2 py-2.5 text-right text-[var(--brand-accent)]">
                      ${formatNumberAR(row.scenarioFxAtMaturity, 0)}
                    </td>
                    <td className="px-4 py-2.5 text-center">
                      {signalBadge(row.signal)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* CARRY TRADE (USD) */}
      {subTab === "carry" && (
        <div className="space-y-4">
          <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-panel)] px-4 py-3 shadow-[0_1px_2px_rgba(15,23,42,0.03)] space-y-2.5">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <div className="text-[0.625rem] font-semibold uppercase tracking-wider text-[var(--signal-pos)]">
                  Carry Trade · Dólar de equilibrio ({fxBasisLabel})
                </div>
                <p className="mt-0.5 text-sm font-semibold text-[var(--ink-primary)]">
                  {analytics.headlineCarry}
                </p>
              </div>
              <span className="rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-subtle)] px-2.5 py-1 font-mono text-xs font-semibold text-[var(--ink-secondary)]">
                Spot {fxBasisLabel}: ${formatNumberAR(analytics.spotFxUsed, 0)}
              </span>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-hairline)] pt-2.5 text-xs">
              <div className="flex flex-wrap items-center gap-2">
                {/* Toggle base FX */}
                <div
                  className="inline-flex items-center rounded-md border border-[var(--border-hairline)] bg-[var(--surface-subtle)] p-0.5"
                  role="group"
                  aria-label="Base cambiaria de carry trade"
                >
                  {(
                    [
                      { key: "a3500" as const, label: "Mayorista A3500" },
                      { key: "mep" as const, label: "MEP" },
                      { key: "ccl" as const, label: "CCL" },
                    ] as const
                  ).map((opt) => (
                    <button
                      key={opt.key}
                      id={`carry-fx-${opt.key}`}
                      type="button"
                      onClick={() => {
                        onChangeFxBasis(opt.key);
                        onChangeCustomTargetFx12m(null);
                      }}
                      className={`rounded px-2.5 py-1 font-mono text-[0.6875rem] font-semibold transition-colors cursor-pointer ${
                        fxBasis === opt.key
                          ? SEGMENT_ON
                          : "text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>

                {/* Toggle universo */}
                <button
                  id="carry-toggle-all-ars"
                  type="button"
                  onClick={() => onChangeIncludeAllArs(!includeAllArs)}
                  className={`rounded-md border px-2.5 py-1 text-[0.6875rem] font-semibold transition-colors cursor-pointer ${
                    includeAllArs
                      ? OPTION_ON
                      : "border-[var(--border-hairline)] bg-[var(--surface-panel)] text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)]"
                  }`}
                >
                  {includeAllArs ? "Todos en ARS" : "Solo Tasa Fija"}
                </button>
              </div>

              {/* Stress FX 12m */}
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[0.6875rem] text-[var(--ink-muted)]">Stress 12m:</span>
                <button
                  type="button"
                  onClick={() => onChangeCustomTargetFx12m(null)}
                  className={`rounded px-2 py-0.5 font-mono text-[0.625rem] cursor-pointer ${
                    customTargetFx12m === null
                      ? `${OPTION_ON} font-semibold`
                      : "bg-[var(--surface-muted)] text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)]"
                  }`}
                >
                  {analytics.benchmark === "rem" ? "REM" : "Escenario"}
                </button>
                {[
                  { pct: 0, label: "Quieto (0%)" },
                  { pct: 10, label: "+10%" },
                  { pct: 25, label: "+25%" },
                ].map((st) => {
                  const target = Math.round(analytics.spotFxUsed * (1 + st.pct / 100));
                  const isActive =
                    customTargetFx12m !== null &&
                    Math.abs(customTargetFx12m - target) < 2;
                  return (
                    <button
                      key={st.pct}
                      type="button"
                      onClick={() => onChangeCustomTargetFx12m(target)}
                      className={`rounded px-2 py-0.5 font-mono text-[0.625rem] cursor-pointer ${
                        isActive
                          ? `${OPTION_ON} font-semibold`
                          : "bg-[var(--surface-muted)] text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)]"
                      }`}
                    >
                      {st.label}
                    </button>
                  );
                })}
                <div className="w-20">
                  <NumericInput
                    id="carry-custom-fx-12m"
                    value={customTargetFx12m ?? undefined}
                    placeholder={`${Math.round(analytics.spotFxUsed)}`}
                    allowEmpty
                    decimals={0}
                    min={100}
                    highlighted={customTargetFx12m !== null}
                    highlightTone="custom"
                    onChange={(val) =>
                      onChangeCustomTargetFx12m(val !== undefined ? val : null)
                    }
                    className="px-1.5 py-0.5 text-center text-[0.6875rem] font-semibold"
                    ariaLabel="Dólar objetivo 12 meses"
                  />
                </div>
              </div>
            </div>
          </div>

          <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-panel)] p-4 shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-[0.6875rem] text-[var(--ink-muted)]">
              <div className="flex items-center gap-0.5">
                <span className="font-semibold uppercase tracking-wider text-[var(--ink-secondary)]">
                  Colchón contra el dólar proyectado ({fxBasisLabel})
                </span>
                <InfoTip label="Colchón contra el dólar proyectado">
                  Cuánto puede superar el dólar a la proyección {analytics.benchmark === "rem" ? "del REM" : "del escenario"} antes de que el carry pierda.
                </InfoTip>
              </div>
            </div>

            {analytics.carryRows.length > 0 ? (
              <div className="h-[15.3125rem] w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <ComposedChart
                    data={analytics.carryRows.slice(0, 16).map((row) => ({
                      ...row,
                      cushionPct: (row.breakevenFx / row.projectedFxAtMaturity - 1) * 100,
                    }))}
                    margin={{ top: 20, right: 16, left: 10, bottom: 4 }}
                  >
                    <CartesianGrid
                      strokeDasharray="3 3"
                      vertical={false}
                      stroke="var(--border-hairline)"
                    />
                    <XAxis
                      dataKey="ticker"
                      tick={{
                        fontSize: "0.625rem",
                        fill: "var(--ink-secondary)",
                        fontFamily: "var(--font-mono)",
                      }}
                      tickLine={false}
                      axisLine={{ stroke: "var(--border-strong)" }}
                    />
                    <YAxis
                      tick={{
                        fontSize: "0.625rem",
                        fill: "var(--ink-muted)",
                        fontFamily: "var(--font-mono)",
                      }}
                      tickLine={false}
                      axisLine={false}
                      tickFormatter={(v: number) => `${formatNumberAR(v, 0)}%`}
                    />
                    <ReferenceLine
                      y={0}
                      stroke="var(--border-strong)"
                    />
                    <Tooltip
                      content={({ active, payload }) => {
                        if (!active || !payload || payload.length === 0) return null;
                        const row = payload[0].payload as (typeof analytics.carryRows)[number];
                        return (
                          <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-panel)] px-3 py-2 text-xs shadow-md font-mono tabular-nums">
                            <div className="font-bold text-[var(--ink-primary)]">
                              {row.ticker} · {row.daysToMaturity}d
                            </div>
                            <div className="mt-1 space-y-0.5">
                              <div className="flex justify-between gap-4 text-[var(--signal-pos)]">
                                <span>FX equilibrio</span>
                                <span className="font-bold">
                                  ${formatNumberAR(row.breakevenFx, 0)} ({formatPct(row.cushionVsSpotPct, 1, true)})
                                </span>
                              </div>
                              <div className="flex justify-between gap-4 text-[var(--brand-accent)]">
                                <span>FX proy.</span>
                                <span>${formatNumberAR(row.projectedFxAtMaturity, 0)}</span>
                              </div>
                              <div className="flex justify-between gap-4 border-t border-[var(--border-hairline)] pt-1 font-bold text-[var(--ink-primary)]">
                                <span>TIR USD proy.</span>
                                <span
                                  className={
                                    row.projectedUsdTeaPct >= 0
                                      ? "text-[var(--signal-pos)]"
                                      : "text-[var(--signal-neg)]"
                                  }
                                >
                                  {formatPct(row.projectedUsdTeaPct, 1, true)}
                                </span>
                              </div>
                            </div>
                          </div>
                        );
                      }}
                    />
                    <Bar dataKey="cushionPct" radius={[3, 3, 0, 0]} maxBarSize={32} isAnimationActive={false}>
                      {analytics.carryRows.slice(0, 16).map((row) => (
                        <Cell
                          key={row.ticker}
                          fill={
                            row.breakevenFx >= row.projectedFxAtMaturity ? "var(--signal-pos)" : "var(--signal-neg)"
                          }
                        />
                      ))}
                      <LabelList
                        dataKey="cushionPct"
                        position="top"
                        formatter={(v) => `${formatNumberAR(Number(v), 1)}%`}
                        style={{ fontSize: "0.625rem", fill: "var(--ink-secondary)", fontFamily: "var(--font-mono)" }}
                      />
                    </Bar>
                  </ComposedChart>
                </ResponsiveContainer>
              </div>
            ) : (
              <div className="flex h-[11.25rem] items-center justify-center text-xs text-[var(--ink-muted)]">
                Sin cotizaciones suficientes para calcular carry trade.
              </div>
            )}
          </div>

          <div className="overflow-x-auto rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-panel)] shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
            <table className="w-full min-w-[56.25rem] border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-[var(--border-hairline)] bg-[var(--surface-subtle)] text-[0.625rem] font-semibold uppercase tracking-wider text-[var(--ink-muted)]">
                  <th className="px-4 py-2.5">Ticker</th>
                  <th className="px-2 py-2.5 text-right">Vto.</th>
                  <th className="px-2 py-2.5 text-right">Días</th>
                  <th className="px-2 py-2.5 text-right">Precio</th>
                  <th className="px-2 py-2.5 text-right">TIR ARS</th>
                  <th className="px-2 py-2.5 text-right">TEM</th>
                  <th className="px-2 py-2.5 text-right">FX Equilibrio</th>
                  <th className="px-2 py-2.5 text-right">Colchón Spot</th>
                  <th className="px-2 py-2.5 text-right">FX Proy.</th>
                  <th className="px-2 py-2.5 text-right">Ret. USD dir.</th>
                  <th className="px-4 py-2.5 text-right">TIR USD Proy.</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-hairline)] font-mono tabular-nums">
                {analytics.carryRows.map((row) => (
                  <tr
                    key={row.ticker}
                    onClick={() => onSelectBond(row.ticker)}
                    className="cursor-pointer transition-colors hover:bg-[var(--surface-hover)]"
                  >
                    <td className="px-4 py-2.5">
                      <span className="font-bold text-[var(--ink-primary)]">
                        {row.ticker}
                      </span>
                      <span className="ml-1.5 rounded bg-[var(--surface-muted)] px-1 py-0.5 text-[0.625rem] text-[var(--ink-muted)]">
                        {row.bondType === "FIXED" ? "FIJA" : row.bondType.replace("DUAL_", "D.")}
                      </span>{" "}
                      <HeldMark ticker={row.ticker} />
                    </td>
                    <td className="px-2 py-2.5 text-right text-[var(--ink-secondary)]">
                      {formatDateAR(row.maturityDate)}
                      {row.toPut && (
                        <span
                          title="Fecha en que el tenedor puede pedir la par más el cupón (put). Es la salida con monto cierto; el vencimiento final es posterior."
                          className="ml-1 text-[0.625rem] text-[var(--ink-muted)]"
                        >
                          put
                        </span>
                      )}
                    </td>
                    <td className="px-2 py-2.5 text-right text-[var(--ink-muted)]">
                      {row.daysToMaturity}
                    </td>
                    <td className="px-2 py-2.5 text-right text-[var(--ink-secondary)]">
                      {formatMoney(row.marketPrice, "ARS")}
                    </td>
                    <td className="px-2 py-2.5 text-right font-semibold text-[var(--ink-primary)]">
                      {formatPct(row.impliedArsTeaPct, 1)}
                    </td>
                    <td className="px-2 py-2.5 text-right text-[var(--ink-secondary)]">
                      {formatPct(row.impliedArsTemPct, 2)}
                    </td>
                    <td className="px-2 py-2.5 text-right font-bold text-[var(--ink-primary)]">
                      ${formatNumberAR(row.breakevenFx, 0)}
                    </td>
                    <td className="px-2 py-2.5 text-right text-[var(--signal-pos)] font-semibold">
                      {formatPct(row.cushionVsSpotPct, 1, true)}
                    </td>
                    <td className="px-2 py-2.5 text-right text-[var(--brand-accent)]">
                      ${formatNumberAR(row.projectedFxAtMaturity, 0)}
                    </td>
                    <td
                      className={`px-2 py-2.5 text-right font-semibold ${
                        row.projectedUsdDirectPct >= 0
                          ? "text-[var(--signal-pos)]"
                          : "text-[var(--signal-neg)]"
                      }`}
                    >
                      {formatPct(row.projectedUsdDirectPct, 2, true)}
                    </td>
                    <td
                      className={`px-4 py-2.5 text-right font-bold ${
                        row.projectedUsdTeaPct >= 0
                          ? "text-[var(--signal-pos)]"
                          : "text-[var(--signal-neg)]"
                      }`}
                    >
                      {formatPct(row.projectedUsdTeaPct, 1, true)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* SIMULADOR DE SWITCH */}
      {subTab === "switch" && (
        <div className="space-y-4">
          {/* Controles */}
          <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-panel)] p-4 shadow-[0_1px_2px_rgba(15,23,42,0.03)] space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="flex items-center gap-0.5">
                  <div className="text-[0.625rem] font-semibold uppercase tracking-wider text-[var(--ink-secondary)]">
                    Arbitraje y Rotación · Ejecución Real BYMA (Bid → Ask)
                  </div>
                  <InfoTip label="Arbitraje y rotación">
                    Simula venta en punta compradora (Bid) y compra en punta vendedora (Ask) descontando comisión broker ({executionCosts.brokerFeeBps} pb{executionCosts.ivaOnBroker ? " + IVA" : ""}) + derechos BYMA ({executionCosts.bymaFeeBps} pb) por punta.
                  </InfoTip>
                </div>
              </div>

              {/* Pares rápidos */}
              <div className="flex flex-wrap items-center gap-1">
                {QUICK_SWITCH_PAIRS.map((pair) => {
                  const active =
                    sellTicker === pair.sell && buyTicker === pair.buy;
                  return (
                    <button
                      key={pair.label}
                      id={`switch-pair-${pair.sell.toLowerCase()}-${pair.buy.toLowerCase()}`}
                      type="button"
                      onClick={() => {
                        setSellTicker(pair.sell);
                        setBuyTicker(pair.buy);
                      }}
                      className={`rounded-md border px-2 py-1 font-mono text-[0.625rem] font-semibold transition-colors cursor-pointer ${
                        active
                          ? OPTION_ON
                          : "border-[var(--border-hairline)] bg-[var(--surface-subtle)] text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)]"
                      }`}
                    >
                      {pair.label}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 border-t border-[var(--border-hairline)] pt-3 sm:grid-cols-2 lg:grid-cols-5">
              <div>
                <label
                  htmlFor="switch-sell-ticker"
                  className="mb-1 block text-[0.625rem] font-semibold uppercase tracking-wider text-[var(--signal-neg)]"
                >
                  Vender (@ Bid) <HeldMark ticker={sellTicker} />
                </label>
                <select
                  id="switch-sell-ticker"
                  value={sellTicker}
                  onChange={(e) => setSellTicker(e.target.value)}
                  className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-panel)] px-2.5 py-1.5 font-mono text-xs font-semibold text-[var(--ink-primary)] focus:border-[var(--brand-accent)] focus:outline-none"
                >
                  {sortedTickers.map((t) => (
                    <option key={t.ticker} value={t.ticker}>
                      {t.label}
                      {heldSuffix(t.ticker, sellTicker)}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label
                  htmlFor="switch-buy-ticker"
                  className="mb-1 block text-[0.625rem] font-semibold uppercase tracking-wider text-[var(--signal-pos)]"
                >
                  Comprar (@ Ask) <HeldMark ticker={buyTicker} />
                </label>
                <select
                  id="switch-buy-ticker"
                  value={buyTicker}
                  onChange={(e) => setBuyTicker(e.target.value)}
                  className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-panel)] px-2.5 py-1.5 font-mono text-xs font-semibold text-[var(--ink-primary)] focus:border-[var(--brand-accent)] focus:outline-none"
                >
                  {sortedTickers.map((t) => (
                    <option key={t.ticker} value={t.ticker}>
                      {t.label}
                      {heldSuffix(t.ticker, buyTicker)}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label
                  htmlFor="switch-nominal-vn"
                  className="mb-1 block text-[0.625rem] font-semibold uppercase tracking-wider text-[var(--ink-muted)]"
                >
                  Nominales a vender (VN)
                </label>
                <NumericInput
                  id="switch-nominal-vn"
                  value={nominalSellVN}
                  decimals={0}
                  min={100}
                  onChange={(val) => {
                    if (val !== undefined && val >= 100) {
                      setNominalSellVN(Math.round(val));
                    }
                  }}
                  className="w-full px-2.5 py-1.5 text-xs font-semibold"
                  ariaLabel="Nominales a vender"
                />
              </div>

              <div>
                <span className="mb-1 block text-[0.625rem] font-semibold uppercase tracking-wider text-[var(--ink-muted)]">
                  Criterio de sizing
                </span>
                <div className="inline-flex w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-subtle)] p-0.5">
                  <button
                    id="switch-sizing-cash"
                    type="button"
                    onClick={() => setSizingMode("cash_neutral")}
                    className={`flex-1 rounded-md px-2 py-1 text-[0.6875rem] font-semibold transition-colors cursor-pointer ${
                      sizingMode === "cash_neutral"
                        ? "bg-[var(--surface-panel)] text-[var(--brand-accent)] shadow-xs"
                        : "text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
                    }`}
                  >
                    Cash Neutral
                  </button>
                  <button
                    id="switch-sizing-dv01"
                    type="button"
                    onClick={() => setSizingMode("dv01_neutral")}
                    className={`flex-1 rounded-md px-2 py-1 text-[0.6875rem] font-semibold transition-colors cursor-pointer ${
                      sizingMode === "dv01_neutral"
                        ? "bg-[var(--surface-panel)] text-[var(--brand-accent)] shadow-xs"
                        : "text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
                    }`}
                  >
                    DV01 Neutral
                  </button>
                </div>
              </div>

              <div>
                <span className="mb-1 block text-[0.625rem] font-semibold uppercase tracking-wider text-[var(--ink-muted)]">
                  Perfil de costos
                </span>
                <CostProfileSelector
                  costs={executionCosts}
                  onChange={onChangeExecutionCosts}
                  variant="wide"
                  idPrefix="switch-cost"
                />
              </div>
            </div>
          </div>

          {/* Resultado de la simulación */}
          {sim ? (
            <div className="space-y-3">
              {onTryInPortfolio && (
                <button
                  id="switch-try-portfolio"
                  type="button"
                  onClick={() =>
                    onTryInPortfolio({
                      sell: sim.sellTicker,
                      buy: sim.buyTicker,
                      sellVN: sim.nominalSellVN,
                      ...(sizingMode === "dv01_neutral" ? { buyVN: sim.nominalBuyVN } : {}),
                    })
                  }
                  className="inline-flex min-h-9 cursor-pointer items-center gap-1.5 rounded-lg border border-[var(--border-strong)] px-3 text-[0.8125rem] font-medium text-[var(--ink-primary)] hover:bg-[var(--surface-subtle)]"
                >
                  <FlaskConical aria-hidden className="h-4 w-4" />
                  Probar en mi cartera
                </button>
              )}
              {sim.exceedsTopOfBook && (
                <div
                  role="alert"
                  className="flex items-start gap-2 rounded-xl border border-[var(--border-strong)] bg-[var(--signal-warn-soft)] px-4 py-2.5 text-xs text-[var(--signal-warn)]"
                >
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[var(--signal-warn)]" />
                  <span>
                    El ticket solicitado ({formatCompactVolume(sim.nominalSellVN)} VN) supera la liquidez en primera punta ({formatCompactVolume(sim.maxExecutableSellVN)} VN max. en{" "}
                    <strong>
                      {sim.limitingLeg === "sell_bid"
                        ? `Bid de ${sim.sellTicker}`
                        : `Ask de ${sim.buyTicker}`}
                    </strong>
                    ). Podés tener slippage al barrer el libro.
                  </span>
                </div>
              )}

              <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
                <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-panel)] p-3.5 shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
                  <div className="text-[0.625rem] font-semibold uppercase tracking-wider text-[var(--ink-muted)]">
                    Ratio de Canje
                  </div>
                  <div className="mt-1 font-mono text-xl font-bold tabular-nums text-[var(--ink-primary)]">
                    {formatNumberAR(sim.switchRatio, 4)}x
                  </div>
                  <div className="mt-0.5 font-mono text-[0.625rem] text-[var(--ink-muted)]">
                    Comprás {formatNumberAR(sim.nominalBuyVN, 0)} VN de {sim.buyTicker}
                  </div>
                </div>

                <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-panel)] p-3.5 shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
                  <div className="text-[0.625rem] font-semibold uppercase tracking-wider text-[var(--ink-muted)]">
                    Pickup {sim.yieldMetricLabel} (Neto / Bruto)
                  </div>
                  <div
                    className={`mt-1 font-mono text-xl font-bold tabular-nums ${
                      sim.yieldPickupNetBps === null
                        ? "text-[var(--ink-muted)]"
                        : sim.yieldPickupNetBps >= 0
                          ? "text-[var(--signal-pos)]"
                          : "text-[var(--signal-neg)]"
                    }`}
                  >
                    {sim.yieldPickupNetBps !== null
                      ? `${sim.yieldPickupNetBps >= 0 ? "+" : ""}${Math.round(sim.yieldPickupNetBps)} pb`
                      : "Cross-FX"}
                  </div>
                  <div className="mt-0.5 font-mono text-[0.625rem] text-[var(--ink-muted)]">
                    {sim.yieldPickupGrossBps !== null
                      ? `Bruto: ${sim.yieldPickupGrossBps >= 0 ? "+" : ""}${Math.round(sim.yieldPickupGrossBps)} pb`
                      : sim.fxConversionUsed
                        ? `MEP impl. $${formatNumberAR(sim.fxConversionUsed, 0)}`
                        : "Sin TIR comparable"}
                  </div>
                </div>

                <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-panel)] p-3.5 shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
                  <div className="text-[0.625rem] font-semibold uppercase tracking-wider text-[var(--ink-muted)]">
                    Ganancia VP DCF Neta
                  </div>
                  <div
                    className={`mt-1 font-mono text-xl font-bold tabular-nums ${
                      sim.netPvGainPct >= 0
                        ? "text-[var(--signal-pos)]"
                        : "text-[var(--signal-neg)]"
                    }`}
                  >
                    {formatPct(sim.netPvGainPct, 2, true)}
                  </div>
                  <div className="mt-0.5 font-mono text-[0.625rem] text-[var(--ink-muted)]">
                    {formatMoney(sim.netPvGainInBuyCurrency, sim.buyCurrency, true)}
                  </div>
                </div>

                <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-panel)] p-3.5 shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
                  <div className="text-[0.625rem] font-semibold uppercase tracking-wider text-[var(--ink-muted)]">
                    Ticket Máx. en Punta
                  </div>
                  <div
                    className={`mt-1 font-mono text-xl font-bold tabular-nums ${
                      sim.exceedsTopOfBook ? "text-[var(--signal-warn)]" : "text-[var(--ink-primary)]"
                    }`}
                  >
                    {sim.maxExecutableSellVN !== null
                      ? `${formatCompactVolume(sim.maxExecutableSellVN)} VN`
                      : "Sin punta"}
                  </div>
                  <div className="mt-0.5 font-mono text-[0.625rem] text-[var(--ink-muted)]">
                    {sim.limitingLeg === "sell_bid"
                      ? `Limita Bid ${sim.sellTicker}`
                      : sim.limitingLeg === "buy_ask"
                        ? `Limita Ask ${sim.buyTicker}`
                        : "Profundidad no disponible"}
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3 rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-panel)] px-4 py-3 text-xs font-mono tabular-nums shadow-[0_1px_2px_rgba(15,23,42,0.03)] sm:grid-cols-3 lg:grid-cols-6">
                <div>
                  <span className="block text-[0.625rem] font-sans uppercase text-[var(--ink-muted)]">
                    Bid Neto ({sim.sellTicker})
                  </span>
                  <strong className="text-[var(--ink-primary)]">
                    {formatMoney(sim.sellBidNet, sim.sellCurrency)}
                  </strong>
                </div>
                <div>
                  <span className="block text-[0.625rem] font-sans uppercase text-[var(--ink-muted)]">
                    Ask Neto ({sim.buyTicker})
                  </span>
                  <strong className="text-[var(--ink-primary)]">
                    {formatMoney(sim.buyAskNet, sim.buyCurrency)}
                  </strong>
                </div>
                <div>
                  <span className="block text-[0.625rem] font-sans uppercase text-[var(--ink-muted)]">
                    Costos totales
                  </span>
                  <strong className="text-[var(--ink-primary)]">
                    {formatMoney(sim.totalFeesInBuyCurrency, sim.buyCurrency)} (
                    {formatNumberAR(sim.totalFrictionBps, 1)} pb)
                  </strong>
                </div>
                <div>
                  <span className="block text-[0.625rem] font-sans uppercase text-[var(--ink-muted)]">
                    Cash Residual
                  </span>
                  <strong className="text-[var(--ink-primary)]">
                    {formatMoney(sim.cashDeltaInBuyCurrency, sim.buyCurrency, true)}
                  </strong>
                </div>
                <div>
                  <span className="block text-[0.625rem] font-sans uppercase text-[var(--ink-muted)]">
                    Δ Mod. Duration
                  </span>
                  <strong className="text-[var(--ink-primary)]">
                    {sim.deltaModDuration !== null
                      ? `${sim.deltaModDuration >= 0 ? "+" : ""}${formatNumberAR(sim.deltaModDuration, 2)}`
                      : "—"}
                  </strong>
                </div>
                <div>
                  <span className="block text-[0.625rem] font-sans uppercase text-[var(--ink-muted)]">
                    Δ Paridad
                  </span>
                  <strong className="text-[var(--ink-primary)]">
                    {sim.deltaParityPct !== null
                      ? formatPct(sim.deltaParityPct, 2, true)
                      : "—"}
                  </strong>
                </div>
              </div>
            </div>
          ) : (
            <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-panel)] px-4 py-8 text-center text-xs text-[var(--ink-muted)]">
              Seleccioná dos instrumentos distintos con cotización válida para simular el switch.
            </div>
          )}

          {sim && simSellVal && simBuyVal && (
            <PreTradeChecklist
              result={sim}
              sellVal={simSellVal}
              buyVal={simBuyVal}
              canjePct={liveFx.canjePct}
              fxMep={liveFx.mep}
              curveCalibration={curveCalibration}
            />
          )}

          {/* Top Switches Intra-Familia */}
          <div className="overflow-x-auto rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-panel)] shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
            <div className="flex items-center justify-between border-b border-[var(--border-hairline)] bg-[var(--surface-subtle)] px-4 py-2.5">
              <h3 className="text-[0.6875rem] font-semibold uppercase tracking-wider text-[var(--ink-secondary)]">
                Top Switches Intra-Familia (neto de comisiones · base 100k VN)
              </h3>
              <span className="text-[0.625rem] text-[var(--ink-muted)]">
                Clic en una fila para cargarlo en el simulador
              </span>
            </div>
            <table className="w-full min-w-[48.75rem] border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-[var(--border-hairline)] bg-[var(--surface-subtle)] text-[0.625rem] font-semibold uppercase tracking-wider text-[var(--ink-muted)]">
                  <th className="px-4 py-2">Par (Vender → Comprar)</th>
                  <th className="px-2 py-2 text-right">Ratio</th>
                  <th className="px-2 py-2 text-right">Pickup Neto</th>
                  <th className="px-2 py-2 text-right">Ganancia VP Neta</th>
                  <th className="px-2 py-2 text-right">Δ MD</th>
                  <th className="px-2 py-2 text-right">Ticket Máx.</th>
                  <th className="px-4 py-2 text-right">Fricción</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-hairline)] font-mono tabular-nums">
                {topSwitches.length > 0 ? (
                  topSwitches.map((sw) => (
                    <tr
                      key={`${sw.sellTicker}-${sw.buyTicker}`}
                      onClick={() => {
                        setSellTicker(sw.sellTicker);
                        setBuyTicker(sw.buyTicker);
                      }}
                      className="cursor-pointer transition-colors hover:bg-[var(--surface-hover)]"
                    >
                      <td className="px-4 py-2.5 font-bold text-[var(--ink-primary)]">
                        <span className="text-[var(--signal-neg)]">{sw.sellTicker}</span>
                        <span className="mx-1.5 text-[var(--ink-muted)]">→</span>
                        <span className="text-[var(--signal-pos)]">{sw.buyTicker}</span>{" "}
                        <HeldPairMark tickers={[sw.sellTicker, sw.buyTicker]} />
                      </td>
                      <td className="px-2 py-2.5 text-right text-[var(--ink-secondary)]">
                        {formatNumberAR(sw.switchRatio, 4)}x
                      </td>
                      <td
                        className={`px-2 py-2.5 text-right font-semibold ${
                          sw.yieldPickupNetBps === null
                            ? "text-[var(--ink-muted)]"
                            : sw.yieldPickupNetBps >= 0
                              ? "text-[var(--signal-pos)]"
                              : "text-[var(--signal-neg)]"
                        }`}
                      >
                        {sw.yieldPickupNetBps !== null
                          ? `${sw.yieldPickupNetBps >= 0 ? "+" : ""}${Math.round(sw.yieldPickupNetBps)} pb`
                          : "—"}
                      </td>
                      <td className="px-2 py-2.5 text-right font-bold text-[var(--signal-pos)]">
                        {formatPct(sw.netPvGainPct, 2, true)}
                      </td>
                      <td className="px-2 py-2.5 text-right text-[var(--ink-secondary)]">
                        {sw.deltaModDuration !== null
                          ? `${sw.deltaModDuration >= 0 ? "+" : ""}${formatNumberAR(sw.deltaModDuration, 2)}`
                          : "—"}
                      </td>
                      <td className="px-2 py-2.5 text-right text-[var(--ink-secondary)]">
                        {sw.maxExecutableSellVN !== null
                          ? `${formatCompactVolume(sw.maxExecutableSellVN)} VN`
                          : "—"}
                      </td>
                      <td className="px-4 py-2.5 text-right text-[var(--ink-muted)]">
                        {formatNumberAR(sw.totalFrictionBps, 1)} pb
                      </td>
                    </tr>
                  ))
                ) : (
                  <tr>
                    <td
                      colSpan={7}
                      className="px-4 py-6 text-center font-sans text-[var(--ink-muted)]"
                    >
                      Sin switches intra-familia con ganancia VP neta &gt; +0,15% con las cotizaciones actuales.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* SINTÉTICOS (DL + ROFEX) */}
      {subTab === "synthetics" && (
        <SyntheticsView
          catalog={catalog}
          quotes={quotes}
          rofexData={rofexData}
          overrides={syntheticsOverrides}
          valuationDateISO={valuationDateISO}
          defaultCommissionBps={Math.round(oneWayCostBps(executionCosts))}
          defaultPriceBasis={defaultExecutionPricingMode}
          caucionTnaPct={marketExtra?.caucion.d30Tna ?? marketExtra?.caucion.d7Tna ?? null}
          onUpdateOverrides={onUpdateSyntheticsOverrides}
          onResetOverrides={onResetSyntheticsOverrides}
          onOpenBondDetail={onSelectBond}
        />
      )}
    </section>
  );
}
