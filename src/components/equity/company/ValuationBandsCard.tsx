"use client";

import { useState } from "react";
import { CartesianGrid, ComposedChart, Line, ReferenceArea, ReferenceDot, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { bandOf, coversWindow, MIN_SESSIONS, percentileText, windowsOf, windowStart, type Band, type BandMultiple, type BandYears, type DateRange, type MultiplePoint } from "@/engine/equity/valuationBands";
import { buildLinearAxis } from "@/lib/axisTicks";
import { formatDateAR, formatNumberAR } from "@/lib/format";
import type { EquityModel } from "@/types/equityData";
import { CardNote, ChartFrame, DataTable, EmptyChart, GRID_PROPS, Legend, MacroCard, MAIN_COLOR, REFERENCE_COLOR, Segmented, SESSION_AXIS_PROPS, TooltipBox, Y_AXIS_PROPS } from "../../macro/parts";
import { HowItWorks } from "../../macro/TrendBlock";
import { monthTicks } from "../chartAxis";
import { plural, RetryNotice } from "../equityParts";
import type { MultipleHistory } from "../useMultipleHistory";
import { NO_DATA, timesText } from "./companyFormat";

const MULTIPLES: ReadonlyArray<{ value: BandMultiple; label: string; decimals: number }> = [
  { value: "pe", label: "P/E", decimals: 1 },
  { value: "evEbitda", label: "EV/EBITDA", decimals: 1 },
  { value: "pb", label: "P/B", decimals: 2 },
];
const CEPO_COLOR = "var(--ink-muted)";
/** Un múltiplo disparado aplasta el resto del dibujo: se corta a esta distancia del percentil 90. */
const CUT_OVER_P90 = 1.6;

/** Desde los balances de ese año se conocen las acciones en circulación, sin las propias. */
const TREASURY_KNOWN_FROM = "2023-07-01";

/** Con menos ruedas que esta parte, hay que decir sobre cuántas se mide. */
const MOSTLY = 0.9;

/** Los que se pueden medir en ese negocio, con el que más dice primero. */
function multiplesFor(model: EquityModel, points: readonly MultiplePoint[]) {
  const usable = MULTIPLES.filter((m) => points.some((p) => p[m.value] !== null));
  return model === "banco" || model === "aseguradora" ? [...usable].sort((a, b) => Number(b.value === "pb") - Number(a.value === "pb")) : usable;
}

/** "de los últimos 5 años" o, si la historia no llega, "desde el 13/04/2022". */
export function periodText(band: Pick<Band, "startISO">, fromISO: string, years: number): string {
  return coversWindow(band, fromISO) ? `de los últimos ${years} años` : `desde el ${formatDateAR(band.startISO)}`;
}

/** El eje de fechas es por rueda: un tramo tiene que empezar y terminar en ruedas dibujadas. */
function drawnRanges(ranges: readonly DateRange[], rows: readonly MultiplePoint[]): DateRange[] {
  return ranges.flatMap(({ from, to }) => {
    const inside = rows.filter((r) => r.date >= from && r.date <= to);
    return inside.length > 1 ? [{ from: inside[0].date, to: inside.at(-1)!.date }] : [];
  });
}

function BandsChart({ rows, multiple, band, cepo, label }: { rows: readonly MultiplePoint[]; multiple: (typeof MULTIPLES)[number]; band: Band; cepo: readonly DateRange[]; label: string }) {
  const { value: key, decimals } = multiple;
  const drawn = rows.map((r) => ({ ...r, shown: r[key] !== null && r[key] > 0 ? r[key] : null }));
  const values = drawn.flatMap((r) => r.shown ?? []);
  const highest = Math.max(...values);
  const cut = Math.max(band.p90 * CUT_OVER_P90, (band.current ?? 0) * 1.05);
  const top = Math.min(highest, cut);
  const axis = buildLinearAxis([Math.min(...values), top], { pad: top * 0.04, min: 0, targetCount: 5 });
  // La última marca puede quedar apenas debajo del máximo: eso no es un corte.
  const ceiling = highest <= cut ? Math.max(axis.domain[1], highest) : axis.domain[1];
  const above = values.filter((v) => v > ceiling).length;
  const shaded = drawnRanges(cepo, rows);
  const tick = (v: number) => timesText(v, axis.decimals);
  const last = drawn.at(-1)!;
  return (
    <>
      <Legend
        items={[
          { label: multiple.label, color: MAIN_COLOR, mark: "line" },
          { label: "Mediana", color: REFERENCE_COLOR, mark: "dashed" },
          { label: "La mitad del medio (percentil 25 a 75)", color: `color-mix(in srgb, ${REFERENCE_COLOR} 45%, transparent)`, mark: "bar" },
          { label: "Percentil 10 a 90", color: `color-mix(in srgb, ${REFERENCE_COLOR} 22%, transparent)`, mark: "bar" },
          ...(shaded.length > 0 ? [{ label: "CCL a más de 20% del oficial", color: `color-mix(in srgb, ${CEPO_COLOR} 45%, transparent)`, mark: "bar" as const }] : []),
        ]}
      />
      <ChartFrame className="min-h-80" label={label}>
        <ResponsiveContainer width="100%" height="100%">
          <ComposedChart data={drawn} margin={{ top: 8, right: 4, bottom: 0, left: 0 }} accessibilityLayer={false}>
            {shaded.map(({ from, to }) => (
              <ReferenceArea key={from} x1={from} x2={to} fill={CEPO_COLOR} fillOpacity={0.2} stroke="none" ifOverflow="hidden" />
            ))}
            <ReferenceArea y1={band.p10} y2={band.p90} fill={REFERENCE_COLOR} fillOpacity={0.12} stroke="none" ifOverflow="hidden" />
            <ReferenceArea y1={band.p25} y2={band.p75} fill={REFERENCE_COLOR} fillOpacity={0.18} stroke="none" ifOverflow="hidden" />
            <CartesianGrid {...GRID_PROPS} />
            <XAxis {...SESSION_AXIS_PROPS} ticks={monthTicks(drawn.map((r) => r.date))} padding={{ left: 6, right: 8 }} />
            <YAxis {...Y_AXIS_PROPS} domain={[axis.domain[0], ceiling]} ticks={axis.ticks} tickFormatter={tick} allowDataOverflow />
            <ReferenceLine y={band.p50} stroke={REFERENCE_COLOR} strokeWidth={1.5} strokeDasharray="5 4" />
            <Tooltip
              cursor={{ stroke: "var(--ink-secondary)", strokeDasharray: "3 3" }}
              content={({ active, label: date }) => {
                const row = active ? drawn.find((r) => r.date === date) : undefined;
                return row ? (
                  <TooltipBox
                    date={row.date}
                    rows={[
                      { label: multiple.label, value: row.shown === null ? "no se calcula" : timesText(row.shown, decimals), color: MAIN_COLOR },
                      { label: "Mediana", value: timesText(band.p50, decimals), color: REFERENCE_COLOR },
                    ]}
                    note={row.closeISO ? `Con el balance al ${formatDateAR(row.closeISO)}, el último presentado ese día.` : undefined}
                  />
                ) : null;
              }}
            />
            <Line dataKey="shown" stroke={MAIN_COLOR} strokeWidth={1.5} strokeLinejoin="round" dot={false} activeDot={{ r: 4, fill: MAIN_COLOR, stroke: "var(--surface-panel)", strokeWidth: 2 }} connectNulls={false} isAnimationActive={false} />
            {last.shown !== null && <ReferenceDot x={last.date} y={last.shown} r={4} fill={MAIN_COLOR} stroke="var(--surface-panel)" strokeWidth={2} />}
          </ComposedChart>
        </ResponsiveContainer>
      </ChartFrame>
      {above > 0 && (
        <CardNote>
          El dibujo llega hasta {timesText(ceiling, axis.decimals)}: {plural(above, "rueda queda", "ruedas quedan")} por encima, hasta {timesText(highest, decimals)}. En la cuenta entran todas.
        </CardNote>
      )}
    </>
  );
}

/** Dónde está cada múltiplo contra su propia historia, usando en cada rueda solo lo que ya se había publicado. */
export function ValuationBandsCard({
  symbol,
  history,
  model,
  isUs,
  isLoadingPrices,
  className,
}: {
  symbol: string;
  history: MultipleHistory;
  model: EquityModel;
  isUs: boolean;
  isLoadingPrices: boolean;
  className?: string;
}) {
  const { filed, points, cepo, withoutCcl } = history;
  const [chosen, setChosen] = useState<BandMultiple | null>(null);
  const [years, setYears] = useState<BandYears>(5);
  const { data } = filed;
  const options = multiplesFor(model, points);
  const windows = windowsOf(points, isUs ? 10 : 5);
  const span = windows.includes(years) ? years : windows.at(-1)!;
  const multiple = options.find((m) => m.value === chosen) ?? options[0];
  const endISO = points.at(-1)?.date ?? "";
  const fromISO = endISO && windowStart(endISO, span);
  const bands = options.map((m) => ({ ...m, band: bandOf(points, m.value, fromISO) }));
  const inside = points.filter((p) => p.date >= fromISO);
  const first = multiple ? inside.findIndex((p) => p[multiple.value] !== null) : -1;
  const noCcl = withoutCcl.filter((d) => d >= fromISO).length;
  const rows = first < 0 ? [] : inside.slice(first);
  const own = bands.find((b) => b.value === multiple?.value);
  const band = own?.band ?? null;

  const note = !data
    ? "Cada múltiplo contra su propia historia."
    : `Cada rueda usa el último balance presentado hasta ese día${data.base === "ARS" ? ", llevado con el IPC que ya estaba publicado" : isUs ? "" : ", y pasa el precio a dólares al CCL de esa rueda"}.`;
  const valid = multiple ? inside.filter((p) => (p[multiple.value] ?? 0) > 0).length : 0;
  const empty = !data
    ? "Cargando los balances…"
    : points.length === 0
      ? isLoadingPrices
        ? "Cargando la historia de precios…"
        : `Ninguna fuente gratuita trae la historia de precios de ${symbol}: sin eso no hay múltiplos anteriores.`
      : !multiple
        ? "No hay ninguna rueda con un múltiplo que se pueda calcular."
        : `${multiple.label}: ${plural(valid, "rueda", "ruedas")} con un valor positivo en el período. Con menos de ${MIN_SESSIONS}, un año, no se miden las bandas.`;

  return (
    <MacroCard
      id="ficha-bandas"
      title="Múltiplos contra su historia"
      note={note}
      className={className}
      controls={
        points.length > 0 && multiple ? (
          <div className="flex flex-wrap gap-2">
            {options.length > 1 && <Segmented label="Múltiplo que se dibuja" options={options.map(({ value, label }) => ({ value, label }))} value={multiple.value} onChange={setChosen} />}
            {windows.length > 1 && <Segmented label="Ventana de la historia" options={windows.map((w) => ({ value: String(w), label: `${w}A` }))} value={String(span)} onChange={(w) => setYears(Number(w) as BandYears)} />}
          </div>
        ) : undefined
      }
    >
      {!data && filed.status === "error" ? (
        <RetryNotice text={`No llegó la historia de los balances de ${symbol}.`} onRetry={filed.refresh} />
      ) : (
        <>
          {band && multiple ? (
            <>
              <p className="mb-3 text-pretty text-[0.9375rem] text-[var(--ink-primary)]">
                <span className="font-semibold">
                  {multiple.label} {band.current === null ? NO_DATA : `de ${timesText(band.current, multiple.decimals)}`}.
                </span>{" "}
                {percentileText(band, periodText(band, fromISO, span)) ?? "En la última rueda no se puede calcular"}.
                {band.validSessions < band.sessions * MOSTLY && ` Hay dato en ${formatNumberAR(band.validSessions, 0)} de ${formatNumberAR(band.sessions, 0)} ruedas: se mide sobre esas.`}
              </p>
              <BandsChart
                rows={rows}
                multiple={multiple}
                band={band}
                cepo={cepo}
                label={`${multiple.label} de ${symbol} ${periodText(band, fromISO, span)}: hoy ${timesText(band.current, multiple.decimals)}, mediana ${timesText(band.p50, multiple.decimals)}, percentil 10 ${timesText(band.p10, multiple.decimals)} y percentil 90 ${timesText(band.p90, multiple.decimals)}.`}
              />
            </>
          ) : (
            <EmptyChart text={empty} />
          )}
          {bands.some((b) => b.band) && (
            <div tabIndex={0} role="region" aria-label="Percentiles de cada múltiplo" className="mt-3 overflow-x-auto">
              <div className="min-w-[38rem]">
                <DataTable
                  caption={`Percentiles de los múltiplos de ${symbol}`}
                  rows={bands}
                  rowKey={(r) => r.value}
                  columns={[
                    { key: "multiplo", header: "Múltiplo", align: "left", cell: (r) => <span className="font-semibold">{r.label}</span> },
                    { key: "hoy", header: "Última rueda", cell: (r) => <span className="font-semibold">{r.band ? timesText(r.band.current, r.decimals) : "—"}</span> },
                    ...([["p10", "P10"], ["p25", "P25"], ["p50", "Mediana"], ["p75", "P75"], ["p90", "P90"]] as const).map(([key, header]) => ({
                      key,
                      header,
                      cell: (r: (typeof bands)[number]) => (r.band ? timesText(r.band[key], r.decimals) : "—"),
                    })),
                    { key: "ruedas", header: "Ruedas con dato", cell: (r) => (r.band ? `${formatNumberAR(r.band.validSessions, 0)} de ${formatNumberAR(r.band.sessions, 0)}` : `menos de ${MIN_SESSIONS}`) },
                    { key: "desde", header: "Desde", className: "whitespace-nowrap", cell: (r) => (r.band ? formatDateAR(r.band.startISO) : "—") },
                  ]}
                />
              </div>
            </div>
          )}
          {data && noCcl > 0 && band && <CardNote>En la ventana hay {plural(noCcl, "rueda", "ruedas")} sin CCL guardado: no se cuentan.</CardNote>}
          {data?.baseSinceISO && points.length > 0 && (
            <CardNote>
              La empresa cambió la moneda de sus cuentas: lo anterior al balance del {formatDateAR(data.baseSinceISO)} no se compara, y los 12 meses que mezclan las dos monedas no se usan.
            </CardNote>
          )}
          {data && band && (
            <HowItWorks>
              P10: el múltiplo estuvo por debajo de ese número en una de cada diez ruedas. Las ruedas con pérdida, o a las que les falta un dato, quedan vacías y no se cuentan.
              {cepo.some((c) => c.to >= fromISO) && " Con el CCL lejos del oficial, el múltiplo refleja también el control de cambios: ese tramo va sombreado y no se corrige."}
              {!isUs && fromISO < TREASURY_KNOWN_FROM && " Hasta mediados de 2023 la cantidad de acciones incluye las que la empresa tenía en su poder."}
            </HowItWorks>
          )}
        </>
      )}
    </MacroCard>
  );
}
