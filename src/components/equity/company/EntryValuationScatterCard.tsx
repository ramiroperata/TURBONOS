"use client";

import { useMemo, useState } from "react";
import { CartesianGrid, ReferenceLine, ResponsiveContainer, Scatter, ScatterChart, Tooltip, XAxis, YAxis } from "recharts";
import {
  analyzeEntryValuationReturn,
  FORWARD_HORIZONS,
  type EntryValuationLine,
  type EntryValuationObservation,
  type EntryValuationZone,
  type ForwardHorizonYears,
  type ReturnPoint,
} from "@/engine/equity/entryValuationReturn";
import type { BandMultiple, MultiplePoint } from "@/engine/equity/valuationBands";
import { buildLinearAxis } from "@/lib/axisTicks";
import { formatDateAR, formatNumberAR, formatPct } from "@/lib/format";
import type { EquityModel } from "@/types/equityData";
import { CardNote, ChartFrame, DataTable, EmptyChart, Figures, GRID_PROPS, Legend, MacroCard, REFERENCE_COLOR, Segmented, TooltipBox, Y_AXIS_PROPS } from "../../macro/parts";
import { HowItWorks } from "../../macro/TrendBlock";
import { plural, RetryNotice } from "../equityParts";
import type { MultipleHistory } from "../useMultipleHistory";
import { NO_DATA, timesText } from "./companyFormat";

type ReturnCurrency = "REAL" | "USD";

const MULTIPLES: ReadonlyArray<{ value: BandMultiple; label: string; decimals: number }> = [
  { value: "pe", label: "P/E", decimals: 1 },
  { value: "evEbitda", label: "EV/EBITDA", decimals: 1 },
  { value: "pb", label: "P/B", decimals: 2 },
];

const POS_COLOR = "var(--signal-pos)";
const NEG_COLOR = "var(--signal-neg)";
const CURRENT_COLOR = "var(--brand-accent)";
const CEPO_COLOR = "var(--ink-muted)";
const AXIS_TICK = { fontSize: "0.6875rem", fill: "var(--ink-secondary)", fontFamily: "var(--font-mono)" };

const signedNumber = (value: number, decimals: number): string => {
  const rounded = Number(value.toFixed(decimals));
  if (rounded === 0) return formatNumberAR(0, decimals);
  return `${rounded > 0 ? "+" : "−"}${formatNumberAR(Math.abs(rounded), decimals)}`;
};

const signedPct = (value: number, decimals = 1): string => `${signedNumber(value, decimals)}%`;

function multiplesFor(model: EquityModel, points: readonly MultiplePoint[]) {
  const usable = MULTIPLES.filter((m) => points.some((p) => p[m.value] !== null));
  return model === "banco" || model === "aseguradora"
    ? [...usable].sort((a, b) => Number(b.value === "pb") - Number(a.value === "pb"))
    : usable;
}

function zoneLabelOf(zone: EntryValuationZone["key"] | null): string {
  if (zone === "bajo") return "debajo de P25";
  if (zone === "medio") return "entre P25 y P75";
  if (zone === "alto") return "por encima de P75";
  return "sin tramo en la última rueda";
}

function zoneRangeText(zone: EntryValuationZone, decimals: number): string {
  if (zone.minMultiple === null && zone.maxMultiple !== null) return `< ${timesText(zone.maxMultiple, decimals)}`;
  if (zone.minMultiple !== null && zone.maxMultiple === null) return `> ${timesText(zone.minMultiple, decimals)}`;
  if (zone.minMultiple !== null && zone.maxMultiple !== null) return `${timesText(zone.minMultiple, decimals)} – ${timesText(zone.maxMultiple, decimals)}`;
  return NO_DATA;
}

/** Recorta la recta de regresión a la caja `[xDomain] × [yDomain]` para evitar trazos fuera del gráfico. */
function clipLineToBox(
  line: EntryValuationLine,
  [xMin, xMax]: [number, number],
  [yMin, yMax]: [number, number]
): [{ x: number; y: number }, { x: number; y: number }] | null {
  const pts: Array<{ x: number; y: number }> = [];
  const loX = Math.max(line.startX, xMin);
  const hiX = Math.min(line.endX, xMax);
  if (loX >= hiX) return null;

  const atX = (x: number) => line.intercept + line.beta * x;
  const pushIfInside = (x: number, y: number) => {
    const eps = 1e-9;
    if (x >= loX - eps && x <= hiX + eps && y >= yMin - eps && y <= yMax + eps) {
      if (!pts.some((p) => Math.abs(p.x - x) < eps && Math.abs(p.y - y) < eps)) {
        pts.push({ x, y });
      }
    }
  };

  pushIfInside(loX, atX(loX));
  pushIfInside(hiX, atX(hiX));
  if (Math.abs(line.beta) > 1e-12) {
    pushIfInside((yMin - line.intercept) / line.beta, yMin);
    pushIfInside((yMax - line.intercept) / line.beta, yMax);
  }
  if (pts.length < 2) return null;
  pts.sort((a, b) => a.x - b.x);
  return [pts[0], pts.at(-1)!];
}

function ScatterDot(props: unknown) {
  const { cx, cy, payload } = props as { cx?: number; cy?: number; payload?: EntryValuationObservation };
  if (cx === undefined || cy === undefined || !payload) return null;
  const color = payload.annualReturnPct >= 0 ? POS_COLOR : NEG_COLOR;
  return (
    <circle
      cx={cx}
      cy={cy}
      r={payload.inCepo ? 4.2 : 4}
      fill={color}
      fillOpacity={payload.inCepo ? 0.35 : 0.78}
      stroke={payload.inCepo ? CEPO_COLOR : "var(--surface-panel)"}
      strokeWidth={payload.inCepo ? 1.5 : 1}
    />
  );
}

/** Relación histórica entre el múltiplo de entrada y el retorno anualizado posterior (1, 2 o 3 años). */
export function EntryValuationScatterCard({
  symbol,
  history,
  model,
  isUs,
  isLoadingPrices,
  usdPrices,
  realPrices,
  returnsBasis,
  className,
}: {
  symbol: string;
  history: MultipleHistory;
  model: EquityModel;
  isUs: boolean;
  isLoadingPrices: boolean;
  usdPrices: readonly ReturnPoint[];
  realPrices?: readonly ReturnPoint[];
  returnsBasis: "total" | "price";
  className?: string;
}) {
  const { filed, points, cepo } = history;
  const { data } = filed;
  const [chosenMultiple, setChosenMultiple] = useState<BandMultiple | null>(null);
  const [horizon, setHorizon] = useState<ForwardHorizonYears>(1);
  const [chosenCurrency, setChosenCurrency] = useState<ReturnCurrency | null>(null);

  const options = useMemo(() => multiplesFor(model, points), [model, points]);
  const multiple = options.find((m) => m.value === chosenMultiple) ?? options[0];

  const hasRealOption = !isUs && realPrices !== undefined && realPrices.length > 0;
  const defaultCurrency: ReturnCurrency = !isUs && hasRealOption && data?.base === "ARS" ? "REAL" : "USD";
  const currencyMode: ReturnCurrency = hasRealOption ? (chosenCurrency ?? defaultCurrency) : "USD";
  const activePrices = currencyMode === "REAL" && realPrices ? realPrices : usdPrices;
  const currencyLabel = isUs ? "dólares (Nueva York)" : currencyMode === "REAL" ? "pesos reales (CER)" : "dólares CCL";
  const basisLabel = returnsBasis === "total" ? "retorno total con dividendos" : "solo precio";

  const result = useMemo(() => {
    if (!data || !multiple || points.length === 0 || activePrices.length === 0) return null;
    return analyzeEntryValuationReturn({
      multiples: points,
      prices: activePrices,
      multiple: multiple.value,
      horizonYears: horizon,
      cepo: isUs ? [] : cepo,
    });
  }, [data, multiple, points, activePrices, horizon, isUs, cepo]);

  const analysis = result?.analysis ?? null;

  const chartModel = useMemo(() => {
    if (!analysis) return null;
    const xs = analysis.observations.map((o) => o.entryMultiple);
    const ys = analysis.observations.map((o) => o.annualReturnPct);
    const maxX = Math.max(...xs);
    const showCurrent =
      analysis.currentMultiple !== null && analysis.currentMultiple >= 0 && analysis.currentMultiple <= maxX * 1.5;
    const xInputs = showCurrent && analysis.currentMultiple !== null ? [...xs, analysis.currentMultiple] : xs;
    const xSpan = Math.max(...xInputs) - Math.min(...xInputs);
    const xAxis = buildLinearAxis(xInputs, { pad: Math.max(xSpan * 0.08, 0.2), min: 0, targetCount: 5 });
    const yInputs = [...ys, 0];
    const ySpan = Math.max(...yInputs) - Math.min(...yInputs);
    const yAxis = buildLinearAxis(yInputs, { pad: Math.max(ySpan * 0.1, 4), targetCount: 5 });
    const segment = analysis.line ? clipLineToBox(analysis.line, xAxis.domain, yAxis.domain) : null;
    return { xAxis, yAxis, showCurrent, segment };
  }, [analysis]);

  const note = !data
    ? "Múltiplo de entrada de cada mes contra el retorno anualizado siguiente."
    : `Muestreo mensual con el último balance ya presentado ese día. Retornos en ${currencyLabel}, ${basisLabel}.`;

  const emptyText = !data
    ? "Cargando los balances…"
    : points.length === 0 || activePrices.length === 0
      ? isLoadingPrices
        ? "Cargando la historia de precios…"
        : `No hay historia suficiente de precios y balances de ${symbol} para medir el retorno siguiente.`
      : !multiple
        ? "No hay ningún múltiplo con historia para analizar."
        : result?.insufficientReason ?? "Sin observaciones suficientes para el horizonte elegido.";

  return (
    <MacroCard
      id="ficha-valuacion-retorno"
      title="Valuación de entrada y retorno siguiente"
      note={note}
      className={className}
      controls={
        points.length > 0 && multiple ? (
          <div className="flex flex-wrap gap-2">
            {options.length > 1 && (
              <Segmented
                label="Múltiplo de entrada"
                options={options.map(({ value, label }) => ({ value, label }))}
                value={multiple.value}
                onChange={setChosenMultiple}
              />
            )}
            <Segmented
              label="Horizonte siguiente"
              options={FORWARD_HORIZONS.map((h) => ({ value: String(h), label: `${h}A` }))}
              value={String(horizon)}
              onChange={(v) => setHorizon(Number(v) as ForwardHorizonYears)}
            />
            {hasRealOption && (
              <Segmented
                label="Moneda del retorno"
                options={[
                  { value: "REAL", label: "Real" },
                  { value: "USD", label: "USD CCL" },
                ]}
                value={currencyMode}
                onChange={setChosenCurrency}
              />
            )}
          </div>
        ) : undefined
      }
    >
      {!data && filed.status === "error" ? (
        <RetryNotice text={`No llegó la historia de los balances de ${symbol}.`} onRetry={filed.refresh} />
      ) : analysis && multiple && chartModel ? (
        <>
          <Figures
            items={[
              {
                label: `${multiple.label} actual`,
                value: timesText(analysis.currentMultiple, multiple.decimals),
                hint: zoneLabelOf(analysis.currentZone),
              },
              {
                label: "R²",
                value: analysis.line ? formatPct(analysis.line.r2 * 100, 0) : "—",
                hint: "variación lineal explicada",
              },
              {
                label: "Pendiente",
                value: analysis.line ? `${signedNumber(analysis.line.beta, 1)} pp` : "—",
                hint: `por cada +1x de ${multiple.label}`,
              },
              {
                label: "Muestra",
                value: plural(analysis.observations.length, "mes", "meses"),
                hint: `${formatDateAR(analysis.startISO)} a ${formatDateAR(analysis.endISO)}`,
              },
            ]}
          />
          <Legend
            items={[
              { label: "Retorno positivo", color: POS_COLOR, mark: "dot" },
              { label: "Retorno negativo", color: NEG_COLOR, mark: "dot" },
              ...(analysis.line ? [{ label: "Recta de ajuste", color: REFERENCE_COLOR, mark: "dashed" as const }] : []),
              ...(chartModel.showCurrent ? [{ label: `${multiple.label} actual`, color: CURRENT_COLOR, mark: "dashed" as const }] : []),
              ...(analysis.cepoCount > 0 ? [{ label: "Entrada con brecha > 20%", color: CEPO_COLOR, mark: "ring" as const }] : []),
            ]}
          />
          <ChartFrame
            className="min-h-80"
            label={`Dispersión de ${multiple.label} de entrada contra retorno anualizado a ${horizon} ${horizon === 1 ? "año" : "años"} para ${symbol} (${analysis.observations.length} meses).`}
          >
            <ResponsiveContainer width="100%" height="100%">
              <ScatterChart margin={{ top: 12, right: 16, bottom: 18, left: 4 }} accessibilityLayer={false}>
                <CartesianGrid {...GRID_PROPS} />
                <XAxis
                  type="number"
                  dataKey="entryMultiple"
                  domain={chartModel.xAxis.domain}
                  ticks={chartModel.xAxis.ticks}
                  tickFormatter={(v: number) => timesText(v, chartModel.xAxis.decimals)}
                  tick={AXIS_TICK}
                  tickLine={false}
                  axisLine={{ stroke: "var(--border-strong)" }}
                  label={{
                    value: `${multiple.label} al entrar`,
                    position: "insideBottom",
                    offset: -10,
                    style: { fontSize: "0.6875rem", fill: "var(--ink-secondary)" },
                  }}
                />
                <YAxis
                  {...Y_AXIS_PROPS}
                  type="number"
                  dataKey="annualReturnPct"
                  domain={chartModel.yAxis.domain}
                  ticks={chartModel.yAxis.ticks}
                  tickFormatter={(v: number) => `${signedNumber(v, chartModel.yAxis.decimals)}%`}
                />
                <ReferenceLine y={0} stroke="var(--border-strong)" strokeWidth={1} />
                {chartModel.showCurrent && analysis.currentMultiple !== null && (
                  <ReferenceLine x={analysis.currentMultiple} stroke={CURRENT_COLOR} strokeWidth={1.5} strokeDasharray="3 3" />
                )}
                {chartModel.segment && (
                  <ReferenceLine
                    segment={chartModel.segment}
                    stroke={REFERENCE_COLOR}
                    strokeWidth={1.75}
                    strokeDasharray="5 4"
                    ifOverflow="hidden"
                  />
                )}
                <Tooltip
                  cursor={{ stroke: "var(--ink-secondary)", strokeDasharray: "3 3" }}
                  content={({ active, payload }) => {
                    const row = active ? (payload?.[0]?.payload as EntryValuationObservation | undefined) : undefined;
                    if (!row) return null;
                    return (
                      <TooltipBox
                        title={`${formatDateAR(row.entryDate)} → ${formatDateAR(row.exitDate)}`}
                        rows={[
                          { label: `${multiple.label} de entrada`, value: timesText(row.entryMultiple, multiple.decimals) },
                          {
                            label: horizon === 1 ? "Retorno anual" : "Retorno anualizado",
                            value: signedPct(row.annualReturnPct, 1),
                            color: row.annualReturnPct >= 0 ? POS_COLOR : NEG_COLOR,
                          },
                          ...(horizon > 1 ? [{ label: `Retorno acumulado (${horizon}A)`, value: signedPct(row.totalReturnPct, 1) }] : []),
                        ]}
                        note={
                          <>
                            {row.closeISO ? `Con el balance al ${formatDateAR(row.closeISO)}, ya presentado al entrar.` : "Sin cierre registrado."}
                            {row.inCepo && " Entrada con CCL a más de 20% del oficial."}
                          </>
                        }
                      />
                    );
                  }}
                />
                <Scatter data={analysis.observations} isAnimationActive={false} shape={ScatterDot} />
              </ScatterChart>
            </ResponsiveContainer>
          </ChartFrame>
          <div tabIndex={0} role="region" aria-label="Retorno siguiente según el tramo histórico del múltiplo" className="mt-3 overflow-x-auto">
            <div className="min-w-[34rem]">
              <DataTable
                caption={`Retorno anualizado a ${horizon} ${horizon === 1 ? "año" : "años"} según el tramo de ${multiple.label}`}
                rows={analysis.zones}
                rowKey={(z) => z.key}
                columns={[
                  {
                    key: "tramo",
                    header: "Tramo",
                    align: "left",
                    cell: (z) => (
                      <span className={z.isCurrent ? "font-semibold text-[var(--ink-primary)]" : undefined}>
                        {z.label}
                        {z.isCurrent && <span className="ml-2 text-xs text-[var(--brand-accent)]">← hoy</span>}
                      </span>
                    ),
                  },
                  { key: "rango", header: multiple.label, className: "whitespace-nowrap", cell: (z) => zoneRangeText(z, multiple.decimals) },
                  { key: "meses", header: "Meses", cell: (z) => formatNumberAR(z.count, 0) },
                  {
                    key: "mediana",
                    header: "Mediana anual",
                    className: "whitespace-nowrap",
                    cell: (z) => <span className="font-semibold">{signedPct(z.medianAnnualReturnPct, 1)}</span>,
                  },
                  { key: "positivos", header: "Positivos", cell: (z) => formatPct(z.positivePct, 0) },
                  {
                    key: "extremos",
                    header: "Mín. / Máx.",
                    className: "whitespace-nowrap",
                    cell: (z) => `${signedPct(z.minAnnualReturnPct, 0)} / ${signedPct(z.maxAnnualReturnPct, 0)}`,
                  },
                ]}
              />
            </div>
          </div>
          {analysis.excludedOutliers > 0 && analysis.outlierCap !== null && (
            <CardNote>
              Se apartaron {plural(analysis.excludedOutliers, "mes", "meses")} con {multiple.label} por encima de {timesText(analysis.outlierCap, multiple.decimals)} para que los extremos no deformen la recta ni la escala.
            </CardNote>
          )}
          {analysis.cepoCount > 0 && (
            <CardNote>
              {plural(analysis.cepoCount, "mes entró", "meses entraron")} con el CCL a más de 20% del oficial: se marcan con aro hueco y no se corrigen.
            </CardNote>
          )}
          {analysis.currentMultiple !== null && !chartModel.showCurrent && (
            <CardNote>
              El {multiple.label} actual ({timesText(analysis.currentMultiple, multiple.decimals)}) queda fuera del rango dibujado en el eje horizontal.
            </CardNote>
          )}
          <HowItWorks>
            Cada punto toma la última rueda válida de un mes, cruza el múltiplo conocido ese día (con el último balance ya presentado) y mide el retorno anualizado de los {horizon} {horizon === 1 ? "año" : "años"} siguientes en {currencyLabel} ({basisLabel}).
            {" "}Las ventanas de meses consecutivos se superponen: la recta de mínimos cuadrados y el R² describen la relación histórica observada, no muestras independientes ni un pronóstico.
            {analysis.line && ` Estadístico t (HC1): ${signedNumber(analysis.line.tStat, 2)}.`}
            {" "}Con múltiplos bajos la empresa puede estar atravesando un pico de ciclo o problemas del sector; el gráfico muestra solo lo que pasó en su historia.
          </HowItWorks>
        </>
      ) : (
        <EmptyChart text={emptyText} />
      )}
    </MacroCard>
  );
}
