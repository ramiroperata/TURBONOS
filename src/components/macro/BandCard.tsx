"use client";

import { useState } from "react";
import {
  Area,
  CartesianGrid,
  ComposedChart,
  Line,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import {
  ChartFrame,
  DataTable,
  EmptyChart,
  Figures,
  GRID_PROPS,
  Insight,
  Legend,
  MacroCard,
  MAIN_COLOR,
  REFERENCE_COLOR,
  TableToggle,
  TIME_AXIS_PROPS,
  TooltipBox,
  Y_AXIS_PROPS,
} from "@/components/macro/parts";
import { inflationBehindBand, type BandProjector, type FutureVsBandRow } from "@/engine/macro/bandProjection";
import { buildBandRows, monthStarts, toTimestamp, type BandChartRow } from "@/engine/macro/chartRows";
import { lastOnOrBefore, oneYearBefore } from "@/engine/macro/points";
import type { MacroSeriesPoints } from "@/engine/macro/reservesBridge";
import { buildLinearAxis } from "@/lib/axisTicks";
import { formatDateAR, formatMonthLabel, formatNumberAR } from "@/lib/format";
import { formatDayMonth, formatMonthName, NBSP } from "@/lib/macro/formatMacro";
import { HowItWorks } from "@/components/macro/TrendBlock";

const pesos = (value: number, decimals = 0) => `$${NBSP}${formatNumberAR(value, decimals)}`;
const monthAndYear = (dateISO: string) => `${formatMonthName(dateISO)} de ${dateISO.slice(0, 4)}`;

export function BandCard({
  series,
  band,
  futures,
  todayISO,
  issue,
  className,
}: {
  series: MacroSeriesPoints;
  band: BandProjector | null;
  futures: ReadonlyArray<{ maturityDate: string; settlement: number }>;
  todayISO: string;
  issue: string | null;
  className?: string;
}) {
  const [showTable, setShowTable] = useState(false);
  const title = "Dólar oficial entre las bandas";
  const official = lastOnOrBefore(series["dolar-oficial"], todayISO);
  if (!band || !official) {
    return (
      <MacroCard id="macro-bandas" title={title} note="BCRA, series 5, 1187 y 1188." issue={issue} className={className}>
        <EmptyChart text="Faltan datos del BCRA para dibujar la banda." />
      </MacroCard>
    );
  }
  const rows = buildBandRows({
    official: series["dolar-oficial"],
    ceiling: series["banda-techo"],
    band,
    futures: futures.filter((f) => f.maturityDate > official[0]),
    fromISO: oneYearBefore(todayISO),
  });
  const inflation = inflationBehindBand(series["inflacion-mensual"], band.lastPublished);
  const hasEstimate = rows.some((r) => r.estimated && r.date > band.lastPublished);
  const today = band.at(official[0]);
  const distance = (limit: number) => `A ${formatNumberAR(Math.abs(limit / official[1] - 1) * 100, 1)}% del dólar`;

  return (
    <MacroCard
      id="macro-bandas"
      title={title}
      note={`Dólar mayorista A3500 al ${formatDayMonth(official[0])}, en pesos. Banda publicada hasta el ${formatDateAR(band.lastPublished)}. BCRA.`}
      issue={issue}
      className={className}
    >
      <Figures
        items={[
          { label: "Dólar oficial", value: pesos(official[1], 2) },
          ...(today
            ? [
                { label: "Techo", value: pesos(today.ceiling, 2), hint: distance(today.ceiling) },
                { label: "Piso", value: pesos(today.floor, 2), hint: distance(today.floor) },
              ]
            : []),
        ]}
      />
      {showTable ? (
        <BandTable rows={rows} lastOfficial={official[0]} />
      ) : (
        <BandChart rows={rows} todayTs={toTimestamp(official[0])} hasEstimate={hasEstimate} />
      )}
      <TableToggle shown={showTable} onToggle={() => setShowTable((v) => !v)} />
      <HowItWorks>
        El techo sube y el piso baja cada mes con la inflación de dos meses antes
        {inflation && (
          <>
            : el {formatNumberAR(inflation[1], 1)}% de {formatMonthName(inflation[0])} ya fija la banda de{" "}
            {formatMonthName(band.lastPublished)}
          </>
        )}
        .{hasEstimate && " De ahí en más es una estimación."}
      </HowItWorks>
    </MacroCard>
  );
}

export function BandChart({
  rows,
  todayTs,
  hasEstimate,
  height = "min-h-64",
}: {
  rows: BandChartRow[];
  todayTs: number;
  hasEstimate: boolean;
  height?: string;
}) {
  const values = rows.flatMap((r) => [r.official, r.future, ...(r.published ?? r.estimated ?? [])]).filter((v): v is number => v !== null);
  const axis = buildLinearAxis(values, { pad: 60, targetCount: 7 });
  const first = rows[0];
  const last = rows[rows.length - 1];
  const hasFutures = rows.some((r) => r.future !== null);
  const latest = rows.findLast((r) => r.official !== null)!;
  const latestBand = latest.published ?? latest.estimated;
  return (
    <>
      <Legend
        items={[
          { label: "Dólar oficial", color: MAIN_COLOR, mark: "line" },
          ...(hasFutures ? [{ label: "Futuros", color: MAIN_COLOR, mark: "ring" as const }] : []),
          { label: "Techo y piso", color: REFERENCE_COLOR, mark: "line" },
          ...(hasEstimate ? [{ label: "Estimados", color: REFERENCE_COLOR, mark: "dashed" as const }] : []),
        ]}
      />
      <ChartFrame
        className={height}
        label={`Dólar oficial, banda cambiaria y futuros desde el ${formatDateAR(first.date)} hasta el ${formatDateAR(last.date)}. El ${formatDateAR(latest.date)} el dólar cerró a ${pesos(latest.official!, 2)}${latestBand ? `, con piso en ${pesos(latestBand[0], 2)} y techo en ${pesos(latestBand[1], 2)}` : ""}.`}
      >
        <ResponsiveContainer width="100%" height="100%">
          <ComposedChart data={rows} margin={{ top: 6, right: 10, bottom: 0, left: 0 }} accessibilityLayer={false}>
            <CartesianGrid {...GRID_PROPS} />
            <XAxis {...TIME_AXIS_PROPS} ticks={monthStarts(first.date, last.date).map(toTimestamp)} />
            <YAxis {...Y_AXIS_PROPS} domain={axis.domain} ticks={axis.ticks} tickFormatter={(v: number) => formatNumberAR(v, axis.decimals)} />
            <Tooltip
              cursor={{ stroke: "var(--ink-secondary)", strokeDasharray: "3 3" }}
              content={({ active, payload }) => {
                const row = active ? (payload?.[0]?.payload as BandChartRow | undefined) : undefined;
                if (!row) return null;
                const range = row.published ?? row.estimated;
                const suffix = row.published ? "" : " estimado";
                return (
                  <TooltipBox
                    date={row.date}
                    rows={[
                      ...(range ? [{ label: `Techo${suffix}`, value: pesos(range[1], 2), color: REFERENCE_COLOR }] : []),
                      ...(row.official !== null ? [{ label: "Dólar oficial", value: pesos(row.official, 2), color: MAIN_COLOR }] : []),
                      ...(row.future !== null ? [{ label: "Futuro", value: pesos(row.future, 2), color: MAIN_COLOR }] : []),
                      ...(range ? [{ label: `Piso${suffix}`, value: pesos(range[0], 2), color: REFERENCE_COLOR }] : []),
                    ]}
                  />
                );
              }}
            />
            <Area dataKey="published" stroke="none" fill={REFERENCE_COLOR} fillOpacity={0.1} activeDot={false} isAnimationActive={false} />
            <Area dataKey="estimated" stroke="none" fill={REFERENCE_COLOR} fillOpacity={0.05} activeDot={false} isAnimationActive={false} />
            {[1, 0].map((side) => (
              <Line
                key={`publicado-${side}`}
                dataKey={(r: BandChartRow) => r.published?.[side] ?? null}
                stroke={REFERENCE_COLOR}
                strokeWidth={2}
                dot={false}
                activeDot={false}
                isAnimationActive={false}
              />
            ))}
            {[1, 0].map((side) => (
              <Line
                key={`estimado-${side}`}
                dataKey={(r: BandChartRow) => r.estimated?.[side] ?? null}
                stroke={REFERENCE_COLOR}
                strokeWidth={2}
                strokeDasharray="4 4"
                dot={false}
                activeDot={false}
                isAnimationActive={false}
              />
            ))}
            <ReferenceLine
              x={todayTs}
              stroke="var(--border-strong)"
              label={{ value: "Último dato", position: "insideBottomRight", fontSize: "0.6875rem", fill: "var(--ink-secondary)" }}
            />
            <Line dataKey="official" stroke={MAIN_COLOR} strokeWidth={2} dot={false} connectNulls isAnimationActive={false} />
            <Line
              dataKey="future"
              stroke="none"
              dot={{ r: 4, fill: "var(--surface-panel)", stroke: MAIN_COLOR, strokeWidth: 2 }}
              activeDot={{ r: 5, fill: MAIN_COLOR, stroke: "var(--surface-panel)", strokeWidth: 2 }}
              isAnimationActive={false}
            />
          </ComposedChart>
        </ResponsiveContainer>
      </ChartFrame>
    </>
  );
}

function BandTable({ rows, lastOfficial }: { rows: BandChartRow[]; lastOfficial: string }) {
  // Un renglón por mes hacia atrás, el último cierre y cada vencimiento de futuros hacia adelante.
  const monthEnds = rows.filter((r, i) => r.official !== null && rows[i + 1]?.date.slice(0, 7) !== r.date.slice(0, 7));
  const latest = rows.filter((r) => r.date === lastOfficial);
  const ahead = rows.filter((r) => r.future !== null);
  const picked = [...new Map([...monthEnds, ...latest, ...ahead].map((r) => [r.date, r])).values()].sort((a, b) => a.ts - b.ts);
  const cell = (value: number | undefined, estimated: boolean) =>
    value === undefined ? "—" : `${estimated ? "≈" : ""}${formatNumberAR(value, 0)}`;
  return (
    <>
      <DataTable
        caption="Dólar oficial, futuros y banda cambiaria, en pesos por dólar"
        minHeight="min-h-80"
        rows={picked}
        rowKey={(r) => r.date}
        columns={[
          { key: "fecha", header: "Fecha", align: "left", cell: (r) => formatDateAR(r.date) },
          { key: "piso", header: "Piso", cell: (r) => cell((r.published ?? r.estimated)?.[0], !r.published) },
          { key: "dolar", header: "Dólar", cell: (r) => formatNumberAR(r.official, 0) },
          { key: "futuro", header: "Futuro", cell: (r) => formatNumberAR(r.future, 0) },
          { key: "techo", header: "Techo", cell: (r) => cell((r.published ?? r.estimated)?.[1], !r.published) },
        ]}
      />
      <p className="mt-2 text-[0.8125rem] text-[var(--ink-secondary)]">≈ es banda estimada. Cada futuro va en el día en que vence.</p>
    </>
  );
}

/** cargando: todavía se ven los de respaldo, pero Matba Rofex no llegó a contestar. */
export type FuturesOrigin = "vivo" | "respaldo" | "cargando";

export function FuturesVsBandCard({
  rows,
  lastPublished,
  futuresDate,
  futuresOrigin,
  assumptionText,
  alternative,
  issue,
  className,
}: {
  rows: readonly FutureVsBandRow[];
  lastPublished: string | null;
  futuresDate: string;
  futuresOrigin: FuturesOrigin;
  /** Con qué inflación se estimó la banda. */
  assumptionText: string | null;
  /** El último margen si la inflación fuera la del REM. */
  alternative: { ceiling: number; roomPct: number } | null;
  issue: string | null;
  className?: string;
}) {
  const title = "Futuros contra el techo";
  const note = `${futuresOrigin === "vivo" ? "Matba Rofex, ajustes" : "Curva de respaldo, precios"} del ${formatDateAR(futuresDate)}, en pesos.`;
  if (rows.length === 0) {
    return (
      <MacroCard id="macro-futuros" title={title} note={note} issue={issue} className={className}>
        <EmptyChart text="No hay futuros con precio para comparar." />
      </MacroCard>
    );
  }
  const tightest = rows.reduce((a, b) => (b.roomPct < a.roomPct ? b : a));
  const last = rows[rows.length - 1];
  const widest = Math.max(...rows.map((r) => r.roomPct), 1);
  return (
    <MacroCard
      id="macro-futuros"
      title={title}
      note={note}
      issue={issue ?? (futuresOrigin === "respaldo" ? `Matba Rofex no responde. Usamos los precios guardados del ${formatDateAR(futuresDate)}.` : null)}
      className={className}
    >
      <DataTable
        caption="Margen entre cada futuro y el techo de la banda en su vencimiento"
        rows={rows}
        rowKey={(r) => r.symbol}
        columns={[
          { key: "vence", header: "Vence", align: "left", cell: (r) => formatMonthLabel(r.maturityDate.slice(0, 7)) },
          { key: "futuro", header: "Futuro", cell: (r) => formatNumberAR(r.price, 1) },
          { key: "techo", header: "Techo", cell: (r) => `${r.projected ? "≈" : ""}${formatNumberAR(r.ceiling, 0)}` },
          {
            key: "margen",
            header: "Margen",
            className: "w-[34%]",
            cell: (r) => (
              // El número va primero para que el renglón se alinee con él y no con la barra.
              <span className="flex flex-row-reverse items-center gap-2">
                <span className="w-12 shrink-0">{formatNumberAR(r.roomPct, 1)}%</span>
                <span aria-hidden className="h-1.5 min-w-8 flex-1 overflow-hidden rounded-full bg-[var(--surface-muted)]">
                  <span
                    className={`block h-full rounded-full ${r.roomPct < 5 ? "bg-[var(--signal-neg)]" : r.roomPct < 10 ? "bg-[var(--signal-warn)]" : "bg-[var(--signal-pos)]"}`}
                    style={{ width: `${Math.max(2, (Math.max(0, r.roomPct) / widest) * 100)}%` }}
                  />
                </span>
              </span>
            ),
          },
        ]}
      />
      <div className="mt-auto space-y-2 pt-3">
        <Insight>
          {tightest.roomPct <= 0 ? (
            <>
              El futuro de {monthAndYear(tightest.maturityDate)} ya está{" "}
              <strong className="font-semibold text-[var(--ink-primary)]">por encima del techo</strong>.
            </>
          ) : (
            <>
              El contrato más cerca del techo es el de {monthAndYear(tightest.maturityDate)}, a{" "}
              <strong className="font-semibold text-[var(--ink-primary)]">{formatNumberAR(tightest.roomPct, 1)}%</strong>.
            </>
          )}
        </Insight>
        {assumptionText && lastPublished && last.projected && (
          <HowItWorks>
            ≈ es una estimación: después del {formatDateAR(lastPublished)} el techo sube con {assumptionText}.
            {alternative &&
              ` Con la del REM, el techo de ${monthAndYear(last.maturityDate)} sería ${formatNumberAR(alternative.ceiling, 0)} y el margen, ${formatNumberAR(alternative.roomPct, 1)}%.`}
          </HowItWorks>
        )}
      </div>
    </MacroCard>
  );
}
