"use client";

/**
 * Layout Lab — cuatro maneras de ordenar el Monitoreo para probar cuál se entiende mejor.
 *
 * A · Espacio de trabajo: indicadores + curva + barato/caro arriba de la vista habitual.
 * B · Gráfico protagonista: curva grande con banda y lectura escrita, después la vista habitual.
 * C · Lectura guiada: resumen en tres pasos (Panorama, Arbitrajes, Ejecución).
 * D · Tres paneles: lista de bonos, ficha del bono y panel de ejecución en una sola pantalla.
 *
 * Todo sale de las valuaciones en vivo; no hay datos inventados.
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
  Columns3,
  Filter,
  Gauge,
  LayoutDashboard,
  LineChart as LineChartIcon,
  RotateCcw,
  Search,
  SlidersHorizontal,
  Target,
} from "lucide-react";
import type {
  BondValuation,
  CrossCurveAnalytics,
  LiveFxSnapshot,
  MarketQuote,
  StrategiesAnalytics,
} from "@/types/turbonos";
import type { TestLayout } from "@/lib/storage";
import { computeStrategySignals, type StrategySignal } from "@/engine/decisionEngine";
import {
  CURVE_FAMILIES,
  buildFamilyCurveInsights,
  buildFamilyCurveRows,
  buildSimulatedCurveLine,
  getCurveFamilyMeta,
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
import { formatMoney, formatNumberAR, formatPct } from "@/lib/format";
import { BondFlowsChart } from "./Charts";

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

export const TEST_LAYOUT_OPTIONS: Array<{
  key: TestLayout;
  label: string;
  hint: string;
  icon: typeof LayoutDashboard;
}> = [
  { key: "A", label: "Espacio", hint: "Indicadores, curva y barato/caro arriba de la tabla", icon: LayoutDashboard },
  { key: "B", label: "Gráfico", hint: "La curva como protagonista, con su lectura", icon: LineChartIcon },
  { key: "C", label: "Lectura", hint: "Resumen del día en tres pasos", icon: BookOpenText },
  { key: "D", label: "Paneles", hint: "Lista, ficha y ejecución en una pantalla", icon: Columns3 },
];

/* ------------------------------------------------------------------ */
/* Selector                                                             */
/* ------------------------------------------------------------------ */

export function TestLayoutSwitcher({
  value,
  onChange,
}: {
  value: TestLayout;
  onChange: (next: TestLayout) => void;
}) {
  return (
    <div
      className={`${CARD} flex flex-wrap items-center justify-between gap-2 px-3 py-2`}
    >
      <div className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-wider text-[var(--ink-secondary)]">
        <Gauge className="h-3.5 w-3.5 text-[var(--brand-accent)]" />
        Layout en prueba
      </div>
      <div
        role="radiogroup"
        aria-label="Elegir layout del Monitoreo"
        className="flex flex-wrap gap-1 rounded-lg border border-[var(--border-hairline)] p-0.5"
      >
        {TEST_LAYOUT_OPTIONS.map((opt) => {
          const isActive = opt.key === value;
          const Icon = opt.icon;
          return (
            <button
              key={opt.key}
              type="button"
              role="radio"
              aria-checked={isActive}
              title={opt.hint}
              onClick={() => onChange(opt.key)}
              className={`inline-flex cursor-pointer items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-semibold transition-colors ${
                isActive
                  ? "accent-solid shadow-xs"
                  : "text-[var(--ink-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--ink-primary)]"
              }`}
            >
              <span className="font-mono">{opt.key}</span>
              <Icon className="h-3.5 w-3.5" />
              {opt.label}
            </button>
          );
        })}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Datos derivados                                                      */
/* ------------------------------------------------------------------ */

function useSovereignRows(valuations: BondValuation[], analytics: CrossCurveAnalytics) {
  return useMemo(
    () => buildFamilyCurveRows(valuations, analytics, "SOBERANOS"),
    [valuations, analytics]
  );
}

function computeNiceTicks(min: number, max: number, targetCount = 6): number[] {
  const span = Math.max(1e-6, max - min);
  const rawStep = span / Math.max(2, targetCount - 1);
  const mag = Math.pow(10, Math.floor(Math.log10(rawStep)));
  const norm = rawStep / mag;
  const niceNorm = norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 5 ? 5 : 10;
  const step = niceNorm * mag;
  const start = Math.floor(min / step) * step;
  const end = Math.ceil(max / step) * step;
  const ticks: number[] = [];
  for (let t = start; t <= end + step * 0.001 && ticks.length < 12; t += step) {
    ticks.push(Number(t.toFixed(6)));
  }
  return ticks;
}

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
/* Indicadores                                                          */
/* ------------------------------------------------------------------ */

export interface KpiInputs {
  liveFx: LiveFxSnapshot;
  embiBps: number | null;
  tamarTna: number | null;
  caucion1dTna: number | null;
}

function KpiTiles({ liveFx, embiBps, tamarTna, caucion1dTna, count = 4 }: KpiInputs & { count?: number }) {
  const tiles = [
    {
      label: "Riesgo país (EMBI)",
      value: embiBps !== null ? formatNumberAR(embiBps, 0) : "—",
      unit: "pb",
      sub: "Spread soberano sobre Tesoro EE.UU.",
    },
    {
      label: "Dólar MEP",
      value: liveFx.mep !== null ? `$${formatNumberAR(liveFx.mep, 2)}` : "—",
      unit: "",
      sub:
        liveFx.mepPctChange !== null
          ? `${formatPct(liveFx.mepPctChange, 2, true)} hoy`
          : "Sin variación disponible",
    },
    {
      label: "Canje CCL / MEP",
      value: liveFx.canjePct !== null ? formatNumberAR(liveFx.canjePct, 2) : "—",
      unit: "%",
      sub: liveFx.ccl !== null ? `CCL $${formatNumberAR(liveFx.ccl, 2)}` : "CCL sin dato",
    },
    {
      label: "TAMAR / Caución 1d",
      value: tamarTna !== null ? formatNumberAR(tamarTna, 2) : "—",
      unit: "%",
      sub:
        caucion1dTna !== null
          ? `Caución 1d ${formatNumberAR(caucion1dTna, 2)}% TNA`
          : "Caución sin dato",
    },
  ].slice(0, count);

  return (
    <div className={`grid gap-3 ${count === 3 ? "sm:grid-cols-3" : "sm:grid-cols-2 xl:grid-cols-4"}`}>
      {tiles.map((t) => (
        <div key={t.label} className={`${CARD} flex flex-col gap-1.5 px-4 py-3.5`}>
          <span className="text-[10.5px] font-semibold uppercase tracking-wider text-[var(--ink-rail-muted)]">
            {t.label}
          </span>
          <span className="font-mono text-2xl font-semibold text-[var(--ink-primary)] tabular-nums">
            {t.value}
            {t.unit && (
              <span className="ml-1 text-sm font-medium text-[var(--ink-secondary)]">{t.unit}</span>
            )}
          </span>
          <span className="text-xs text-[var(--ink-secondary)]">{t.sub}</span>
        </div>
      ))}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Curvas flexibles (Recharts armonizado + overlay de simulación)       */
/* ------------------------------------------------------------------ */

const SIM_COLOR = "var(--brand-accent)";
const SINGLE_CURVE_COLOR = "var(--signal-pos)";
const MAX_COMPARISON_ROWS = 16;

interface CurveDatum {
  x: number;
  y?: number;
  band?: [number, number];
  ticker?: string;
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
  if (family === "FIXED" && fixedMetric === "tem") {
    return `${sign}${formatNumberAR(abs / 100, abs % 10 === 0 ? 1 : 2)} pp`;
  }
  return `${sign}${formatNumberAR(abs, 0)} pb`;
}

function formatShortShock(bps: number, family: CurveFamilyKey, fixedMetric: FixedYieldMetric): string {
  if (bps === 0) return "0";
  const sign = bps > 0 ? "+" : "−";
  const abs = Math.abs(bps);
  if (family === "FIXED" && fixedMetric === "tem") {
    return `${sign}${formatNumberAR(abs / 100, abs % 10 === 0 ? 1 : 2)}`;
  }
  return `${sign}${abs}`;
}

function FlexibleCurveTooltip({
  active,
  payload,
  family,
  fixedMetric,
}: {
  active?: boolean;
  payload?: Array<{ payload: CurveDatum }>;
  family: CurveFamilyKey;
  fixedMetric: FixedYieldMetric;
}) {
  const d =
    payload?.find((p) => p.payload?.ticker && !p.payload.isSimulated)?.payload ??
    payload?.find((p) => p.payload?.ticker)?.payload;
  if (!active || !d || !d.ticker) return null;

  const meta = getCurveFamilyMeta(family, fixedMetric);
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
        {d.ticker}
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
            <span className="text-[var(--ink-secondary)]">Precio</span>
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

function FlexibleCurveChart({
  family,
  rows,
  analytics,
  fixedMetric = "tem",
  simulation = null,
  height,
  showBand,
  onSelectBond,
}: {
  family: CurveFamilyKey;
  rows: FamilyCurveRow[];
  analytics: CrossCurveAnalytics;
  fixedMetric?: FixedYieldMetric;
  simulation?: CurveSimulationResult | null;
  height: number;
  showBand?: boolean;
  onSelectBond: (ticker: string) => void;
}) {
  const meta = getCurveFamilyMeta(family, fixedMetric);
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

  const xDomain: [number, number] | ["dataMin - 0.3", "dataMax + 0.3"] = useMemo(() => {
    if (meta.xAxisKind === "md") return ["dataMin - 0.3", "dataMax + 0.3"];
    const xs = rows.map((r) => r.x);
    if (xs.length === 0) return [0, 365];
    const minX = Math.min(...xs);
    const maxX = Math.max(...xs);
    const pad = Math.max(15, (maxX - minX) * 0.08);
    return [Math.max(0, Math.floor(minX - pad)), Math.ceil(maxX + pad)];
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
  const yDecimals = family === "FIXED" && fixedMetric === "tem" ? 2 : 1;

  return (
    <div style={{ height }} className="w-full">
      <ResponsiveContainer width="100%" height="100%">
        <ComposedChart margin={{ top: 10, right: 18, bottom: 20, left: 2 }}>
          <CartesianGrid stroke={GRID_COLOR} strokeDasharray="3 3" />
          <XAxis
            type="number"
            dataKey="x"
            domain={xDomain}
            tick={AXIS_TICK}
            stroke="var(--border-strong)"
            tickFormatter={(v: number) =>
              meta.xAxisKind === "md" ? formatNumberAR(v, 0) : `${Math.round(v)}d`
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
              <FlexibleCurveTooltip family={family} fixedMetric={fixedMetric} />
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
            {showLabels && (
              <LabelList
                dataKey="ticker"
                position={isDualLaw ? "bottom" : "top"}
                offset={8}
                fontSize={10}
                fill="var(--ink-rail-muted)"
              />
            )}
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
              {showLabels && (
                <LabelList
                  dataKey="ticker"
                  position="top"
                  offset={8}
                  fontSize={10}
                  fill="var(--ink-rail-muted)"
                />
              )}
            </Scatter>
          )}
        </ComposedChart>
      </ResponsiveContainer>
    </div>
  );
}

function SovereignCurveChart({
  rows,
  analytics,
  height,
  showBand,
  onSelectBond,
}: {
  rows: FamilyCurveRow[];
  analytics: CrossCurveAnalytics;
  height: number;
  showBand?: boolean;
  onSelectBond: (ticker: string) => void;
}) {
  return (
    <FlexibleCurveChart
      family="SOBERANOS"
      rows={rows}
      analytics={analytics}
      height={height}
      showBand={showBand}
      onSelectBond={onSelectBond}
    />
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
    .map((r) => ({ ticker: r.ticker, edge: Number(r.edgePct.toFixed(2)) }));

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
              dataKey="ticker"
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
                {`${r.ticker}: precio ${formatMoney(r.price, r.displayCurrency)} · valor presente ${formatMoney(r.pv, r.displayCurrency)} (${formatPct(r.edgePct, 2, true)})`}
              </title>
              <text x={0} y={y + 4} fontSize={11} fill="var(--ink-primary)" fontFamily="var(--font-mono-active)">
                {r.ticker}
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
  fixedMetric = "tem",
}: {
  family: CurveFamilyKey;
  rows: FamilyCurveRow[];
  analytics: CrossCurveAnalytics;
  fixedMetric?: FixedYieldMetric;
}) {
  const items = buildFamilyCurveInsights(family, rows, analytics, fixedMetric);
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
/* Simulador de curva (panel derecho de Layout B)                       */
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
  simState: CurveSimState;
  simulation: CurveSimulationResult;
  onChangeSimState: (patch: Partial<CurveSimState>) => void;
  onResetSim: () => void;
  onSelectBond: (ticker: string) => void;
}) {
  const [panelTab, setPanelTab] = useState<"sim" | "read">("sim");
  const meta = getCurveFamilyMeta(family, fixedMetric);

  const avgBase = simulation.avgBaseYieldPct ?? 0;
  const minCurveY = rows.length > 0 ? Math.min(...rows.map((r) => r.yieldPct)) : 0;
  const maxCurveY = rows.length > 0 ? Math.max(...rows.map((r) => r.yieldPct)) : 15;
  const targetStep = family === "FIXED" && fixedMetric === "tem" ? 0.05 : 0.25;
  const targetMin =
    family === "FIXED" && fixedMetric === "tem"
      ? Math.max(0, Number((minCurveY - 1.5).toFixed(2)))
      : Math.max(-2, Math.floor(minCurveY - 5));
  const targetMax =
    family === "FIXED" && fixedMetric === "tem"
      ? Number((maxCurveY + 1.5).toFixed(2))
      : Math.ceil(maxCurveY + 4);
  const currentTarget =
    simState.targetYield ??
    Number(avgBase.toFixed(family === "FIXED" && fixedMetric === "tem" ? 2 : 1));

  const rankedItems = useMemo(() => {
    const copy = [...simulation.items];
    if (simulation.isActive) {
      copy.sort((a, b) => (b.priceChangePct ?? -999) - (a.priceChangePct ?? -999));
    }
    return copy;
  }, [simulation]);

  const yDec = family === "FIXED" && fixedMetric === "tem" ? 2 : 1;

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
            id="lab-b-tab-sim"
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
            id="lab-b-tab-read"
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
            id="lab-b-sim-reset"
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
                id="lab-b-sim-mode-parallel"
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
                id="lab-b-sim-mode-target"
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
                  htmlFor="lab-b-sim-slider"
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
                id="lab-b-sim-slider"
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
                      id={`lab-b-preset-${bps}`}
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
                  htmlFor="lab-b-sim-target-slider"
                  className="text-xs font-medium text-[var(--ink-secondary)]"
                >
                  Comprimir toda la curva a
                </label>
                <span className="font-mono text-sm font-bold tabular-nums text-[var(--brand-accent)]">
                  {formatPct(currentTarget, yDec)}
                </span>
              </div>
              <input
                id="lab-b-sim-target-slider"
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
                      family === "FIXED" && fixedMetric === "tem"
                        ? "−0,5 pp"
                        : "−100 pb",
                    value:
                      avgBase -
                      (family === "FIXED" && fixedMetric === "tem" ? 0.5 : 1),
                  },
                  {
                    label:
                      family === "FIXED" && fixedMetric === "tem"
                        ? "−1,0 pp"
                        : "−200 pb",
                    value:
                      avgBase -
                      (family === "FIXED" && fixedMetric === "tem" ? 1.0 : 2),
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
                  ? `${simulation.bestWinner.row.ticker}`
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
                        {it.row.ticker}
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
/* Layout A y B: paneles que van arriba de la vista habitual            */
/* ------------------------------------------------------------------ */

interface LabBaseProps extends KpiInputs {
  valuations: BondValuation[];
  analytics: CrossCurveAnalytics;
  onSelectBond: (ticker: string) => void;
}

export function WorkspaceTopPanels(props: LabBaseProps) {
  const rows = useSovereignRows(props.valuations, props.analytics);
  return (
    <div className="flex flex-col gap-4">
      <KpiTiles {...props} />
      <div className="grid gap-4 xl:grid-cols-[minmax(0,1.45fr)_minmax(0,1fr)]">
        <section className={`${CARD} px-4 py-4`}>
          <SectionTitle
            icon={<LineChartIcon className="h-4 w-4" />}
            title="Curva hard dollar · TIR vs duración"
            subtitle="Cada punto es un bono. Clic para abrir la ficha."
          />
          <Legend items={CURVE_LEGEND} />
          <SovereignCurveChart rows={rows} analytics={props.analytics} height={360} onSelectBond={props.onSelectBond} />
        </section>
        <section className={`${CARD} px-4 py-4`}>
          <SectionTitle
            icon={<Target className="h-4 w-4" />}
            title="Barato o caro vs modelo"
            subtitle="Valor presente (DCF) contra precio de mercado."
          />
          <ModelEdgeBars rows={rows} onSelectBond={props.onSelectBond} />
        </section>
      </div>
    </div>
  );
}

export interface ChartHeroPanelsProps extends LabBaseProps {
  activeCurve: CurveFamilyKey;
  onChangeCurve: (next: CurveFamilyKey) => void;
  showCurveSelector?: boolean;
  syncTable?: boolean;
  onToggleSyncTable?: () => void;
  totalValuationsCount?: number;
}

export function ChartHeroPanels({
  valuations,
  analytics,
  onSelectBond,
  activeCurve,
  onChangeCurve,
  showCurveSelector = true,
  syncTable = true,
  onToggleSyncTable,
  totalValuationsCount,
}: ChartHeroPanelsProps) {
  const [fixedMetric, setFixedMetric] = useState<FixedYieldMetric>("tem");
  const [simByKey, setSimByKey] = useState<Record<string, CurveSimState>>({});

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

  const meta = getCurveFamilyMeta(activeCurve, fixedMetric);
  const rows = useMemo(
    () => buildFamilyCurveRows(valuations, analytics, activeCurve, fixedMetric),
    [valuations, analytics, activeCurve, fixedMetric]
  );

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
            ? `Objetivo ${formatPct(activeSimValue, activeCurve === "FIXED" && fixedMetric === "tem" ? 2 : 1)}`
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
                  id={`lab-b-curve-${fam.toLowerCase()}`}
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

          {onToggleSyncTable && (
            <button
              id="lab-b-sync-table"
              type="button"
              aria-pressed={syncTable}
              onClick={onToggleSyncTable}
              title="Al activar, la tabla DCF inferior muestra únicamente los bonos de la curva seleccionada"
              className={`inline-flex cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[11px] font-semibold transition-colors ${
                syncTable
                  ? "border-[var(--brand-accent)]/40 bg-[var(--brand-soft)] text-[var(--brand-accent)]"
                  : "border-[var(--border-hairline)] text-[var(--ink-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--ink-primary)]"
              }`}
            >
              <Filter className="h-3 w-3" />
              {syncTable
                ? `Tabla filtrada: ${meta.shortLabel}`
                : `Tabla: Todos (${totalValuationsCount ?? valuations.length})`}
            </button>
          )}
        </div>
      )}

      {/* Gráfico protagonista + Simulador de curva */}
      <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_360px]">
        <section className={`${CARD} flex flex-col px-4 py-4`}>
          <SectionTitle
            icon={<LineChartIcon className="h-4 w-4" />}
            title={`Curva ${meta.label} · ${meta.yieldLabel} · banda ±${formatNumberAR(meta.band, meta.band < 0.2 ? 2 : 2)} pp`}
            subtitle={meta.description}
            right={
              activeCurve === "FIXED" ? (
                <div
                  className="inline-flex rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-subtle)] p-0.5 text-[11px]"
                  role="group"
                  aria-label="Métrica de tasa fija"
                >
                  <button
                    id="lab-b-fixed-tem"
                    type="button"
                    onClick={() => setFixedMetric("tem")}
                    className={`cursor-pointer rounded-md px-2 py-1 font-mono font-semibold ${
                      fixedMetric === "tem"
                        ? "bg-[var(--surface-panel)] text-[var(--ink-primary)] shadow-xs"
                        : "text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                    }`}
                  >
                    TEM
                  </button>
                  <button
                    id="lab-b-fixed-tea"
                    type="button"
                    onClick={() => setFixedMetric("tea")}
                    className={`cursor-pointer rounded-md px-2 py-1 font-mono font-semibold ${
                      fixedMetric === "tea"
                        ? "bg-[var(--surface-panel)] text-[var(--ink-primary)] shadow-xs"
                        : "text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                    }`}
                  >
                    TEA
                  </button>
                </div>
              ) : undefined
            }
          />
          <Legend items={legendItems} />
          <div className="mt-2">
            <FlexibleCurveChart
              family={activeCurve}
              rows={rows}
              analytics={analytics}
              fixedMetric={fixedMetric}
              simulation={simulation}
              height={430}
              showBand
              onSelectBond={onSelectBond}
            />
          </div>
        </section>

        <CurveSimulatorPanel
          family={activeCurve}
          rows={rows}
          analytics={analytics}
          fixedMetric={fixedMetric}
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
            title={`Precio vs valor presente · ${meta.shortLabel}`}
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
            title={`Margen frente al modelo · ${meta.shortLabel}`}
          />
          <Legend items={EDGE_LEGEND} />
          <ModelEdgeBars rows={rows} onSelectBond={onSelectBond} />
        </section>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Layout C: lectura guiada                                             */
/* ------------------------------------------------------------------ */

const STATUS_META: Record<StrategySignal["status"], { label: string; color: string }> = {
  go: { label: "Favorable", color: "var(--signal-pos)" },
  watch: { label: "Vigilar", color: "var(--signal-warn)" },
  off: { label: "Desfavorable", color: "var(--signal-neg)" },
  nodata: { label: "Sin datos", color: "var(--ink-rail-muted)" },
};

function Step({ n, group, title, body }: { n: number; group: string; title: string; body: string }) {
  return (
    <div className="flex flex-col gap-1.5">
      <span className="font-mono text-[11px] font-semibold tracking-wider text-[var(--brand-accent)]">
        0{n} · {group.toUpperCase()}
      </span>
      <h2 className="text-xl font-semibold text-[var(--ink-primary)]">{title}</h2>
      <p className="max-w-3xl text-sm leading-relaxed text-[var(--ink-secondary)]">{body}</p>
    </div>
  );
}

export function GuidedSummary(
  props: LabBaseProps & {
    strategies: StrategiesAnalytics;
    quotes: Record<string, MarketQuote>;
    caucion7dTna: number | null;
    caucion30dTna: number | null;
    onGoToStrategies: () => void;
  }
) {
  const rows = useSovereignRows(props.valuations, props.analytics);
  const signals = useMemo(
    () =>
      computeStrategySignals({
        valuations: props.valuations,
        quotes: props.quotes,
        strategies: props.strategies,
        embiBps: props.embiBps,
        canjePct: props.liveFx.canjePct,
        caucion7dTna: props.caucion7dTna,
        caucion30dTna: props.caucion30dTna,
      }),
    [props.valuations, props.quotes, props.strategies, props.embiBps, props.liveFx.canjePct, props.caucion7dTna, props.caucion30dTna]
  );
  const rank: Record<StrategySignal["status"], number> = { go: 0, watch: 1, off: 2, nodata: 3 };
  const top = [...signals].sort((a, b) => rank[a.status] - rank[b.status]).slice(0, 3);
  const cheapest = [...rows].sort((a, b) => b.edgePct - a.edgePct)[0];
  const richest = [...rows].sort((a, b) => a.edgePct - b.edgePct)[0];

  const dayText = [
    props.embiBps !== null ? `El riesgo país está en ${formatNumberAR(props.embiBps, 0)} pb.` : null,
    props.liveFx.mep !== null
      ? `El MEP cotiza $${formatNumberAR(props.liveFx.mep, 2)}${
          props.liveFx.mepPctChange !== null ? ` (${formatPct(props.liveFx.mepPctChange, 2, true)} en el día)` : ""
        }.`
      : null,
    props.liveFx.canjePct !== null ? `El canje CCL/MEP está en ${formatNumberAR(props.liveFx.canjePct, 2)}%.` : null,
  ]
    .filter(Boolean)
    .join(" ");

  const valueText =
    cheapest && richest
      ? `Comparamos el precio de cada soberano con su valor presente. El más barato es ${cheapest.ticker} (${formatPct(cheapest.edgePct, 2, true)}) y el más caro ${richest.ticker} (${formatPct(richest.edgePct, 2, true)}).`
      : "Comparamos el precio de cada soberano con su valor presente.";

  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-9 py-2">
      <section className="flex flex-col gap-4">
        <Step n={1} group="Panorama" title="El día en 30 segundos" body={dayText || "Esperando datos de mercado."} />
        <KpiTiles {...props} count={3} />
      </section>

      <section className="flex flex-col gap-4">
        <Step n={2} group="Arbitrajes" title="Dónde está el valor" body={valueText} />
        <div className={`${CARD} grid gap-6 p-5 lg:grid-cols-2`}>
          <div className="flex flex-col gap-2">
            <Legend items={EDGE_LEGEND} />
            <ModelEdgeBars rows={rows} onSelectBond={props.onSelectBond} />
          </div>
          <div className="flex flex-col gap-2">
            <Legend items={CURVE_LEGEND} />
            <SovereignCurveChart rows={rows} analytics={props.analytics} height={300} onSelectBond={props.onSelectBond} />
            <p className="text-xs leading-relaxed text-[var(--ink-secondary)]">
              Los bonos con ley argentina (verde) rinden más que los de ley NY con el mismo plazo. Esa prima explica
              buena parte de los AL que aparecen baratos.
            </p>
          </div>
        </div>
      </section>

      <section className="flex flex-col gap-4">
        <Step
          n={3}
          group="Ejecución"
          title="Qué estrategias tienen sentido hoy"
          body="Sale del semáforo de estrategias. Cada señal trae su motivo, nunca solo el color."
        />
        {top.length === 0 ? (
          <EmptyNote>El semáforo no tiene señales con los datos actuales.</EmptyNote>
        ) : (
          <div className="grid gap-3 md:grid-cols-3">
            {top.map((s) => {
              const meta = STATUS_META[s.status];
              return (
                <article key={s.id} className={`${CARD} flex flex-col gap-2.5 p-4`}>
                  <span
                    className="self-start rounded-md px-2 py-0.5 text-[10.5px] font-bold uppercase tracking-wider text-[var(--brand-ink-on)]"
                    style={{ backgroundColor: meta.color }}
                  >
                    ● {meta.label}
                  </span>
                  <h3 className="text-base font-semibold text-[var(--ink-primary)]">{s.name}</h3>
                  <p className="font-mono text-xs text-[var(--ink-secondary)]">{s.metric}</p>
                  <p className="text-sm leading-relaxed text-[var(--ink-secondary)]">{s.action}</p>
                  <button
                    type="button"
                    onClick={props.onGoToStrategies}
                    className="mt-auto cursor-pointer self-start text-sm font-semibold text-[var(--brand-accent)] hover:text-[var(--brand-accent-hover)]"
                  >
                    Ver en Estrategias →
                  </button>
                </article>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Layout D: tres paneles                                               */
/* ------------------------------------------------------------------ */

const WATCH_FAMILIES: Array<{ key: string; label: string; match: (v: BondValuation) => boolean }> = [
  { key: "HD", label: "Soberanos", match: (v) => v.bond.type === "HARD_DOLLAR" },
  { key: "BOPREAL", label: "BOPREAL", match: (v) => v.bond.type === "BOPREAL" },
  { key: "FIXED", label: "Fija", match: (v) => v.bond.type === "FIXED" },
  { key: "CER", label: "CER", match: (v) => v.bond.type === "CER" },
  { key: "TAMAR", label: "TAMAR", match: (v) => v.bond.type === "TAMAR" || v.bond.type.startsWith("DUAL") },
  { key: "DL", label: "DL", match: (v) => v.bond.type === "DOLLAR_LINKED" },
];

function priceAtYield(v: BondValuation, teaPct: number): number | null {
  const r = teaPct / 100;
  if (!Number.isFinite(r) || r <= -0.95) return null;
  let sum = 0;
  for (const f of v.projectedFlows) {
    if (f.daysFromSettlement <= 0) continue;
    sum += f.nominalAmount / Math.pow(1 + r, f.daysFromSettlement / 365);
  }
  return sum > 0 ? sum : null;
}

function yieldOf(v: BondValuation): number | null {
  return v.displayCurrency === "USD" ? v.impliedTEA : (v.impliedTEA ?? v.realTIR);
}

export function ThreePaneWorkspace({
  valuations,
  onOpenDrawer,
}: {
  valuations: BondValuation[];
  onOpenDrawer: (ticker: string) => void;
}) {
  const [family, setFamily] = useState("HD");
  const [query, setQuery] = useState("");
  const [focus, setFocus] = useState<string | null>(null);
  const [targetTir, setTargetTir] = useState<number | null>(null);

  const famDef = WATCH_FAMILIES.find((f) => f.key === family) ?? WATCH_FAMILIES[0];
  const list = useMemo(
    () =>
      valuations
        .filter((v) => famDef.match(v) && v.marketPrice !== null)
        .filter((v) => v.bond.ticker.toLowerCase().includes(query.trim().toLowerCase()))
        .sort((a, b) => a.daysToMaturity - b.daysToMaturity),
    [valuations, famDef, query]
  );
  const selected = list.find((v) => v.bond.ticker === focus) ?? list[0] ?? null;
  const baseTir = selected ? yieldOf(selected) : null;
  const tir = targetTir ?? (baseTir !== null ? Math.round(baseTir * 10) / 10 : null);
  const impliedPx = selected && tir !== null ? priceAtYield(selected, tir) : null;
  const pxChange =
    impliedPx !== null && selected?.marketPrice ? (impliedPx / selected.marketPrice - 1) * 100 : null;
  const edge = selected && selected.marketPrice ? (selected.presentValue / selected.marketPrice - 1) * 100 : null;
  const nextFlowDays = selected?.projectedFlows.find((f) => f.daysFromSettlement > 0)?.daysFromSettlement ?? null;
  const ops = selected?.quote?.operationsCount ?? null;

  const checks = selected
    ? [
        {
          ok: ops !== null && ops >= 50,
          label: ops !== null ? `Liquidez: ${formatNumberAR(ops, 0)} operaciones hoy` : "Liquidez: sin dato de operaciones",
        },
        {
          ok: selected.bidAskSpreadPct !== null && selected.bidAskSpreadPct < 0.5,
          label:
            selected.bidAskSpreadPct !== null
              ? `Spread compra/venta ${formatPct(selected.bidAskSpreadPct, 2)}`
              : "Spread compra/venta sin dato",
        },
        {
          ok: nextFlowDays === null || nextFlowDays > 5,
          label: nextFlowDays !== null ? `Próximo pago en ${nextFlowDays} días` : "Sin pagos pendientes",
        },
        { ok: !selected.isAnomalousQuote, label: selected.isAnomalousQuote ? "Cotización anómala" : "Cotización consistente" },
      ]
    : [];

  const shocks = selected?.rateShocks;
  const shockRows = shocks
    ? [
        ["−200 pb", shocks.minus200],
        ["−100 pb", shocks.minus100],
        ["−50 pb", shocks.minus50],
        ["+50 pb", shocks.plus50],
        ["+100 pb", shocks.plus100],
        ["+200 pb", shocks.plus200],
      ]
    : [];

  return (
    <div className={`${CARD} grid min-h-[640px] overflow-hidden lg:grid-cols-[260px_minmax(0,1fr)_300px]`}>
      {/* Lista */}
      <aside className="flex flex-col gap-2 border-b border-[var(--border-hairline)] p-3 lg:border-b-0 lg:border-r">
        <label className="flex items-center gap-2 rounded-lg border border-[var(--border-hairline)] px-2.5 py-1.5 text-xs text-[var(--ink-secondary)]">
          <Search className="h-3.5 w-3.5" />
          <input
            aria-label="Filtrar bonos"
            placeholder="Filtrar bonos…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            className="w-full bg-transparent text-[var(--ink-primary)] outline-none"
          />
        </label>
        <div className="flex flex-wrap gap-1">
          {WATCH_FAMILIES.map((f) => (
            <button
              key={f.key}
              type="button"
              onClick={() => {
                setFamily(f.key);
                setFocus(null);
                setTargetTir(null);
              }}
              aria-pressed={f.key === family}
              className={`cursor-pointer rounded-md px-2 py-1 text-[11px] font-semibold ${
                f.key === family
                  ? "accent-solid"
                  : "text-[var(--ink-secondary)] hover:bg-[var(--surface-subtle)]"
              }`}
            >
              {f.label}
            </button>
          ))}
        </div>
        <div className="flex max-h-[560px] flex-col gap-0.5 overflow-y-auto">
          {list.length === 0 && <EmptyNote>Sin bonos con precio en esta familia.</EmptyNote>}
          {list.map((v) => {
            const isSel = selected?.bond.ticker === v.bond.ticker;
            const chg = v.quote?.pctChange ?? null;
            const y = yieldOf(v);
            return (
              <button
                key={v.bond.ticker}
                type="button"
                onClick={() => {
                  setFocus(v.bond.ticker);
                  setTargetTir(null);
                }}
                className={`flex cursor-pointer items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left ${
                  isSel
                    ? "bg-[var(--surface-subtle)] shadow-[inset_2px_0_0_var(--brand-accent)]"
                    : "hover:bg-[var(--surface-subtle)]"
                }`}
              >
                <span className="flex flex-col">
                  <span className="font-mono text-xs font-semibold text-[var(--ink-primary)]">{v.bond.ticker}</span>
                  <span className="text-[11px] text-[var(--ink-secondary)]">TIR {formatPct(y, 1)}</span>
                </span>
                <span className="flex flex-col items-end font-mono tabular-nums">
                  <span className="text-xs text-[var(--ink-primary)]">{formatNumberAR(v.marketPrice, 2)}</span>
                  <span
                    className="text-[11px]"
                    style={{ color: chg === null ? "var(--ink-rail-muted)" : chg >= 0 ? "var(--signal-pos)" : "var(--signal-neg)" }}
                  >
                    {formatPct(chg, 2, true)}
                  </span>
                </span>
              </button>
            );
          })}
        </div>
      </aside>

      {/* Ficha */}
      <main className="flex min-w-0 flex-col gap-4 p-4">
        {!selected ? (
          <EmptyNote>Elegí un bono de la lista.</EmptyNote>
        ) : (
          <>
            <div className="flex flex-wrap items-end justify-between gap-3">
              <div className="flex flex-col gap-1">
                <span className="text-xs text-[var(--ink-secondary)]">
                  {selected.bond.name}
                  {selected.bond.law ? ` · Ley ${selected.bond.law === "NY" ? "NY" : "Arg"}` : ""}
                </span>
                <div className="flex items-baseline gap-3">
                  <span className="font-mono text-2xl font-semibold text-[var(--ink-primary)]">{selected.bond.ticker}</span>
                  <span className="font-mono text-2xl font-semibold tabular-nums text-[var(--ink-primary)]">
                    {formatNumberAR(selected.marketPrice, 2)}
                  </span>
                  <span className="text-xs text-[var(--ink-secondary)]">
                    {selected.displayCurrency} c/100 VN
                  </span>
                </div>
              </div>
              <div className="flex items-center gap-2">
                {edge !== null && (
                  <span
                    className="rounded-md border px-2 py-1 text-[11px] font-bold uppercase tracking-wide"
                    style={{
                      borderColor: edge >= 0 ? CHEAP_COLOR : RICH_COLOR,
                      color: edge >= 0 ? CHEAP_COLOR : RICH_COLOR,
                    }}
                  >
                    {edge >= 0 ? "Barato" : "Caro"} {formatPct(edge, 2, true)} vs modelo
                  </span>
                )}
                <button
                  type="button"
                  onClick={() => onOpenDrawer(selected.bond.ticker)}
                  className="cursor-pointer rounded-lg border border-[var(--border-hairline)] px-2.5 py-1.5 text-xs font-semibold text-[var(--ink-primary)] hover:bg-[var(--surface-subtle)]"
                >
                  Abrir ficha completa
                </button>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3 rounded-lg border border-[var(--border-hairline)] px-4 py-3 sm:grid-cols-4">
              {[
                ["TIR", formatPct(yieldOf(selected), 2)],
                ["Duración mod.", formatNumberAR(selected.modifiedDuration, 2)],
                ["Paridad", formatPct(selected.parityPct, 1)],
                ["Valor presente", formatNumberAR(selected.presentValue, 2)],
              ].map(([k, val]) => (
                <div key={k} className="flex flex-col gap-1">
                  <span className="text-[10.5px] font-semibold uppercase tracking-wider text-[var(--ink-rail-muted)]">{k}</span>
                  <span className="font-mono text-lg font-semibold tabular-nums text-[var(--ink-primary)]">{val}</span>
                </div>
              ))}
            </div>
            <section className="min-w-0">
              <BondFlowsChart valuation={selected} />
            </section>
          </>
        )}
      </main>

      {/* Ejecución */}
      <aside className="flex flex-col gap-5 border-t border-[var(--border-hairline)] bg-[var(--surface-elevated)] p-4 lg:border-l lg:border-t-0">
        <span className="font-mono text-[11px] font-semibold tracking-wider text-[var(--brand-accent)]">EJECUCIÓN</span>
        {selected && tir !== null ? (
          <section className="-mt-3 flex flex-col gap-2">
            <h3 className="text-sm font-semibold text-[var(--ink-primary)]">Escenario de TIR objetivo</h3>
            <label className="flex justify-between text-xs text-[var(--ink-secondary)]" htmlFor="lab-target-tir">
              TIR a la que comprime
              <strong className="font-mono text-[var(--ink-primary)]">{formatPct(tir, 1)}</strong>
            </label>
            <input
              id="lab-target-tir"
              type="range"
              min={Math.max(0, Math.floor((baseTir ?? tir) - 6))}
              max={Math.ceil((baseTir ?? tir) + 6)}
              step={0.1}
              value={tir}
              onChange={(e) => setTargetTir(Number(e.target.value))}
              className="w-full accent-[var(--brand-accent)]"
            />
            <div className="flex justify-between text-xs">
              <span className="text-[var(--ink-secondary)]">Precio implícito</span>
              <span className="font-mono font-semibold tabular-nums text-[var(--ink-primary)]">
                {formatNumberAR(impliedPx, 2)} ({formatPct(pxChange, 1, true)})
              </span>
            </div>
          </section>
        ) : (
          <p className="-mt-3 text-xs text-[var(--ink-secondary)]">Sin TIR para simular.</p>
        )}
        <section className="flex flex-col gap-2">
          <h3 className="text-sm font-semibold text-[var(--ink-primary)]">Sensibilidad a la tasa</h3>
          {shockRows.length === 0 ? (
            <p className="text-xs text-[var(--ink-secondary)]">Sin sensibilidad calculada para este bono.</p>
          ) : (
            <table className="w-full text-xs tabular-nums">
              <thead>
                <tr className="text-[var(--ink-secondary)]">
                  <th scope="col" className="py-1.5 text-left font-medium">Escenario</th>
                  <th scope="col" className="py-1.5 text-right font-medium">Precio</th>
                </tr>
              </thead>
              <tbody>
                {shockRows.map(([k, val]) => (
                  <tr key={k as string} className="border-t border-[var(--border-hairline)]">
                    <td className="py-1.5 text-[var(--ink-primary)]">{k}</td>
                    <td
                      className="py-1.5 text-right font-mono"
                      style={{ color: (val as number) >= 0 ? "var(--signal-pos)" : "var(--signal-neg)" }}
                    >
                      {formatPct(val as number, 1, true)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
        <section className="flex flex-col gap-2">
          <h3 className="text-sm font-semibold text-[var(--ink-primary)]">Checklist pre-operación</h3>
          <ul className="flex flex-col gap-2">
            {checks.map((c) => (
              <li key={c.label} className="flex items-start gap-2 text-xs leading-snug text-[var(--ink-primary)]">
                <span
                  aria-hidden="true"
                  className="mt-px flex h-4 w-4 shrink-0 items-center justify-center rounded border text-[10px] font-bold"
                  style={{
                    borderColor: c.ok ? "var(--signal-pos)" : "var(--signal-warn)",
                    backgroundColor: c.ok ? "var(--signal-pos)" : "transparent",
                    color: c.ok ? "var(--brand-ink-on)" : "var(--signal-warn)",
                  }}
                >
                  {c.ok ? "✓" : "!"}
                </span>
                <span>
                  <span className="sr-only">{c.ok ? "Cumple: " : "Revisar: "}</span>
                  {c.label}
                </span>
              </li>
            ))}
          </ul>
        </section>
        {selected && (
          <button
            type="button"
            onClick={() => onOpenDrawer(selected.bond.ticker)}
            className="accent-solid mt-auto cursor-pointer rounded-lg px-3 py-2.5 text-sm font-bold"
          >
            Simular operación
          </button>
        )}
      </aside>
    </div>
  );
}
