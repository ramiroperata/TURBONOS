"use client";

import { Bar, CartesianGrid, ComposedChart, LabelList, Line, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { amountText } from "@/components/macro/AgendaTable";
import { ChartFrame, GRID_PROPS, Legend, SESSION_AXIS_PROPS, TooltipBox, Y_AXIS_PROPS } from "@/components/macro/parts";
import { plainTick } from "@/components/macro/TrendBlock";
import { ELECTION } from "@/data/macro/election";
import { endOfMonthISO } from "@/engine/macro/months";
import { PESO_KINDS, type PesoKind, type PesoMonth } from "@/engine/macro/pesoDebt";
import { buildBarAxis } from "@/lib/axisTicks";
import { formatMonthLabel, formatNumberAR } from "@/lib/format";
import { formatDayMonth } from "@/lib/macro/formatMacro";
import { ASSET_COLOR } from "@/engine/assetColors";

export const KIND: Readonly<Record<PesoKind, { label: string; color: string }>> = {
  fija: { label: "Tasa fija", color: ASSET_COLOR.fija },
  cer: { label: "CER", color: ASSET_COLOR.cer },
  tamar: { label: "TAMAR", color: ASSET_COLOR.tamar },
  dual: { label: "Duales", color: ASSET_COLOR.dual },
  linked: { label: "Dólar linked", color: ASSET_COLOR.linked },
};

/** Millones de pesos en billones: "27,33". */
export const inBillions = (amountM: number, decimals = 2) => formatNumberAR(amountM / 1e6, decimals);
export const pesoText = ({ amountM, estimated }: { amountM: number; estimated: boolean }) => amountText(amountM, "TESORO_ARS", estimated);

/** Desde este monto, en billones, la barra lleva su número: con todos, no se lee ninguno. */
const LABEL_FROM = 10;

/** Meses con marca en el eje: enero siempre, porque es la que dice el año. */
const QUARTERS = ["01", "04", "07", "10"];
/** Lugar que ocupa el nombre de la elección, en meses: si no entra a la izquierda, va a la derecha. */
const LABEL_MONTHS = 6;

/** Barras por mes, apiladas por tipo de bono, con el mes de la elección marcado. */
export function PesoMaturitiesChart({ months, height }: { months: readonly PesoMonth[]; height: string }) {
  const kinds = PESO_KINDS.filter((kind) => months.some((m) => m.byKind[kind] > 0));
  const axis = buildBarAxis(months.map((m) => m.amountM / 1e6), 5);
  const rows = months.map((m) => ({ ...m, date: endOfMonthISO(m.month) }));
  const election = rows.find((r) => r.month === ELECTION.firstRound.slice(0, 7));
  const heaviest = months.reduce((a, b) => (b.amountM > a.amountM ? b : a));
  return (
    <>
      <Legend items={kinds.map((kind) => ({ ...KIND[kind], mark: "bar" as const }))} />
      <ChartFrame
        className={height}
        label={`Vencimientos del Tesoro en pesos por mes, de ${formatMonthLabel(months[0].month)} a ${formatMonthLabel(months.at(-1)!.month)}, en billones. El mes más cargado es ${formatMonthLabel(heaviest.month)}, con ${inBillions(heaviest.amountM, 1)}.`}
      >
        <ResponsiveContainer width="100%" height="100%">
          <ComposedChart data={rows} margin={{ top: 18, right: 8, bottom: 0, left: 0 }} barCategoryGap="18%" accessibilityLayer={false}>
            <CartesianGrid {...GRID_PROPS} />
            <XAxis {...SESSION_AXIS_PROPS} height={22} interval={0} ticks={rows.filter((r) => QUARTERS.includes(r.month.slice(5))).map((r) => r.date)} />
            <YAxis {...Y_AXIS_PROPS} width={35} domain={axis.domain} ticks={axis.ticks} tickFormatter={(v: number) => plainTick(v, axis.decimals)} />
            <ReferenceLine y={0} stroke="var(--border-strong)" />
            {election && (
              <ReferenceLine
                x={election.date}
                stroke="var(--ink-secondary)"
                strokeWidth={1.5}
                strokeDasharray="6 4"
                label={{ value: `Elección ${formatDayMonth(ELECTION.firstRound)}`, position: rows.indexOf(election) < LABEL_MONTHS ? "insideTopLeft" : "insideTopRight", fontSize: "0.6875rem", fill: "var(--ink-secondary)", dy: -4 }}
              />
            )}
            <Tooltip
              cursor={{ fill: "var(--surface-muted)", opacity: 0.5 }}
              content={({ active, payload }) => {
                const row = active ? (payload?.[0]?.payload as (typeof rows)[number] | undefined) : undefined;
                return row ? (
                  <TooltipBox
                    title={`${formatMonthLabel(row.month)}: ${pesoText(row)}`}
                    rows={PESO_KINDS.filter((kind) => row.byKind[kind] > 0).map((kind) => ({ ...KIND[kind], value: inBillions(row.byKind[kind]) }))}
                    note={row.maturing.length > 0 && row.maturing.map((p) => `${p.ticker} ${inBillions(p.amountM ?? 0)}`).join(" · ")}
                  />
                ) : null;
              }}
            />
            {kinds.map((kind) => (
              <Bar
                key={kind}
                dataKey={(r: PesoMonth) => r.byKind[kind] / 1e6}
                stackId="mes"
                fill={KIND[kind].color}
                stroke="var(--surface-panel)"
                strokeWidth={1}
                maxBarSize={28}
                isAnimationActive={false}
              />
            ))}
            {/* Una línea que no se dibuja: lleva el total arriba de cada barra. */}
            <Line dataKey={(r: PesoMonth) => r.amountM / 1e6} stroke="none" dot={false} activeDot={false} isAnimationActive={false}>
              <LabelList
                valueAccessor={(entry: { value?: unknown }) => (Number(entry.value) >= LABEL_FROM ? formatNumberAR(Number(entry.value), 0) : "")}
                position="top"
                offset={4}
                className="hidden @2xl:inline"
                fontSize="0.6875rem"
                fill="var(--ink-secondary)"
              />
            </Line>
          </ComposedChart>
        </ResponsiveContainer>
      </ChartFrame>
    </>
  );
}
