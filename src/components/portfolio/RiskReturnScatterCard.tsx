"use client";

import { useMemo, useState } from "react";
import { CartesianGrid, LabelList, ReferenceLine, ResponsiveContainer, Scatter, ScatterChart, Tooltip, XAxis, YAxis } from "recharts";
import {
  summarizeSelection,
  type RiskQuadrant,
  type RiskScatterData,
  type RiskScatterPoint,
} from "@/engine/portfolio/riskScatter";
import { buildLinearAxis } from "@/lib/axisTicks";
import { formatNumberAR, formatPct } from "@/lib/format";
import { placeLabels, type LabelSide } from "@/lib/labelPlacement";
import { CardNote } from "../macro/parts";
import { HowItWorks } from "../macro/TrendBlock";
import { Card, ChartFrame, EmptyChart, GRID_PROPS, Segmented, TooltipBox, Y_AXIS_PROPS } from "./ui";

const QUADRANTS = [
  { value: "all", label: "Todos" },
  { value: "efficient", label: "Más eficientes" },
  { value: "aggressive", label: "Más volátiles" },
  { value: "defensive", label: "Defensivos" },
  { value: "drag", label: "Arrastre" },
] as const;

const QUADRANT_DESC: Record<Exclude<RiskQuadrant, "all">, string> = {
  efficient: "Más retorno anualizado y menos volatilidad que la cartera",
  aggressive: "Más retorno anualizado pero también más volatilidad",
  defensive: "Menos volatilidad y menos retorno anualizado que la cartera",
  drag: "Más volatilidad y menos retorno anualizado que la cartera",
};

const FRAME_PX = { width: 77, height: 60 };
const toPx = (v: number, [lo, hi]: [number, number], size: number) => ((v - lo) / (hi - lo || 1)) * size;
const radiusOf = (weightPct: number) => Math.max(5, Math.min(15, 3.8 + Math.sqrt(Math.max(0, weightPct)) * 1.35));

export function RiskReturnScatterCard({
  data,
  currencyText,
  windowLabel,
  isLoading,
  emptyText,
  onSelectBond,
  onSelectEquity,
}: {
  data: RiskScatterData | null;
  currencyText: string;
  windowLabel: string;
  isLoading: boolean;
  emptyText: string;
  onSelectBond: (ticker: string) => void;
  onSelectEquity?: (paper: { list: "stocks" | "cedears"; symbol: string }) => void;
}) {
  const [quadrant, setQuadrant] = useState<RiskQuadrant>("all");
  const [categoryFilter, setCategoryFilter] = useState<string | null>(null);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [size, setSize] = useState({ width: 680, height: 340 });

  const categories = useMemo(() => {
    if (!data) return [];
    const seen = new Map<string, { key: string; label: string; color: string }>();
    for (const p of data.points) {
      if (!seen.has(p.categoryKey)) seen.set(p.categoryKey, { key: p.categoryKey, label: p.categoryLabel, color: p.color });
    }
    return [...seen.values()];
  }, [data]);

  const activeCategory = categoryFilter && categories.some((c) => c.key === categoryFilter) ? categoryFilter : null;

  const isHighlighted = (p: RiskScatterPoint) => {
    if (p.kind !== "asset") return true;
    const matchQuad = quadrant === "all" || p.quadrant === quadrant;
    const matchCat = activeCategory === null || p.categoryKey === activeCategory;
    return matchQuad && matchCat;
  };

  const filteredAssets = useMemo(
    () => (data ? data.points.filter((p) => (quadrant === "all" || p.quadrant === quadrant) && (activeCategory === null || p.categoryKey === activeCategory)) : []),
    [data, quadrant, activeCategory]
  );

  const summary = useMemo(() => summarizeSelection(filteredAssets), [filteredAssets]);
  const selectedPoint = useMemo(
    () => (selectedKey && data ? data.points.find((p) => p.key === selectedKey) ?? null : null),
    [selectedKey, data]
  );

  const allPoints = useMemo(() => {
    if (!data) return [];
    return [
      ...(data.portfolio ? [data.portfolio] : []),
      ...(data.benchmark ? [data.benchmark] : []),
      ...data.points,
    ];
  }, [data]);

  const chartModel = useMemo(() => {
    if (!data || allPoints.length === 0) return null;
    const xs = allPoints.map((p) => p.volPct);
    const ys = allPoints.map((p) => p.annReturnPct);
    const xPad = Math.max(2, (Math.max(...xs) - Math.min(...xs)) * 0.1);
    const yPad = Math.max(3, (Math.max(...ys) - Math.min(...ys)) * 0.12);
    const xAxis = buildLinearAxis(xs, { pad: xPad, min: 0 });
    const yAxis = buildLinearAxis(ys, { pad: yPad });
    const plot = { width: Math.max(120, size.width - FRAME_PX.width), height: Math.max(120, size.height - FRAME_PX.height) };

    // Prioridad de etiquetas: Cartera, Benchmark y los activos de mayor peso.
    const ordered = [
      ...(data.portfolio ? [data.portfolio] : []),
      ...(data.benchmark ? [data.benchmark] : []),
      ...[...data.points].sort((a, b) => b.weightPct - a.weightPct),
    ];
    const sides = placeLabels(
      ordered.map((p) => ({
        key: p.key,
        label: p.symbol,
        x: toPx(p.volPct, xAxis.domain, plot.width),
        y: plot.height - toPx(p.annReturnPct, yAxis.domain, plot.height),
      })),
      plot
    );
    return { xAxis, yAxis, sides };
  }, [data, allPoints, size]);

  if (!data || !chartModel) {
    return (
      <Card
        id="pf-riesgo-retorno"
        title="Riesgo y retorno de cada activo"
        note={`Volatilidad anual contra retorno anualizado, ${currencyText}, ventana ${windowLabel}.`}
      >
        <EmptyChart text={isLoading ? emptyText : "Falta historia suficiente para anualizar volatilidad y retorno (mínimo 30 días)."} />
      </Card>
    );
  }

  const { xAxis, yAxis, sides } = chartModel;
  const crossesZero = yAxis.domain[0] < 0 && yAxis.domain[1] > 0;
  const assetLabels = (["top", "bottom", "right", "left"] as LabelSide[]).map((side) => (
    <LabelList
      key={side}
      position={side}
      offset={8}
      valueAccessor={(entry) => {
        const pt = (entry as { payload?: RiskScatterPoint }).payload;
        return pt && pt.kind === "asset" && sides.get(pt.key) === side && isHighlighted(pt) ? pt.symbol : "";
      }}
      style={{
        fontSize: "0.6875rem",
        fill: "var(--ink-secondary)",
        stroke: "var(--surface-panel)",
        strokeWidth: 4,
        paintOrder: "stroke",
      }}
    />
  ));
  const refLabels = (dots: readonly RiskScatterPoint[]) =>
    (["top", "bottom", "right", "left"] as LabelSide[]).map((side) => (
      <LabelList
        key={side}
        position={side}
        offset={9}
        valueAccessor={(entry) => {
          const pt = (entry as { payload?: RiskScatterPoint }).payload;
          return pt && sides.get(pt.key) === side && dots.some((d) => d.key === pt.key) ? pt.symbol : "";
        }}
        style={{
          fontSize: "0.6875rem",
          fontWeight: 600,
          fill: "var(--ink-primary)",
          stroke: "var(--surface-panel)",
          strokeWidth: 4,
          paintOrder: "stroke",
        }}
      />
    ));

  return (
    <Card
      id="pf-riesgo-retorno"
      title="Riesgo y retorno de cada activo"
      note={`Volatilidad anual (X) contra retorno anualizado ACT/365 (Y), ${currencyText} (${windowLabel}). El tamaño marca el peso en cartera.`}
      controls={
        data.portfolio ? (
          <div className="no-scrollbar max-w-full overflow-x-auto">
            <Segmented label="Filtrar por cuadrante" options={QUADRANTS} value={quadrant} onChange={setQuadrant} />
          </div>
        ) : undefined
      }
    >
      {/* Leyenda clicable por categoría */}
      <div className="mb-2 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs text-[var(--ink-secondary)]">
        {data.portfolio && (
          <span className="inline-flex items-center gap-1.5 font-medium text-[var(--ink-primary)]">
            <span aria-hidden className="h-2.5 w-2.5 rotate-45 bg-[var(--brand-accent)]" />
            Cartera
          </span>
        )}
        {data.benchmark && (
          <span className="inline-flex items-center gap-1.5">
            <span aria-hidden className="h-2.5 w-2.5 rounded-[2px] border-2 border-[var(--ink-secondary)]" />
            {data.benchmark.symbol}
          </span>
        )}
        {categories.map((cat) => {
          const isOn = activeCategory === cat.key;
          const isDimmed = activeCategory !== null && !isOn;
          return (
            <button
              key={cat.key}
              type="button"
              aria-pressed={isOn}
              onClick={() => setCategoryFilter((prev) => (prev === cat.key ? null : cat.key))}
              className={`inline-flex min-h-8 cursor-pointer items-center gap-1.5 rounded-md px-2 py-1 transition-opacity hover:text-[var(--ink-primary)] ${
                isOn ? "bg-[var(--surface-muted)] text-[var(--ink-primary)]" : isDimmed ? "opacity-45" : ""
              }`}
            >
              <span aria-hidden className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: cat.color }} />
              {cat.label}
            </button>
          );
        })}
      </div>

      <ChartFrame label="Dispersión de volatilidad anual contra retorno anualizado de cada tenencia" className="min-h-80">
        <ResponsiveContainer width="100%" height="100%" onResize={(width, height) => setSize({ width, height })}>
          <ScatterChart margin={{ top: 14, right: 20, bottom: 18, left: 6 }}>
            <CartesianGrid {...GRID_PROPS} />
            <XAxis
              type="number"
              dataKey="volPct"
              domain={xAxis.domain}
              ticks={xAxis.ticks}
              tick={Y_AXIS_PROPS.tick}
              tickLine={false}
              axisLine={{ stroke: "var(--border-strong)" }}
              tickFormatter={(v: number) => `${formatNumberAR(v, xAxis.decimals)}%`}
              height={32}
              label={{
                value: "Volatilidad anual",
                position: "insideBottom",
                offset: -8,
                style: { fontSize: "0.6875rem", fill: "var(--ink-secondary)" },
              }}
            />
            <YAxis
              {...Y_AXIS_PROPS}
              type="number"
              dataKey="annReturnPct"
              domain={yAxis.domain}
              ticks={yAxis.ticks}
              tickFormatter={(v: number) => `${formatNumberAR(v, yAxis.decimals)}%`}
            />
            {crossesZero && <ReferenceLine y={0} stroke="var(--border-hairline)" />}
            {data.portfolio && (
              <>
                <ReferenceLine x={data.portfolio.volPct} stroke="var(--brand-accent)" strokeDasharray="4 4" strokeOpacity={0.65} />
                <ReferenceLine y={data.portfolio.annReturnPct} stroke="var(--brand-accent)" strokeDasharray="4 4" strokeOpacity={0.65} />
              </>
            )}
            <Tooltip
              cursor={false}
              content={({ active, payload }) => {
                const p = active ? (payload?.[0]?.payload as RiskScatterPoint | undefined) : undefined;
                if (!p) return null;
                return (
                  <TooltipBox
                    title={p.name !== p.symbol ? `${p.symbol} · ${p.name}` : p.symbol}
                    rows={[
                      { label: "Retorno anualizado", value: formatPct(p.annReturnPct, 1, true), color: p.color },
                      { label: "Retorno del período", value: formatPct(p.totalReturnPct, 1, true) },
                      { label: "Volatilidad anual", value: formatPct(p.volPct, 1) },
                      ...(p.kind === "asset" ? [{ label: "Peso", value: formatPct(p.weightPct, 1) }] : []),
                      ...(p.volSharePct !== null && p.kind === "asset"
                        ? [{ label: "Aporte al riesgo", value: formatPct(p.volSharePct, 1) }]
                        : []),
                      { label: "Caída máxima", value: formatPct(p.maxDrawdownPct, 1, true) },
                      ...(p.beta !== null ? [{ label: "Beta", value: formatNumberAR(p.beta, 2) }] : []),
                    ]}
                    note={p.quadrant ? QUADRANT_DESC[p.quadrant] : p.categoryLabel}
                  />
                );
              }}
            />
            <Scatter
              data={data.points}
              isAnimationActive={false}
              shape={(props: unknown) => {
                const { cx, cy, payload } = props as { cx?: number; cy?: number; payload?: RiskScatterPoint };
                if (cx === undefined || cy === undefined || !payload) return <g />;
                const r = radiusOf(payload.weightPct);
                const lit = isHighlighted(payload);
                const isSelected = selectedKey === payload.key;
                return (
                  <circle
                    cx={cx}
                    cy={cy}
                    r={isSelected ? r + 2 : r}
                    fill={payload.color}
                    fillOpacity={lit ? 0.85 : 0.16}
                    stroke={isSelected ? "var(--ink-primary)" : "var(--surface-panel)"}
                    strokeWidth={isSelected ? 2 : 1.5}
                    strokeOpacity={lit ? 1 : 0.35}
                    className="cursor-pointer"
                    onClick={() => setSelectedKey((prev) => (prev === payload.key ? null : payload.key))}
                  />
                );
              }}
            >
              {assetLabels}
            </Scatter>
            {data.benchmark && (
              <Scatter
                data={[data.benchmark]}
                isAnimationActive={false}
                shape={(props: unknown) => {
                  const { cx, cy } = props as { cx?: number; cy?: number };
                  if (cx === undefined || cy === undefined) return <g />;
                  return (
                    <rect
                      x={cx - 5.5}
                      y={cy - 5.5}
                      width={11}
                      height={11}
                      fill="var(--surface-panel)"
                      stroke="var(--ink-secondary)"
                      strokeWidth={2}
                    />
                  );
                }}
              >
                {refLabels([data.benchmark])}
              </Scatter>
            )}
            {data.portfolio && (
              <Scatter
                data={[data.portfolio]}
                isAnimationActive={false}
                shape={(props: unknown) => {
                  const { cx, cy } = props as { cx?: number; cy?: number };
                  if (cx === undefined || cy === undefined) return <g />;
                  const d = 8;
                  return (
                    <polygon
                      points={`${cx},${cy - d} ${cx + d},${cy} ${cx},${cy + d} ${cx - d},${cy}`}
                      fill="var(--brand-accent)"
                      stroke="var(--surface-panel)"
                      strokeWidth={1.5}
                    />
                  );
                }}
              >
                {refLabels([data.portfolio])}
              </Scatter>
            )}
          </ScatterChart>
        </ResponsiveContainer>
      </ChartFrame>

      {/* Resumen del filtro o punto elegido */}
      <div className="mt-2.5 flex min-h-10 flex-wrap items-center justify-between gap-x-4 gap-y-1.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-subtle)] px-3 py-2 text-xs">
        {selectedPoint ? (
          <>
            <span className="text-[var(--ink-primary)]">
              <strong>{selectedPoint.symbol}</strong> · {selectedPoint.categoryLabel}
              {selectedPoint.quadrant ? ` · ${QUADRANT_DESC[selectedPoint.quadrant]}` : ""}
            </span>
            <span className="flex flex-wrap items-center gap-x-3 font-mono tabular-nums text-[var(--ink-secondary)]">
              <span>Peso {formatPct(selectedPoint.weightPct, 1)}</span>
              <span>Ret. {formatPct(selectedPoint.annReturnPct, 1, true)}</span>
              <span>Vol. {formatPct(selectedPoint.volPct, 1)}</span>
              {selectedPoint.volSharePct !== null && <span>Aporte {formatPct(selectedPoint.volSharePct, 1)}</span>}
              {selectedPoint.isBond ? (
                <button
                  type="button"
                  onClick={() => onSelectBond(selectedPoint.symbol)}
                  className="cursor-pointer font-sans font-medium text-[var(--ink-primary)] underline decoration-[var(--border-strong)] underline-offset-4"
                >
                  Ver ficha
                </button>
              ) : (
                selectedPoint.equityList &&
                onSelectEquity && (
                  <button
                    type="button"
                    onClick={() => onSelectEquity({ list: selectedPoint.equityList!, symbol: selectedPoint.symbol })}
                    className="cursor-pointer font-sans font-medium text-[var(--ink-primary)] underline decoration-[var(--border-strong)] underline-offset-4"
                  >
                    Ver ficha
                  </button>
                )
              )}
            </span>
          </>
        ) : (
          <>
            <span className="text-[var(--ink-secondary)]">
              {quadrant !== "all" || activeCategory !== null ? (
                <>
                  <strong className="text-[var(--ink-primary)]">{summary.count}</strong>{" "}
                  {summary.count === 1 ? "activo filtrado" : "activos filtrados"}
                  {quadrant !== "all" ? ` · ${QUADRANT_DESC[quadrant]}` : ""}
                </>
              ) : (
                "Tocá una burbuja o filtrá un cuadrante o clase para resumir el grupo."
              )}
            </span>
            {summary.count > 0 && (
              <span className="flex flex-wrap items-center gap-x-3 font-mono tabular-nums text-[var(--ink-secondary)]">
                <span>Peso {formatPct(summary.totalWeightPct, 1)}</span>
                {summary.totalVolSharePct !== null && <span>Aporte riesgo {formatPct(summary.totalVolSharePct, 1)}</span>}
                {summary.weightedReturnPct !== null && <span>Ret. pond. {formatPct(summary.weightedReturnPct, 1, true)}</span>}
                {summary.weightedVolPct !== null && <span>Vol. media pond. {formatPct(summary.weightedVolPct, 1)}</span>}
              </span>
            )}
          </>
        )}
      </div>

      {data.omittedSymbols.length > 0 && (
        <CardNote>Fuera del gráfico por historia insuficiente: {data.omittedSymbols.join(", ")}.</CardNote>
      )}

      <HowItWorks>
        <p>
          Cada punto usa los retornos diarios de la misma muestra de la solapa Riesgo. El retorno se anualiza con ACT/365 sobre {data.calendarDays} días
          corridos y la volatilidad con √252.
        </p>
        <p>
          Las líneas punteadas cruzan en la cartera actual (rombo dorado) y dividen los cuatro cuadrantes: arriba a la izquierda rinde más con menos
          volatilidad. El tamaño de cada burbuja es proporcional a su peso dentro de la parte con historia.
        </p>
        <p>Los retornos incluyen cupones de bonos. Los dividendos en efectivo de acciones y CEDEARs no vienen en la historia de precios.</p>
      </HowItWorks>
    </Card>
  );
}
