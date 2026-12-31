"use client";

import { useMemo, useState } from "react";
import { Area, CartesianGrid, ComposedChart, Line, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { analyzeCovariance, riskContribution } from "@/engine/research/covariance";
import { DEFAULT_MONTE_CARLO_CONFIG, runMonteCarlo } from "@/engine/research/monteCarlo";
import { runConditionalStressTest, runCustomStressTest, shocksForScenario, STRESS_SCENARIOS } from "@/engine/research/stressTest";
import { buildLinearAxis } from "@/lib/axisTicks";
import { formatMoney, formatNumberAR } from "@/lib/format";
import { groupOf, labelOf, totalPct, type LabSettings } from "@/lib/research/lab";
import type { CovarianceMethod, MonteCarloMethod, ResearchAssetId } from "@/types/research";
import { HowItWorks } from "../macro/TrendBlock";
import { CorrelationMatrix } from "../portfolio/CorrelationMatrix";
import { NumericInput } from "../NumericInput";
import {
  Card,
  ChartFrame,
  DataTable,
  EmptyChart,
  Figures,
  GRID_PROPS,
  Legend,
  Segmented,
  SignedNumber,
  TableToggle,
  TooltipBox,
  Y_AXIS_PROPS,
  type DataColumn,
  type Figure,
} from "../portfolio/ui";
import { buildLogAxis } from "./ResearchCharts";
import { Field, FIELD, Notices, num, NUMBER_FIELD, orNoData, pct, type ResearchTabProps } from "./shared";

export const COVARIANCE_OPTIONS: ReadonlyArray<{ value: CovarianceMethod; label: string }> = [
  { value: "ledoit_wolf", label: "Ledoit-Wolf" },
  { value: "sample", label: "Muestral" },
];

const MC_METHODS: ReadonlyArray<{ value: MonteCarloMethod; label: string }> = [
  { value: "block_bootstrap", label: "Bootstrap bloques" },
  { value: "parametric", label: "Paramétrico" },
];

const MC_HORIZONS: ReadonlyArray<{ value: string; label: string }> = [
  { value: "3", label: "3A" },
  { value: "5", label: "5A" },
  { value: "10", label: "10A" },
  { value: "20", label: "20A" },
];

const MC_SIMS: ReadonlyArray<{ value: string; label: string }> = [
  { value: "500", label: "500" },
  { value: "1000", label: "1.000" },
  { value: "2000", label: "2.000" },
];

type StressMode = "scenarios" | "conditional";
const STRESS_MODES: ReadonlyArray<{ value: StressMode; label: string }> = [
  { value: "scenarios", label: "Escenarios y shocks" },
  { value: "conditional", label: "Shock condicional" },
];
const QUICK_SHOCKS = [-10, -20, -30, 15] as const;

const CAPITAL_COLOR = "var(--data-series-1)";
const RISK_COLOR = "var(--data-series-2)";

function Bar({ value, lo, span, color }: { value: number; lo: number; span: number; color: string }) {
  const left = ((Math.min(0, value) - lo) / span) * 100;
  return (
    <div className="relative h-2.5 min-w-0 flex-1">
      <div
        className={`absolute inset-y-0 ${value < 0 ? "rounded-l-[4px]" : "rounded-r-[4px]"}`}
        style={{ left: `${left}%`, width: `${(Math.abs(value) / span) * 100}%`, backgroundColor: color }}
      />
    </div>
  );
}

interface FanRow {
  month: number;
  year: number;
  p5: number;
  p25: number;
  p50: number;
  p75: number;
  p95: number;
  contributed: number;
  band25: number;
  band75: number;
  band95: number;
}

export function ResearchRiskTab({
  active,
  activeDataset,
  settings,
  isLoading,
  method,
  onMethod,
}: ResearchTabProps & { settings: LabSettings; method: CovarianceMethod; onMethod: (method: CovarianceMethod) => void }) {
  const { weights } = active.portfolio;

  // Estado Monte Carlo
  const [mcMethod, setMcMethod] = useState<MonteCarloMethod>(DEFAULT_MONTE_CARLO_CONFIG.method);
  const [mcYears, setMcYears] = useState<number>(DEFAULT_MONTE_CARLO_CONFIG.horizonYears);
  const [mcSims, setMcSims] = useState<number>(DEFAULT_MONTE_CARLO_CONFIG.simulations);
  const [mcTarget, setMcTarget] = useState<number | undefined>(undefined);
  const [mcLog, setMcLog] = useState(false);
  const [mcTable, setMcTable] = useState(false);

  // Estado Pruebas de estrés
  const [stressMode, setStressMode] = useState<StressMode>("scenarios");
  const [scenarioId, setScenarioId] = useState<string>(STRESS_SCENARIOS[0].id);
  const [customShocksPct, setCustomShocksPct] = useState<Record<string, number>>({});
  const [driverId, setDriverId] = useState<string>("");
  const [driverShockPct, setDriverShockPct] = useState<number>(-20);

  const analysis = useMemo(() => {
    const total = totalPct(weights);
    if (!activeDataset || !(total > 0)) return null;
    const covariance = analyzeCovariance(activeDataset.assetIds, activeDataset.returns, method);
    const shares = activeDataset.assetIds.map((id) => (weights.find((w) => w.id === id)?.pct ?? 0) / total);
    const risk = covariance && riskContribution(activeDataset.assetIds, covariance.matrix, shares);
    return covariance && risk ? { covariance, risk } : null;
  }, [activeDataset, weights, method]);

  const correlations = useMemo(() => {
    if (!activeDataset) return [];
    const order = [...weights].sort((a, b) => b.pct - a.pct).map((w) => w.id);
    return order.flatMap((id) => {
      const idx = activeDataset.assetIds.indexOf(id);
      return idx >= 0 ? [{ id, label: labelOf(id), returns: activeDataset.returns[idx] }] : [];
    });
  }, [activeDataset, weights]);

  const mcResult = useMemo(() => {
    const dailyReturns = active.result?.dailyReturns;
    if (!dailyReturns || dailyReturns.length === 0) return null;
    return runMonteCarlo({
      dailyReturns,
      initialCapital: settings.initialCapital,
      periodicContribution: settings.contributionFreq === "none" ? 0 : settings.periodicContribution,
      contributionFreq: settings.contributionFreq,
      config: {
        ...DEFAULT_MONTE_CARLO_CONFIG,
        method: mcMethod,
        horizonYears: mcYears,
        simulations: mcSims,
        targetCapital: mcTarget ?? null,
      },
    });
  }, [active.result, settings.initialCapital, settings.contributionFreq, settings.periodicContribution, mcMethod, mcYears, mcSims, mcTarget]);

  const fanRows = useMemo<FanRow[]>(() => {
    if (!mcResult) return [];
    return mcResult.path.map((pt) => ({
      ...pt,
      band25: Math.max(0, pt.p25 - pt.p5),
      band75: Math.max(0, pt.p75 - pt.p25),
      band95: Math.max(0, pt.p95 - pt.p75),
    }));
  }, [mcResult]);

  const canUseMcLog = useMemo(
    () => fanRows.length > 0 && fanRows.every((r) => r.p5 > 0 && r.p25 > 0 && r.p50 > 0 && r.p75 > 0 && r.p95 > 0 && r.contributed > 0),
    [fanRows]
  );
  const effectiveMcLog = mcLog && canUseMcLog;

  const mcAxis = useMemo(() => {
    if (fanRows.length === 0) return { domain: [0, 1] as [number, number], ticks: [0, 1], isLog: false };
    const values = fanRows.flatMap((r) => [r.p5, r.p95, r.contributed]);
    if (effectiveMcLog) {
      const log = buildLogAxis(values);
      if (log) return { ...log, isLog: true };
    }
    const maxVal = Math.max(...values, 1);
    const scale = buildLinearAxis([0, maxVal], { pad: maxVal * 0.04, min: 0 });
    return { domain: scale.domain, ticks: scale.ticks, isLog: false };
  }, [fanRows, effectiveMcLog]);

  const mcYearTicks = useMemo(() => Array.from({ length: mcYears + 1 }, (_, y) => y * 12), [mcYears]);
  const mcAnnualRows = useMemo(() => (mcResult ? mcResult.path.filter((p) => p.month % 12 === 0) : []), [mcResult]);

  // Pruebas de estrés
  const activeScenario = STRESS_SCENARIOS.find((s) => s.id === scenarioId) ?? STRESS_SCENARIOS[0];
  const scenarioMapped = useMemo(() => {
    if (!activeDataset) return { shocksByAsset: {} as Record<string, number>, ungroupedIds: [] };
    return shocksForScenario(activeDataset.assetIds, activeScenario, groupOf);
  }, [activeDataset, activeScenario]);

  const effectiveDriverId =
    activeDataset && activeDataset.assetIds.includes(driverId as (typeof activeDataset.assetIds)[number])
      ? driverId
      : (activeDataset?.assetIds[0] ?? "");

  const stressResult = useMemo(() => {
    if (!analysis || !activeDataset) return null;
    if (stressMode === "conditional") {
      const driverIndex = activeDataset.assetIds.indexOf(effectiveDriverId as (typeof activeDataset.assetIds)[number]);
      return runConditionalStressTest({
        covariance: analysis.covariance,
        weights: analysis.risk.weights,
        driverIndex: driverIndex >= 0 ? driverIndex : 0,
        driverShock: driverShockPct / 100,
        initialCapital: settings.initialCapital,
        driverLabel: labelOf(effectiveDriverId),
      });
    }
    const shocksByAsset: Record<string, number> = {};
    const ungroupedRemaining: ResearchAssetId[] = [];
    for (const id of activeDataset.assetIds) {
      if (id in customShocksPct) {
        shocksByAsset[id] = customShocksPct[id] / 100;
      } else {
        shocksByAsset[id] = scenarioMapped.shocksByAsset[id] ?? 0;
        if (scenarioMapped.ungroupedIds.includes(id)) ungroupedRemaining.push(id);
      }
    }
    const hasCustom = Object.keys(customShocksPct).some((id) => activeDataset.assetIds.includes(id as (typeof activeDataset.assetIds)[number]));
    return runCustomStressTest({
      label: hasCustom ? `${activeScenario.label} (editado)` : activeScenario.label,
      assetIds: activeDataset.assetIds,
      weights: analysis.risk.weights,
      shocksByAsset,
      initialCapital: settings.initialCapital,
      ungroupedIds: ungroupedRemaining,
    });
  }, [analysis, activeDataset, stressMode, effectiveDriverId, driverShockPct, customShocksPct, scenarioMapped, activeScenario, settings.initialCapital]);

  if (!analysis) {
    return (
      <Card id="inv-riesgo" title="Riesgo" note={active.portfolio.name}>
        <EmptyChart
          text={isLoading ? "Bajando la historia de precios…" : (active.problem ?? "Esta cartera no tiene riesgo para repartir en el período elegido.")}
        />
      </Card>
    );
  }

  const { covariance, risk } = analysis;
  const rows = risk.assetIds
    .map((id, i) => ({ id, capital: risk.weights[i], share: risk.percent[i], volatility: covariance.volatilities[i] }))
    .sort((a, b) => b.share - a.share);
  const lo = Math.min(0, ...rows.map((r) => r.share));
  const span = Math.max(...rows.flatMap((r) => [r.capital, r.share])) - lo;

  const mcFigures: Figure[] = mcResult
    ? [
        {
          label: "Mediana final (P50)",
          value: formatMoney(mcResult.finalP50, "USD", false, 0),
          hint: `CAGR ${orNoData(mcResult.cagrP50, (v) => pct(v, 1))}`,
          help: "Valor patrimonial en el percentil 50 al final del horizonte, considerando aportes y retiros periódicos.",
        },
        {
          label: "Adverso (P5)",
          value: formatMoney(mcResult.finalP5, "USD", false, 0),
          hint: `CAGR ${orNoData(mcResult.cagrP5, (v) => pct(v, 1))}`,
          help: "Solo el 5% de las trayectorias simuladas terminó por debajo de este capital.",
        },
        {
          label: "Favorable (P95)",
          value: formatMoney(mcResult.finalP95, "USD", false, 0),
          hint: `CAGR ${orNoData(mcResult.cagrP95, (v) => pct(v, 1))}`,
          help: "Solo el 5% de las trayectorias simuladas superó este capital.",
        },
        mcResult.probTarget !== null
          ? {
              label: "Prob. de meta",
              value: pct(mcResult.probTarget, 1),
              hint: `Meta: ${formatMoney(mcResult.config.targetCapital ?? 0, "USD", false, 0)}`,
              help: "Porcentaje de simulaciones cuyo capital final iguala o supera la meta indicada.",
            }
          : settings.contributionFreq !== "none" && settings.periodicContribution < 0
            ? {
                label: "Riesgo de agotamiento",
                value: pct(mcResult.probDepletion, 1),
                hint: `Ganancia neta: ${pct(mcResult.probGain, 0)}`,
                help: "Porcentaje de simulaciones en que los retiros llevan el capital a cero antes del final del horizonte.",
              }
            : {
                label: "Prob. de ganancia",
                value: pct(mcResult.probGain, 1),
                hint: `Pérdida: ${pct(mcResult.probLoss, 1)}`,
                help: "Porcentaje de simulaciones que terminan por encima del capital acumulado aportado.",
              },
        {
          label: "Caída máx. (P95)",
          value: pct(mcResult.maxDrawdownP95, 1),
          hint: `Mediana: ${pct(mcResult.maxDrawdownP50, 1)}`,
          help: "En el peor 5% de los escenarios simulados, la caída máxima (sobre TWR) fue al menos de esta magnitud.",
        },
      ]
    : [];

  const mcTableCols: DataColumn<(typeof mcAnnualRows)[number]>[] = [
    { key: "year", header: "Año", align: "left", className: "whitespace-nowrap pr-3", cell: (r) => `Año ${r.year}` },
    { key: "p5", header: "P5", className: "whitespace-nowrap px-3", cell: (r) => formatMoney(r.p5, "USD", false, 0) },
    { key: "p25", header: "P25", className: "whitespace-nowrap px-3", cell: (r) => formatMoney(r.p25, "USD", false, 0) },
    { key: "p50", header: "P50 (Mediana)", className: "whitespace-nowrap px-3 font-semibold", cell: (r) => formatMoney(r.p50, "USD", false, 0) },
    { key: "p75", header: "P75", className: "whitespace-nowrap px-3", cell: (r) => formatMoney(r.p75, "USD", false, 0) },
    { key: "p95", header: "P95", className: "whitespace-nowrap px-3", cell: (r) => formatMoney(r.p95, "USD", false, 0) },
    { key: "contrib", header: "Aportado", className: "whitespace-nowrap pl-3", cell: (r) => formatMoney(r.contributed, "USD", false, 0) },
  ];

  const stressColumns: DataColumn<NonNullable<typeof stressResult>["rows"][number]>[] = [
    {
      key: "asset",
      header: "Activo",
      align: "left",
      className: "whitespace-nowrap pr-3",
      cell: (r) => (
        <span className="inline-flex items-center gap-1.5">
          <span>{labelOf(r.assetId)}</span>
          {r.ungrouped && (
            <span className="rounded bg-[var(--signal-warn-soft)] px-1.5 py-0.5 text-[0.6875rem] font-medium text-[var(--signal-warn)]">Sin grupo</span>
          )}
        </span>
      ),
    },
    { key: "weight", header: "Peso", className: "whitespace-nowrap px-3", cell: (r) => pct(r.weight, 1) },
    ...(stressMode === "conditional"
      ? [
          { key: "beta", header: "Beta", className: "whitespace-nowrap px-3", cell: (r: NonNullable<typeof stressResult>["rows"][number]) => orNoData(r.betaToDriver ?? null, num) },
          { key: "corr", header: "Corr.", className: "whitespace-nowrap px-3", cell: (r: NonNullable<typeof stressResult>["rows"][number]) => orNoData(r.correlationToDriver ?? null, num) },
        ]
      : []),
    {
      key: "shock",
      header: "Shock",
      className: "whitespace-nowrap px-3",
      cell: (r) =>
        stressMode === "scenarios" ? (
          <span className="ml-auto block w-24">
            <NumericInput
              value={r.assetId in customShocksPct ? customShocksPct[r.assetId] : Number((r.shock * 100).toFixed(1))}
              onChange={(v) => {
                if (v !== undefined) setCustomShocksPct((prev) => ({ ...prev, [r.assetId]: v }));
              }}
              min={-100}
              max={500}
              decimals={1}
              comma
              suffix="%"
              ariaLabel={`Shock para ${labelOf(r.assetId)}`}
              className={`${NUMBER_FIELD} pr-7 text-right`}
            />
          </span>
        ) : (
          <SignedNumber value={r.shock * 100} decimals={1} />
        ),
    },
    { key: "contrib", header: "Aporte", className: "whitespace-nowrap px-3", cell: (r) => <SignedNumber value={r.contribution * 100} decimals={1} /> },
    { key: "pnl", header: "Impacto US$", className: "whitespace-nowrap pl-3", cell: (r) => formatMoney(r.pnlUsd, "USD", true, 0) },
  ];

  return (
    <div className="@container">
      <div className="grid gap-3 @5xl:grid-cols-12">
        <Card
          id="inv-aportes"
          className="@container @5xl:col-span-6"
          title="Capital contra riesgo"
          note={`Cuánto pesa cada activo en ${active.portfolio.name || "la cartera"} y cuánto del riesgo aporta.`}
          controls={<Segmented label="Covarianza" value={method} onChange={onMethod} options={COVARIANCE_OPTIONS} />}
        >
          <Figures
            items={[
              { label: "Volatilidad anual", value: pct(risk.volatility) },
              { label: "Diversification Ratio", value: num(risk.diversificationRatio), hint: "1 es sin diversificar" },
              {
                label: "Número efectivo de apuestas",
                value: num(risk.effectiveNBetsRisk, 1),
                hint: `Por riesgo, entre ${rows.filter((r) => r.capital > 0).length}. Por capital: ${num(risk.effectiveNBetsWeights, 1)}`,
              },
            ]}
          />
          <Legend
            items={[
              { label: "% del capital", color: CAPITAL_COLOR, mark: "bar" },
              { label: "% del riesgo (PCR)", color: RISK_COLOR, mark: "bar" },
            ]}
          />
          <ul className="space-y-3">
            {rows.map((r) => (
              <li key={r.id} title={`${labelOf(r.id)}: volatilidad anual ${pct(r.volatility)}`} className="flex items-center gap-3">
                <span className="w-20 shrink-0 break-words text-[0.8125rem] font-medium text-[var(--ink-primary)]">{labelOf(r.id)}</span>
                <span className="min-w-0 flex-1 space-y-0.5">
                  {(
                    [
                      ["del capital", r.capital, CAPITAL_COLOR],
                      ["del riesgo", r.share, RISK_COLOR],
                    ] as const
                  ).map(([name, value, color]) => (
                    <span key={name} className="flex items-center gap-2">
                      <Bar value={value} lo={lo} span={span} color={color} />
                      <span className="w-14 shrink-0 text-right font-mono text-xs tabular-nums text-[var(--ink-primary)]">
                        {pct(value)}
                        <span className="sr-only"> {name}</span>
                      </span>
                    </span>
                  ))}
                </span>
              </li>
            ))}
          </ul>
          <HowItWorks>
            Los aportes al riesgo suman 100%. Uno negativo es de un activo que baja el riesgo del conjunto.
            {covariance.method === "ledoit_wolf" &&
              ` Ledoit-Wolf acerca las correlaciones a su promedio (${orNoData(covariance.averageCorrelation, num)}) para no confiar de más en la muestra: acá, ${pct(covariance.shrinkage, 0)}.`}
          </HowItWorks>
          <Notices items={covariance.warnings} />
        </Card>

        <Card
          id="inv-correlaciones"
          className="@5xl:col-span-6"
          title="Correlaciones"
          note="Entre los retornos diarios en dólares, tal como salen de la muestra. Tocá un casillero para leerlo."
        >
          <CorrelationMatrix series={correlations} />
        </Card>

        <Card
          id="inv-montecarlo"
          className="@5xl:col-span-12"
          title="Simulación Monte Carlo"
          note={`Abanico patrimonial futuro para ${active.portfolio.name || "la cartera activa"} · con los aportes/retiros configurados arriba.`}
          controls={
            <button
              type="button"
              aria-pressed={effectiveMcLog}
              disabled={!canUseMcLog}
              title={canUseMcLog ? "Escala logarítmica para comparar cambios porcentuales iguales" : "Requiere todos los percentiles mayores que cero"}
              onClick={() => setMcLog((v) => !v)}
              className={`min-h-8 cursor-pointer rounded-md border px-2 text-xs transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
                effectiveMcLog
                  ? "border-[var(--border-strong)] bg-[var(--surface-muted)] font-medium text-[var(--ink-primary)]"
                  : "border-[var(--border-hairline)] text-[var(--ink-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--ink-primary)]"
              }`}
            >
              Log
            </button>
          }
        >
          <div className="mb-3 grid gap-3 @2xl:grid-cols-2 @5xl:grid-cols-4">
            <div className="min-w-0">
              <span className="mb-1 block text-xs text-[var(--ink-secondary)]">Método</span>
              <div className="max-w-full overflow-x-auto">
                <div className="w-max">
                  <Segmented label="Método Monte Carlo" value={mcMethod} onChange={setMcMethod} options={MC_METHODS} />
                </div>
              </div>
            </div>
            <div className="min-w-0">
              <span className="mb-1 block text-xs text-[var(--ink-secondary)]">Horizonte</span>
              <div className="max-w-full overflow-x-auto">
                <div className="w-max">
                  <Segmented label="Horizonte" value={String(mcYears)} onChange={(v) => setMcYears(Number(v))} options={MC_HORIZONS} />
                </div>
              </div>
            </div>
            <div className="min-w-0">
              <span className="mb-1 block text-xs text-[var(--ink-secondary)]">Simulaciones</span>
              <div className="max-w-full overflow-x-auto">
                <div className="w-max">
                  <Segmented label="Simulaciones" value={String(mcSims)} onChange={(v) => setMcSims(Number(v))} options={MC_SIMS} />
                </div>
              </div>
            </div>
            <Field label="Meta opcional (US$)">
              <NumericInput
                value={mcTarget}
                onChange={setMcTarget}
                allowEmpty
                placeholder="Sin meta"
                min={1}
                max={1e9}
                decimals={0}
                thousands
                className={NUMBER_FIELD}
              />
            </Field>
          </div>

          {!mcResult ? (
            <EmptyChart text="Hacen falta al menos 60 ruedas de retornos en la cartera activa para simular trayectorias." />
          ) : (
            <>
              <Figures items={mcFigures} />
              <Legend
                items={[
                  { label: "Mediana (P50)", color: "var(--data-series-1)", mark: "line" },
                  { label: "P5 (adverso)", color: "var(--signal-neg)", mark: "dashed" },
                  { label: "P95 (favorable)", color: "var(--signal-pos)", mark: "dashed" },
                  { label: "Capital puesto", color: "var(--ink-secondary)", mark: "dashed" },
                ]}
              />
              {mcTable ? (
                <div className="min-w-0 overflow-x-auto">
                  <DataTable
                    caption="Percentiles patrimoniales por año (Monte Carlo)"
                    columns={mcTableCols}
                    rows={mcAnnualRows}
                    rowKey={(r) => String(r.month)}
                    minHeight="min-h-72"
                  />
                </div>
              ) : (
                <ChartFrame label="Abanico patrimonial Monte Carlo en dólares" className="min-h-72">
                  <ResponsiveContainer width="100%" height="100%">
                    <ComposedChart data={fanRows} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
                      <CartesianGrid {...GRID_PROPS} />
                      <XAxis
                        dataKey="month"
                        type="number"
                        domain={[0, mcYears * 12]}
                        ticks={mcYearTicks}
                        tick={Y_AXIS_PROPS.tick}
                        tickLine={false}
                        axisLine={{ stroke: "var(--border-strong)" }}
                        tickFormatter={(m: number) => `A${m / 12}`}
                      />
                      <YAxis
                        {...Y_AXIS_PROPS}
                        scale={mcAxis.isLog ? "log" : "linear"}
                        domain={mcAxis.domain}
                        ticks={mcAxis.ticks}
                        tickFormatter={(v: number) => `US$${formatNumberAR(v, Math.abs(v) >= 100 ? 0 : 1)}`}
                      />
                      <Tooltip
                        cursor={{ stroke: "var(--border-strong)" }}
                        content={({ active, payload }) => {
                          const row = active ? (payload?.[0]?.payload as FanRow | undefined) : undefined;
                          if (!row) return null;
                          return (
                            <TooltipBox
                              title={row.month === 0 ? "Inicio" : `Año ${formatNumberAR(row.year, 1)} (mes ${row.month})`}
                              rows={[
                                { label: "P95", color: "var(--signal-pos)", value: formatMoney(row.p95, "USD", false, 0) },
                                { label: "P75", value: formatMoney(row.p75, "USD", false, 0) },
                                { label: "P50 (Mediana)", color: "var(--data-series-1)", value: formatMoney(row.p50, "USD", false, 0) },
                                { label: "P25", value: formatMoney(row.p25, "USD", false, 0) },
                                { label: "P5", color: "var(--signal-neg)", value: formatMoney(row.p5, "USD", false, 0) },
                                { label: "Aportado", color: "var(--ink-secondary)", value: formatMoney(row.contributed, "USD", false, 0) },
                              ]}
                            />
                          );
                        }}
                      />
                      {!mcAxis.isLog && (
                        <>
                          <Area dataKey="p5" stackId="fan" stroke="none" fill="transparent" isAnimationActive={false} />
                          <Area dataKey="band25" stackId="fan" stroke="none" fill="var(--data-series-1)" fillOpacity={0.14} isAnimationActive={false} />
                          <Area dataKey="band75" stackId="fan" stroke="none" fill="var(--data-series-1)" fillOpacity={0.26} isAnimationActive={false} />
                          <Area dataKey="band95" stackId="fan" stroke="none" fill="var(--data-series-1)" fillOpacity={0.14} isAnimationActive={false} />
                        </>
                      )}
                      {mcAxis.isLog && (
                        <>
                          <Line dataKey="p25" stroke="var(--data-series-1)" strokeOpacity={0.45} strokeWidth={1} dot={false} isAnimationActive={false} />
                          <Line dataKey="p75" stroke="var(--data-series-1)" strokeOpacity={0.45} strokeWidth={1} dot={false} isAnimationActive={false} />
                        </>
                      )}
                      <Line dataKey="p95" stroke="var(--signal-pos)" strokeWidth={1.5} strokeDasharray="4 3" dot={false} isAnimationActive={false} />
                      <Line dataKey="p50" stroke="var(--data-series-1)" strokeWidth={2} dot={false} activeDot={{ r: 4 }} isAnimationActive={false} />
                      <Line dataKey="p5" stroke="var(--signal-neg)" strokeWidth={1.5} strokeDasharray="4 3" dot={false} isAnimationActive={false} />
                      <Line dataKey="contributed" stroke="var(--ink-secondary)" strokeWidth={1.5} strokeDasharray="5 4" dot={false} isAnimationActive={false} />
                    </ComposedChart>
                  </ResponsiveContainer>
                </ChartFrame>
              )}
              <TableToggle shown={mcTable} onToggle={() => setMcTable(!mcTable)} />
              <Notices items={mcResult.warnings} />
            </>
          )}
          <HowItWorks>
            <strong>Bootstrap por bloques</strong> remuestrea bloques circulares de 21 ruedas históricas para preservar colas gruesas y agrupamiento de
            volatilidad. <strong>Paramétrico</strong> asume retornos logarítmicos normales. Ambas usan semilla fija reproducible y son proyecciones
            estadísticas del pasado, no garantías futuras.
          </HowItWorks>
        </Card>

        <Card
          id="inv-estres"
          className="@5xl:col-span-12"
          title="Pruebas de estrés"
          note={`Impacto instantáneo estimado sobre ${formatMoney(settings.initialCapital, "USD", false, 0)} de ${active.portfolio.name || "la cartera activa"}.`}
          controls={
            <div className="max-w-full overflow-x-auto">
              <div className="w-max">
                <Segmented label="Modo de estrés" value={stressMode} onChange={setStressMode} options={STRESS_MODES} />
              </div>
            </div>
          }
        >
          {stressMode === "scenarios" ? (
            <div className="mb-3 flex flex-wrap gap-1.5">
              {STRESS_SCENARIOS.map((sc) => {
                const hasCustom = Object.keys(customShocksPct).length > 0;
                const isSelected = sc.id === scenarioId && !hasCustom;
                return (
                  <button
                    key={sc.id}
                    type="button"
                    aria-pressed={isSelected}
                    title={sc.note}
                    onClick={() => {
                      setScenarioId(sc.id);
                      setCustomShocksPct({});
                    }}
                    className={`min-h-8 cursor-pointer rounded-md border px-2.5 text-xs transition-colors ${
                      isSelected
                        ? "border-[var(--border-strong)] bg-[var(--surface-muted)] font-medium text-[var(--ink-primary)]"
                        : "border-[var(--border-hairline)] text-[var(--ink-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--ink-primary)]"
                    }`}
                  >
                    {sc.label}
                  </button>
                );
              })}
            </div>
          ) : (
            <div className="mb-3 grid gap-3 @2xl:grid-cols-3">
              <Field label="Activo disparador">
                <select value={effectiveDriverId} onChange={(e) => setDriverId(e.target.value)} className={FIELD}>
                  {activeDataset?.assetIds.map((id) => (
                    <option key={id} value={id}>
                      {labelOf(id)}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Shock del disparador">
                <NumericInput
                  value={driverShockPct}
                  onChange={(v) => v !== undefined && setDriverShockPct(v)}
                  min={-100}
                  max={500}
                  decimals={1}
                  comma
                  suffix="%"
                  className={NUMBER_FIELD}
                />
              </Field>
              <div className="flex flex-wrap items-end gap-1.5 pb-0.5">
                {QUICK_SHOCKS.map((q) => (
                  <button
                    key={q}
                    type="button"
                    aria-pressed={driverShockPct === q}
                    onClick={() => setDriverShockPct(q)}
                    className={`min-h-8 cursor-pointer rounded-md border px-2.5 text-xs font-mono tabular-nums transition-colors ${
                      driverShockPct === q
                        ? "border-[var(--border-strong)] bg-[var(--surface-muted)] font-medium text-[var(--ink-primary)]"
                        : "border-[var(--border-hairline)] text-[var(--ink-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--ink-primary)]"
                    }`}
                  >
                    {q > 0 ? `+${q}%` : `${q}%`}
                  </button>
                ))}
              </div>
            </div>
          )}

          {stressResult && (
            <>
              <Figures
                items={[
                  {
                    label: "Impacto cartera",
                    value: pct(stressResult.portfolioReturn, 1, true),
                    hint: stressResult.label,
                    help: "Suma ponderada de los shocks aplicados sobre cada activo, acotada en -100%.",
                  },
                  {
                    label: "P&L estimado",
                    value: formatMoney(stressResult.pnlUsd, "USD", true, 0),
                    help: "Variación estimada en dólares sobre el capital inicial configurado.",
                  },
                  {
                    label: "Capital tras shock",
                    value: formatMoney(stressResult.postValue, "USD", false, 0),
                    help: "Capital estimado inmediatamente después de absorber el escenario.",
                  },
                ]}
              />
              <div className="min-w-0 overflow-x-auto">
                <DataTable
                  caption="Impacto del escenario de estrés por activo"
                  columns={stressColumns}
                  rows={stressResult.rows}
                  rowKey={(r) => r.assetId}
                />
              </div>
              <Notices items={stressResult.warnings} />
            </>
          )}
          <HowItWorks>
            En <strong>Escenarios y shocks</strong> podés elegir una plantilla macro o editar el shock de cada activo. En{" "}
            <strong>Shock condicional</strong>, dado un movimiento del disparador se estima el resto con{" "}
            <span>β = Cov(i, j) / Var(j)</span> usando la covarianza {method === "ledoit_wolf" ? "Ledoit-Wolf" : "muestral"} (aproximación lineal).
          </HowItWorks>
        </Card>
      </div>
    </div>
  );
}
