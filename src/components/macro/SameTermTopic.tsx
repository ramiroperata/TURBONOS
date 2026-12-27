"use client";

import { useEffect, useState } from "react";
import { CartesianGrid, ComposedChart, Line, ResponsiveContainer, Scatter, Tooltip, XAxis, YAxis } from "recharts";
import { AssumedTermTable, assumedNote, useAssumedTerms } from "@/components/macro/AssumedTermTable";
import { shortDate } from "@/components/macro/ElectionPanel";
import {
  CardNote,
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
import { takeArrival } from "@/components/macro/useDeskAssumptions";
import { monthStarts, toTimestamp } from "@/engine/macro/chartRows";
import type { AssumedTerm, SameTermReading, SameTermRow } from "@/engine/macro/sameTerm";
import { buildLinearAxis } from "@/lib/axisTicks";
import { formatDayMonth, formatMonthName, signedText } from "@/lib/macro/formatMacro";

const NO_PRICES = "Faltan los precios de los bonos en pesos para hacer la cuenta.";
const WIDE = "@4xl:col-span-7";
const NARROW = "@4xl:col-span-5";
const FULL = "@4xl:col-span-12";
const FROM_2XL = "hidden @2xl:table-cell";
const annualText = (value: number) => signedText(value, 1, "%");

/** Con supuestos cargados, los renglones los traen: van como una columna más, al lado de la del REM. */
type Row = SameTermRow & { desk?: AssumedTerm };
const deskColumn = (rows: readonly Row[], text: (desk: AssumedTerm) => string | null): DataColumn<Row>[] =>
  rows.some((r) => r.desk) ? [{ key: "mesa", header: "Mesa", cell: (r) => (r.desk && text(r.desk)) ?? "—" }] : [];

/** "A, B y C" */
const listText = (items: readonly string[]) => items.join(", ").replace(/, ([^,]+)$/, " y $1");

/** Primera columna de todas las tablas: el día, qué bonos se comparan y si alguno casi no se operó. */
const dateColumn = (used: ReadonlyArray<"fixed" | "cer" | "linked">): DataColumn<Row> => ({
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

const fixedColumn: DataColumn<Row> = { key: "fija", header: "Fija, TEM", className: FROM_2XL, cell: (r) => (r.fixed ? fixedText(r.fixed) : "—") };
const cerColumn: DataColumn<Row> = { key: "cer", header: "CER, TEA real", className: FROM_2XL, cell: (r) => (r.cer ? rateText(r.cer.ratePct) : "—") };
const linkedColumn: DataColumn<Row> = { key: "linked", header: "Linked, TEA", className: FROM_2XL, cell: (r) => (r.linked ? rateText(r.linked.ratePct) : "—") };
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
  const assumed = useAssumedTerms(reading.rows);
  const rows: readonly Row[] = assumed?.rows ?? reading.rows;
  // Un enlace que abre este tema ya deja los supuestos a la vista: al volver, la tabla no tiene que correrse sola.
  useEffect(() => void takeArrival(), []);
  return (
    <>
      {assumed && (
        <MacroCard id="macro-empate-mesa" title="Si se cumplen los supuestos de la mesa" note={`${assumedNote(assumed.assumptions)} ${note} Se cambian en el monitoreo general.`} className={FULL}>
          <AssumedTermTable rows={assumed.rows} dateCell={dateColumn(["fixed", "cer", "linked"]).cell} />
        </MacroCard>
      )}
      <InflationTieCard rows={rows} note={note} issue={inflationIssue} />
      <PesosCard fixed={reading.fixed} terms={rows} note={note} issue={futuresIssue} />
      <DollarTieCard rows={rows} note={`${note} A3500 del ${formatDayMonth(officialDate)}. ${futuresNote}`} issue={futuresIssue} />
      <RealDollarCard rows={rows} note={note} />
    </>
  );
}

function InflationTieCard({ rows, note, issue }: { rows: readonly Row[]; note: string; issue: string | null }) {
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
            ...deskColumn(compared, (desk) => expectedText(desk.inflation, rateText)),
            { key: "faltan", header: "Datos que faltan", className: FROM_2XL, cell: (r) => <span className="font-sans">{monthsText(r.inflation!.months)}</span> },
          ]}
        />
      )}
      <HowItWorks>
        Inflación mensual promedio de los datos que faltan publicar y que el bono llega a cobrar. Con más, paga más el CER; con menos, la tasa fija. La parte del CER que ya
        se conoce está descontada. Según las puntas: entre los dos números, cambiar un bono por el otro no paga lo que cuesta.
      </HowItWorks>
      {known.length > 0 && (
        <CardNote>
          {listText(known)} no {known.length > 1 ? "entran" : "entra"}: el CER que {known.length > 1 ? "cobran" : "cobra"} ya está publicado.
        </CardNote>
      )}
    </MacroCard>
  );
}

function DollarTieCard({ rows, note, issue }: { rows: readonly Row[]; note: string; issue: string | null }) {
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
            ...deskColumn(compared, (desk) => expectedText(desk.dollar, pesosText)),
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

function RealDollarCard({ rows, note }: { rows: readonly Row[]; note: string }) {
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
            ...deskColumn(compared, (desk) => expectedText(desk.realDollar, annualText)),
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
  row: Row | null;
  cerRem: number | null;
  linkedRem: number | null;
  linkedFuture: number | null;
  cerDesk: number | null;
  linkedDesk: number | null;
}

/** Lo que rinde cada bono en pesos sobre la curva de Lecaps: arriba de la línea, paga más que la tasa fija. */
function PesosCard({ fixed, terms, note, issue }: { fixed: SameTermReading["fixed"]; terms: readonly Row[]; note: string; issue: string | null }) {
  const [showTable, setShowTable] = useState(false);
  const rows = terms.filter((r) => r.fixed);
  const hasDesk = rows.some((r) => r.desk);
  const dates = [...new Set([...fixed.map((f) => f.date), ...rows.map((r) => r.date)])].sort();
  const points = dates.map((date): PesosPoint => {
    const own = fixed.find((f) => f.date === date);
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
      cerDesk: row?.desk?.pesos.cer?.value ?? null,
      linkedDesk: row?.desk?.pesos.linked?.value ?? null,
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
          caption="Rendimiento mensual en pesos de cada bono hasta su vencimiento, con la inflación y el dólar del REM, con los futuros y con los supuestos cargados"
          rows={rows}
          rowKey={(r) => r.date}
          columns={[
            dateColumn(["fixed", "cer", "linked"]),
            { key: "fija", header: "Fija", cell: (r) => fixedText(r.fixed!) },
            { key: "cer", header: "CER, REM", cell: (r) => expectedText(r.pesos.cerRem, rateText) ?? "—" },
            { key: "linked", header: "Linked, REM", cell: (r) => expectedText(r.pesos.linkedRem, rateText) ?? "—" },
            { key: "futuro", header: "Linked, futuro", cell: (r) => seriesText(r, "linkedFuture") ?? "—" },
            ...(hasDesk ? DESK_SERIES.map(({ key, kind }) => ({ key, header: kind === "cer" ? "CER, mesa" : "Linked, mesa", cell: (r: Row) => seriesText(r, key) ?? "—" })) : []),
          ]}
        />
      ) : (
        <PesosChart points={points} hasDesk={hasDesk} />
      )}
      <TableToggle shown={showTable} onToggle={() => setShowTable((v) => !v)} />
      <HowItWorks>
        CER y linked, con la inflación y el dólar que espera el REM; el linked también con el dólar futuro{hasDesk && ", y los dos con los supuestos de la mesa"}. Arriba de
        la línea, pagan más que la tasa fija si se cumple ese supuesto.
      </HowItWorks>
    </MacroCard>
  );
}

type Mark = "dot" | "ring" | "diamond";
interface PesosSeries {
  key: "cerRem" | "linkedRem" | "linkedFuture" | "cerDesk" | "linkedDesk";
  label: string;
  kind: "cer" | "linked";
  mark: Mark;
}
/** El color dice qué bono es, y la forma, con qué inflación o con qué dólar. */
const SERIES: readonly PesosSeries[] = [
  { key: "cerRem", label: "CER, con el REM", kind: "cer", mark: "dot" },
  { key: "linkedRem", label: "Linked, con el REM", kind: "linked", mark: "dot" },
  { key: "linkedFuture", label: "Linked, con el futuro", kind: "linked", mark: "ring" },
];
const DESK_SERIES: readonly PesosSeries[] = [
  { key: "cerDesk", label: "CER, con la mesa", kind: "cer", mark: "diamond" },
  { key: "linkedDesk", label: "Linked, con la mesa", kind: "linked", mark: "diamond" },
];

function PesosMark({ cx = 0, cy = 0, color, mark }: { cx?: number; cy?: number; color: string; mark: Mark }) {
  if (mark === "diamond") return <path d={`M${cx} ${cy - 7}L${cx + 7} ${cy}L${cx} ${cy + 7}L${cx - 7} ${cy}Z`} fill={color} stroke="var(--surface-panel)" strokeWidth={2} />;
  const isRing = mark === "ring";
  return <circle cx={cx} cy={cy} r={isRing ? 4 : 5} fill={isRing ? "var(--surface-panel)" : color} stroke={isRing ? color : "var(--surface-panel)"} strokeWidth={2} />;
}

/** Lo que dice la etiqueta de cada punto. null si ese bono no tiene el dato. */
function seriesText(row: Row | null, key: PesosSeries["key"]): string | null {
  if (!row) return null;
  if (key === "linkedFuture") return row.pesos.linkedFuture === null ? null : rateText(row.pesos.linkedFuture);
  if (key === "cerDesk") return expectedText(row.desk?.pesos.cer ?? null, rateText);
  if (key === "linkedDesk") return expectedText(row.desk?.pesos.linked ?? null, rateText);
  return expectedText(row.pesos[key], rateText);
}

function PesosChart({ points, hasDesk }: { points: readonly PesosPoint[]; hasDesk: boolean }) {
  const shown = hasDesk ? [...SERIES, ...DESK_SERIES] : SERIES;
  const values = points.flatMap((p) => [p.fixed, ...shown.map(({ key }) => p[key])].filter((v) => v !== null));
  const axis = buildLinearAxis(values, { pad: 0.05, targetCount: 5 });
  const first = points[0];
  const last = points.at(-1)!;
  return (
    <>
      <Legend
        items={[{ label: KIND.fija.label, color: KIND.fija.color, mark: "line" }, ...shown.map(({ label, kind, mark }) => ({ label, color: KIND[kind].color, mark }))]}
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
                      ...shown.flatMap(({ key, label, kind }) => {
                        const value = seriesText(point.row, key);
                        return value === null ? [] : [{ label: `${point.row?.[kind]?.ticker ?? ""}, ${label.split(", ")[1]}`, value, color: KIND[kind].color }];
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
            {shown.map(({ key, kind, mark }) => (
              <Scatter
                key={key}
                dataKey={key}
                isAnimationActive={false}
                // Sin dato, recharts igual pide el punto y lo deja en el borde.
                shape={({ cx, cy, payload }: { cx?: number; cy?: number; payload?: PesosPoint }) =>
                  !payload || payload[key] === null ? <g /> : <PesosMark cx={cx} cy={cy} color={KIND[kind].color} mark={mark} />
                }
              />
            ))}
          </ComposedChart>
        </ResponsiveContainer>
      </ChartFrame>
    </>
  );
}
