"use client";

import { useMemo, useState } from "react";
import { ArrowRight, FlaskConical, RefreshCw, X } from "lucide-react";
import { CartesianGrid, LabelList, ReferenceLine, ResponsiveContainer, Scatter, ScatterChart, Tooltip, XAxis, YAxis } from "recharts";
import {
  evaluateMarginalFit,
  MAX_FIT_CANDIDATES,
  MIN_FIT_SESSIONS,
  type MarginalFitCandidateResult,
  type MarginalFitFlag,
  type MarginalFunding,
} from "@/engine/research/marginalFit";
import { buildLinearAxis } from "@/lib/axisTicks";
import { formatDateAR, formatNumberAR } from "@/lib/format";
import { placeLabels, type LabelSide } from "@/lib/labelPlacement";
import {
  labelOf,
  resolveRangeBounds,
  specOf,
  toHundred,
  type LabSettings,
  type LabWeight,
} from "@/lib/research/lab";
import { xrayAssetMetadata } from "@/lib/research/xrayMeta";
import {
  RETRYABLE_FAILURES,
  type CovarianceMethod,
  type ResearchAssetId,
  type ResearchHistoryFailure,
  type ResearchRiskFreeInfo,
  type ResearchSeries,
} from "@/types/research";
import type { BondValuation } from "@/types/turbonos";
import { DataTableBox, PINNED_CELL, SortTh, type ColumnSort } from "../dataTable";
import { HowItWorks } from "../macro/TrendBlock";
import {
  MacroCard as Card,
  CardNote,
  ChartFrame,
  EmptyChart,
  Figures,
  GRID_PROPS,
  Legend,
  Segmented,
  SourceIssue,
  TooltipBox,
  Y_AXIS_PROPS,
  type Figure,
} from "../macro/parts";
import { OPTION_ON } from "../segmented";
import { AssetSearch } from "./AssetSearch";
import { COVARIANCE_OPTIONS } from "./ResearchRiskTab";
import { BUTTON, num, orNoData, pct, type PortfolioRun } from "./shared";
import { useResearchHistory } from "./useResearchHistory";

export interface FitBasketPreset {
  id: string;
  label: string;
  candidates: readonly ResearchAssetId[];
}

export const FIT_BASKETS: readonly FitBasketPreset[] = [
  {
    id: "diversificadores",
    label: "Diversificadores",
    candidates: [
      "yahoo:GLD",
      "yahoo:TLT",
      "yahoo:IEF",
      "yahoo:TIP",
      "yahoo:VXUS",
      "yahoo:EWZ",
      "turbonos:bonds:GD35D",
      "yahoo:YPF",
    ],
  },
  {
    id: "refugios",
    label: "Refugios y bonos",
    candidates: ["yahoo:BIL", "yahoo:SHY", "yahoo:IEF", "yahoo:TLT", "yahoo:TIP", "yahoo:LQD", "yahoo:EMB", "yahoo:GLD"],
  },
  {
    id: "globales",
    label: "Acciones globales",
    candidates: ["yahoo:SPY", "yahoo:QQQ", "yahoo:IWM", "yahoo:VXUS", "yahoo:VGK", "yahoo:EEM", "yahoo:EWZ"],
  },
  {
    id: "argentina",
    label: "Argentina USD",
    candidates: [
      "turbonos:bonds:AL30D",
      "turbonos:bonds:GD30D",
      "turbonos:bonds:GD35D",
      "yahoo:YPF",
      "yahoo:GGAL",
      "yahoo:PAM",
      "yahoo:VIST",
      "yahoo:MELI",
    ],
  },
  {
    id: "sectores",
    label: "Sectores EE.UU.",
    candidates: ["yahoo:XLK", "yahoo:XLV", "yahoo:XLE", "yahoo:XLF", "yahoo:XLP", "yahoo:XLU", "yahoo:XLI"],
  },
];

export const DEFAULT_FIT_CANDIDATES: readonly ResearchAssetId[] = FIT_BASKETS[0].candidates;

const WEIGHT_OPTIONS = [
  { value: "5", label: "5%" },
  { value: "10", label: "10%" },
  { value: "15", label: "15%" },
  { value: "20", label: "20%" },
] as const;

const FUNDING_OPTIONS = [
  { value: "pro_rata", label: "Prorratear" },
  { value: "replace", label: "Reemplazar" },
] as const;

type SortKey = "label" | "corr" | "deltaSharpe" | "deltaVol" | "deltaDd" | "deltaCagr" | "riskShare";

const FRAME_PX = { width: 76, height: 58 };
const BADGE_BASE = "inline-flex items-center rounded px-1.5 py-0.5 text-[0.6875rem] font-medium leading-tight";
const FLAG_TONE: Record<MarginalFitFlag["tone"], string> = {
  pos: "bg-[var(--signal-pos-soft)] text-[var(--signal-pos)]",
  warn: "bg-[var(--signal-warn-soft)] text-[var(--signal-warn)]",
  info: "bg-[var(--surface-muted)] text-[var(--ink-secondary)]",
};

interface FitDot {
  key: string;
  label: string;
  x: number;
  y: number;
  color: string;
  row: MarginalFitCandidateResult;
}

const sameCandidates = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((id) => b.includes(id));

function dotColorOf(row: MarginalFitCandidateResult): string {
  const raisesSharpe = row.deltaSharpe !== null && row.deltaSharpe > 0.01;
  const lowersVol = row.deltaVol !== null && row.deltaVol < -0.001;
  if (raisesSharpe && lowersVol) return "var(--signal-pos)";
  if (raisesSharpe) return "var(--data-series-1)";
  if (lowersVol) return "var(--data-series-2)";
  return "var(--ink-secondary)";
}

function signedClass(value: number | null, lowerIsBetter = false): string {
  if (value === null || Math.abs(value) < 1e-6) return "text-[var(--ink-secondary)]";
  const good = lowerIsBetter ? value < 0 : value > 0;
  return good ? "text-[var(--signal-pos)]" : "text-[var(--signal-neg)]";
}

function formatPp(deltaFraction: number | null, decimals = 1): string {
  if (deltaFraction === null) return "s/d";
  const pp = deltaFraction * 100;
  const sign = pp > 0 ? "+" : "";
  return `${sign}${formatNumberAR(pp, decimals)} pp`;
}

function formatSignedNum(value: number | null, decimals = 2): string {
  if (value === null) return "s/d";
  const sign = value > 0 ? "+" : "";
  return `${sign}${formatNumberAR(value, decimals)}`;
}

function sortValue(row: MarginalFitCandidateResult, key: SortKey): number | string | null {
  if (key === "label") return row.label;
  if (row.status !== "ok") return null;
  switch (key) {
    case "corr":
      return row.corrWithPortfolio;
    case "deltaSharpe":
      return row.deltaSharpe;
    case "deltaVol":
      return row.deltaVol;
    case "deltaDd":
      return row.deltaMaxDrawdown;
    case "deltaCagr":
      return row.deltaCagr;
    case "riskShare":
      return row.candidateRiskSharePct;
  }
}

const toPx = (v: number, [lo, hi]: [number, number], size: number) => ((v - lo) / (hi - lo || 1)) * size;

function FitScatterChart({ rows }: { rows: readonly MarginalFitCandidateResult[] }) {
  const [size, setSize] = useState({ width: 640, height: 320 });
  const dots = useMemo<FitDot[]>(
    () =>
      rows.flatMap((row) =>
        row.status === "ok" && row.corrWithPortfolio !== null && row.deltaSharpe !== null
          ? [
              {
                key: row.assetId,
                label: row.label,
                x: row.corrWithPortfolio,
                y: row.deltaSharpe,
                color: dotColorOf(row),
                row,
              },
            ]
          : []
      ),
    [rows]
  );

  if (dots.length === 0) {
    return <EmptyChart text="Ningún candidato tiene ruedas comunes y tasa sin riesgo suficientes para graficar correlación contra ΔSharpe." />;
  }

  const xs = dots.map((d) => d.x);
  const ys = [...dots.map((d) => d.y), 0];
  const xSpan = Math.max(0.2, (Math.max(...xs) - Math.min(...xs)) * 0.14);
  const ySpan = Math.max(0.05, (Math.max(...ys) - Math.min(...ys)) * 0.16);
  const xAxisRaw = buildLinearAxis(xs, { pad: xSpan, min: -1 });
  const xAxis = {
    ...xAxisRaw,
    domain: [Math.max(-1, xAxisRaw.domain[0]), Math.min(1, xAxisRaw.domain[1])] as [number, number],
    ticks: xAxisRaw.ticks.filter((t) => t >= -1 - 1e-9 && t <= 1 + 1e-9),
  };
  const yAxis = buildLinearAxis(ys, { pad: ySpan });
  const plot = { width: Math.max(120, size.width - FRAME_PX.width), height: Math.max(120, size.height - FRAME_PX.height) };
  const sides = placeLabels(
    dots.map((d) => ({
      key: d.key,
      label: d.label,
      x: toPx(d.x, xAxis.domain, plot.width),
      y: plot.height - toPx(d.y, yAxis.domain, plot.height),
    })),
    plot
  );

  return (
    <div className="flex flex-1 flex-col">
      <Legend
        items={[
          { label: "Sube Sharpe y baja vol.", color: "var(--signal-pos)", mark: "dot" },
          { label: "Sube Sharpe", color: "var(--data-series-1)", mark: "dot" },
          { label: "Baja vol.", color: "var(--data-series-2)", mark: "dot" },
          { label: "Resto", color: "var(--ink-secondary)", mark: "dot" },
        ]}
      />
      <ChartFrame label="Correlación contra la cartera frente al cambio en Sharpe al sumar cada candidato" className="min-h-72">
        <ResponsiveContainer width="100%" height="100%" onResize={(width, height) => setSize({ width, height })}>
          <ScatterChart margin={{ top: 14, right: 20, bottom: 18, left: 6 }}>
            <CartesianGrid {...GRID_PROPS} />
            <XAxis
              type="number"
              dataKey="x"
              domain={xAxis.domain}
              ticks={xAxis.ticks}
              tick={Y_AXIS_PROPS.tick}
              tickLine={false}
              axisLine={{ stroke: "var(--border-strong)" }}
              tickFormatter={(v: number) => formatNumberAR(v, 2)}
              height={32}
              label={{
                value: "Correlación con la cartera base",
                position: "insideBottom",
                offset: -8,
                style: { fontSize: "0.6875rem", fill: "var(--ink-secondary)" },
              }}
            />
            <YAxis
              {...Y_AXIS_PROPS}
              type="number"
              dataKey="y"
              domain={yAxis.domain}
              ticks={yAxis.ticks}
              tickFormatter={(v: number) => formatSignedNum(v, Math.max(1, yAxis.decimals))}
            />
            <ReferenceLine y={0} stroke="var(--border-strong)" strokeDasharray="4 4" />
            {xAxis.domain[0] < 0.5 && xAxis.domain[1] > 0.5 && (
              <ReferenceLine x={0.5} stroke="var(--border-hairline)" strokeDasharray="3 3" />
            )}
            <Tooltip
              cursor={false}
              content={({ active, payload }) => {
                const dot = active ? (payload?.[0]?.payload as FitDot | undefined) : undefined;
                if (!dot) return null;
                const r = dot.row;
                return (
                  <TooltipBox
                    title={r.label}
                    rows={[
                      { label: "Corr. cartera", value: orNoData(r.corrWithPortfolio, (v) => num(v, 2)) },
                      { label: "Corr. media pond.", value: orNoData(r.weightedAvgCorr, (v) => num(v, 2)) },
                      { label: "ΔSharpe", value: formatSignedNum(r.deltaSharpe, 2) },
                      { label: "ΔVolatilidad", value: formatPp(r.deltaVol, 1) },
                      { label: "ΔPeor caída", value: formatPp(r.deltaMaxDrawdown, 1) },
                      { label: "ΔCAGR", value: formatPp(r.deltaCagr, 1) },
                      { label: "Aporte al riesgo", value: orNoData(r.candidateRiskSharePct, (v) => `${formatNumberAR(v, 1)}%`) },
                    ]}
                    note={`${formatNumberAR(r.tradingDays, 0)} ruedas comunes${r.shortenedByCandidate ? " (acorta la muestra)" : ""}`}
                  />
                );
              }}
            />
            <Scatter
              data={dots}
              isAnimationActive={false}
              shape={(props: unknown) => {
                const { cx, cy, payload } = props as { cx?: number; cy?: number; payload?: FitDot };
                if (cx === undefined || cy === undefined || !payload) return <g />;
                return <circle cx={cx} cy={cy} r={6} fill={payload.color} stroke="var(--surface-panel)" strokeWidth={1.5} />;
              }}
            >
              {(["top", "bottom", "right", "left"] as LabelSide[]).map((side) => (
                <LabelList
                  key={side}
                  position={side}
                  offset={8}
                  valueAccessor={(entry) => {
                    const dot = (entry as { payload?: FitDot }).payload;
                    return dot && sides.get(dot.key) === side ? dot.label : "";
                  }}
                  style={{
                    fontSize: "0.6875rem",
                    fill: "var(--ink-primary)",
                    stroke: "var(--surface-panel)",
                    strokeWidth: 4,
                    paintOrder: "stroke",
                  }}
                />
              ))}
            </Scatter>
          </ScatterChart>
        </ResponsiveContainer>
      </ChartFrame>
    </div>
  );
}

export interface ResearchFitTabProps {
  active: PortfolioRun;
  valuations: readonly BondValuation[];
  labAssetIds: ReadonlySet<string>;
  seriesById: Readonly<Record<string, ResearchSeries>>;
  failedById: Readonly<Record<string, ResearchHistoryFailure>>;
  riskFree: ResearchRiskFreeInfo | null;
  settings: LabSettings;
  method: CovarianceMethod;
  onMethod: (method: CovarianceMethod) => void;
  candidates: readonly ResearchAssetId[];
  onCandidates: (next: ResearchAssetId[]) => void;
  weightPct: number;
  onWeightPct: (pct: number) => void;
  funding: MarginalFunding;
  onFunding: (funding: MarginalFunding) => void;
  canTestMerged: (mergedWeights: Readonly<Record<string, number>>) => string | null;
  canAddToActive: (candidateId: ResearchAssetId) => string | null;
  onTestMerged: (name: string, weights: LabWeight[]) => void;
  onAddToOptimizer: (candidateId: ResearchAssetId) => void;
}

export function ResearchFitTab({
  active,
  valuations,
  labAssetIds,
  seriesById,
  failedById,
  riskFree,
  settings,
  method,
  onMethod,
  candidates,
  onCandidates,
  weightPct,
  onWeightPct,
  funding,
  onFunding,
  canTestMerged,
  canAddToActive,
  onTestMerged,
  onAddToOptimizer,
}: ResearchFitTabProps) {
  const [sort, setSort] = useState<ColumnSort<SortKey>>({ key: "deltaSharpe", desc: true });

  const extraIds = useMemo(() => candidates.filter((id) => !labAssetIds.has(id)), [candidates, labAssetIds]);
  const candidateHistory = useResearchHistory(extraIds);

  const mergedSeries = useMemo<Readonly<Record<string, ResearchSeries>>>(
    () => ({ ...seriesById, ...candidateHistory.series }),
    [seriesById, candidateHistory.series]
  );
  const mergedFailed = useMemo<Readonly<Record<string, ResearchHistoryFailure>>>(
    () => ({ ...failedById, ...candidateHistory.failed }),
    [failedById, candidateHistory.failed]
  );
  const effectiveRiskFree = riskFree ?? candidateHistory.riskFree;

  const positiveHoldings = useMemo(
    () => active.portfolio.weights.filter((w) => w.pct > 0).sort((a, b) => b.pct - a.pct),
    [active.portfolio.weights]
  );
  const effectiveFunding = useMemo<MarginalFunding>(() => {
    if (funding.kind === "replace" && positiveHoldings.some((w) => w.id === funding.assetId)) return funding;
    return { kind: "pro_rata" };
  }, [funding, positiveHoldings]);

  const baseSpec = useMemo(() => specOf(active.portfolio, settings), [active.portfolio, settings]);
  const rangeBounds = useMemo(() => {
    const baseIds = positiveHoldings.map((w) => w.id);
    const baseDates = baseIds
      .map((id) => mergedSeries[id]?.dates)
      .filter((d): d is string[] => Array.isArray(d) && d.length > 0);
    if (baseDates.length === 0) return {};
    const commonSets = baseDates.map((d) => new Set(d));
    const shortest = baseDates.reduce((min, d) => (d.length < min.length ? d : min), baseDates[0]);
    const common = shortest.filter((day) => commonSets.every((s) => s.has(day))).sort();
    return resolveRangeBounds(settings, common);
  }, [positiveHoldings, mergedSeries, settings]);

  const summary = useMemo(
    () =>
      evaluateMarginalFit({
        baseSpec,
        candidates,
        addWeight: weightPct / 100,
        funding: effectiveFunding,
        seriesById: mergedSeries,
        rangeBounds,
        covarianceMethod: method,
        riskFreeAnnual: effectiveRiskFree?.annualRate ?? null,
        labelOf,
        metaOf: xrayAssetMetadata,
      }),
    [baseSpec, candidates, weightPct, effectiveFunding, mergedSeries, rangeBounds, method, effectiveRiskFree]
  );

  const sortedRows = useMemo(() => {
    const dir = sort.desc ? -1 : 1;
    return [...summary.rows].sort((a, b) => {
      const aOk = a.status === "ok" ? 0 : 1;
      const bOk = b.status === "ok" ? 0 : 1;
      if (aOk !== bOk) return aOk - bOk;
      const va = sortValue(a, sort.key);
      const vb = sortValue(b, sort.key);
      if (va === null && vb === null) return a.label.localeCompare(b.label, "es");
      if (va === null) return 1;
      if (vb === null) return -1;
      if (typeof va === "string" && typeof vb === "string") return dir * va.localeCompare(vb, "es");
      return dir * ((va as number) - (vb as number));
    });
  }, [summary.rows, sort]);

  const candidateSet = useMemo(() => new Set<string>(candidates), [candidates]);
  const failedCandidates = candidates.flatMap((id) => (mergedFailed[id] ? [mergedFailed[id]] : []));
  const canRetry = Boolean(candidateHistory.error) || failedCandidates.some((f) => RETRYABLE_FAILURES.includes(f.code));

  const baseFigures: Figure[] = summary.baseMetrics
    ? [
        { label: "Sharpe base", value: orNoData(summary.baseMetrics.sharpe, num) },
        { label: "Volatilidad anual", value: pct(summary.baseMetrics.volatility) },
        { label: "CAGR", value: pct(summary.baseMetrics.cagr, 1, true) },
        { label: "Peor caída", value: pct(summary.baseMetrics.maxDrawdown) },
        { label: "N efectivo", value: num(summary.baseEffectiveN, 1), hint: `de ${positiveHoldings.length} activos` },
        {
          label: "Ruedas base",
          value: formatNumberAR(summary.baseTradingDays, 0),
          hint: summary.baseStartDate && summary.baseEndDate ? `${formatDateAR(summary.baseStartDate)} a ${formatDateAR(summary.baseEndDate)}` : undefined,
        },
      ]
    : [];

  const fundingLabel =
    effectiveFunding.kind === "pro_rata" ? "prorrateando el resto" : `sacándolo de ${labelOf(effectiveFunding.assetId)}`;

  return (
    <div className="space-y-4">
      <Card
        id="inv-fit-controles"
        title="Qué sumar a tu cartera"
        note={`Compara el efecto de asignar ${weightPct}% a cada candidato, ${fundingLabel}, usando la misma regla de rebalanceo y costos que Backtest.`}
      >
        <div className="grid gap-4 lg:grid-cols-12">
          <div className="min-w-0 space-y-2.5 lg:col-span-7">
            <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Canastas rápidas de candidatos">
              <span className="mr-1 text-xs text-[var(--ink-muted)]">Canastas:</span>
              {FIT_BASKETS.map((basket) => {
                const isActive = sameCandidates(candidates, basket.candidates);
                return (
                  <button
                    key={basket.id}
                    type="button"
                    aria-pressed={isActive}
                    onClick={() => onCandidates([...basket.candidates])}
                    className={`min-h-8 cursor-pointer rounded-lg border px-2.5 text-xs font-medium transition-colors ${
                      isActive
                        ? `border-transparent ${OPTION_ON}`
                        : "border-[var(--border-hairline)] text-[var(--ink-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--ink-primary)]"
                    }`}
                  >
                    {basket.label}
                  </button>
                );
              })}
            </div>
            <div className="max-w-md">
              <AssetSearch
                valuations={valuations}
                taken={candidateSet}
                onAdd={(id) => {
                  if (candidates.length >= MAX_FIT_CANDIDATES || candidateSet.has(id)) return;
                  onCandidates([...candidates, id]);
                }}
              />
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {candidates.map((id) => {
                const hasSeries = Boolean(mergedSeries[id]);
                const hasError = Boolean(mergedFailed[id]);
                return (
                  <span
                    key={id}
                    className={`inline-flex min-h-8 items-center gap-1 rounded-md border pl-2.5 pr-1 text-xs ${
                      hasError
                        ? "border-[var(--signal-warn)]/40 bg-[var(--signal-warn-soft)] text-[var(--ink-primary)]"
                        : "border-[var(--border-hairline)] bg-[var(--surface-subtle)] text-[var(--ink-primary)]"
                    }`}
                  >
                    <span>{labelOf(id)}</span>
                    {!hasSeries && !hasError && candidateHistory.isLoading && (
                      <span className="motion-safe:animate-pulse text-[var(--ink-muted)]">·</span>
                    )}
                    <button
                      type="button"
                      aria-label={`Quitar ${labelOf(id)}`}
                      onClick={() => onCandidates(candidates.filter((item) => item !== id))}
                      className="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]"
                    >
                      <X aria-hidden className="h-3 w-3" />
                    </button>
                  </span>
                );
              })}
              <span className="text-xs text-[var(--ink-muted)]">
                {candidates.length}/{MAX_FIT_CANDIDATES} candidatos
              </span>
            </div>
          </div>

          <div className="flex min-w-0 flex-col gap-3 lg:col-span-5">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
              <div>
                <p className="mb-1 text-xs text-[var(--ink-secondary)]">Peso a probar</p>
                <Segmented
                  label="Peso a probar"
                  options={WEIGHT_OPTIONS}
                  value={String(weightPct) as (typeof WEIGHT_OPTIONS)[number]["value"]}
                  onChange={(v) => onWeightPct(Number(v))}
                />
              </div>
              <div>
                <p className="mb-1 text-xs text-[var(--ink-secondary)]">Covarianza</p>
                <Segmented label="Método de covarianza" options={COVARIANCE_OPTIONS} value={method} onChange={onMethod} />
              </div>
            </div>
            <div className="flex flex-wrap items-end gap-3">
              <div>
                <p className="mb-1 text-xs text-[var(--ink-secondary)]">De dónde sale</p>
                <Segmented
                  label="De dónde sale el peso"
                  options={FUNDING_OPTIONS}
                  value={effectiveFunding.kind}
                  onChange={(kind) => {
                    if (kind === "pro_rata") onFunding({ kind: "pro_rata" });
                    else if (positiveHoldings[0]) onFunding({ kind: "replace", assetId: positiveHoldings[0].id });
                  }}
                />
              </div>
              {effectiveFunding.kind === "replace" && positiveHoldings.length > 0 && (
                <label className="min-w-0 flex-1 basis-40">
                  <span className="mb-1 block text-xs text-[var(--ink-secondary)]">Sacar de</span>
                  <select
                    value={effectiveFunding.assetId}
                    onChange={(e) => onFunding({ kind: "replace", assetId: e.target.value as ResearchAssetId })}
                    className="h-9 w-full min-w-0 cursor-pointer rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-panel)] px-2 text-[0.8125rem] text-[var(--ink-primary)]"
                  >
                    {positiveHoldings.map((w) => (
                      <option key={w.id} value={w.id}>
                        {labelOf(w.id)} ({formatNumberAR(w.pct, 1)}%)
                      </option>
                    ))}
                  </select>
                </label>
              )}
            </div>
          </div>
        </div>

        {(candidateHistory.error || failedCandidates.length > 0) && (
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
            <SourceIssue
              text={
                candidateHistory.error ??
                `No llegó la historia de: ${failedCandidates.map((f) => `${labelOf(f.id)} (${f.message})`).join(" ")}`
              }
            />
            {canRetry && (
              <button type="button" onClick={candidateHistory.retry} className={BUTTON}>
                <RefreshCw aria-hidden className="h-3.5 w-3.5" />
                Reintentar
              </button>
            )}
          </div>
        )}

        {summary.warnings.length > 0 && <CardNote>{summary.warnings.join(" ")}</CardNote>}

        <HowItWorks>
          <p>
            Cada candidato se alinea por separado con la cartera base: si uno empezó a cotizar más tarde, acorta solo su propia fila y no la de los
            demás. Hacen falta al menos {MIN_FIT_SESSIONS} ruedas en común.
          </p>
          <p>
            Correlación con la cartera mide el movimiento conjunto contra los retornos diarios de tu cartera base. Correlación media pond. promedia la
            correlación del candidato contra cada activo ya en cartera según su peso.
          </p>
          <p>
            ΔPeor caída es «después − antes»: un valor positivo indica una caída menos profunda. Todo surge de retornos históricos en dólares y no es
            una recomendación de inversión.
          </p>
        </HowItWorks>
      </Card>

      {baseFigures.length > 0 && (
        <section
          aria-label="Referencia de la cartera base"
          className="@container rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-panel)] px-4 pt-3.5 pb-1 shadow-[var(--shadow-card)]"
        >
          <p className="mb-2 text-xs text-[var(--ink-secondary)]">
            Cartera base: <span className="font-medium text-[var(--ink-primary)]">{active.portfolio.name || "Sin nombre"}</span>
          </p>
          <Figures items={baseFigures} />
        </section>
      )}

      <Card
        id="inv-fit-scatter"
        title="Diversificación y mejora de Sharpe"
        note="Más a la izquierda es menos correlación con tu cartera; arriba del cero es mayor Sharpe histórico en el tramo común de cada par."
      >
        <FitScatterChart rows={summary.rows} />
      </Card>

      <Card
        id="inv-fit-tabla"
        title="Impacto por candidato"
        note={`Mostrando ${summary.rows.length} ${summary.rows.length === 1 ? "candidato" : "candidatos"}. Tocá un encabezado para ordenar.`}
      >
        {summary.rows.length === 0 ? (
          <EmptyChart text="Agregá al menos un candidato o elegí una canasta rápida arriba." />
        ) : (
          <DataTableBox>
            <table className="w-full min-w-[60rem] border-collapse text-[0.8125rem]">
              <caption className="sr-only">Impacto marginal de sumar cada candidato a la cartera base</caption>
              <thead className="text-[0.6875rem] font-medium text-[var(--ink-secondary)]">
                <tr>
                  <SortTh column="label" sort={sort} onSort={setSort} align="left" ascendingFirst pinned className="px-2 py-2">
                    Candidato
                  </SortTh>
                  <SortTh column="corr" sort={sort} onSort={setSort} ascendingFirst title="Correlación contra la cartera base">
                    Corr.
                  </SortTh>
                  <SortTh column="deltaSharpe" sort={sort} onSort={setSort} title="Cambio en Sharpe (después − antes)">
                    ΔSharpe
                  </SortTh>
                  <SortTh column="deltaVol" sort={sort} onSort={setSort} ascendingFirst title="Cambio en volatilidad anual (pp)">
                    ΔVol
                  </SortTh>
                  <SortTh column="deltaDd" sort={sort} onSort={setSort} title="Cambio en peor caída (pp; positivo mejora)">
                    ΔCaída
                  </SortTh>
                  <SortTh column="deltaCagr" sort={sort} onSort={setSort} title="Cambio en CAGR (pp)">
                    ΔCAGR
                  </SortTh>
                  <SortTh column="riskShare" sort={sort} onSort={setSort} title="Aporte del candidato a la volatilidad total resultante">
                    Riesgo %
                  </SortTh>
                  <th scope="col" className="px-2 py-2 text-left uppercase tracking-wider">
                    Exposición
                  </th>
                  <th scope="col" className="px-2 py-2 text-right uppercase tracking-wider">
                    Acción
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-hairline)]">
                {sortedRows.map((row) => {
                  const hasHistory = row.status !== "missing_series" && row.status !== "insufficient_history";
                  const testBlocked = row.status === "ok" ? canTestMerged(row.mergedWeights) : "Sin historia suficiente";
                  const addBlocked = hasHistory ? canAddToActive(row.assetId) : "Sin historia suficiente";
                  const isPending = row.status === "missing_series" && candidateHistory.isLoading && !mergedFailed[row.assetId];
                  const mergedLabWeights = toHundred(
                    Object.entries(row.mergedWeights).map(([id, w]) => ({ id: id as ResearchAssetId, pct: w * 100 }))
                  );
                  return (
                    <tr key={row.assetId} className="group hover:bg-[var(--surface-hover)]">
                      <th scope="row" className={`${PINNED_CELL} px-2 py-2.5 text-left align-top font-normal`}>
                        <div className="font-medium text-[var(--ink-primary)]">{row.label}</div>
                        <div className="mt-0.5 text-xs text-[var(--ink-secondary)]">
                          {row.status === "ok" ? (
                            <>
                              {formatNumberAR(row.tradingDays, 0)} r.
                              {row.alreadyHeldWeightPct > 0.05 && ` · ${formatNumberAR(row.alreadyHeldWeightPct, 1)}% → ${formatNumberAR(row.finalCandidateWeightPct, 1)}%`}
                            </>
                          ) : isPending ? (
                            "Bajando serie…"
                          ) : (
                            row.reason
                          )}
                        </div>
                        {row.flags.length > 0 && (
                          <div className="mt-1 flex flex-wrap gap-1">
                            {row.flags.map((flag) => (
                              <span key={flag.id} className={`${BADGE_BASE} ${FLAG_TONE[flag.tone]}`}>
                                {flag.label}
                              </span>
                            ))}
                          </div>
                        )}
                      </th>
                      <td className="whitespace-nowrap px-2 py-2.5 text-right align-top font-mono tabular-nums text-[var(--ink-primary)]">
                        {row.status === "ok" ? orNoData(row.corrWithPortfolio, (v) => num(v, 2)) : "—"}
                        {row.status === "ok" && row.weightedAvgCorr !== null && (
                          <span className="block whitespace-nowrap text-xs text-[var(--ink-muted)]" title="Correlación media ponderada">
                            m. {num(row.weightedAvgCorr, 2)}
                          </span>
                        )}
                      </td>
                      <td className={`whitespace-nowrap px-2 py-2.5 text-right align-top font-mono font-medium tabular-nums ${signedClass(row.deltaSharpe)}`}>
                        {row.status === "ok" ? formatSignedNum(row.deltaSharpe, 2) : "—"}
                      </td>
                      <td className={`whitespace-nowrap px-2 py-2.5 text-right align-top font-mono tabular-nums ${signedClass(row.deltaVol, true)}`}>
                        {row.status === "ok" ? formatPp(row.deltaVol, 1) : "—"}
                      </td>
                      <td className={`whitespace-nowrap px-2 py-2.5 text-right align-top font-mono tabular-nums ${signedClass(row.deltaMaxDrawdown)}`}>
                        {row.status === "ok" ? formatPp(row.deltaMaxDrawdown, 1) : "—"}
                      </td>
                      <td className={`whitespace-nowrap px-2 py-2.5 text-right align-top font-mono tabular-nums ${signedClass(row.deltaCagr)}`}>
                        {row.status === "ok" ? formatPp(row.deltaCagr, 1) : "—"}
                      </td>
                      <td className="whitespace-nowrap px-2 py-2.5 text-right align-top font-mono tabular-nums text-[var(--ink-primary)]">
                        {row.status === "ok" ? orNoData(row.candidateRiskSharePct, (v) => `${formatNumberAR(v, 1)}%`) : "—"}
                      </td>
                      <td className="px-2 py-2.5 align-top text-xs text-[var(--ink-secondary)]">
                        {row.groupLabel && row.groupWeightBeforePct !== null && row.groupWeightAfterPct !== null ? (
                          <div className="tabular-nums">
                            {row.groupLabel}: {formatNumberAR(row.groupWeightBeforePct, 0)}% →{" "}
                            <span className="text-[var(--ink-primary)]">{formatNumberAR(row.groupWeightAfterPct, 0)}%</span>
                          </div>
                        ) : (
                          <span>Sin clasificar</span>
                        )}
                        {row.sharesEconomicGroup && row.economicGroup && row.economicGroupBeforePct !== null && row.economicGroupAfterPct !== null && (
                          <div className="mt-0.5 tabular-nums text-[var(--signal-warn)]">
                            {row.economicGroup}: {formatNumberAR(row.economicGroupBeforePct, 0)}% → {formatNumberAR(row.economicGroupAfterPct, 0)}%
                          </div>
                        )}
                        {row.deltaEffectiveN !== null && (
                          <div className="mt-0.5 tabular-nums text-[var(--ink-muted)]">
                            ΔN ef. {formatSignedNum(row.deltaEffectiveN, 2)}
                          </div>
                        )}
                      </td>
                      <td className="px-2 py-2.5 text-right align-top">
                        <div className="inline-flex flex-wrap justify-end gap-1.5">
                          <button
                            type="button"
                            disabled={testBlocked !== null}
                            title={testBlocked ?? `Probar cartera resultante (+${formatNumberAR(row.effectiveAddWeightPct, 1)}% ${row.label}) en Backtest`}
                            onClick={() => onTestMerged(`${active.portfolio.name || "Cartera"} + ${row.label}`, mergedLabWeights)}
                            className="inline-flex min-h-8 cursor-pointer items-center gap-1 rounded-md border border-[var(--border-strong)] px-2 text-xs font-medium text-[var(--ink-primary)] hover:bg-[var(--surface-subtle)] disabled:cursor-not-allowed disabled:opacity-45"
                          >
                            <ArrowRight aria-hidden className="h-3 w-3" />
                            Probar
                          </button>
                          <button
                            type="button"
                            disabled={addBlocked !== null}
                            title={addBlocked ?? `Sumar ${row.label} con 0% a la cartera activa y abrir Optimización`}
                            onClick={() => onAddToOptimizer(row.assetId)}
                            className="inline-flex min-h-8 cursor-pointer items-center gap-1 rounded-md border border-[var(--border-hairline)] px-2 text-xs font-medium text-[var(--ink-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--ink-primary)] disabled:cursor-not-allowed disabled:opacity-45"
                          >
                            <FlaskConical aria-hidden className="h-3 w-3" />
                            Optimizar
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </DataTableBox>
        )}
      </Card>
    </div>
  );
}
