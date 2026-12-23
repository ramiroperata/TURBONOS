"use client";

/**
 * Panel principal de Monitoreo:
 * curva interactiva multi-familia, simulador de tasa, dumbbell precio vs valor presente
 * y barras de margen frente al modelo.
 */

import { useMemo, useState, type ReactNode } from "react";
import {
  Area,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ComposedChart,
  LabelList,
  Line,
  ReferenceLine,
  ResponsiveContainer,
  Scatter,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import {
  BookOpenText,
  Grid3x3,
  LineChart as LineChartIcon,
  RotateCcw,
  SlidersHorizontal,
  Target,
} from "lucide-react";
import type {
  BondValuation,
  CrossCurveAnalytics,
  UsdPriceBasis,
} from "@/types/turbonos";
import {
  CURVE_FAMILIES,
  buildFamilyCurveInsights,
  buildFamilyCurveRows,
  buildSimulatedCurveLine,
  getCurveFamilyMeta,
  isMonthlyRate,
  isPesoRateFamily,
  getFittedCurveLines,
  matchesCurveFamily,
  simulateCurve,
  type CurveFamilyKey,
  type CurveSimMode,
  type CurveSimulationResult,
  type FamilyCurveRow,
  type FixedYieldMetric,
  type SimulatedBondResult,
} from "@/engine/curveSimulator";
import { ArsMetricToggle } from "./ArsMetricToggle";
import { YieldHeatmap } from "./YieldHeatmap";
import emComparablesData from "@/data/em_comparables.json";
import { formatDateAR,
  formatMoney, formatNumberAR, formatPct } from "@/lib/format";
import { buildLinearAxis, computeNiceTicks } from "@/lib/axisTicks";
import { placeLabels, type LabelSide } from "@/lib/labelPlacement";

/* ------------------------------------------------------------------ */
/* Tokens (Obsidiana Mesa)                                              */
/* ------------------------------------------------------------------ */

const NY_COLOR = "var(--ink-secondary)";
const ARG_COLOR = "var(--signal-pos)";
const CHEAP_COLOR = "var(--signal-pos)";
const RICH_COLOR = "var(--signal-neg)";
const GRID_COLOR = "var(--border-hairline)";
const AXIS_TICK = { fill: "var(--ink-rail-muted)", fontSize: 11 };

const CARD =
  "rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-panel)] shadow-[var(--shadow-card)]";

/* ------------------------------------------------------------------ */
/* Utilidades                                                           */
/* ------------------------------------------------------------------ */

/* ------------------------------------------------------------------ */
/* Piezas comunes                                                       */
/* ------------------------------------------------------------------ */

function SectionTitle({
  icon,
  title,
  subtitle,
  right,
}: {
  icon?: ReactNode;
  title: string;
  subtitle?: string;
  right?: ReactNode;
}) {
  return (
    <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
      <div>
        <h2 className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-[var(--ink-primary)]">
          {icon && <span className="text-[var(--brand-accent)]">{icon}</span>}
          {title}
        </h2>
        {subtitle && (
          <p className="mt-1 text-xs text-[var(--ink-secondary)]">{subtitle}</p>
        )}
      </div>
      {right}
    </div>
  );
}

function Legend({
  items,
}: {
  items: Array<{ label: string; color: string; shape?: "dot" | "sq" | "dashed" }>;
}) {
  return (
    <div className="flex flex-wrap gap-3 text-[11px] text-[var(--ink-secondary)]">
      {items.map((it) => (
        <span key={it.label} className="inline-flex items-center gap-1.5">
          {it.shape === "dashed" ? (
            <span
              className="inline-block w-4 border-t-2 border-dashed"
              style={{ borderColor: it.color }}
            />
          ) : (
            <span
              className={`h-2.5 w-2.5 ${it.shape === "sq" ? "rounded-xs" : "rounded-full"}`}
              style={{ backgroundColor: it.color }}
            />
          )}
          {it.label}
        </span>
      ))}
    </div>
  );
}

function EmptyNote({ children }: { children: ReactNode }) {
  return (
    <p className="rounded-lg border border-dashed border-[var(--border-hairline)] px-3 py-6 text-center text-xs text-[var(--ink-secondary)]">
      {children}
    </p>
  );
}

/* ------------------------------------------------------------------ */
/* Curvas flexibles (Recharts armonizado + overlay de simulación)       */
/* ------------------------------------------------------------------ */

const SIM_COLOR = "var(--brand-accent)";
const SINGLE_CURVE_COLOR = "var(--signal-pos)";
const MAX_COMPARISON_ROWS = 16;
/** Con canje por encima de este umbral, comparar TIRs en MEP distorsiona la lectura vs EMBI. */
const CANJE_WARNING_PCT = 2;

interface CurveDatum {
  x: number;
  y?: number;
  band?: [number, number];
  ticker?: string;
  quoteTicker?: string;
  group?: "NY" | "ARG" | "SINGLE";
  price?: number;
  simYieldPct?: number;
  simPrice?: number | null;
  priceChangePct?: number | null;
  deltaBps?: number;
  spreadBps?: number | null;
  edgePct?: number;
  currency?: "ARS" | "USD";
  isSimulated?: boolean;
}

function fitLine(
  points: Array<{ x: number; y: number }>,
  band: number
): CurveDatum[] {
  return points.map((p) => ({
    x: Number(p.x.toFixed(3)),
    y: Number(p.y.toFixed(3)),
    band: [Number((p.y - band).toFixed(3)), Number((p.y + band).toFixed(3))],
  }));
}

function formatShockLabel(bps: number, family: CurveFamilyKey, fixedMetric: FixedYieldMetric): string {
  const sign = bps > 0 ? "+" : bps < 0 ? "−" : "";
  const abs = Math.abs(bps);
  if (isMonthlyRate(family, fixedMetric)) {
    return `${sign}${formatNumberAR(abs / 100, abs % 10 === 0 ? 1 : 2)} pp`;
  }
  return `${sign}${formatNumberAR(abs, 0)} pb`;
}

function formatShortShock(bps: number, family: CurveFamilyKey, fixedMetric: FixedYieldMetric): string {
  if (bps === 0) return "0";
  const sign = bps > 0 ? "+" : "−";
  const abs = Math.abs(bps);
  if (isMonthlyRate(family, fixedMetric)) {
    return `${sign}${formatNumberAR(abs / 100, abs % 10 === 0 ? 1 : 2)}`;
  }
  return `${sign}${abs}`;
}

function FlexibleCurveTooltip({
  active,
  payload,
  family,
  fixedMetric,
  usdPriceBasis,
}: {
  active?: boolean;
  payload?: Array<{ payload: CurveDatum }>;
  family: CurveFamilyKey;
  fixedMetric?: FixedYieldMetric;
  usdPriceBasis?: UsdPriceBasis;
}) {
  const d =
    payload?.find((p) => p.payload?.ticker && !p.payload.isSimulated)?.payload ??
    payload?.find((p) => p.payload?.ticker)?.payload;
  if (!active || !d || !d.ticker) return null;

  const isUsdCurve = family === "SOBERANOS" || family === "BOPREAL";
  const meta = getCurveFamilyMeta(
    family,
    fixedMetric,
    isUsdCurve ? usdPriceBasis : undefined
  );
  const priceLabel =
    isUsdCurve && usdPriceBasis
      ? `Precio ${usdPriceBasis === "mep" ? "MEP" : "CCL"}`
      : "Precio";
  const groupTag =
    family === "SOBERANOS"
      ? ` · Ley ${d.group === "NY" ? "NY" : "Arg"}`
      : ` · ${meta.shortLabel}`;
  const xFormatted =
    meta.xAxisKind === "md"
      ? `${formatNumberAR(d.x, 2)} años`
      : `${formatNumberAR(d.x, 0)} días`;
  const hasSim =
    d.simYieldPct !== undefined &&
    d.deltaBps !== undefined &&
    Math.abs(d.deltaBps) >= 0.5;
  const currency = d.currency ?? meta.currency;

  return (
    <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-elevated)] px-3 py-2 text-xs shadow-[var(--shadow-popover)]">
      <div className="mb-1.5 font-mono font-semibold text-[var(--ink-primary)]">
        {d.quoteTicker ?? d.ticker}
        {groupTag}
      </div>
      <div className="grid grid-cols-[auto_auto] gap-x-4 gap-y-0.5 tabular-nums">
        <span className="text-[var(--ink-secondary)]">{meta.yieldShortLabel}</span>
        <span className="text-right text-[var(--ink-primary)]">
          {formatPct(d.y ?? null, 2)}
        </span>
        {hasSim && (
          <>
            <span className="text-[var(--brand-accent)]">Simulada</span>
            <span className="text-right font-mono text-[var(--brand-accent)]">
              {formatPct(d.simYieldPct ?? null, 2)} ({d.deltaBps! > 0 ? "+" : ""}
              {formatNumberAR(d.deltaBps!, 0)} pb)
            </span>
          </>
        )}
        {d.price !== undefined && (
          <>
            <span className="text-[var(--ink-secondary)]">{priceLabel}</span>
            <span className="text-right font-mono text-[var(--ink-primary)]">
              {formatMoney(d.price, currency)}
            </span>
          </>
        )}
        {hasSim && d.simPrice !== null && d.simPrice !== undefined && (
          <>
            <span className="text-[var(--ink-secondary)]">Precio sim.</span>
            <span
              className="text-right font-mono"
              style={{
                color: (d.priceChangePct ?? 0) >= 0 ? CHEAP_COLOR : RICH_COLOR,
              }}
            >
              {formatMoney(d.simPrice, currency)} ({formatPct(d.priceChangePct ?? null, 2, true)})
            </span>
          </>
        )}
        <span className="text-[var(--ink-secondary)]">
          {meta.xAxisKind === "md" ? "Duración mod." : "Plazo"}
        </span>
        <span className="text-right text-[var(--ink-primary)]">{xFormatted}</span>
        <span className="text-[var(--ink-secondary)]">Vs su curva</span>
        <span className="text-right text-[var(--ink-primary)]">
          {d.spreadBps !== null && d.spreadBps !== undefined
            ? `${d.spreadBps > 0 ? "+" : ""}${formatNumberAR(d.spreadBps, 0)} pb`
            : "—"}
        </span>
        <span className="text-[var(--ink-secondary)]">Vs modelo</span>
        <span
          className="text-right"
          style={{ color: (d.edgePct ?? 0) >= 0 ? CHEAP_COLOR : RICH_COLOR }}
        >
          {formatPct(d.edgePct ?? null, 2, true)} {(d.edgePct ?? 0) >= 0 ? "barato" : "caro"}
        </span>
      </div>
    </div>
  );
}

const LABEL_SIDES: LabelSide[] = ["top", "bottom", "right", "left"];

function FlexibleCurveChart({
  family,
  rows,
  analytics,
  fixedMetric,
  usdPriceBasis,
  simulation = null,
  minHeight,
  showBand,
  onSelectBond,
}: {
  family: CurveFamilyKey;
  rows: FamilyCurveRow[];
  analytics: CrossCurveAnalytics;
  fixedMetric?: FixedYieldMetric;
  usdPriceBasis?: UsdPriceBasis;
  simulation?: CurveSimulationResult | null;
  /** El gráfico crece hasta llenar la tarjeta; esto es lo mínimo. */
  minHeight: number;
  showBand?: boolean;
  onSelectBond: (ticker: string) => void;
}) {
  const meta = getCurveFamilyMeta(family, fixedMetric, usdPriceBasis);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const fitted = useMemo(
    () => getFittedCurveLines(analytics, family, fixedMetric),
    [analytics, family, fixedMetric]
  );

  const simByTicker = useMemo(() => {
    const map = new Map<string, SimulatedBondResult>();
    if (simulation) {
      for (const it of simulation.items) {
        map.set(it.row.ticker, it);
      }
    }
    return map;
  }, [simulation]);

  const toPt = (r: FamilyCurveRow): CurveDatum => {
    const sim = simByTicker.get(r.ticker);
    return {
      x: Number(r.x.toFixed(3)),
      y: Number(r.yieldPct.toFixed(3)),
      ticker: r.ticker,
      quoteTicker: r.quoteTicker,
      group: r.group,
      price: r.price,
      simYieldPct: sim?.simulatedYieldPct,
      simPrice: sim?.simulatedPrice,
      priceChangePct: sim?.priceChangePct,
      deltaBps: sim?.deltaBps,
      spreadBps: r.spreadBps,
      edgePct: r.edgePct,
      currency: r.displayCurrency,
    };
  };

  const isDualLaw = family === "SOBERANOS";
  const primaryPts = (isDualLaw ? rows.filter((r) => r.group === "NY") : rows).map(toPt);
  const secondaryPts = isDualLaw
    ? rows.filter((r) => r.group === "ARG").map(toPt)
    : [];

  const primaryLine = useMemo(
    () => fitLine(fitted.primary, fitted.band),
    [fitted.primary, fitted.band]
  );
  const secondaryLine = useMemo(
    () => (fitted.secondary ? fitLine(fitted.secondary, fitted.band) : []),
    [fitted.secondary, fitted.band]
  );

  const simActive = Boolean(simulation?.isActive);
  const simPrimaryLine = useMemo(() => {
    if (!simulation || !simActive) return [];
    if (simulation.mode === "target") return [];
    return buildSimulatedCurveLine(fitted.primary, simulation.mode, simulation.value, rows);
  }, [simulation, simActive, fitted.primary, rows]);

  const simSecondaryLine = useMemo(() => {
    if (!simulation || !simActive || !fitted.secondary || simulation.mode === "target") {
      return [];
    }
    return buildSimulatedCurveLine(fitted.secondary, simulation.mode, simulation.value, rows);
  }, [simulation, simActive, fitted.secondary, rows]);

  const simScatterPts: CurveDatum[] = useMemo(() => {
    if (!simulation || !simActive) return [];
    return simulation.items.map((it) => ({
      x: Number(it.row.x.toFixed(3)),
      y: Number(it.simulatedYieldPct.toFixed(3)),
      ticker: it.row.ticker,
      quoteTicker: it.row.quoteTicker,
      group: it.row.group,
      price: it.row.price,
      simYieldPct: it.simulatedYieldPct,
      simPrice: it.simulatedPrice,
      priceChangePct: it.priceChangePct,
      deltaBps: it.deltaBps,
      spreadBps: it.row.spreadBps,
      edgePct: it.row.edgePct,
      currency: it.row.displayCurrency,
      isSimulated: true,
    }));
  }, [simulation, simActive]);

  // Dominio explícito para que la curva simulada nunca se recorte al simular bajas fuertes
  const yDomain: [number, number] | ["auto", "auto"] = useMemo(() => {
    const vals: number[] = [];
    for (const r of rows) vals.push(r.yieldPct);
    for (const p of fitted.primary) {
      vals.push(showBand ? p.y - fitted.band : p.y);
      vals.push(showBand ? p.y + fitted.band : p.y);
    }
    if (fitted.secondary) {
      for (const p of fitted.secondary) {
        vals.push(showBand ? p.y - fitted.band : p.y);
        vals.push(showBand ? p.y + fitted.band : p.y);
      }
    }
    if (simActive && simulation) {
      for (const it of simulation.items) vals.push(it.simulatedYieldPct);
      for (const p of simPrimaryLine) vals.push(p.y);
      for (const p of simSecondaryLine) vals.push(p.y);
      if (simulation.mode === "target") vals.push(simulation.value);
    }
    const finite = vals.filter((v) => Number.isFinite(v));
    if (finite.length === 0) return ["auto", "auto"];
    const min = Math.min(...finite);
    const max = Math.max(...finite);
    const span = Math.max(meta.band * 2, max - min);
    const pad = span * 0.14;
    return [Number((min - pad).toFixed(2)), Number((max + pad).toFixed(2))];
  }, [rows, fitted, showBand, simActive, simulation, simPrimaryLine, simSecondaryLine, meta.band]);

  const xAxis = useMemo(() => {
    const xs = rows.map((r) => r.x);
    const span = xs.length > 0 ? Math.max(...xs) - Math.min(...xs) : 0;
    const pad = meta.xAxisKind === "md" ? 0.3 : Math.max(15, span * 0.08);
    return buildLinearAxis(xs, { pad, min: 0 });
  }, [meta.xAxisKind, rows]);

  if (rows.length === 0) {
    return (
      <EmptyNote>
        Sin cotizaciones válidas en {meta.label} para dibujar la curva.
      </EmptyNote>
    );
  }

  const handleClick = (d: unknown) => {
    const t =
      (d as { ticker?: string; payload?: { ticker?: string } })?.payload?.ticker ??
      (d as { ticker?: string })?.ticker;
    if (t) onSelectBond(t);
  };

  const primaryColor = isDualLaw ? NY_COLOR : SINGLE_CURVE_COLOR;
  const showLabels = rows.length <= 18;
  const yDecimals = isMonthlyRate(family, fixedMetric) ? 2 : 1;

  // Cada etiqueta va del lado donde no pisa a otra, según el tamaño real del gráfico.
  const plot = { width: size.width - 74, height: size.height - 60 };
  const [yLo, yHi] = yDomain;
  const putTickers = new Map(rows.filter((r) => r.valuation.putHorizon).map((r) => [r.ticker, r.quoteTicker]));
  const pointLabel = (ticker: string) => putTickers.get(ticker) ?? ticker;
  const labelSides =
    showLabels && plot.width > 0 && plot.height > 0 && typeof yLo === "number" && typeof yHi === "number"
      ? placeLabels(
          rows.map((r) => ({
            key: r.ticker,
            label: pointLabel(r.ticker),
            x: ((r.x - xAxis.domain[0]) / (xAxis.domain[1] - xAxis.domain[0])) * plot.width,
            y: (1 - (r.yieldPct - yLo) / (yHi - yLo)) * plot.height,
          })),
          plot
        )
      : new Map<string, LabelSide>();
  const renderLabels = () =>
    LABEL_SIDES.map((side) => (
      <LabelList
        key={side}
        valueAccessor={(entry) => {
          const ticker = (entry.payload as CurveDatum | undefined)?.ticker ?? "";
          return labelSides.get(ticker) === side ? pointLabel(ticker) : "";
        }}
        position={side}
        offset={8}
        fontSize={10}
        fill="var(--ink-rail-muted)"
      />
    ));

  return (
    <div style={{ minHeight }} className="relative w-full flex-1">
      <div className="absolute inset-0">
      <ResponsiveContainer
        width="100%"
        height="100%"
        onResize={(width, height) => setSize({ width, height })}
      >
        <ComposedChart margin={{ top: 10, right: 18, bottom: 20, left: 2 }}>
          <CartesianGrid stroke={GRID_COLOR} strokeDasharray="3 3" />
          <XAxis
            type="number"
            dataKey="x"
            domain={xAxis.domain}
            ticks={xAxis.ticks}
            tick={AXIS_TICK}
            stroke="var(--border-strong)"
            tickFormatter={(v: number) =>
              `${formatNumberAR(v, xAxis.decimals)}${meta.xAxisKind === "md" ? "" : "d"}`
            }
            label={{
              value: meta.xAxisLabel,
              position: "insideBottom",
              offset: -12,
              fill: "var(--ink-secondary)",
              fontSize: 11,
            }}
            allowDuplicatedCategory={false}
          />
          <YAxis
            type="number"
            dataKey="y"
            domain={yDomain}
            tick={AXIS_TICK}
            stroke="var(--border-strong)"
            width={54}
            tickFormatter={(v: number) => `${formatNumberAR(v, yDecimals)}%`}
          />
          <Tooltip
            content={
              <FlexibleCurveTooltip
                family={family}
                fixedMetric={fixedMetric}
                usdPriceBasis={usdPriceBasis}
              />
            }
            cursor={{ stroke: "var(--ink-rail-muted)", strokeDasharray: "3 3" }}
          />
          {showBand && primaryLine.length >= 2 && (
            <Area
              data={primaryLine}
              dataKey="band"
              stroke="none"
              fill={primaryColor}
              fillOpacity={0.1}
              isAnimationActive={false}
            />
          )}
          {showBand && isDualLaw && secondaryLine.length >= 2 && (
            <Area
              data={secondaryLine}
              dataKey="band"
              stroke="none"
              fill={ARG_COLOR}
              fillOpacity={0.1}
              isAnimationActive={false}
            />
          )}
          {primaryLine.length >= 2 && (
            <Line
              data={primaryLine}
              dataKey="y"
              stroke={primaryColor}
              strokeWidth={2}
              dot={false}
              isAnimationActive={false}
            />
          )}
          {isDualLaw && secondaryLine.length >= 2 && (
            <Line
              data={secondaryLine}
              dataKey="y"
              stroke={ARG_COLOR}
              strokeWidth={2}
              dot={false}
              isAnimationActive={false}
            />
          )}

          {/* Overlay de simulación */}
          {simActive && simulation?.mode === "target" && (
            <ReferenceLine
              y={simulation.value}
              stroke={SIM_COLOR}
              strokeDasharray="6 4"
              strokeWidth={2}
            />
          )}
          {simPrimaryLine.length >= 2 && (
            <Line
              data={simPrimaryLine}
              dataKey="y"
              stroke={SIM_COLOR}
              strokeDasharray="6 4"
              strokeWidth={2.2}
              dot={false}
              isAnimationActive={false}
            />
          )}
          {isDualLaw && simSecondaryLine.length >= 2 && (
            <Line
              data={simSecondaryLine}
              dataKey="y"
              stroke={SIM_COLOR}
              strokeDasharray="6 4"
              strokeWidth={2.2}
              dot={false}
              isAnimationActive={false}
            />
          )}
          {simScatterPts.length > 0 && (
            <Scatter
              data={simScatterPts}
              fill="var(--surface-panel)"
              stroke={SIM_COLOR}
              strokeWidth={2}
              onClick={handleClick}
              cursor="pointer"
              isAnimationActive={false}
            />
          )}

          <Scatter
            data={primaryPts}
            fill={primaryColor}
            stroke={isDualLaw ? "var(--surface-panel)" : "var(--ink-primary)"}
            strokeWidth={isDualLaw ? 2 : 1.25}
            onClick={handleClick}
            cursor="pointer"
            isAnimationActive={false}
          >
            {renderLabels()}
          </Scatter>
          {isDualLaw && secondaryPts.length > 0 && (
            <Scatter
              data={secondaryPts}
              fill={ARG_COLOR}
              stroke="var(--ink-primary)"
              strokeWidth={1.5}
              onClick={handleClick}
              cursor="pointer"
              isAnimationActive={false}
            >
              {renderLabels()}
            </Scatter>
          )}
        </ComposedChart>
      </ResponsiveContainer>
      </div>
    </div>
  );
}

const CURVE_LEGEND = [
  { label: "Ley NY (GD)", color: NY_COLOR },
  { label: "Ley argentina (AL/AE)", color: ARG_COLOR },
];

/* ------------------------------------------------------------------ */
/* Barato o caro vs modelo                                              */
/* ------------------------------------------------------------------ */

/** Etiqueta en el extremo de cada barra, hacia afuera, para que no pise los tickers del eje. */
function renderEdgeLabel(props: unknown) {
  const { x, y, width, height, value } = props as {
    x?: number | string;
    y?: number | string;
    width?: number | string;
    height?: number | string;
    value?: number | string;
  };
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  const nx = Number(x ?? 0);
  const nw = Number(width ?? 0);
  const left = Math.min(nx, nx + nw);
  const right = Math.max(nx, nx + nw);
  const end = n >= 0 ? right + 4 : left - 4;
  return (
    <text
      x={end}
      y={Number(y ?? 0) + Number(height ?? 0) / 2 + 4}
      textAnchor={n >= 0 ? "start" : "end"}
      fontSize={11}
      fill="var(--ink-secondary)"
    >
      {formatPct(n, 2, true)}
    </text>
  );
}

function ModelEdgeBars({
  rows,
  onSelectBond,
}: {
  rows: FamilyCurveRow[];
  onSelectBond: (ticker: string) => void;
}) {
  const sorted = [...rows].sort((a, b) => Math.abs(b.edgePct) - Math.abs(a.edgePct));
  const truncated = sorted.length > MAX_COMPARISON_ROWS;
  const data = sorted
    .slice(0, MAX_COMPARISON_ROWS)
    .sort((a, b) => b.edgePct - a.edgePct)
    .map((r) => ({
      ticker: r.ticker,
      label: r.valuation.quoteTicker,
      edge: Number(r.edgePct.toFixed(2)),
    }));

  if (data.length === 0) {
    return <EmptyNote>Sin bonos con precio y valor presente para comparar.</EmptyNote>;
  }
  const height = Math.max(160, data.length * 26 + 24);
  return (
    <div className="flex flex-col gap-1.5">
      <div style={{ height }} className="w-full">
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={data} layout="vertical" margin={{ top: 4, right: 56, bottom: 4, left: 4 }}>
            <CartesianGrid stroke={GRID_COLOR} strokeDasharray="3 3" horizontal={false} />
            <XAxis
              type="number"
              domain={[
                (min: number) => Math.min(-0.5, min * 1.4),
                (max: number) => Math.max(0.5, max * 1.4),
              ]}
              tick={AXIS_TICK}
              stroke="var(--border-strong)"
              tickFormatter={(v: number) => `${formatNumberAR(v, 1)}%`}
            />
            <YAxis
              type="category"
              dataKey="label"
              width={60}
              tick={{ ...AXIS_TICK, fill: "var(--ink-primary)", fontFamily: "var(--font-mono-active)" }}
              stroke="var(--border-strong)"
            />
            <ReferenceLine x={0} stroke="var(--ink-rail-muted)" />
            <Tooltip
              cursor={{ fill: "var(--surface-subtle)" }}
              contentStyle={{
                background: "var(--surface-elevated)",
                border: "1px solid var(--border-hairline)",
                borderRadius: 8,
                fontSize: 12,
              }}
              labelStyle={{ color: "var(--ink-primary)", fontFamily: "var(--font-mono-active)" }}
              formatter={(value) => {
                const n = Number(value);
                return [`${formatPct(n, 2, true)} ${n >= 0 ? "barato" : "caro"}`, "Vs modelo"];
              }}
            />
            <Bar
              dataKey="edge"
              radius={[3, 3, 3, 3]}
              barSize={14}
              cursor="pointer"
              isAnimationActive={false}
              onClick={(d) => {
                const t = (d as { ticker?: string })?.ticker;
                if (t) onSelectBond(t);
              }}
              label={renderEdgeLabel}
            >
              {data.map((d) => (
                <Cell key={d.ticker} fill={d.edge >= 0 ? CHEAP_COLOR : RICH_COLOR} />
              ))}
            </Bar>
          </BarChart>
        </ResponsiveContainer>
      </div>
      {truncated && (
        <p className="text-[11px] text-[var(--ink-rail-muted)]">
          Mostrando los {MAX_COMPARISON_ROWS} bonos con mayor diferencia de {sorted.length}.
        </p>
      )}
    </div>
  );
}

const EDGE_LEGEND = [
  { label: "Barato: valor presente sobre precio", color: CHEAP_COLOR, shape: "sq" as const },
  { label: "Caro: precio sobre valor presente", color: RICH_COLOR, shape: "sq" as const },
];

/* ------------------------------------------------------------------ */
/* Precio vs valor presente (dumbbell con escala segura)                */
/* ------------------------------------------------------------------ */

function PriceValueDumbbell({
  rows,
  onSelectBond,
}: {
  rows: FamilyCurveRow[];
  onSelectBond: (ticker: string) => void;
}) {
  const sorted = [...rows].sort((a, b) => Math.abs(b.edgePct) - Math.abs(a.edgePct));
  const truncated = sorted.length > MAX_COMPARISON_ROWS;
  const data = sorted
    .slice(0, MAX_COMPARISON_ROWS)
    .sort((a, b) => b.edgePct - a.edgePct);
  if (data.length === 0) return <EmptyNote>Sin datos.</EmptyNote>;

  const rawPrices = data.map((r) => r.price).filter((p) => p > 0);
  const rawMinPx = Math.min(...rawPrices);
  const rawMaxPx = Math.max(...rawPrices);
  // Si los precios de la familia difieren más de 4x (ej. CUAP vs TZX), normalizar a Base 100
  const useBase100 = rawMaxPx / Math.max(0.001, rawMinPx) > 4;

  const plotted = data.map((r) => ({
    row: r,
    p: useBase100 ? 100 : r.price,
    v: useBase100 ? (r.pv / Math.max(0.001, r.price)) * 100 : r.pv,
  }));

  const all = plotted.flatMap((it) => [it.p, it.v]);
  const dataMin = Math.min(...all);
  const dataMax = Math.max(...all);
  const pad = Math.max(useBase100 ? 1 : 0.5, (dataMax - dataMin) * 0.12);
  const ticks = computeNiceTicks(dataMin - pad, dataMax + pad, 6);
  const min = ticks[0];
  const max = ticks[ticks.length - 1];

  const W = 600;
  const L = 66;
  const R = 18;
  const rowH = 28;
  const H = plotted.length * rowH + 34;
  const X = (val: number) => L + ((val - min) / Math.max(1e-6, max - min)) * (W - L - R);

  const fmtTick = (t: number) => {
    if (Math.abs(t) >= 1000) return `${formatNumberAR(t / 1000, t % 1000 === 0 ? 0 : 1)}k`;
    return formatNumberAR(t, Math.abs(t - Math.round(t)) > 0.01 ? 1 : 0);
  };

  return (
    <div className="flex flex-col gap-1.5">
      {useBase100 && (
        <p className="text-[11px] text-[var(--ink-secondary)]">
          Escala normalizada Base 100 (precio actual = 100) por dispersión de precios en la curva.
        </p>
      )}
      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="h-auto w-full"
        role="img"
        aria-label="Precio de mercado contra valor presente del modelo, por bono"
      >
        {ticks.map((t) => (
          <g key={t}>
            <line x1={X(t)} x2={X(t)} y1={4} y2={H - 26} stroke={GRID_COLOR} strokeDasharray="3 3" />
            <text x={X(t)} y={H - 8} textAnchor="middle" fontSize={11} fill="var(--ink-rail-muted)">
              {fmtTick(t)}
            </text>
          </g>
        ))}
        {plotted.map(({ row: r, p, v }, i) => {
          const y = 16 + i * rowH;
          const c = r.pv >= r.price ? CHEAP_COLOR : RICH_COLOR;
          return (
            <g
              key={r.ticker}
              onClick={() => onSelectBond(r.ticker)}
              style={{ cursor: "pointer" }}
            >
              <title>
                {`${r.valuation.quoteTicker}: precio ${formatMoney(r.price, r.displayCurrency)} · valor presente ${formatMoney(r.pv, r.displayCurrency)} (${formatPct(r.edgePct, 2, true)})`}
              </title>
              <text x={0} y={y + 4} fontSize={11} fill="var(--ink-primary)" fontFamily="var(--font-mono-active)">
                {r.valuation.quoteTicker}
              </text>
              <line x1={X(p)} x2={X(v)} y1={y} y2={y} stroke={c} strokeWidth={3} />
              <circle cx={X(p)} cy={y} r={5} fill="var(--surface-canvas)" stroke="var(--ink-primary)" strokeWidth={2} />
              <circle cx={X(v)} cy={y} r={5} fill={c} stroke="var(--surface-panel)" strokeWidth={2} />
            </g>
          );
        })}
      </svg>
      {truncated && (
        <p className="text-[11px] text-[var(--ink-rail-muted)]">
          Mostrando los {MAX_COMPARISON_ROWS} bonos con mayor diferencia de {sorted.length}.
        </p>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Lectura escrita de la curva                                          */
/* ------------------------------------------------------------------ */

function CurveInsightsList({
  family,
  rows,
  analytics,
  fixedMetric,
  usdPriceBasis,
}: {
  family: CurveFamilyKey;
  rows: FamilyCurveRow[];
  analytics: CrossCurveAnalytics;
  fixedMetric?: FixedYieldMetric;
  usdPriceBasis?: UsdPriceBasis;
}) {
  const items = buildFamilyCurveInsights(
    family,
    rows,
    analytics,
    fixedMetric,
    usdPriceBasis
  );
  if (items.length === 0) {
    return (
      <p className="py-4 text-xs text-[var(--ink-secondary)]">
        Faltan datos para leer la curva.
      </p>
    );
  }
  return (
    <ol className="list-none">
      {items.map((it, i) => (
        <li
          key={it.title}
          className="flex gap-3 border-t border-[var(--border-hairline)] py-3 first:border-t-0"
        >
          <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-[var(--brand-soft)] font-mono text-xs font-bold text-[var(--brand-accent)]">
            {i + 1}
          </span>
          <div className="flex flex-col gap-1">
            <strong className="text-xs font-semibold leading-snug text-[var(--ink-primary)] sm:text-[13px]">
              {it.title}
            </strong>
            <span className="text-[11.5px] leading-relaxed text-[var(--ink-secondary)]">
              {it.body}
            </span>
          </div>
        </li>
      ))}
    </ol>
  );
}

/* ------------------------------------------------------------------ */
/* Simulador de curva (panel derecho)                                   */
/* ------------------------------------------------------------------ */

interface CurveSimState {
  mode: CurveSimMode;
  parallelBps: number;
  targetYield: number | null;
}

const DEFAULT_SIM_STATE: CurveSimState = {
  mode: "parallel",
  parallelBps: 0,
  targetYield: null,
};

function CurveSimulatorPanel({
  family,
  rows,
  analytics,
  fixedMetric,
  usdPriceBasis,
  simState,
  simulation,
  onChangeSimState,
  onResetSim,
  onSelectBond,
}: {
  family: CurveFamilyKey;
  rows: FamilyCurveRow[];
  analytics: CrossCurveAnalytics;
  fixedMetric: FixedYieldMetric;
  usdPriceBasis?: UsdPriceBasis;
  simState: CurveSimState;
  simulation: CurveSimulationResult;
  onChangeSimState: (patch: Partial<CurveSimState>) => void;
  onResetSim: () => void;
  onSelectBond: (ticker: string) => void;
}) {
  const [panelTab, setPanelTab] = useState<"sim" | "read">("sim");
  const meta = getCurveFamilyMeta(family, fixedMetric, usdPriceBasis);

  const avgBase = simulation.avgBaseYieldPct ?? 0;
  const minCurveY = rows.length > 0 ? Math.min(...rows.map((r) => r.yieldPct)) : 0;
  const maxCurveY = rows.length > 0 ? Math.max(...rows.map((r) => r.yieldPct)) : 15;
  const targetStep = isMonthlyRate(family, fixedMetric) ? 0.05 : 0.25;
  const currentTarget =
    simState.targetYield ??
    Number(avgBase.toFixed(isMonthlyRate(family, fixedMetric) ? 2 : 1));
  // Desde el mapa de calor puede llegar una TIR más lejana que el recorrido habitual.
  const targetMin = Math.min(
    currentTarget,
    isMonthlyRate(family, fixedMetric)
      ? Math.max(0, Number((minCurveY - 1.5).toFixed(2)))
      : Math.max(-2, Math.floor(minCurveY - 5))
  );
  const targetMax = Math.max(
    currentTarget,
    isMonthlyRate(family, fixedMetric)
      ? Number((maxCurveY + 1.5).toFixed(2))
      : Math.ceil(maxCurveY + 4)
  );

  const rankedItems = useMemo(() => {
    const copy = [...simulation.items];
    if (simulation.isActive) {
      copy.sort((a, b) => (b.priceChangePct ?? -999) - (a.priceChangePct ?? -999));
    }
    return copy;
  }, [simulation]);

  const yDec = isMonthlyRate(family, fixedMetric) ? 2 : 1;

  return (
    <aside
      className={`${CARD} flex flex-col gap-3 bg-[var(--surface-elevated)] p-4`}
      aria-label="Simulador de curva y lectura"
    >
      {/* Tabs: Simulador | Lectura */}
      <div className="flex items-center justify-between gap-2">
        <div
          className="inline-flex rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-panel)] p-0.5 text-[11px]"
          role="tablist"
        >
          <button
            id="hero-tab-sim"
            type="button"
            role="tab"
            aria-selected={panelTab === "sim"}
            onClick={() => setPanelTab("sim")}
            className={`inline-flex cursor-pointer items-center gap-1.5 rounded-md px-2.5 py-1 font-semibold transition-colors ${
              panelTab === "sim"
                ? "accent-solid shadow-xs"
                : "text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
            }`}
          >
            <SlidersHorizontal className="h-3 w-3" />
            Simulador
          </button>
          <button
            id="hero-tab-read"
            type="button"
            role="tab"
            aria-selected={panelTab === "read"}
            onClick={() => setPanelTab("read")}
            className={`inline-flex cursor-pointer items-center gap-1.5 rounded-md px-2.5 py-1 font-semibold transition-colors ${
              panelTab === "read"
                ? "accent-solid shadow-xs"
                : "text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
            }`}
          >
            <BookOpenText className="h-3 w-3" />
            Lectura
          </button>
        </div>

        {panelTab === "sim" && simulation.isActive && (
          <button
            id="hero-sim-reset"
            type="button"
            onClick={onResetSim}
            className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-[var(--border-hairline)] px-2 py-1 text-[10.5px] font-semibold text-[var(--ink-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--ink-primary)]"
          >
            <RotateCcw className="h-3 w-3" />
            Resetear
          </button>
        )}
      </div>

      {panelTab === "read" ? (
        <CurveInsightsList
          family={family}
          rows={rows}
          analytics={analytics}
          fixedMetric={fixedMetric}
          usdPriceBasis={usdPriceBasis}
        />
      ) : rows.length === 0 ? (
        <EmptyNote>Sin bonos en esta curva para simular.</EmptyNote>
      ) : (
        <div className="flex flex-col gap-3">
          {/* Modo de simulación */}
          <div className="flex items-center justify-between gap-2">
            <span className="font-mono text-[10.5px] font-semibold uppercase tracking-wider text-[var(--brand-accent)]">
              {meta.yieldShortLabel} · {meta.shortLabel}
            </span>
            <div className="inline-flex rounded-md border border-[var(--border-hairline)] bg-[var(--surface-panel)] p-0.5 text-[10.5px]">
              <button
                id="hero-sim-mode-parallel"
                type="button"
                onClick={() => onChangeSimState({ mode: "parallel" })}
                className={`cursor-pointer rounded px-2 py-0.5 font-semibold ${
                  simState.mode === "parallel"
                    ? "bg-[var(--surface-subtle)] text-[var(--ink-primary)]"
                    : "text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                }`}
              >
                Paralela
              </button>
              <button
                id="hero-sim-mode-target"
                type="button"
                onClick={() =>
                  onChangeSimState({
                    mode: "target",
                    targetYield: currentTarget,
                  })
                }
                className={`cursor-pointer rounded px-2 py-0.5 font-semibold ${
                  simState.mode === "target"
                    ? "bg-[var(--surface-subtle)] text-[var(--ink-primary)]"
                    : "text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                }`}
              >
                Tasa objetivo
              </button>
            </div>
          </div>

          {/* Controles */}
          {simState.mode === "parallel" ? (
            <div className="flex flex-col gap-2 rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-panel)] p-3">
              <div className="flex items-baseline justify-between gap-2">
                <label
                  htmlFor="hero-sim-slider"
                  className="text-xs font-medium text-[var(--ink-secondary)]"
                >
                  Movimiento de {meta.yieldShortLabel}
                </label>
                <span
                  className="font-mono text-sm font-bold tabular-nums"
                  style={{
                    color:
                      simState.parallelBps < 0
                        ? CHEAP_COLOR
                        : simState.parallelBps > 0
                          ? RICH_COLOR
                          : "var(--ink-primary)",
                  }}
                >
                  {formatShockLabel(simState.parallelBps, family, fixedMetric)}
                </span>
              </div>
              <input
                id="hero-sim-slider"
                type="range"
                min={meta.shockMinBps}
                max={meta.shockMaxBps}
                step={meta.shockStepBps}
                value={simState.parallelBps}
                onChange={(e) =>
                  onChangeSimState({ parallelBps: Number(e.target.value) })
                }
                className="w-full accent-[var(--brand-accent)]"
              />
              <div className="grid grid-cols-6 gap-1">
                {meta.shockPresetsBps.map((bps) => {
                  const isSel = simState.parallelBps === bps;
                  return (
                    <button
                      key={bps}
                      id={`hero-preset-${bps}`}
                      type="button"
                      onClick={() => onChangeSimState({ parallelBps: bps })}
                      className={`cursor-pointer rounded border px-1 py-1 font-mono text-[10.5px] font-semibold tabular-nums transition-colors ${
                        isSel
                          ? "border-[var(--brand-accent)] bg-[var(--brand-soft)] text-[var(--brand-accent)]"
                          : "border-[var(--border-hairline)] text-[var(--ink-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--ink-primary)]"
                      }`}
                    >
                      {formatShortShock(bps, family, fixedMetric)}
                    </button>
                  );
                })}
              </div>
            </div>
          ) : (
            <div className="flex flex-col gap-2 rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-panel)] p-3">
              <div className="flex items-baseline justify-between gap-2">
                <label
                  htmlFor="hero-sim-target-slider"
                  className="text-xs font-medium text-[var(--ink-secondary)]"
                >
                  Comprimir toda la curva a
                </label>
                <span className="font-mono text-sm font-bold tabular-nums text-[var(--brand-accent)]">
                  {formatPct(currentTarget, yDec)}
                </span>
              </div>
              <input
                id="hero-sim-target-slider"
                type="range"
                min={targetMin}
                max={targetMax}
                step={targetStep}
                value={currentTarget}
                onChange={(e) =>
                  onChangeSimState({ targetYield: Number(e.target.value) })
                }
                className="w-full accent-[var(--brand-accent)]"
              />
              <div className="grid grid-cols-3 gap-1">
                {[
                  { label: "Media", value: avgBase },
                  {
                    label:
                      isMonthlyRate(family, fixedMetric)
                        ? "−0,5 pp"
                        : "−100 pb",
                    value:
                      avgBase -
                      (isMonthlyRate(family, fixedMetric) ? 0.5 : 1),
                  },
                  {
                    label:
                      isMonthlyRate(family, fixedMetric)
                        ? "−1,0 pp"
                        : "−200 pb",
                    value:
                      avgBase -
                      (isMonthlyRate(family, fixedMetric) ? 1.0 : 2),
                  },
                ].map((opt) => {
                  const clamped = Math.max(
                    targetMin,
                    Math.min(targetMax, Number(opt.value.toFixed(yDec)))
                  );
                  return (
                    <button
                      key={opt.label}
                      type="button"
                      onClick={() => onChangeSimState({ targetYield: clamped })}
                      className="cursor-pointer rounded border border-[var(--border-hairline)] px-1.5 py-1 font-mono text-[10.5px] font-semibold text-[var(--ink-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--ink-primary)]"
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
              {family === "SOBERANOS" && (
                <div className="pt-1">
                  <div className="mb-1 text-[10px] font-semibold uppercase tracking-wider text-[var(--ink-rail-muted)]">
                    Anclas por rating EM (ref.)
                  </div>
                  <div className="grid grid-cols-4 gap-1">
                    {emComparablesData.ratingAnchors.map((anchor) => {
                      const isSel = Math.abs(currentTarget - anchor.targetTirPct) < 0.05;
                      return (
                        <button
                          key={anchor.rating}
                          id={`hero-rating-${anchor.rating.toLowerCase().replace(/[^a-z0-9]/g, "")}`}
                          type="button"
                          onClick={() => onChangeSimState({ targetYield: anchor.targetTirPct })}
                          className={`cursor-pointer rounded border px-1 py-1 font-mono text-[10px] font-semibold tabular-nums transition-colors ${
                            isSel
                              ? "border-[var(--brand-accent)] bg-[var(--brand-soft)] text-[var(--brand-accent)]"
                              : "border-[var(--border-hairline)] text-[var(--ink-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--ink-primary)]"
                          }`}
                        >
                          {anchor.label} {formatNumberAR(anchor.targetTirPct, 1)}%
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* KPIs resumen */}
          <div className="grid grid-cols-3 gap-1.5">
            <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-panel)] px-2.5 py-2">
              <div className="text-[10px] font-semibold uppercase tracking-wide text-[var(--ink-rail-muted)]">
                Var. prom.
              </div>
              <div
                className="mt-0.5 font-mono text-sm font-bold tabular-nums"
                style={{
                  color: !simulation.isActive
                    ? "var(--ink-primary)"
                    : (simulation.avgPriceChangePct ?? 0) >= 0
                      ? CHEAP_COLOR
                      : RICH_COLOR,
                }}
              >
                {formatPct(simulation.avgPriceChangePct, 1, true)}
              </div>
            </div>
            <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-panel)] px-2.5 py-2">
              <div className="text-[10px] font-semibold uppercase tracking-wide text-[var(--ink-rail-muted)]">
                Mayor suba
              </div>
              <div className="mt-0.5 truncate font-mono text-xs font-bold tabular-nums text-[var(--ink-primary)]">
                {simulation.bestWinner
                  ? `${simulation.bestWinner.row.quoteTicker}`
                  : "—"}
              </div>
              <div
                className="font-mono text-[10.5px] tabular-nums"
                style={{
                  color: !simulation.isActive
                    ? "var(--ink-rail-muted)"
                    : (simulation.bestWinner?.priceChangePct ?? 0) >= 0
                      ? CHEAP_COLOR
                      : RICH_COLOR,
                }}
              >
                {formatPct(simulation.bestWinner?.priceChangePct ?? null, 1, true)}
              </div>
            </div>
            <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-panel)] px-2.5 py-2">
              <div className="text-[10px] font-semibold uppercase tracking-wide text-[var(--ink-rail-muted)]">
                Tasa media
              </div>
              <div className="mt-0.5 font-mono text-xs font-bold tabular-nums text-[var(--ink-primary)]">
                {formatPct(simulation.avgBaseYieldPct, yDec)}
              </div>
              <div className="font-mono text-[10.5px] tabular-nums text-[var(--brand-accent)]">
                → {formatPct(simulation.avgSimYieldPct, yDec)}
              </div>
            </div>
          </div>

          {/* Ranking de impacto por bono */}
          <div className="overflow-hidden rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-panel)]">
            <div className="grid grid-cols-[minmax(0,1fr)_auto_auto] gap-2 border-b border-[var(--border-hairline)] px-2.5 py-1.5 text-[10px] font-semibold uppercase tracking-wider text-[var(--ink-rail-muted)]">
              <span>Bono / Tasa</span>
              <span className="text-right">Precio sim.</span>
              <span className="text-right">Var. %</span>
            </div>
            <div className="max-h-[250px] overflow-y-auto divide-y divide-[var(--border-hairline)]">
              {rankedItems.map((it) => {
                const chg = it.priceChangePct;
                const tone =
                  !simulation.isActive || chg === null
                    ? "var(--ink-rail-muted)"
                    : chg >= 0
                      ? CHEAP_COLOR
                      : RICH_COLOR;
                return (
                  <button
                    key={it.row.ticker}
                    type="button"
                    onClick={() => onSelectBond(it.row.ticker)}
                    className="grid w-full cursor-pointer grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-2 px-2.5 py-2 text-left text-xs transition-colors hover:bg-[var(--surface-subtle)]"
                  >
                    <span className="min-w-0">
                      <span className="block truncate font-mono font-semibold text-[var(--ink-primary)]">
                        {it.row.quoteTicker}
                      </span>
                      <span className="block font-mono text-[10.5px] tabular-nums text-[var(--ink-secondary)]">
                        {formatNumberAR(it.baseYieldPct, yDec)}%
                        {simulation.isActive && (
                          <span className="text-[var(--brand-accent)]">
                            {" "}→ {formatNumberAR(it.simulatedYieldPct, yDec)}%
                          </span>
                        )}
                      </span>
                    </span>
                    <span className="text-right font-mono text-[11px] tabular-nums text-[var(--ink-primary)]">
                      {it.simulatedPrice !== null
                        ? formatMoney(it.simulatedPrice, it.row.displayCurrency)
                        : "—"}
                    </span>
                    <span
                      className="min-w-[52px] text-right font-mono text-[11px] font-semibold tabular-nums"
                      style={{ color: tone }}
                    >
                      {formatPct(chg, 1, true)}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          <p className="text-[10.5px] leading-snug text-[var(--ink-rail-muted)]">
            {family === "CER"
              ? "Revaluación exacta por flujos (Fisher): mantiene constante la inflación del escenario."
              : family === "DL"
                ? "Revaluación exacta por flujos (Fisher): mantiene constante el sendero A3500."
                : "Revaluación exacta descontando los flujos proyectados de cada bono (ACT/365)."}
          </p>
        </div>
      )}
    </aside>
  );
}

/* ------------------------------------------------------------------ */
/* Vista definitiva de curvas y simulador en Monitoreo                  */
/* ------------------------------------------------------------------ */

interface ChartHeroBaseProps {
  valuations: BondValuation[];
  analytics: CrossCurveAnalytics;
  onSelectBond: (ticker: string) => void;
}

export interface ChartHeroPanelsProps extends ChartHeroBaseProps {
  activeCurve: CurveFamilyKey;
  onChangeCurve: (next: CurveFamilyKey) => void;
  arsYieldMetric: FixedYieldMetric;
  onChangeArsYieldMetric: (metric: FixedYieldMetric) => void;
  usdPriceBasis?: UsdPriceBasis;
  onChangeUsdPriceBasis?: (basis: UsdPriceBasis) => void;
  canjePct?: number | null;
  showCurveSelector?: boolean;
  extraLinks?: ReactNode;
}

export function ChartHeroPanels({
  valuations,
  analytics,
  onSelectBond,
  activeCurve,
  onChangeCurve,
  arsYieldMetric: fixedMetric,
  onChangeArsYieldMetric,
  usdPriceBasis = "ccl",
  onChangeUsdPriceBasis,
  canjePct = null,
  showCurveSelector = true,
  extraLinks,
}: ChartHeroPanelsProps) {
  const [simByKey, setSimByKey] = useState<Record<string, CurveSimState>>({});
  const [mainView, setMainView] = useState<"curve" | "heatmap">("curve");

  const simKey = `${activeCurve}:${fixedMetric}`;
  const simState = simByKey[simKey] ?? DEFAULT_SIM_STATE;

  const updateSimState = (patch: Partial<CurveSimState>) => {
    setSimByKey((prev) => ({
      ...prev,
      [simKey]: { ...(prev[simKey] ?? DEFAULT_SIM_STATE), ...patch },
    }));
  };

  const resetSimState = () => {
    setSimByKey((prev) => {
      const next = { ...prev };
      delete next[simKey];
      return next;
    });
  };

  const countsByFamily = useMemo(() => {
    const counts: Record<CurveFamilyKey, number> = {
      SOBERANOS: 0,
      BOPREAL: 0,
      FIXED: 0,
      CER: 0,
      TAMAR: 0,
      DUAL: 0,
      DL: 0,
    };
    for (const v of valuations) {
      if (v.isAnomalousQuote || v.marketPrice === null || v.marketPrice <= 0) continue;
      for (const fam of CURVE_FAMILIES) {
        if (matchesCurveFamily(v, fam)) {
          counts[fam] += 1;
          break;
        }
      }
    }
    return counts;
  }, [valuations]);

  const isUsdCurve = activeCurve === "SOBERANOS" || activeCurve === "BOPREAL";
  const usdBasisTag = usdPriceBasis === "mep" ? "MEP" : "CCL";
  const meta = getCurveFamilyMeta(
    activeCurve,
    fixedMetric,
    isUsdCurve ? usdPriceBasis : undefined
  );
  const rows = useMemo(
    () => buildFamilyCurveRows(valuations, analytics, activeCurve, fixedMetric),
    [valuations, analytics, activeCurve, fixedMetric]
  );
  const putRow = rows.find((r) => r.valuation.putHorizon);
  const showHeatmap = activeCurve === "SOBERANOS" && mainView === "heatmap";
  const missingSovereigns = useMemo(() => {
    if (!showHeatmap) return [];
    const shown = new Set(rows.map((r) => r.ticker));
    return valuations
      .filter((v) => matchesCurveFamily(v, "SOBERANOS") && !shown.has(v.bond.ticker))
      .map((v) => v.bond.ticker);
  }, [showHeatmap, rows, valuations]);

  const avgBase =
    rows.length > 0 ? rows.reduce((acc, r) => acc + r.yieldPct, 0) / rows.length : 0;
  const activeSimValue =
    simState.mode === "target"
      ? (simState.targetYield ?? avgBase)
      : simState.parallelBps;

  const simulation = useMemo(
    () => simulateCurve(rows, activeCurve, simState.mode, activeSimValue, fixedMetric),
    [rows, activeCurve, simState.mode, activeSimValue, fixedMetric]
  );

  const legendItems = useMemo(() => {
    const base: Array<{ label: string; color: string; shape?: "dot" | "sq" | "dashed" }> =
      activeCurve === "SOBERANOS"
        ? [...CURVE_LEGEND]
        : [{ label: `${meta.label} (${meta.yieldShortLabel})`, color: SINGLE_CURVE_COLOR }];
    if (simulation.isActive) {
      base.push({
        label:
          simulation.mode === "target"
            ? `Objetivo ${formatPct(activeSimValue, isMonthlyRate(activeCurve, fixedMetric) ? 2 : 1)}`
            : `Simulada (${formatShockLabel(simState.parallelBps, activeCurve, fixedMetric)})`,
        color: SIM_COLOR,
        shape: "dashed",
      });
    }
    return base;
  }, [activeCurve, meta, simulation.isActive, simulation.mode, activeSimValue, simState.parallelBps, fixedMetric]);

  return (
    <div className="flex flex-col gap-4">
      {/* Selector de curvas / familias ARRIBA del gráfico */}
      {showCurveSelector && (
        <div
          className={`${CARD} flex flex-wrap items-center justify-between gap-2 px-3 py-2`}
          role="toolbar"
          aria-label="Seleccionar curva de bonos"
        >
          <div className="flex flex-wrap items-center gap-1">
            {CURVE_FAMILIES.map((fam) => {
              const famMeta = getCurveFamilyMeta(fam);
              const isActive = fam === activeCurve;
              const count = countsByFamily[fam];
              return (
                <button
                  key={fam}
                  id={`hero-curve-${fam.toLowerCase()}`}
                  type="button"
                  aria-pressed={isActive}
                  onClick={() => onChangeCurve(fam)}
                  className={`inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-semibold transition-colors ${
                    isActive
                      ? "accent-solid shadow-xs"
                      : "text-[var(--ink-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--ink-primary)]"
                  }`}
                >
                  <span>{famMeta.shortLabel}</span>
                  <span
                    className={`rounded px-1 font-mono text-[10px] leading-tight ${
                      isActive ? "bg-black/15" : "bg-[var(--surface-subtle)] text-[var(--ink-rail-muted)]"
                    }`}
                  >
                    {count}
                  </span>
                </button>
              );
            })}
          </div>

          {extraLinks}
        </div>
      )}

      {/* Gráfico protagonista + Simulador de curva */}
      <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_360px]">
        <section className={`${CARD} flex flex-col px-4 py-4`}>
          <SectionTitle
            icon={showHeatmap ? <Grid3x3 className="h-4 w-4" /> : <LineChartIcon className="h-4 w-4" />}
            title={
              showHeatmap
                ? `Mapa de calor · ${meta.shortLabel} · ${meta.yieldLabel}`
                : `Curva ${meta.label} · ${meta.yieldLabel} · banda ±${formatNumberAR(meta.band, meta.band < 0.2 ? 2 : 2)} pp`
            }
            subtitle={
              showHeatmap
                ? "Cuánto cambia el precio, en %, si el bono pasa a rendir la TIR de la columna."
                : putRow
                ? `${meta.description} ${putRow.valuation.quoteTicker} va al put del ${formatDateAR(putRow.valuation.putHorizon!.date)}, no a su vencimiento de ${putRow.valuation.bond.maturityDate.slice(0, 4)}.`
                : meta.description
            }
            right={
              isPesoRateFamily(activeCurve) ? (
                <ArsMetricToggle
                  value={fixedMetric}
                  onChange={onChangeArsYieldMetric}
                  idPrefix="hero-ars"
                />
              ) : isUsdCurve && onChangeUsdPriceBasis ? (
                <div
                  className="inline-flex rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-subtle)] p-0.5 text-[11px]"
                  role="group"
                  aria-label="Base de dólar para la curva (MEP o CCL)"
                >
                  <button
                    id="hero-usd-mep"
                    type="button"
                    aria-pressed={usdPriceBasis === "mep"}
                    title="Expresar curva y precios en dólar MEP (especies D)"
                    onClick={() => onChangeUsdPriceBasis("mep")}
                    className={`cursor-pointer rounded-md px-2.5 py-1 font-mono font-semibold transition-colors ${
                      usdPriceBasis === "mep"
                        ? "accent-solid shadow-xs"
                        : "text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                    }`}
                  >
                    MEP
                  </button>
                  <button
                    id="hero-usd-ccl"
                    type="button"
                    aria-pressed={usdPriceBasis === "ccl"}
                    title="Expresar curva y precios en dólar CCL / Cable (especies C)"
                    onClick={() => onChangeUsdPriceBasis("ccl")}
                    className={`cursor-pointer rounded-md px-2.5 py-1 font-mono font-semibold transition-colors ${
                      usdPriceBasis === "ccl"
                        ? "accent-solid shadow-xs"
                        : "text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                    }`}
                  >
                    CCL
                  </button>
                </div>
              ) : undefined
            }
          />
          {isUsdCurve &&
            usdPriceBasis === "mep" &&
            canjePct !== null &&
            canjePct > CANJE_WARNING_PCT &&
            onChangeUsdPriceBasis && (
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--signal-warn)]/40 bg-[var(--signal-warn-soft)] px-3 py-2 text-xs text-[var(--ink-primary)]">
                <span>
                  Viendo precios en <strong>MEP</strong> con el canje en{" "}
                  <strong className="font-mono">{formatPct(canjePct, 2)}</strong>. Las TIRs
                  del tramo corto quedan por debajo de CCL (Cable): para comparar con el EMBI,
                  usá CCL.
                </span>
                <button
                  id="hero-switch-to-ccl"
                  type="button"
                  onClick={() => onChangeUsdPriceBasis("ccl")}
                  className="cursor-pointer rounded-md border border-[var(--signal-warn)]/50 bg-[var(--surface-panel)] px-2 py-1 font-semibold text-[var(--signal-warn)] hover:bg-[var(--surface-hover)]"
                >
                  Ver en CCL
                </button>
              </div>
            )}
          <div className="flex flex-wrap items-center justify-between gap-2">
            {activeCurve === "SOBERANOS" && (
              <div
                className="inline-flex rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-subtle)] p-0.5 text-[11px]"
                role="group"
                aria-label="Ver la curva o el mapa de calor"
              >
                {(["curve", "heatmap"] as const).map((view) => (
                  <button
                    key={view}
                    id={`hero-view-${view}`}
                    type="button"
                    aria-pressed={mainView === view}
                    onClick={() => setMainView(view)}
                    className={`inline-flex cursor-pointer items-center gap-1.5 rounded-md px-2.5 py-1 font-semibold transition-colors ${
                      mainView === view
                        ? "accent-solid shadow-xs"
                        : "text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                    }`}
                  >
                    {view === "curve" ? <LineChartIcon className="h-3 w-3" /> : <Grid3x3 className="h-3 w-3" />}
                    {view === "curve" ? "Curva" : "Mapa de calor"}
                  </button>
                ))}
              </div>
            )}
            {!showHeatmap && <Legend items={legendItems} />}
          </div>
          <div className="mt-2 flex flex-1 flex-col">
            {showHeatmap ? (
              <YieldHeatmap
                rows={rows}
                missingTickers={missingSovereigns}
                usdPriceBasis={usdPriceBasis}
                yieldLabel={meta.yieldShortLabel}
                selectedLevelPct={simState.mode === "target" ? activeSimValue : null}
                onSelectBond={onSelectBond}
                onSelectLevel={(targetYield) => updateSimState({ mode: "target", targetYield })}
              />
            ) : (
              <FlexibleCurveChart
                family={activeCurve}
                rows={rows}
                analytics={analytics}
                fixedMetric={fixedMetric}
                usdPriceBasis={isUsdCurve ? usdPriceBasis : undefined}
                simulation={simulation}
                minHeight={430}
                showBand
                onSelectBond={onSelectBond}
              />
            )}
          </div>
        </section>

        <CurveSimulatorPanel
          family={activeCurve}
          rows={rows}
          analytics={analytics}
          fixedMetric={fixedMetric}
          usdPriceBasis={isUsdCurve ? usdPriceBasis : undefined}
          simState={simState}
          simulation={simulation}
          onChangeSimState={updateSimState}
          onResetSim={resetSimState}
          onSelectBond={onSelectBond}
        />
      </div>

      {/* Comparativas inferiores sincronizadas con la curva seleccionada */}
      <div className="grid gap-4 xl:grid-cols-2">
        <section className={`${CARD} px-4 py-4`}>
          <SectionTitle
            icon={<Target className="h-4 w-4" />}
            title={`Precio vs valor presente · ${meta.shortLabel}${isUsdCurve ? ` (${usdBasisTag})` : ""}`}
            subtitle="El aro es el precio de hoy; el punto lleno, lo que vale según el modelo."
          />
          <Legend
            items={[
              { label: "Precio de mercado", color: "var(--ink-primary)" },
              { label: "Valor presente, barato", color: CHEAP_COLOR },
              { label: "Valor presente, caro", color: RICH_COLOR },
            ]}
          />
          <div className="mt-2">
            <PriceValueDumbbell rows={rows} onSelectBond={onSelectBond} />
          </div>
        </section>
        <section className={`${CARD} px-4 py-4`}>
          <SectionTitle
            icon={<Target className="h-4 w-4" />}
            title={`Margen frente al modelo · ${meta.shortLabel}${isUsdCurve ? ` (${usdBasisTag})` : ""}`}
          />
          <Legend items={EDGE_LEGEND} />
          <ModelEdgeBars rows={rows} onSelectBond={onSelectBond} />
        </section>
      </div>
    </div>
  );
}

