"use client";

import { useState } from "react";
import { CartesianGrid, ComposedChart, Line, ResponsiveContainer, Scatter, Tooltip, XAxis, YAxis } from "recharts";
import { shortDate } from "@/components/macro/ElectionPanel";
import {
  ChartFrame,
  DataTable,
  EmptyChart,
  GRID_PROPS,
  Legend,
  MacroCard,
  TableToggle,
  TIME_AXIS_PROPS,
  TooltipBox,
  Y_AXIS_PROPS,
  type DataColumn,
} from "@/components/macro/parts";
import { KIND } from "@/components/macro/PesoMaturitiesChart";
import { bondsOf, expectedText, fixedText, pesosText, rangeText, rateText } from "@/components/macro/SameTermPanel";
import { HowItWorks, pctTick } from "@/components/macro/TrendBlock";
import { monthStarts, toTimestamp } from "@/engine/macro/chartRows";
import type { SameTermReading, SameTermRow } from "@/engine/macro/sameTerm";
import { buildLinearAxis } from "@/lib/axisTicks";
import { formatDayMonth, formatMonthName, signedText } from "@/lib/macro/formatMacro";

const NO_PRICES = "Faltan los precios de los bonos en pesos para hacer la cuenta.";
const WIDE = "@4xl:col-span-7";
const NARROW = "@4xl:col-span-5";
const FROM_2XL = "hidden @2xl:table-cell";
const annualText = (value: number) => signedText(value, 1, "%");

/** "A, B y C" */
const listText = (items: readonly string[]) => items.join(", ").replace(/, ([^,]+)$/, " y $1");

/** Primera columna de todas las tablas: el día, qué bonos se comparan y si alguno casi no se operó. */
const dateColumn = (used: ReadonlyArray<"fixed" | "cer" | "linked">): DataColumn<SameTermRow> => ({
  key: "vence",
  header: "Vence",
  align: "left",
  cell: (row) => {
    const bonds = bondsOf({ ...row, ...(used.includes("fixed") ? {} : { fixed: null }), ...(used.includes("cer") ? {} : { cer: null }), ...(used.includes("linked") ? {} : { linked: null }) });
    const thin = bonds.filter((b) => b.thin).map((b) => b.ticker);
    const isFromCurve = used.includes("fixed") && !row.fixed?.ticker;
    return (
      <>
        {shortDate(row.date)}
        <span className="block text-xs text-[var(--ink-secondary)]">
          {listText(bonds.map((b) => b.ticker))}
          {isFromCurve && " contra la curva"}
        </span>
        {thin.length > 0 && <span className="block text-xs text-[var(--signal-warn)]">Poco operado{bonds.length > 1 && `: ${listText(thin)}`}</span>}
      </>
    );
  },
});

const fixedColumn: DataColumn<SameTermRow> = { key: "fija", header: "Fija, TEM", className: FROM_2XL, cell: (r) => (r.fixed ? fixedText(r.fixed) : "—") };
const cerColumn: DataColumn<SameTermRow> = { key: "cer", header: "CER, TEA real", className: FROM_2XL, cell: (r) => (r.cer ? rateText(r.cer.ratePct) : "—") };
const linkedColumn: DataColumn<SameTermRow> = { key: "linked", header: "Linked, TEA", className: FROM_2XL, cell: (r) => (r.linked ? rateText(r.linked.ratePct) : "—") };
const strong = (text: string) => <span className="font-semibold">{text}</span>;

/** "dic a abr" */
function monthsText(months: readonly string[]): string {
  const short = (month: string) => formatMonthName(month).slice(0, 3);
  return months.length > 1 ? `${short(months[0])} a ${short(months.at(-1)!)}` : months.map(short).join("");
}

export function SameTermTopic({
  reading,
  priceDate,
  officialDate,
  futuresNote,
  futuresIssue,
  inflationIssue,
}: {
  reading: SameTermReading;
  /** Rueda de los precios de los bonos. */
  priceDate: string;
  /** Del A3500 con el que se valúan los linked. */
  officialDate: string;
  futuresNote: string;
  futuresIssue: string | null;
  inflationIssue: string | null;
}) {
  const note = `Precios medios del ${formatDayMonth(priceDate)}.`;
  const { rows } = reading;
  return (
    <>
      <InflationTieCard rows={rows} note={note} issue={inflationIssue} />
      <PesosCard reading={reading} note={note} issue={futuresIssue} />
      <DollarTieCard rows={rows} note={`${note} A3500 del ${formatDayMonth(officialDate)}. ${futuresNote}`} issue={futuresIssue} />
      <RealDollarCard rows={rows} note={note} />
    </>
  );
}

function InflationTieCard({ rows, note, issue }: { rows: readonly SameTermRow[]; note: string; issue: string | null }) {
  const compared = rows.filter((r) => r.inflation);
  const known = rows.filter((r) => r.cerKnown && r.cer).map((r) => r.cer!.ticker);
  return (
    <MacroCard id="macro-empate-inflacion" title="Inflación que empata: tasa fija y CER" note={note} issue={issue} className={WIDE}>
      {compared.length === 0 ? (
        <EmptyChart text={NO_PRICES} />
      ) : (
        <DataTable
          caption="Inflación mensual con la que una Lecap y un bono CER que vencen el mismo día pagan lo mismo"
          rows={compared}
          rowKey={(r) => r.date}
          columns={[
            dateColumn(["fixed", "cer"]),
            fixedColumn,
            cerColumn,
            { key: "empata", header: "Empata con", cell: (r) => strong(rateText(r.inflation!.value)) },
            { key: "puntas", header: "Según las puntas", cell: (r) => rangeText(r.inflation!.range, rateText) ?? "—" },
            { key: "rem", header: "REM", cell: (r) => expectedText(r.inflation!.rem, rateText) ?? "—" },
            { key: "faltan", header: "Datos que faltan", className: FROM_2XL, cell: (r) => <span className="font-sans">{monthsText(r.inflation!.months)}</span> },
          ]}
        />
      )}
      <HowItWorks>
        Inflación mensual promedio de los datos que faltan publicar y que el bono llega a cobrar. Con más, paga más el CER; con menos, la tasa fija. La parte del CER que ya
        se conoce está descontada. Según las puntas: entre los dos números, cambiar un bono por el otro no paga lo que cuesta.
        {known.length > 0 && ` ${listText(known)} no ${known.length > 1 ? "entran" : "entra"}: el CER que ${known.length > 1 ? "cobran" : "cobra"} ya está publicado.`}
      </HowItWorks>
    </MacroCard>
  );
}

function DollarTieCard({ rows, note, issue }: { rows: readonly SameTermRow[]; note: string; issue: string | null }) {
  const compared = rows.filter((r) => r.dollar);
  return (
    <MacroCard id="macro-empate-dolar" title="Dólar que empata: tasa fija y linked" note={note} issue={issue} className={WIDE}>
      {compared.length === 0 ? (
        <EmptyChart text={NO_PRICES} />
      ) : (
        <DataTable
          caption="Dólar oficial con el que una Lecap y un bono dólar linked que vencen el mismo día pagan lo mismo"
          rows={compared}
          rowKey={(r) => r.date}
          columns={[
            dateColumn(["fixed", "linked"]),
            fixedColumn,
            linkedColumn,
            { key: "empata", header: "Empata con", cell: (r) => strong(pesosText(r.dollar!.value)) },
            { key: "puntas", header: "Según las puntas", className: FROM_2XL, cell: (r) => rangeText(r.dollar!.range, pesosText) ?? "—" },
            {
              key: "futuro",
              header: "Futuro",
              cell: (r) => (r.dollar!.future ? pesosText(r.dollar!.future) : "—"),
            },
            { key: "rem", header: "REM", cell: (r) => expectedText(r.dollar!.rem, pesosText) ?? "—" },
          ]}
        />
      )}
      <HowItWorks>
        Dólar oficial (A3500) del día en que el linked lo fija, tres hábiles antes de pagar. Con uno más alto, paga más el linked; con uno más bajo, la tasa fija. El futuro
        está llevado a ese día entre los contratos más cercanos, y por eso da algo menos que el del mes. El del REM es el último publicado con la suba mensual de la encuesta.
      </HowItWorks>
    </MacroCard>
  );
}

function RealDollarCard({ rows, note }: { rows: readonly SameTermRow[]; note: string }) {
  const compared = rows.filter((r) => r.realDollar);
  return (
    <MacroCard id="macro-empate-real" title="Dólar contra inflación: linked y CER" note={`En % anual. ${note}`} className={NARROW}>
      {compared.length === 0 ? (
        <EmptyChart text={rows.length === 0 ? NO_PRICES : "No hay un bono CER y uno dólar linked que venzan el mismo día."} />
      ) : (
        <DataTable
          caption="Cuánto más que la inflación tiene que subir el dólar para que un bono dólar linked pague lo mismo que uno CER"
          rows={compared}
          rowKey={(r) => r.date}
          columns={[
            dateColumn(["cer", "linked"]),
            { key: "empata", header: "Empata con", cell: (r) => strong(annualText(r.realDollar!.value)) },
            {
              key: "puntas",
              header: "Según las puntas",
              cell: (r) => (r.realDollar!.range ? `${annualText(r.realDollar!.range.min)} a ${annualText(r.realDollar!.range.max)}` : "—"),
            },
            { key: "rem", header: "REM", cell: (r) => expectedText(r.realDollar!.rem, annualText) ?? "—" },
          ]}
        />
      )}
      <HowItWorks>
        Cuánto tiene que subir el dólar oficial por encima de la inflación para que los dos paguen lo mismo. En negativo, el linked empata aunque el dólar suba menos que los precios.
        {compared.some((r) => !r.realDollar!.rem) && " Donde el REM va con —, la encuesta no llega a ese vencimiento."}
      </HowItWorks>
    </MacroCard>
  );
}

interface PesosPoint {
  ts: number;
  date: string;
  fixedTicker: string | null;
  fixed: number | null;
  row: SameTermRow | null;
  cerRem: number | null;
  linkedRem: number | null;
  linkedFuture: number | null;
}

/** Lo que rinde cada bono en pesos sobre la curva de Lecaps: arriba de la línea, paga más que la tasa fija. */
function PesosCard({ reading, note, issue }: { reading: SameTermReading; note: string; issue: string | null }) {
  const [showTable, setShowTable] = useState(false);
  const rows = reading.rows.filter((r) => r.fixed);
  const dates = [...new Set([...reading.fixed.map((f) => f.date), ...rows.map((r) => r.date)])].sort();
  const points = dates.map((date): PesosPoint => {
    const own = reading.fixed.find((f) => f.date === date);
    const row = rows.find((r) => r.date === date) ?? null;
    return {
      ts: toTimestamp(date),
      date,
      fixedTicker: own?.ticker ?? null,
      fixed: own?.temPct ?? row?.fixed?.temPct ?? null,
      row,
      cerRem: row?.pesos.cerRem?.value ?? null,
      linkedRem: row?.pesos.linkedRem?.value ?? null,
      linkedFuture: row?.pesos.linkedFuture ?? null,
    };
  });
  const id = "macro-empate-pesos";
  const title = "Cuánto rinde cada uno en pesos";
  const fullNote = `TEM hasta el vencimiento. ${note}`;
  if (rows.length === 0) {
    return (
      <MacroCard id={id} title={title} note={fullNote} issue={issue} className={NARROW}>
        <EmptyChart text={NO_PRICES} />
      </MacroCard>
    );
  }
  return (
    <MacroCard id={id} title={title} note={fullNote} issue={issue} className={NARROW}>
      {showTable ? (
        <DataTable
          caption="Rendimiento mensual en pesos de cada bono hasta su vencimiento, con la inflación y el dólar del REM y con los futuros"
          rows={rows}
          rowKey={(r) => r.date}
          columns={[
            dateColumn(["fixed", "cer", "linked"]),
            { key: "fija", header: "Fija", cell: (r) => fixedText(r.fixed!) },
            { key: "cer", header: "CER, REM", cell: (r) => expectedText(r.pesos.cerRem, rateText) ?? "—" },
            { key: "linked", header: "Linked, REM", cell: (r) => expectedText(r.pesos.linkedRem, rateText) ?? "—" },
            { key: "futuro", header: "Linked, futuro", cell: (r) => (r.pesos.linkedFuture === null ? "—" : rateText(r.pesos.linkedFuture)) },
          ]}
        />
      ) : (
        <PesosChart points={points} />
      )}
      <TableToggle shown={showTable} onToggle={() => setShowTable((v) => !v)} />
      <HowItWorks>
        CER y linked, con la inflación y el dólar que espera el REM; el linked también con el dólar futuro. Arriba de la línea, pagan más que la tasa fija si se cumple ese
        supuesto.
      </HowItWorks>
    </MacroCard>
  );
}

const SERIES = [
  { key: "cerRem", label: "CER, con el REM", color: KIND.cer.color, ring: false },
  { key: "linkedRem", label: "Linked, con el REM", color: KIND.linked.color, ring: false },
  { key: "linkedFuture", label: "Linked, con el futuro", color: KIND.linked.color, ring: true },
] as const;

function PesosChart({ points }: { points: readonly PesosPoint[] }) {
  const values = points.flatMap((p) => [p.fixed, p.cerRem, p.linkedRem, p.linkedFuture].filter((v) => v !== null));
  const axis = buildLinearAxis(values, { pad: 0.05, targetCount: 5 });
  const first = points[0];
  const last = points.at(-1)!;
  return (
    <>
      <Legend
        items={[{ label: KIND.fija.label, color: KIND.fija.color, mark: "line" }, ...SERIES.map(({ label, color, ring }) => ({ label, color, mark: ring ? ("ring" as const) : ("dot" as const) }))]}
      />
      <ChartFrame
        className="min-h-56"
        label={`Rendimiento mensual en pesos según el vencimiento, del ${shortDate(first.date)} al ${shortDate(last.date)}: la curva de tasa fija contra los bonos CER y dólar linked.`}
      >
        <ResponsiveContainer width="100%" height="100%">
          <ComposedChart data={[...points]} margin={{ top: 8, right: 10, bottom: 0, left: 0 }} accessibilityLayer={false}>
            <CartesianGrid {...GRID_PROPS} />
            <XAxis {...TIME_AXIS_PROPS} padding={{ left: 10, right: 10 }} ticks={monthStarts(first.date, last.date).map(toTimestamp)} />
            <YAxis {...Y_AXIS_PROPS} domain={axis.domain} ticks={axis.ticks} tickFormatter={(v: number) => pctTick(v, axis.decimals)} />
            <Tooltip
              cursor={{ stroke: "var(--ink-secondary)", strokeDasharray: "3 3" }}
              content={({ active, payload }) => {
                const point = active ? (payload?.[0]?.payload as PesosPoint | undefined) : undefined;
                if (!point) return null;
                return (
                  <TooltipBox
                    title={`Vence el ${shortDate(point.date)}`}
                    rows={[
                      ...(point.fixed === null ? [] : [{ label: point.fixedTicker ?? "Curva de tasa fija", value: rateText(point.fixed), color: KIND.fija.color }]),
                      ...SERIES.flatMap(({ key, label, color }) => {
                        const pesos = point.row?.pesos;
                        const bond = key === "cerRem" ? point.row?.cer : point.row?.linked;
                        const value = !pesos || point[key] === null ? null : key === "linkedFuture" ? rateText(point[key]) : expectedText(pesos[key], rateText);
                        return value === null ? [] : [{ label: `${bond?.ticker ?? ""}, ${label.split(", ")[1]}`, value, color }];
                      }),
                    ]}
                  />
                );
              }}
            />
            <Line
              dataKey="fixed"
              stroke={KIND.fija.color}
              strokeWidth={2}
              connectNulls
              isAnimationActive={false}
              dot={({ key, cx, cy, payload }) =>
                (payload as PesosPoint).fixedTicker ? <circle key={key} cx={cx} cy={cy} r={3} fill={KIND.fija.color} /> : <g key={key} />
              }
              activeDot={false}
            />
            {SERIES.map(({ key, color, ring }) => (
              <Scatter
                key={key}
                dataKey={key}
                isAnimationActive={false}
                shape={({ cx, cy, payload }: { cx?: number; cy?: number; payload?: PesosPoint }) =>
                  // Sin dato, recharts igual pide el punto y lo deja en el borde.
                  !payload || payload[key] === null ? (
                    <g />
                  ) : (
                    <circle cx={cx} cy={cy} r={ring ? 4 : 5} fill={ring ? "var(--surface-panel)" : color} stroke={ring ? color : "var(--surface-panel)"} strokeWidth={2} />
                  )
                }
              />
            ))}
          </ComposedChart>
        </ResponsiveContainer>
      </ChartFrame>
    </>
  );
}
