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
  Gauge,
  LayoutDashboard,
  LineChart as LineChartIcon,
  Search,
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
import { formatNumberAR, formatPct } from "@/lib/format";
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

export interface SovereignRow {
  ticker: string;
  law: "NY" | "ARG";
  md: number;
  tir: number;
  price: number;
  pv: number;
  edgePct: number;
  spreadBps: number | null;
}

function buildSovereignRows(
  valuations: BondValuation[],
  analytics: CrossCurveAnalytics
): SovereignRow[] {
  const rows: SovereignRow[] = [];
  for (const v of valuations) {
    if (v.bond.type !== "HARD_DOLLAR" || v.isAnomalousQuote) continue;
    const law = v.bond.law === "NY" ? "NY" : v.bond.law === "ARG" ? "ARG" : null;
    if (!law) continue;
    if (
      v.impliedTEA === null ||
      v.modifiedDuration === null ||
      v.modifiedDuration <= 0 ||
      v.marketPrice === null ||
      v.marketPrice <= 0
    ) {
      continue;
    }
    rows.push({
      ticker: v.bond.ticker,
      law,
      md: v.modifiedDuration,
      tir: v.impliedTEA,
      price: v.marketPrice,
      pv: v.presentValue,
      edgePct: (v.presentValue / v.marketPrice - 1) * 100,
      spreadBps: analytics.metricsByTicker[v.bond.ticker]?.spreadVsCurveBps ?? null,
    });
  }
  return rows;
}

function useSovereignRows(valuations: BondValuation[], analytics: CrossCurveAnalytics) {
  return useMemo(() => buildSovereignRows(valuations, analytics), [valuations, analytics]);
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

function Legend({ items }: { items: Array<{ label: string; color: string; shape?: "dot" | "sq" }> }) {
  return (
    <div className="flex flex-wrap gap-3 text-[11px] text-[var(--ink-secondary)]">
      {items.map((it) => (
        <span key={it.label} className="inline-flex items-center gap-1.5">
          <span
            className={`h-2.5 w-2.5 ${it.shape === "sq" ? "rounded-xs" : "rounded-full"}`}
            style={{ backgroundColor: it.color }}
          />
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
/* Curva soberana (Recharts armonizado)                                 */
/* ------------------------------------------------------------------ */

interface CurveDatum {
  x: number;
  y?: number;
  band?: [number, number];
  ticker?: string;
  law?: "NY" | "ARG";
  spreadBps?: number | null;
  edgePct?: number;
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

function CurveTooltip({
  active,
  payload,
}: {
  active?: boolean;
  payload?: Array<{ payload: CurveDatum }>;
}) {
  const d = payload?.find((p) => p.payload?.ticker)?.payload;
  if (!active || !d || !d.ticker) return null;
  return (
    <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-elevated)] px-3 py-2 text-xs shadow-[var(--shadow-popover)]">
      <div className="mb-1 font-mono font-semibold text-[var(--ink-primary)]">
        {d.ticker} · Ley {d.law === "NY" ? "NY" : "Arg"}
      </div>
      <div className="grid grid-cols-[auto_auto] gap-x-4 gap-y-0.5 tabular-nums">
        <span className="text-[var(--ink-secondary)]">TIR</span>
        <span className="text-right text-[var(--ink-primary)]">{formatPct(d.y ?? null, 2)}</span>
        <span className="text-[var(--ink-secondary)]">Duración mod.</span>
        <span className="text-right text-[var(--ink-primary)]">{formatNumberAR(d.x, 2)}</span>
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

function SovereignCurveChart({
  rows,
  analytics,
  height,
  showBand,
  onSelectBond,
}: {
  rows: SovereignRow[];
  analytics: CrossCurveAnalytics;
  height: number;
  showBand?: boolean;
  onSelectBond: (ticker: string) => void;
}) {
  const nyPts = rows.filter((r) => r.law === "NY");
  const argPts = rows.filter((r) => r.law === "ARG");
  const toPt = (r: SovereignRow): CurveDatum => ({
    x: Number(r.md.toFixed(3)),
    y: Number(r.tir.toFixed(3)),
    ticker: r.ticker,
    law: r.law,
    spreadBps: r.spreadBps,
    edgePct: r.edgePct,
  });
  const nyLine = fitLine(analytics.sovereignNyCurve.points, 0.25);
  const argLine = fitLine(analytics.sovereignArgCurve.points, 0.25);

  if (rows.length === 0) {
    return <EmptyNote>Sin cotizaciones soberanas válidas para dibujar la curva.</EmptyNote>;
  }

  const handleClick = (d: unknown) => {
    const t = (d as { ticker?: string; payload?: { ticker?: string } })?.payload?.ticker ??
      (d as { ticker?: string })?.ticker;
    if (t) onSelectBond(t);
  };

  return (
    <div style={{ height }} className="w-full">
      <ResponsiveContainer width="100%" height="100%">
        <ComposedChart margin={{ top: 8, right: 16, bottom: 18, left: 0 }}>
          <CartesianGrid stroke={GRID_COLOR} strokeDasharray="3 3" />
          <XAxis
            type="number"
            dataKey="x"
            domain={["dataMin - 0.3", "dataMax + 0.3"]}
            tick={AXIS_TICK}
            stroke="var(--border-strong)"
            tickFormatter={(v: number) => formatNumberAR(v, 0)}
            label={{
              value: "Duración modificada (años)",
              position: "insideBottom",
              offset: -10,
              fill: "var(--ink-secondary)",
              fontSize: 11,
            }}
            allowDuplicatedCategory={false}
          />
          <YAxis
            type="number"
            dataKey="y"
            domain={["auto", "auto"]}
            tick={AXIS_TICK}
            stroke="var(--border-strong)"
            width={48}
            tickFormatter={(v: number) => `${formatNumberAR(v, 1)}%`}
          />
          <Tooltip content={<CurveTooltip />} cursor={{ stroke: "var(--ink-rail-muted)", strokeDasharray: "3 3" }} />
          {showBand && (
            <>
              <Area data={nyLine} dataKey="band" stroke="none" fill={NY_COLOR} fillOpacity={0.1} isAnimationActive={false} />
              <Area data={argLine} dataKey="band" stroke="none" fill={ARG_COLOR} fillOpacity={0.1} isAnimationActive={false} />
            </>
          )}
          <Line data={nyLine} dataKey="y" stroke={NY_COLOR} strokeWidth={2} dot={false} isAnimationActive={false} />
          <Line data={argLine} dataKey="y" stroke={ARG_COLOR} strokeWidth={2} dot={false} isAnimationActive={false} />
          <Scatter
            data={nyPts.map(toPt)}
            fill={NY_COLOR}
            stroke="var(--surface-panel)"
            strokeWidth={2}
            onClick={handleClick}
            cursor="pointer"
            isAnimationActive={false}
          >
            <LabelList dataKey="ticker" position="bottom" offset={8} fontSize={10} fill="var(--ink-rail-muted)" />
          </Scatter>
          <Scatter
            data={argPts.map(toPt)}
            fill={ARG_COLOR}
            stroke="var(--ink-primary)"
            strokeWidth={1.5}
            onClick={handleClick}
            cursor="pointer"
            isAnimationActive={false}
          >
            <LabelList dataKey="ticker" position="top" offset={8} fontSize={10} fill="var(--ink-rail-muted)" />
          </Scatter>
        </ComposedChart>
      </ResponsiveContainer>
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
  rows: SovereignRow[];
  onSelectBond: (ticker: string) => void;
}) {
  const data = [...rows]
    .sort((a, b) => b.edgePct - a.edgePct)
    .map((r) => ({ ticker: r.ticker, edge: Number(r.edgePct.toFixed(2)) }));
  if (data.length === 0) {
    return <EmptyNote>Sin bonos con precio y valor presente para comparar.</EmptyNote>;
  }
  const height = Math.max(160, data.length * 26 + 24);
  return (
    <div style={{ height }} className="w-full">
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={data} layout="vertical" margin={{ top: 4, right: 52, bottom: 4, left: 4 }}>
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
            width={52}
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
  );
}

const EDGE_LEGEND = [
  { label: "Barato: valor presente sobre precio", color: CHEAP_COLOR, shape: "sq" as const },
  { label: "Caro: precio sobre valor presente", color: RICH_COLOR, shape: "sq" as const },
];

/* ------------------------------------------------------------------ */
/* Precio vs valor presente (dumbbell)                                  */
/* ------------------------------------------------------------------ */

function PriceValueDumbbell({
  rows,
  onSelectBond,
}: {
  rows: SovereignRow[];
  onSelectBond: (ticker: string) => void;
}) {
  const data = [...rows].sort((a, b) => b.edgePct - a.edgePct);
  if (data.length === 0) return <EmptyNote>Sin datos.</EmptyNote>;
  const all = data.flatMap((r) => [r.price, r.pv]);
  const min = Math.floor(Math.min(...all) / 5) * 5;
  const max = Math.ceil(Math.max(...all) / 5) * 5;
  const W = 600;
  const L = 60;
  const R = 16;
  const rowH = 28;
  const H = data.length * rowH + 34;
  const X = (v: number) => L + ((v - min) / Math.max(1, max - min)) * (W - L - R);
  const ticks: number[] = [];
  for (let t = min; t <= max; t += 5) ticks.push(t);
  return (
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
            {t}
          </text>
        </g>
      ))}
      {data.map((r, i) => {
        const y = 16 + i * rowH;
        const c = r.pv >= r.price ? CHEAP_COLOR : RICH_COLOR;
        return (
          <g
            key={r.ticker}
            onClick={() => onSelectBond(r.ticker)}
            style={{ cursor: "pointer" }}
          >
            <title>
              {`${r.ticker}: precio ${formatNumberAR(r.price, 2)} · valor presente ${formatNumberAR(r.pv, 2)}`}
            </title>
            <text x={0} y={y + 4} fontSize={11} fill="var(--ink-primary)" fontFamily="var(--font-mono-active)">
              {r.ticker}
            </text>
            <line x1={X(r.price)} x2={X(r.pv)} y1={y} y2={y} stroke={c} strokeWidth={3} />
            <circle cx={X(r.price)} cy={y} r={5} fill="var(--surface-canvas)" stroke="var(--ink-primary)" strokeWidth={2} />
            <circle cx={X(r.pv)} cy={y} r={5} fill={c} stroke="var(--surface-panel)" strokeWidth={2} />
          </g>
        );
      })}
    </svg>
  );
}

/* ------------------------------------------------------------------ */
/* Lectura escrita de la curva                                          */
/* ------------------------------------------------------------------ */

function buildCurveInsights(rows: SovereignRow[], analytics: CrossCurveAnalytics) {
  const out: Array<{ title: string; body: string }> = [];
  const s = analytics.sovereignStats;
  if (s.shortLegTirPct !== null && s.longLegTirPct !== null) {
    const slope = (s.longLegTirPct - s.shortLegTirPct) * 100;
    out.push({
      title:
        slope > 0
          ? `La curva tiene pendiente positiva: el tramo largo paga ${formatNumberAR(slope, 0)} pb más.`
          : `La curva está invertida: el tramo corto paga ${formatNumberAR(-slope, 0)} pb más.`,
      body:
        slope > 0
          ? "Alargar duración suma rendimiento, a cambio de más sensibilidad a la tasa."
          : "El mercado cobra más por el corto plazo: suele señalar estrés de refinanciación.",
    });
  }
  if (s.medianLegislationSpreadBps !== null) {
    out.push({
      title: `Ley argentina rinde ${formatNumberAR(s.medianLegislationSpreadBps, 0)} pb más que Ley NY (mediana).`,
      body: "Es la prima por riesgo legal. Si se comprime, los AL/AE ganan contra sus pares GD.",
    });
  }
  const outlier = [...rows]
    .filter((r) => r.spreadBps !== null)
    .sort((a, b) => Math.abs(b.spreadBps!) - Math.abs(a.spreadBps!))[0];
  if (outlier && outlier.spreadBps !== null) {
    const above = outlier.spreadBps > 0;
    out.push({
      title: `${outlier.ticker} es el bono más alejado de su curva (${above ? "+" : ""}${formatNumberAR(outlier.spreadBps, 0)} pb).`,
      body: above
        ? "Rinde por encima de lo que su plazo justifica: candidato si esperás compresión."
        : "Rinde por debajo de su curva: está caro contra sus pares.",
    });
  }
  return out;
}

function CurveInsights({ rows, analytics }: { rows: SovereignRow[]; analytics: CrossCurveAnalytics }) {
  const items = buildCurveInsights(rows, analytics);
  return (
    <aside className={`${CARD} px-4 py-4`}>
      <h2 className="mb-1 text-[11px] font-semibold uppercase tracking-wider text-[var(--ink-rail-muted)]">
        Qué dice la curva
      </h2>
      {items.length === 0 ? (
        <p className="py-4 text-xs text-[var(--ink-secondary)]">Faltan datos para leer la curva.</p>
      ) : (
        <ol className="list-none">
          {items.map((it, i) => (
            <li key={it.title} className="flex gap-3 border-t border-[var(--border-hairline)] py-3.5 first:border-t-0">
              <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-[var(--brand-soft)] font-mono text-xs font-bold text-[var(--brand-accent)]">
                {i + 1}
              </span>
              <div className="flex flex-col gap-1">
                <strong className="text-sm font-semibold leading-snug text-[var(--ink-primary)]">{it.title}</strong>
                <span className="text-xs leading-relaxed text-[var(--ink-secondary)]">{it.body}</span>
              </div>
            </li>
          ))}
        </ol>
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

export function ChartHeroPanels(props: LabBaseProps) {
  const rows = useSovereignRows(props.valuations, props.analytics);
  return (
    <div className="flex flex-col gap-4">
      <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_320px]">
        <section className={`${CARD} px-4 py-4`}>
          <SectionTitle
            icon={<LineChartIcon className="h-4 w-4" />}
            title="Curva soberana en dólares · banda ±25 pb"
            subtitle="Ajuste por legislación. El bono que se sale de su banda está desalineado con sus pares."
          />
          <Legend items={CURVE_LEGEND} />
          <SovereignCurveChart rows={rows} analytics={props.analytics} height={420} showBand onSelectBond={props.onSelectBond} />
        </section>
        <CurveInsights rows={rows} analytics={props.analytics} />
      </div>
      <div className="grid gap-4 xl:grid-cols-2">
        <section className={`${CARD} px-4 py-4`}>
          <SectionTitle
            icon={<Target className="h-4 w-4" />}
            title="Precio vs valor presente"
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
            <PriceValueDumbbell rows={rows} onSelectBond={props.onSelectBond} />
          </div>
        </section>
        <section className={`${CARD} px-4 py-4`}>
          <SectionTitle icon={<Target className="h-4 w-4" />} title="Margen frente al modelo" />
          <Legend items={EDGE_LEGEND} />
          <ModelEdgeBars rows={rows} onSelectBond={props.onSelectBond} />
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
