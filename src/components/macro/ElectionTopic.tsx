"use client";

import { useState } from "react";
import { CartesianGrid, ComposedChart, Line, ReferenceArea, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { ELECTION_MARKETS, isThinStretch, ratePct, shortDate } from "@/components/macro/ElectionPanel";
import {
  CardNote,
  ChartFrame,
  DataTable,
  EmptyChart,
  GRID_PROPS,
  Legend,
  MacroCard,
  MAIN_COLOR,
  REFERENCE_COLOR,
  TableToggle,
  TIME_AXIS_PROPS,
  TooltipBox,
  Y_AXIS_PROPS,
} from "@/components/macro/parts";
import { HowItWorks, pctTick } from "@/components/macro/TrendBlock";
import { ELECTION } from "@/data/macro/election";
import { NEXT_GOVERNMENT_DATE } from "@/engine/argLawCurve";
import { monthStarts, toTimestamp } from "@/engine/macro/chartRows";
import { THIN_USD, type ElectionMarket, type ElectionMarketId, type ElectionReading, type Stretch } from "@/engine/macro/election";
import { buildLinearAxis } from "@/lib/axisTicks";
import { formatDateAR, formatNumberAR } from "@/lib/format";
import { formatDayMonth, NBSP } from "@/lib/macro/formatMacro";

const CHARTED: readonly ElectionMarketId[] = ["futuros", "cer", "linked", "mep"];
const STRETCHES = ["before", "crossing", "after"] as const;
const STRETCH_LABEL = { before: "Hasta el voto", crossing: "Cruza el voto", after: "Después" } as const;
const EMPTY = "La elección ya pasó: no queda un tramo que la cruce.";
/** Hasta dónde se dibuja: un año entero después del cambio de gobierno. */
const CHART_UNTIL = `${ELECTION.year + 1}-12-31`;

const isUsd = (id: ElectionMarketId) => id === "mep" || id === "cable";

/** "$ 7.595 M" o "US$ 6,4 M" */
function tradedText(id: ElectionMarketId, traded: number | null): string {
  if (traded === null) return "—";
  const millions = traded / 1e6;
  return `${isUsd(id) ? "US$" : "$"}${NBSP}${formatNumberAR(millions, millions >= 10 || millions === 0 ? 0 : 1)}${NBSP}M`;
}

export function ElectionTopic({
  reading,
  priceDate,
  futuresNote,
  issue,
  todayISO,
}: {
  reading: ElectionReading | null;
  /** Rueda de los precios de los bonos. */
  priceDate: string;
  futuresNote: string;
  issue: string | null;
  todayISO: string;
}) {
  const missing = (reading?.markets ?? []).flatMap((m) => (m.points.length === 0 ? [ELECTION_MARKETS[m.id].label] : []));
  const issues = [issue, missing.length > 0 ? `Sin precios: ${missing.join(", ")}.` : null].filter((text) => text !== null);
  return (
    <>
      <CurvesCard reading={reading} priceDate={priceDate} futuresNote={futuresNote} issue={issues.join(" ") || null} />
      <StretchesCard reading={reading} priceDate={priceDate} />
      <DatesCard todayISO={todayISO} />
    </>
  );
}

function CurvesCard({
  reading,
  priceDate,
  futuresNote,
  issue,
}: {
  reading: ElectionReading | null;
  priceDate: string;
  futuresNote: string;
  issue: string | null;
}) {
  const [showTable, setShowTable] = useState(false);
  const title = "Tasa según el vencimiento";
  const note = `Precios medios del ${formatDayMonth(priceDate)}. ${futuresNote}`;
  const markets = CHARTED.flatMap((id) => reading?.markets.find((m) => m.id === id && m.points.length > 0) ?? []);
  if (!reading || markets.length === 0) {
    return (
      <MacroCard id="macro-eleccion-curvas" title={title} note={note} issue={issue} className="@4xl:col-span-12">
        <EmptyChart text={reading ? "Faltan los precios de los bonos y de los futuros." : EMPTY} />
      </MacroCard>
    );
  }
  return (
    <MacroCard id="macro-eleccion-curvas" title={title} note={note} issue={issue} className="@4xl:col-span-12">
      {showTable ? (
        <PointsTable markets={reading.markets.filter((m) => m.points.length > 0)} />
      ) : (
        <>
          <Legend
            items={[
              { label: "Cada vencimiento", color: MAIN_COLOR, mark: "dot" },
              { label: "Poco operado", color: MAIN_COLOR, mark: "ring" },
              { label: "Lo que paga cada tramo", color: REFERENCE_COLOR, mark: "line" },
              { label: "Del voto al cambio de gobierno", color: "var(--surface-muted)", mark: "bar" },
            ]}
          />
          <div className="grid grid-cols-1 gap-x-8 gap-y-5 @3xl:grid-cols-2">
            {markets.map((m) => (
              <CurveChart key={m.id} market={m} fromISO={reading.settlementISO} />
            ))}
          </div>
        </>
      )}
      <TableToggle shown={showTable} onToggle={() => setShowTable((v) => !v)} />
      <HowItWorks>
        Cada punto es la tasa desde hoy hasta ese vencimiento; en los futuros, la suba contra el contrato anterior llevada a un mes. La línea es lo que
        paga cada tramo por separado: si el punto sube un poco después del voto, el tramo que lo cruza paga mucho más. No es un pronóstico del resultado:
        incluye premio por riesgo, por plazo y por poca liquidez.
      </HowItWorks>
    </MacroCard>
  );
}

const describe = (m: ElectionMarket) =>
  STRETCHES.flatMap((key) => (m[key] ? [`${STRETCH_LABEL[key].toLowerCase()} ${ratePct(m.id, m[key].ratePct)}, con ${m[key].to.label}`] : [])).join("; ");

/** Si a mitad del tramo los puntos pasan por arriba de la línea: ahí el número va abajo, para no taparlos. */
function isUnderCurve({ from, to, ratePct: rate }: Stretch, rows: ReadonlyArray<{ date: string; ts: number; ratePct: number }>): boolean {
  const inside = rows.filter((r) => r.date > (from?.date ?? "") && r.date <= to.date);
  const middle = (toTimestamp(from?.date ?? rows[0].date) + toTimestamp(to.date)) / 2;
  const nearest = [...inside].sort((a, b) => Math.abs(a.ts - middle) - Math.abs(b.ts - middle))[0];
  return nearest !== undefined && nearest.ratePct > rate;
}

function CurveChart({ market, fromISO }: { market: ElectionMarket; fromISO: string }) {
  const { id, points } = market;
  const { label, unit } = ELECTION_MARKETS[id];
  const stretches = STRETCHES.flatMap((key) => market[key] ?? []);
  const until = [CHART_UNTIL, ...stretches.map((s) => s.to.date)].sort().at(-1)!;
  const rows = points.filter((p) => p.date <= until).map((p) => ({ ...p, ts: toTimestamp(p.date) }));
  const rates = [...rows.map((r) => r.ratePct), ...stretches.map((s) => s.ratePct)];
  // Aire para que el número del tramo más alto no toque el borde.
  const axis = buildLinearAxis(rates, { pad: (Math.max(...rates) - Math.min(...rates)) * 0.14, targetCount: 5 });
  const domain = [toTimestamp(fromISO), toTimestamp(until)];
  const isQuarter = (date: string) => ["01", "04", "07", "10"].includes(date.slice(5, 7));
  return (
    <figure className="flex min-w-0 flex-col">
      <figcaption className="mb-1 text-[0.8125rem] font-medium text-[var(--ink-primary)]">
        {label} <span className="font-normal text-[var(--ink-secondary)]">{unit}</span>
      </figcaption>
      <ChartFrame className="min-h-52" label={`${label}, ${unit}: ${describe(market)}.`}>
        <ResponsiveContainer width="100%" height="100%">
          <ComposedChart data={rows} margin={{ top: 14, right: 10, bottom: 0, left: 0 }} accessibilityLayer={false}>
            <CartesianGrid {...GRID_PROPS} />
            <XAxis {...TIME_AXIS_PROPS} domain={domain} padding={{ right: 8 }} ticks={monthStarts(fromISO, until).filter(isQuarter).map(toTimestamp)} />
            <YAxis {...Y_AXIS_PROPS} domain={axis.domain} ticks={axis.ticks} tickFormatter={(v: number) => pctTick(v, axis.decimals)} />
            <ReferenceArea
              x1={toTimestamp(ELECTION.firstRound)}
              x2={toTimestamp(NEXT_GOVERNMENT_DATE)}
              fill="var(--surface-muted)"
              fillOpacity={0.9}
              stroke="none"
            />
            <Tooltip
              cursor={{ stroke: "var(--ink-secondary)", strokeDasharray: "3 3" }}
              content={({ active, payload }) => {
                const row = active ? (payload?.[0]?.payload as (typeof rows)[number] | undefined) : undefined;
                if (!row) return null;
                return (
                  <TooltipBox
                    title={id === "futuros" ? row.label : `${row.label}, ${formatDateAR(row.date)}`}
                    rows={[
                      { label: "Tasa", value: ratePct(id, row.ratePct), color: MAIN_COLOR },
                      ...(row.traded !== null ? [{ label: "Operado", value: tradedText(id, row.traded) }] : []),
                    ]}
                  />
                );
              }}
            />
            {stretches.map((s) => (
              <ReferenceLine
                key={s.to.label}
                segment={[
                  { x: toTimestamp(s.from?.date ?? fromISO), y: s.ratePct },
                  { x: toTimestamp(s.to.date), y: s.ratePct },
                ]}
                stroke={REFERENCE_COLOR}
                strokeWidth={2.5}
                label={({ viewBox: { x, y, width } }: { viewBox: { x: number; y: number; width: number } }) => (
                  <text
                    x={x + width / 2}
                    y={y + (isUnderCurve(s, rows) ? 16 : -7)}
                    textAnchor="middle"
                    fontSize="0.75rem"
                    fontWeight={600}
                    fill="var(--ink-primary)"
                  >
                    {ratePct(id, s.ratePct)}
                  </text>
                )}
              />
            ))}
            <Line
              dataKey="ratePct"
              stroke={MAIN_COLOR}
              strokeWidth={1}
              strokeOpacity={0.45}
              isAnimationActive={false}
              dot={({ key, cx, cy, payload }) => (
                <circle
                  key={key}
                  cx={cx}
                  cy={cy}
                  r={4}
                  fill={(payload as { thin: boolean }).thin ? "var(--surface-panel)" : MAIN_COLOR}
                  stroke={(payload as { thin: boolean }).thin ? MAIN_COLOR : "var(--surface-panel)"}
                  strokeWidth={2}
                />
              )}
              activeDot={{ r: 5, fill: MAIN_COLOR, stroke: "var(--surface-panel)", strokeWidth: 2 }}
            />
          </ComposedChart>
        </ResponsiveContainer>
      </ChartFrame>
    </figure>
  );
}

function PointsTable({ markets }: { markets: readonly ElectionMarket[] }) {
  const rows = markets.flatMap((m) => m.points.map((p) => ({ ...p, id: m.id })));
  return (
    <DataTable
      caption="Tasa de cada bono y de cada futuro según su vencimiento"
      minHeight="min-h-96"
      rows={rows}
      rowKey={(r) => `${r.id}-${r.label}`}
      columns={[
        { key: "mercado", header: "Mercado", align: "left", cell: (r) => ELECTION_MARKETS[r.id].label },
        { key: "bono", header: "Vence", align: "left", cell: (r) => <span className="font-sans">{r.id === "futuros" ? r.label : `${r.label}, ${shortDate(r.date)}`}</span> },
        { key: "tasa", header: "Tasa", cell: (r) => ratePct(r.id, r.ratePct) },
        { key: "operado", header: "Operado", className: "hidden @2xl:table-cell", cell: (r) => tradedText(r.id, r.traded) },
      ]}
    />
  );
}

interface StretchRow {
  key: string;
  id: ElectionMarketId;
  /** Sólo en el primer renglón de cada mercado. */
  isFirst: boolean;
  name: string;
  stretch: Stretch;
}

const thinText = ({ from, to }: Stretch) => `Poco operado: ${[from, to].flatMap((end) => (end?.thin ? [end.label] : [])).join(" y ")}`;
const endText = (id: ElectionMarketId, end: Stretch["from"]) => (end ? (id === "futuros" ? end.label : `${end.label} (${shortDate(end.date)})`) : "hoy");

function StretchesCard({ reading, priceDate }: { reading: ElectionReading | null; priceDate: string }) {
  const rows = (reading?.markets ?? []).flatMap((m) =>
    STRETCHES.flatMap((key) => (m[key] ? [{ key: `${m.id}-${key}`, id: m.id, name: STRETCH_LABEL[key], stretch: m[key] }] : [])).map(
      (row, i): StretchRow => ({ ...row, isFirst: i === 0 })
    )
  );
  const uncrossed = (reading?.markets ?? []).flatMap((m) => (m.before && !m.crossing ? [ELECTION_MARKETS[m.id].label] : []));
  return (
    <MacroCard
      id="macro-eleccion-tramos"
      title="Lo que paga cada tramo"
      note={`Tasa entre un vencimiento y el siguiente, con precios medios del ${formatDayMonth(priceDate)} y según las puntas.`}
      className="@4xl:col-span-12"
    >
      {rows.length === 0 ? (
        <EmptyChart text={reading ? "Faltan los precios de los bonos y de los futuros." : EMPTY} />
      ) : (
        <DataTable
          caption="Tasa de cada tramo antes, durante y después de la elección"
          rows={rows}
          rowKey={(r) => r.key}
          columns={[
            {
              key: "mercado",
              header: "Mercado",
              align: "left",
              className: "w-[26%]",
              cell: (r) =>
                r.isFirst ? (
                  <>
                    <span className="font-medium">{ELECTION_MARKETS[r.id].label}</span>
                    <span className="block text-xs text-[var(--ink-secondary)] @3xl:ml-2 @3xl:inline">{ELECTION_MARKETS[r.id].unit}</span>
                  </>
                ) : (
                  <span className="sr-only">{ELECTION_MARKETS[r.id].label}</span>
                ),
            },
            {
              key: "tramo",
              header: "Tramo",
              align: "left",
              cell: (r) => (
                <span className="font-sans">
                  {r.name}
                  <span className="block text-xs text-[var(--ink-secondary)] @3xl:hidden">
                    De {endText(r.id, r.stretch.from)} a {endText(r.id, r.stretch.to)}
                  </span>
                  {isThinStretch(r.stretch) && <span className="block text-xs text-[var(--signal-warn)] @3xl:hidden">{thinText(r.stretch)}</span>}
                </span>
              ),
            },
            {
              key: "bonos",
              header: "Desde y hasta",
              align: "left",
              className: "hidden @3xl:table-cell",
              cell: (r) => (
                <span className="font-sans">
                  De {endText(r.id, r.stretch.from)} a {endText(r.id, r.stretch.to)}
                  {isThinStretch(r.stretch) && <span className="ml-2 text-xs text-[var(--signal-warn)]">{thinText(r.stretch)}</span>}
                </span>
              ),
            },
            {
              key: "tasa",
              header: "Tasa",
              cell: (r) => <span className={r.name === STRETCH_LABEL.crossing ? "font-semibold" : undefined}>{ratePct(r.id, r.stretch.ratePct)}</span>,
            },
            {
              key: "puntas",
              header: "Según las puntas",
              className: "hidden @2xl:table-cell",
              cell: (r) => (r.stretch.range ? `${formatNumberAR(r.stretch.range.min, ELECTION_MARKETS[r.id].decimals)} a ${ratePct(r.id, r.stretch.range.max)}` : "—"),
            },
          ]}
        />
      )}
      <HowItWorks>
        Según las puntas: la menor sale de comprar el bono largo y vender el corto; la mayor, de la operación contraria. Poco operado: menos de US${NBSP}
        {formatNumberAR(THIN_USD, 0)} en la rueda; mientras está abierta, la parte que corresponde a la hora. En los Bonares, los cupones que caen antes se descuentan con la tasa del tramo anterior.
      </HowItWorks>
      {uncrossed.length > 0 && <CardNote>Sin nada que venza después del voto: {uncrossed.join(", ")}.</CardNote>}
    </MacroCard>
  );
}

const daysUntil = (todayISO: string, dateISO: string) => Math.round((toTimestamp(dateISO) - toTimestamp(todayISO)) / 86_400_000);

function DatesCard({ todayISO }: { todayISO: string }) {
  const dates = [
    { date: ELECTION.firstRound, name: "Primera vuelta", detail: "Cuarto domingo de octubre", href: ELECTION.firstRoundSource, source: "Código Electoral, art. 53" },
    {
      date: ELECTION.runoff,
      name: "Balotaje, si hace falta",
      detail: ELECTION.runoffConfirmed ? null : "Fecha prevista por la prensa: todavía no hay convocatoria oficial. No puede pasar de los 30 días de la primera vuelta",
      href: null,
      source: "Constitución, art. 96",
    },
    { date: NEXT_GOVERNMENT_DATE, name: "Cambio de gobierno", detail: null, href: null, source: "Constitución, art. 91" },
  ];
  return (
    <MacroCard id="macro-eleccion-fechas" title="Fechas" note="Elección presidencial de 2027." className="@4xl:col-span-12">
      <ul className="grid grid-cols-1 gap-x-8 gap-y-4 @3xl:grid-cols-3">
        {dates.map(({ date, name, detail, href, source }) => {
          const days = daysUntil(todayISO, date);
          return (
            <li key={date}>
              <p className="flex items-baseline justify-between gap-3 text-sm text-[var(--ink-primary)]">
                <span>{name}</span>
                <span className="font-mono text-[0.8125rem] tabular-nums">{formatDateAR(date)}</span>
              </p>
              <p className="mt-0.5 text-xs leading-snug text-[var(--ink-secondary)]">
                {days > 0 && `Faltan ${formatNumberAR(days, 0)} días. `}
                {detail && `${detail}. `}
                {href ? (
                  <a href={href} target="_blank" rel="noreferrer" className="underline decoration-[var(--border-strong)] underline-offset-2 hover:text-[var(--ink-primary)]">
                    {source}
                  </a>
                ) : (
                  source
                )}
                .
              </p>
            </li>
          );
        })}
      </ul>
    </MacroCard>
  );
}
