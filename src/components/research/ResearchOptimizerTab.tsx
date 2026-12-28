"use client";

import { useDeferredValue, useMemo, useState } from "react";
import { FlaskConical } from "lucide-react";
import { CartesianGrid, LabelList, ResponsiveContainer, Scatter, ScatterChart, Tooltip, XAxis, YAxis } from "recharts";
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
import { HowItWorks } from "../macro/TrendBlock";
import { NumericInput } from "../NumericInput";
import { Card, ChartFrame, DataTable, EmptyChart, GRID_PROPS, Legend, Segmented, TableToggle, TooltipBox, Y_AXIS_PROPS, type DataColumn } from "../portfolio/ui";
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

function RiskReturnChart({ result, current }: { result: OptimizationResult; current: { dot: Dot; color: string } | null }) {
  const [size, setSize] = useState({ width: 640, height: 340 });
  const optimal = KINDS.flatMap(({ kind, short, name }): Dot[] => {
    const p = result.portfolios[kind];
    return p ? [{ key: kind, label: short, x: p.volatility * 100, y: p.expectedReturn * 100, detail: name }] : [];
  });
  const assets = result.assetIds.map(
    (id, i): Dot => ({ key: id, label: labelOf(id), x: (result.covariance?.volatilities[i] ?? 0) * 100, y: result.expectedReturns[i].value * 100 })
  );
  const frontier = result.frontier.map((p, i): Dot => ({ key: `f${i}`, label: "", x: p.volatility * 100, y: p.expectedReturn * 100, detail: "Frontera eficiente" }));
  // Las carteras eligen lugar primero: si una etiqueta no entra, que sea la de un activo.
  const labelled = [...optimal, ...(current ? [current.dot] : []), ...assets];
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
    <ChartFrame label="Riesgo contra retorno esperado de cada activo, cada cartera y la frontera eficiente" className="min-h-80">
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
          <Scatter data={frontier} line={{ stroke: "var(--data-series-1)", strokeWidth: 2 }} shape={() => <g />} isAnimationActive={false} />
          <Scatter data={assets} fill={ASSET_COLOR} stroke="var(--surface-panel)" strokeWidth={2} isAnimationActive={false}>
            {labelsAt(assets, "var(--ink-secondary)")}
          </Scatter>
          {current && (
            <Scatter data={[current.dot]} fill={current.color} stroke="var(--surface-panel)" strokeWidth={2} shape="square" isAnimationActive={false}>
              {labelsAt([current.dot], "var(--ink-primary)")}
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
  const present = GROUPS.filter((g) => assetIds.some((id) => groupOf(id) === g.id));
  const ungrouped = assetIds.filter((id) => groupOf(id) === null);
  const total = totalPct(active.portfolio.weights);
  const share = assetIds.map((id) => (active.portfolio.weights.find((w) => w.id === id)?.pct ?? 0) / total);
  const current =
    covariance && total > 0 && expectedReturns.length > 0
      ? {
          color: active.color,
          dot: {
            key: "actual",
            label: "Tu\u00a0cartera",
            detail: active.portfolio.name,
            x: Math.sqrt(share.reduce((s, w, i) => s + w * share.reduce((r, v, j) => r + v * covariance.matrix[i][j], 0), 0)) * 100,
            y: share.reduce((s, w, i) => s + w * expectedReturns[i].value, 0) * 100,
          },
        }
      : null;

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
          <div className="mt-3">
            <DataTable caption="Volatilidad y retorno esperado de cada activo" columns={columns} rows={assetIds.map((id, i) => ({ id, i }))} rowKey={(r) => r.id} />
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
                  { label: "Carteras optimizadas", color: OPTIMAL_COLOR, mark: "diamond" },
                  ...(current ? [{ label: active.portfolio.name || "Tu cartera", color: active.color, mark: "bar" as const }] : []),
                  { label: "Activos", color: ASSET_COLOR, mark: "dot" },
                ]}
              />
              {asTable ? (
                <DataTable caption="Puntos de la frontera eficiente" columns={frontierColumns} rows={result.frontier} rowKey={(p) => `${p.volatility}-${p.expectedReturn}`} minHeight="min-h-80" />
              ) : (
                <RiskReturnChart result={result} current={current} />
              )}
              <TableToggle shown={asTable} onToggle={() => setAsTable(!asTable)} />
            </>
          )}
        </Card>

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
