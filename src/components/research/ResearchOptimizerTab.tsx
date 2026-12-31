"use client";

import { useDeferredValue, useMemo, useState } from "react";
import { FlaskConical } from "lucide-react";
import { CartesianGrid, LabelList, ResponsiveContainer, Scatter, ScatterChart, Tooltip, XAxis, YAxis } from "recharts";
import { buildCapitalMarketLine, cmlMixPoint, evaluateManualPortfolio, type CmlResult } from "@/engine/research/cml";
import { optimizePortfolios } from "@/engine/research/optimizer";
import { buildLinearAxis } from "@/lib/axisTicks";
import { formatNumberAR } from "@/lib/format";
import { placeLabels, type LabelSide } from "@/lib/labelPlacement";
import { groupOf, GROUPS, labelOf, totalPct, type GroupId, type LabWeight } from "@/lib/research/lab";
import type {
  CovarianceMethod,
  ExpectedReturnMode,
  ExpectedReturnSource,
  OptimizationResult,
  OptimizedPortfolio,
  OptimizedPortfolioKind,
} from "@/types/research";
import { HowItWorks } from "../macro/parts";
import { NumericInput } from "../NumericInput";
import { Card, ChartFrame, DataTable, EmptyChart, Figures, GRID_PROPS, Legend, Segmented, TableToggle, TooltipBox, Y_AXIS_PROPS, type DataColumn, type Figure } from "../portfolio/ui";
import { COVARIANCE_OPTIONS } from "./ResearchRiskTab";
import { BUTTON, Field, Notices, num, NUMBER_FIELD, orNoData, pct, type ResearchTabProps } from "./shared";

export interface OptimizerSettings {
  /** En puntos porcentuales. */
  minPct: number;
  maxPct: number;
  /** Tope de cada grupo. Sin valor: sin tope. */
  groupPct: Partial<Record<GroupId, number>>;
  mode: ExpectedReturnMode;
  /** Retornos anuales cargados a mano, en puntos porcentuales y por activo. */
  customPct: Record<string, number>;
}

export const DEFAULT_OPTIMIZER: OptimizerSettings = { minPct: 0, maxPct: 100, groupPct: {}, mode: "historical", customPct: {} };

const MODES: ReadonlyArray<{ value: ExpectedReturnMode; label: string }> = [
  { value: "historical", label: "Histórico" },
  { value: "hybrid_tir", label: "Híbrido TIR" },
  { value: "custom", label: "Editable" },
];

const MODE_NOTE: Record<ExpectedReturnMode, string> = {
  historical: "El retorno compuesto anual histórico de la muestra. Lo que rindió no es lo que va a rendir.",
  hybrid_tir: "Para los bonos y ONs argentinos en dólares, la TIR de hoy. Para el resto, el retorno compuesto histórico.",
  custom: "Los que cargues en la tabla de abajo. Arranca con el retorno compuesto histórico.",
};

const SOURCE_LABEL: Record<ExpectedReturnSource, string> = { historical: "Histórico", tir: "TIR de hoy", custom: "Cargado" };

export const KINDS: ReadonlyArray<{ kind: OptimizedPortfolioKind; name: string; short: string; note: string }> = [
  { kind: "max_sharpe", name: "Máximo Sharpe", short: "Máx.\u00a0Sharpe", note: "El mayor retorno esperado por unidad de riesgo. Es la más sensible a los retornos que se suponen." },
  { kind: "gmv", name: "Mínima varianza (GMV)", short: "GMV", note: "La de menor volatilidad. No usa los retornos esperados." },
  { kind: "erc", name: "Riesgo parejo (ERC)", short: "ERC", note: "Todos los activos aportan lo mismo al riesgo. No usa los retornos esperados." },
  { kind: "hrp", name: "Paridad jerárquica (HRP)", short: "HRP", note: "Agrupa los activos parecidos y reparte el riesgo entre grupos. No usa los retornos esperados." },
];

const OPTIMAL_COLOR = "var(--ink-primary)";
const ASSET_COLOR = "var(--ink-muted)";
/** Lo que ocupan los ejes y los márgenes del mapa. */
const FRAME_PX = { width: 77, height: 60 };
const MIN_SHOWN = 0.0005;

interface Dot {
  key: string;
  label: string;
  /** En porcentaje. */
  x: number;
  y: number;
  detail?: string;
}

const toPx = (v: number, [lo, hi]: [number, number], size: number) => ((v - lo) / (hi - lo)) * size;

const CML_COLOR = "var(--data-series-2)";
const SIM_COLOR = "var(--brand-accent)";

function RiskReturnChart({
  result,
  current,
  cml,
  simulationDot,
  mixDot,
}: {
  result: OptimizationResult;
  current: { dot: Dot; color: string } | null;
  cml: CmlResult | null;
  simulationDot: Dot | null;
  mixDot: Dot | null;
}) {
  const [size, setSize] = useState({ width: 640, height: 340 });
  const optimal = KINDS.flatMap(({ kind, short, name }): Dot[] => {
    const p = result.portfolios[kind];
    return p ? [{ key: kind, label: short, x: p.volatility * 100, y: p.expectedReturn * 100, detail: name }] : [];
  });
  const assets = result.assetIds.map(
    (id, i): Dot => ({ key: id, label: labelOf(id), x: (result.covariance?.volatilities[i] ?? 0) * 100, y: result.expectedReturns[i].value * 100 })
  );
  const frontier = result.frontier.map((p, i): Dot => ({ key: `f${i}`, label: "", x: p.volatility * 100, y: p.expectedReturn * 100, detail: "Frontera eficiente" }));
  const cmlLine = cml
    ? cml.points.map((p, i): Dot => ({
        key: `cml${i}`,
        label: "",
        x: p.volatility * 100,
        y: p.expectedReturn * 100,
        detail: "Línea del Mercado de Capitales (CML)",
      }))
    : [];
  const rfDot: Dot | null = cml
    ? { key: "rf", label: "Sin\u00a0riesgo", x: 0, y: cml.riskFreeAnnual * 100, detail: "Tasa sin riesgo" }
    : null;

  // Las carteras eligen lugar primero: si una etiqueta no entra, que sea la de un activo.
  const labelled = [
    ...optimal,
    ...(current ? [current.dot] : []),
    ...(simulationDot ? [simulationDot] : []),
    ...(mixDot ? [mixDot] : []),
    ...(rfDot ? [rfDot] : []),
    ...assets,
  ];
  const all = [...labelled, ...frontier];
  const spread = (values: number[]) => (Math.max(...values) - Math.min(...values) || 1) * 0.08;
  const xs = all.map((d) => d.x);
  const ys = all.map((d) => d.y);
  const xAxis = buildLinearAxis(xs, { pad: spread(xs), min: 0 });
  const yAxis = buildLinearAxis(ys, { pad: spread(ys) });
  const plot = { width: size.width - FRAME_PX.width, height: size.height - FRAME_PX.height };
  const sides = placeLabels(
    labelled.map((d) => ({ key: d.key, label: d.label, x: toPx(d.x, xAxis.domain, plot.width), y: plot.height - toPx(d.y, yAxis.domain, plot.height) })),
    plot
  );
  const labelsAt = (dots: readonly Dot[], fill: string) =>
    (["top", "bottom", "right", "left"] as LabelSide[]).map((side) => (
      <LabelList
        key={side}
        position={side}
        offset={7}
        valueAccessor={(entry) => {
          const dot = (entry as { payload?: Dot }).payload;
          return dot && sides.get(dot.key) === side && dots.includes(dot) ? dot.label : "";
        }}
        // El borde del color del fondo separa el texto de la frontera, que le pasa por atrás.
        style={{ fontSize: "0.6875rem", fill, stroke: "var(--surface-panel)", strokeWidth: 4, paintOrder: "stroke" }}
      />
    ));

  return (
    <ChartFrame label="Riesgo contra retorno esperado de cada activo, cada cartera, la frontera eficiente y la línea del mercado de capitales" className="min-h-80">
      <ResponsiveContainer width="100%" height="100%" onResize={(width, height) => setSize({ width, height })}>
        <ScatterChart margin={{ top: 12, right: 18, bottom: 16, left: 8 }}>
          <CartesianGrid {...GRID_PROPS} />
          <XAxis
            type="number"
            dataKey="x"
            domain={xAxis.domain}
            ticks={xAxis.ticks}
            tick={Y_AXIS_PROPS.tick}
            tickLine={false}
            axisLine={{ stroke: "var(--border-strong)" }}
            tickFormatter={(v: number) => `${formatNumberAR(v, xAxis.decimals)}%`}
            height={32}
            label={{ value: "Volatilidad anual", position: "insideBottom", offset: -8, style: { fontSize: "0.6875rem", fill: "var(--ink-secondary)" } }}
          />
          <YAxis
            {...Y_AXIS_PROPS}
            type="number"
            dataKey="y"
            domain={yAxis.domain}
            ticks={yAxis.ticks}
            tickFormatter={(v: number) => `${formatNumberAR(v, yAxis.decimals)}%`}
          />
          <Tooltip
            cursor={false}
            content={({ active, payload }) => {
              const dot = active ? (payload?.[0]?.payload as Dot | undefined) : undefined;
              if (!dot) return null;
              return (
                <TooltipBox
                  title={dot.detail ?? dot.label}
                  rows={[
                    { label: "Retorno esperado", value: `${num(dot.y, 1)}%` },
                    { label: "Volatilidad", value: `${num(dot.x, 1)}%` },
                  ]}
                />
              );
            }}
          />
          {cmlLine.length === 2 && (
            <Scatter
              data={cmlLine}
              line={{ stroke: CML_COLOR, strokeWidth: 1.75, strokeDasharray: "5 4" }}
              shape={() => <g />}
              isAnimationActive={false}
            />
          )}
          <Scatter data={frontier} line={{ stroke: "var(--data-series-1)", strokeWidth: 2 }} shape={() => <g />} isAnimationActive={false} />
          <Scatter data={assets} fill={ASSET_COLOR} stroke="var(--surface-panel)" strokeWidth={2} isAnimationActive={false}>
            {labelsAt(assets, "var(--ink-secondary)")}
          </Scatter>
          {rfDot && (
            <Scatter data={[rfDot]} fill={CML_COLOR} stroke="var(--surface-panel)" strokeWidth={2} isAnimationActive={false}>
              {labelsAt([rfDot], "var(--ink-secondary)")}
            </Scatter>
          )}
          {current && (
            <Scatter data={[current.dot]} fill={current.color} stroke="var(--surface-panel)" strokeWidth={2} shape="square" isAnimationActive={false}>
              {labelsAt([current.dot], "var(--ink-primary)")}
            </Scatter>
          )}
          {mixDot && (
            <Scatter data={[mixDot]} fill={CML_COLOR} stroke="var(--surface-panel)" strokeWidth={2} shape="triangle" isAnimationActive={false}>
              {labelsAt([mixDot], "var(--ink-primary)")}
            </Scatter>
          )}
          {simulationDot && (
            <Scatter data={[simulationDot]} fill={SIM_COLOR} stroke="var(--surface-panel)" strokeWidth={2} shape="circle" isAnimationActive={false}>
              {labelsAt([simulationDot], "var(--ink-primary)")}
            </Scatter>
          )}
          <Scatter data={optimal} fill={OPTIMAL_COLOR} stroke="var(--surface-panel)" strokeWidth={2} shape="diamond" isAnimationActive={false}>
            {labelsAt(optimal, "var(--ink-primary)")}
          </Scatter>
        </ScatterChart>
      </ResponsiveContainer>
    </ChartFrame>
  );
}

function PortfolioCard({
  name,
  note,
  portfolio,
  result,
  onTest,
  onWalkForward,
  blocked,
}: {
  name: string;
  note: string;
  portfolio: OptimizedPortfolio | null;
  result: OptimizationResult;
  onTest: () => void;
  onWalkForward: () => void;
  blocked: boolean;
}) {
  const rows = portfolio
    ? result.assetIds
        .map((id, i) => ({ id, weight: portfolio.weights[i] }))
        .filter((r) => r.weight >= MIN_SHOWN)
        .sort((a, b) => b.weight - a.weight)
    : [];
  return (
    <section aria-label={name} className="flex min-w-0 flex-col rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-subtle)] p-3">
      <h4 className="text-[0.8125rem] font-semibold text-[var(--ink-primary)]">{name}</h4>
      <p className="mt-0.5 text-xs leading-snug text-[var(--ink-secondary)]">{note}</p>
      {portfolio ? (
        <>
          <dl className="mt-2.5 grid grid-cols-2 gap-x-3 gap-y-1 text-[0.8125rem]">
            {(
              [
                ["Retorno esperado", pct(portfolio.expectedReturn)],
                ["Volatilidad", pct(portfolio.volatility)],
                ["Sharpe esperado", orNoData(portfolio.sharpe, num)],
                ["Diversification R.", num(portfolio.risk.diversificationRatio)],
              ] as const
            ).map(([label, value]) => (
              <div key={label}>
                <dt className="text-xs text-[var(--ink-secondary)]">{label}</dt>
                <dd className="font-mono tabular-nums text-[var(--ink-primary)]">{value}</dd>
              </div>
            ))}
          </dl>
          <ul className="mb-3 mt-2.5 space-y-1.5">
            {rows.map((r) => (
              <li key={r.id} className="grid grid-cols-[4.75rem_1fr_3.25rem] items-center gap-2 text-xs">
                <span className="truncate text-[var(--ink-primary)]" title={labelOf(r.id)}>
                  {labelOf(r.id)}
                </span>
                <span aria-hidden className="h-2">
                  <span className="block h-full rounded-r-[4px] bg-[var(--data-series-1)]" style={{ width: `${r.weight * 100}%` }} />
                </span>
                <span className="text-right font-mono tabular-nums text-[var(--ink-primary)]">{pct(r.weight)}</span>
              </li>
            ))}
          </ul>
          <Notices items={portfolio.warnings} />
          <div className="mt-auto flex flex-col gap-1.5">
            <button type="button" onClick={onTest} disabled={blocked} className={BUTTON}>
              <FlaskConical aria-hidden className="h-4 w-4" />
              Probar en Backtest
            </button>
            <button type="button" onClick={onWalkForward} className="min-h-8 cursor-pointer rounded-lg border border-[var(--border-hairline)] px-3 text-xs font-medium text-[var(--ink-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--ink-primary)]">
              Validar Walk-Forward
            </button>
          </div>
        </>
      ) : (
        <p className="mt-3 text-[0.8125rem] text-[var(--ink-secondary)]">No se pudo calcular con estos datos.</p>
      )}
    </section>
  );
}

export function ResearchOptimizerTab({
  active,
  activeDataset,
  riskFree,
  isLoading,
  method,
  onMethod,
  settings,
  onSettings,
  yieldByAsset,
  canTest,
  onTest,
  onWalkForward,
}: ResearchTabProps & {
  method: CovarianceMethod;
  onMethod: (method: CovarianceMethod) => void;
  settings: OptimizerSettings;
  onSettings: (settings: OptimizerSettings) => void;
  yieldByAsset: Readonly<Record<string, number>>;
  /** false: las tres carteras están ocupadas y ninguna es de una optimización anterior. */
  canTest: boolean;
  onTest: (name: string, weights: LabWeight[]) => void;
  onWalkForward: (kind: OptimizedPortfolioKind) => void;
}) {
  const [asTable, setAsTable] = useState(false);
  const [draft, setDraft] = useState<{ key: string; raw: Record<string, number> } | null>(null);
  const [cmlMixState, setCmlMixState] = useState<{ key: string; riskyPct: number } | null>(null);
  // Optimizar tarda una décima de segundo: que no trabe lo que se escribe.
  const input = useDeferredValue(settings);
  const result = useMemo(() => {
    if (!activeDataset || activeDataset.assetIds.length < 2) return null;
    return optimizePortfolios({
      dataset: activeDataset,
      constraints: {
        minWeight: input.minPct / 100,
        maxWeight: input.maxPct / 100,
        maxWeightByAsset: {},
        groupCaps: GROUPS.flatMap((g) => {
          const cap = input.groupPct[g.id];
          const assetIds = activeDataset.assetIds.filter((id) => groupOf(id) === g.id);
          return cap === undefined || assetIds.length === 0 ? [] : [{ name: g.label, assetIds, maxWeight: cap / 100 }];
        }),
        covarianceMethod: method,
        expectedReturnMode: input.mode,
      },
      riskFreeAnnual: riskFree?.annualRate ?? null,
      yieldByAsset,
      customReturnByAsset: Object.fromEntries(Object.entries(input.customPct).map(([id, v]) => [id, v / 100])),
    });
  }, [activeDataset, input, method, riskFree, yieldByAsset]);

  if (!result) {
    return (
      <Card id="inv-optimizacion" title="Optimización" note={active.portfolio.name}>
        <EmptyChart
          text={
            active.portfolio.weights.length < 2
              ? "Hacen falta al menos dos activos en la cartera elegida."
              : isLoading
                ? "Bajando la historia de precios…"
                : (active.problem ?? "No hay historia suficiente.")
          }
        />
      </Card>
    );
  }

  const { assetIds, covariance, expectedReturns } = result;
  const assetKey = assetIds.join(",");
  const present = GROUPS.filter((g) => assetIds.some((id) => groupOf(id) === g.id));
  const ungrouped = assetIds.filter((id) => groupOf(id) === null);
  const total = totalPct(active.portfolio.weights);
  const share = assetIds.map((id) => (active.portfolio.weights.find((w) => w.id === id)?.pct ?? 0) / (total > 0 ? total : 1));
  const baseRaw = Object.fromEntries(assetIds.map((id, i) => [id, total > 0 ? share[i] * 100 : 100 / assetIds.length]));
  const hasDraft = draft !== null && draft.key === assetKey;
  const effectiveRawMap = hasDraft ? draft.raw : baseRaw;
  const effectiveRaw = assetIds.map((id) => effectiveRawMap[id] ?? 0);
  const cmlRiskyPct = cmlMixState !== null && cmlMixState.key === assetKey ? cmlMixState.riskyPct : 100;

  const currentMetrics =
    covariance && total > 0 && expectedReturns.length > 0
      ? evaluateManualPortfolio({
          assetIds,
          rawWeights: share,
          expectedReturns,
          covariance,
          riskFreeAnnual: riskFree?.annualRate ?? null,
        })
      : null;
  const current = currentMetrics
    ? {
        color: active.color,
        dot: {
          key: "actual",
          label: "Tu\u00a0cartera",
          detail: active.portfolio.name,
          x: currentMetrics.volatility * 100,
          y: currentMetrics.expectedReturn * 100,
        },
      }
    : null;

  const manualMetrics =
    covariance && expectedReturns.length > 0
      ? evaluateManualPortfolio({
          assetIds,
          rawWeights: effectiveRaw,
          expectedReturns,
          covariance,
          riskFreeAnnual: riskFree?.annualRate ?? null,
        })
      : null;

  const hasManualDiff =
    hasDraft &&
    manualMetrics !== null &&
    currentMetrics !== null &&
    manualMetrics.normalizedWeights.some((w, i) => Math.abs(w - currentMetrics.normalizedWeights[i]) > 0.002);

  const naturalMaxVol = Math.max(
    ...(covariance?.volatilities ?? [0.2]),
    ...result.frontier.map((p) => p.volatility),
    currentMetrics?.volatility ?? 0,
    manualMetrics?.volatility ?? 0
  );
  const cml = result.feasible
    ? buildCapitalMarketLine({
        maxSharpe: result.portfolios.max_sharpe,
        riskFreeAnnual: riskFree?.annualRate ?? null,
        maxVolatility: naturalMaxVol * 1.05,
      })
    : null;
  const cmlMix = cml ? cmlMixPoint(cml, cmlRiskyPct / 100) : null;

  const simulationDot: Dot | null =
    hasManualDiff && manualMetrics
      ? {
          key: "sim",
          label: "Simulación",
          detail: "Simulación manual (sliders)",
          x: manualMetrics.volatility * 100,
          y: manualMetrics.expectedReturn * 100,
        }
      : null;

  const mixDot: Dot | null =
    cmlMix && cmlRiskyPct < 100
      ? {
          key: "cml-mix",
          label: `CML\u00a0${Math.round(cmlRiskyPct)}%`,
          detail: `${Math.round(cmlRiskyPct)}% Máx. Sharpe + ${Math.round(100 - cmlRiskyPct)}% sin riesgo`,
          x: cmlMix.volatility * 100,
          y: cmlMix.expectedReturn * 100,
        }
      : null;

  const loadWeights = (weights: readonly number[]) => {
    setDraft({
      key: assetKey,
      raw: Object.fromEntries(assetIds.map((id, i) => [id, Number(((weights[i] ?? 0) * 100).toFixed(1))])),
    });
  };

  const simFigures: Figure[] = manualMetrics
    ? [
        {
          label: "Retorno esperado",
          value: pct(manualMetrics.expectedReturn),
          hint:
            hasManualDiff && currentMetrics
              ? `vs. tu cartera: ${pct(manualMetrics.expectedReturn - currentMetrics.expectedReturn, 1, true)}`
              : "igual a tu cartera",
        },
        {
          label: "Volatilidad anual",
          value: pct(manualMetrics.volatility),
          hint:
            hasManualDiff && currentMetrics
              ? `vs. tu cartera: ${pct(manualMetrics.volatility - currentMetrics.volatility, 1, true)}`
              : undefined,
        },
        {
          label: "Sharpe esperado",
          value: orNoData(manualMetrics.sharpe, num),
          hint: riskFree ? `rf ${pct(riskFree.annualRate, 2)}` : "sin tasa sin riesgo",
        },
        {
          label: "VaR 95% param. (1d)",
          value: pct(manualMetrics.parametricVar95Daily, 2),
          hint: `Div. ratio: ${orNoData(manualMetrics.diversificationRatio, num)}`,
        },
      ]
    : [];

  type AssetRow = { id: (typeof assetIds)[number]; i: number };
  const columns: DataColumn<AssetRow>[] = [
    { key: "asset", header: "Activo", align: "left", cell: (r) => labelOf(r.id) },
    { key: "vol", header: "Volatilidad", cell: (r) => pct(covariance?.volatilities[r.i] ?? null) },
    {
      key: "ret",
      header: "Retorno esperado",
      cell: (r) =>
        settings.mode === "custom" ? (
          <span className="ml-auto block w-24">
            <NumericInput
              // Lo que no se cargó, el motor lo completa con la media histórica.
              value={settings.customPct[r.id] ?? (expectedReturns[r.i] ? expectedReturns[r.i].value * 100 : undefined)}
              onChange={(v) => v !== undefined && onSettings({ ...settings, customPct: { ...settings.customPct, [r.id]: v } })}
              min={-100}
              max={500}
              decimals={1}
              comma
              suffix="%"
              ariaLabel={`Retorno esperado de ${labelOf(r.id)}`}
              className={`${NUMBER_FIELD} pr-7 text-right`}
            />
          </span>
        ) : (
          pct(expectedReturns[r.i]?.value ?? null)
        ),
    },
    { key: "source", header: "De dónde sale", cell: (r) => <span className="font-sans">{SOURCE_LABEL[expectedReturns[r.i]?.source ?? "historical"]}</span> },
  ];
  const frontierColumns: DataColumn<OptimizationResult["frontier"][number]>[] = [
    { key: "vol", header: "Volatilidad", align: "left", cell: (p) => <span className="font-mono tabular-nums">{pct(p.volatility, 2)}</span> },
    { key: "ret", header: "Retorno esperado", cell: (p) => pct(p.expectedReturn, 2) },
    { key: "sharpe", header: "Sharpe", cell: (p) => orNoData(p.sharpe, num) },
  ];

  return (
    <div className="@container">
      <div className="grid gap-3 @5xl:grid-cols-12">
        <Card
          id="inv-supuestos"
          className="@container @5xl:col-span-5"
          title="Límites y supuestos"
          note={`Reparte entre los ${assetIds.length} activos de ${active.portfolio.name || "la cartera elegida"}, sin ventas en corto.`}
        >
          <div className="grid grid-cols-2 gap-3">
            <Field label="Mínimo por activo">
              <NumericInput
                value={settings.minPct}
                onChange={(v) => v !== undefined && onSettings({ ...settings, minPct: v })}
                min={0}
                max={100}
                comma
                suffix="%"
                className={NUMBER_FIELD}
              />
            </Field>
            <Field label="Máximo por activo">
              <NumericInput
                value={settings.maxPct}
                onChange={(v) => v !== undefined && onSettings({ ...settings, maxPct: v })}
                min={0}
                max={100}
                comma
                suffix="%"
                className={NUMBER_FIELD}
              />
            </Field>
            {present.map((g) => (
              <Field key={g.id} label={`Tope para ${g.label.toLowerCase().replace("argentina", "Argentina")}`}>
                <NumericInput
                  value={settings.groupPct[g.id]}
                  onChange={(v) => onSettings({ ...settings, groupPct: { ...settings.groupPct, [g.id]: v } })}
                  allowEmpty
                  placeholder="Sin tope"
                  min={0}
                  max={100}
                  comma
                  suffix="%"
                  className={NUMBER_FIELD}
                />
              </Field>
            ))}
          </div>
          {ungrouped.length > 0 && (
            <p className="mt-2 text-xs leading-snug text-[var(--ink-secondary)]">
              {ungrouped.map(labelOf).join(", ")}: sin grupo conocido, no {ungrouped.length === 1 ? "entra" : "entran"} en ningún tope.
            </p>
          )}
          <div className="mt-3 flex flex-wrap gap-3">
            <div>
              <p className="mb-1 text-xs text-[var(--ink-secondary)]">Covarianza</p>
              <Segmented label="Covarianza" value={method} onChange={onMethod} options={COVARIANCE_OPTIONS} />
            </div>
            <div>
              <p className="mb-1 text-xs text-[var(--ink-secondary)]">Retorno esperado</p>
              <Segmented label="Retorno esperado" value={settings.mode} onChange={(mode) => onSettings({ ...settings, mode })} options={MODES} />
            </div>
          </div>
          <HowItWorks>{MODE_NOTE[settings.mode]}</HowItWorks>
          <div tabIndex={0} role="region" aria-label="Volatilidad y retorno esperado de cada activo" className="mt-3 overflow-x-auto">
            <div className="min-w-[28rem]">
              <DataTable caption="Volatilidad y retorno esperado de cada activo" columns={columns} rows={assetIds.map((id, i) => ({ id, i }))} rowKey={(r) => r.id} />
            </div>
          </div>
          <Notices items={result.warnings} />
        </Card>

        <Card
          id="inv-frontera"
          className="@5xl:col-span-7"
          title="Riesgo contra retorno"
          note="La frontera eficiente es el mayor retorno esperado para cada nivel de riesgo, con tus límites."
        >
          {!result.feasible ? (
            <EmptyChart text={result.infeasibleReason ?? "No hay solución con estos límites."} />
          ) : (
            <>
              <Legend
                items={[
                  { label: "Frontera eficiente", color: "var(--data-series-1)", mark: "line" },
                  ...(cml ? [{ label: "Línea del mercado (CML)", color: CML_COLOR, mark: "line" as const }] : []),
                  { label: "Carteras optimizadas", color: OPTIMAL_COLOR, mark: "diamond" },
                  ...(current ? [{ label: active.portfolio.name || "Tu cartera", color: active.color, mark: "bar" as const }] : []),
                  ...(simulationDot ? [{ label: "Simulación", color: SIM_COLOR, mark: "dot" as const }] : []),
                  { label: "Activos", color: ASSET_COLOR, mark: "dot" },
                ]}
              />
              {asTable ? (
                <DataTable caption="Puntos de la frontera eficiente" columns={frontierColumns} rows={result.frontier} rowKey={(p) => `${p.volatility}-${p.expectedReturn}`} minHeight="min-h-80" />
              ) : (
                <RiskReturnChart result={result} current={current} cml={cml} simulationDot={simulationDot} mixDot={mixDot} />
              )}
              <TableToggle shown={asTable} onToggle={() => setAsTable(!asTable)} />
            </>
          )}
        </Card>

        {result.feasible && manualMetrics && (
          <Card
            id="inv-explorador"
            className="@container @5xl:col-span-12"
            title="Explorador interactivo de pesos y CML"
            note="Ajustá los pesos para ver cómo cambian riesgo, retorno y aporte al riesgo en vivo. Los valores se normalizan a 100%."
          >
            <HowItWorks>
              <p>
                La Línea del Mercado de Capitales (CML) une la tasa sin riesgo con la cartera de Máximo Sharpe (<code>E[R] = rf + Sharpe_máx · σ</code>). El deslizador de mezcla solo cubre combinaciones sin apalancamiento (de 0% a 100% en la cartera tangente).
              </p>
              <p>
                El VaR diario paramétrico al 95% asume retornos normales con la media y la volatilidad de la muestra (negativo indica pérdida). En la solapa Riesgo podés compararlo con el VaR empírico histórico.
              </p>
            </HowItWorks>

            <div className="mb-3 flex flex-wrap items-center gap-1.5">
              <span className="mr-1 text-xs text-[var(--ink-secondary)]">Cargar pesos:</span>
              {currentMetrics && (
                <button type="button" onClick={() => loadWeights(currentMetrics.normalizedWeights)} className="min-h-8 cursor-pointer rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-subtle)] px-2.5 text-xs text-[var(--ink-primary)] hover:border-[var(--border-strong)]">
                  Tu cartera
                </button>
              )}
              {KINDS.map(({ kind, short }) => {
                const p = result.portfolios[kind];
                if (!p) return null;
                return (
                  <button
                    key={kind}
                    type="button"
                    onClick={() => loadWeights(p.weights)}
                    className="min-h-8 cursor-pointer rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-subtle)] px-2.5 text-xs text-[var(--ink-primary)] hover:border-[var(--border-strong)]"
                  >
                    {short}
                  </button>
                );
              })}
              <button
                type="button"
                onClick={() => loadWeights(assetIds.map(() => 1 / assetIds.length))}
                className="min-h-8 cursor-pointer rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-subtle)] px-2.5 text-xs text-[var(--ink-primary)] hover:border-[var(--border-strong)]"
              >
                1/N
              </button>
            </div>

            <div className="grid gap-4 @3xl:grid-cols-12">
              <div className="min-w-0 space-y-2.5 @3xl:col-span-7">
                {assetIds.map((id, i) => {
                  const normW = manualMetrics.normalizedWeights[i];
                  const riskPct = manualMetrics.riskPercent?.[i] ?? null;
                  return (
                    <label key={id} className="grid grid-cols-[minmax(4.5rem,7rem)_1fr_auto] items-center gap-x-3 gap-y-1 text-xs">
                      <span className="truncate font-medium text-[var(--ink-primary)]" title={labelOf(id)}>
                        {labelOf(id)}
                      </span>
                      <input
                        type="range"
                        min={0}
                        max={100}
                        step={0.5}
                        value={effectiveRaw[i]}
                        aria-label={`Peso relativo de ${labelOf(id)}`}
                        onChange={(e) => {
                          const nextVal = Number(e.target.value);
                          setDraft({
                            key: assetKey,
                            raw: { ...effectiveRawMap, [id]: nextVal },
                          });
                        }}
                        className="h-2 w-full cursor-pointer accent-[var(--brand-accent)]"
                      />
                      <span className="whitespace-nowrap text-right font-mono tabular-nums text-[var(--ink-primary)]">
                        {pct(normW)}
                        {riskPct !== null && (
                          <span className="ml-1.5 text-[0.6875rem] text-[var(--ink-secondary)]">
                            riesgo {pct(riskPct, 0)}
                          </span>
                        )}
                      </span>
                    </label>
                  );
                })}
                <div className="flex flex-wrap items-center gap-2 pt-2">
                  <button
                    type="button"
                    disabled={!hasDraft}
                    onClick={() => setDraft(null)}
                    className="min-h-8 cursor-pointer rounded-lg border border-[var(--border-hairline)] px-3 text-xs font-medium text-[var(--ink-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--ink-primary)] disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    Restablecer
                  </button>
                  <button
                    type="button"
                    disabled={!canTest}
                    onClick={() =>
                      onTest(
                        "Simulación manual",
                        assetIds.flatMap((id, i) =>
                          manualMetrics.normalizedWeights[i] >= MIN_SHOWN
                            ? [{ id, pct: manualMetrics.normalizedWeights[i] * 100 }]
                            : []
                        )
                      )
                    }
                    className={BUTTON}
                  >
                    <FlaskConical aria-hidden className="h-4 w-4" />
                    Probar simulación en Backtest
                  </button>
                </div>
              </div>

              <div className="min-w-0 space-y-3 @3xl:col-span-5">
                <Figures items={simFigures} />
                {cml && cmlMix && riskFree && (
                  <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-subtle)] p-3">
                    <div className="flex items-baseline justify-between gap-2 text-xs">
                      <span className="font-semibold text-[var(--ink-primary)]">Mezcla en la CML (sin apalancamiento)</span>
                      <span className="shrink-0 whitespace-nowrap font-mono tabular-nums text-[var(--ink-secondary)]">
                        Sharpe {num(cml.slope)}
                      </span>
                    </div>
                    <label className="mt-2 block">
                      <span className="mb-1 flex items-baseline justify-between gap-2 text-xs text-[var(--ink-secondary)]">
                        <span>{Math.round(cmlRiskyPct)}% Máx. Sharpe</span>
                        <span>{Math.round(100 - cmlRiskyPct)}% {riskFree.label}</span>
                      </span>
                      <input
                        type="range"
                        min={0}
                        max={100}
                        step={5}
                        value={cmlRiskyPct}
                        aria-label="Porcentaje asignado a la cartera de Máximo Sharpe en la CML"
                        onChange={(e) => setCmlMixState({ key: assetKey, riskyPct: Number(e.target.value) })}
                        className="h-2 w-full cursor-pointer accent-[var(--data-series-2)]"
                      />
                    </label>
                    <dl className="mt-2 grid grid-cols-2 gap-2 text-xs">
                      <div>
                        <dt className="text-[var(--ink-secondary)]">Retorno CML</dt>
                        <dd className="font-mono tabular-nums text-[var(--ink-primary)]">{pct(cmlMix.expectedReturn, 2)}</dd>
                      </div>
                      <div>
                        <dt className="text-[var(--ink-secondary)]">Volatilidad CML</dt>
                        <dd className="font-mono tabular-nums text-[var(--ink-primary)]">{pct(cmlMix.volatility, 2)}</dd>
                      </div>
                    </dl>
                  </div>
                )}
              </div>
            </div>
          </Card>
        )}

        {result.feasible && (
          <Card
            id="inv-optimas"
            className="@container @5xl:col-span-12"
            title="Cuatro formas de repartir"
            note={
              canTest
                ? "Se calculan con toda la muestra: probarlas en el Backtest sobre las mismas fechas las muestra mejor de lo que serían."
                : "Las tres carteras están ocupadas. Quitá una para poder probar otra en el Backtest."
            }
          >
            <div className="grid gap-3 @2xl:grid-cols-2 @5xl:grid-cols-4">
              {KINDS.map(({ kind, name, note }) => {
                const portfolio = result.portfolios[kind];
                return (
                  <PortfolioCard
                    key={kind}
                    name={name}
                    note={note}
                    portfolio={portfolio}
                    result={result}
                    blocked={!canTest}
                    onTest={() =>
                      portfolio &&
                      onTest(
                        name,
                        assetIds.flatMap((id, i) => (portfolio.weights[i] >= MIN_SHOWN ? [{ id, pct: portfolio.weights[i] * 100 }] : []))
                      )
                    }
                    onWalkForward={() => onWalkForward(kind)}
                  />
                );
              })}
            </div>
          </Card>
        )}
      </div>
    </div>
  );
}
