"use client";

import { useState } from "react";
import { auctionGap, ExchangeNote, LINK, listText } from "@/components/macro/AgendaTable";
import { AuctionTable } from "@/components/macro/AuctionTable";
import { shortDate } from "@/components/macro/ElectionPanel";
import { DataTable, EmptyChart, Figures, MacroCard, Segmented, TableToggle, type DataColumn } from "@/components/macro/parts";
import { inBillions, KIND, PesoMaturitiesChart, pesoText } from "@/components/macro/PesoMaturitiesChart";
import { HowItWorks } from "@/components/macro/TrendBlock";
import { ELECTION } from "@/data/macro/election";
import { CALENDAR_PAGES } from "@/data/macro/releases";
import { kindOf, PESO_KINDS, type AuctionReading, type AuctionRow, type PesoDueRow, type PesoMaturities, type PesoMonth } from "@/engine/macro/pesoDebt";
import { formatDateAR, formatMonthLabel, formatNumberAR } from "@/lib/format";
import { formatDayMonth, formatMacroValue, signedText } from "@/lib/macro/formatMacro";
import type { MacroCalendar, MacroPoint } from "@/types/macro";

const EMPTY = "Faltan los flujos de los bonos en pesos para hacer la cuenta.";

function Source({ href, children }: { href: string; children: string }) {
  return (
    <a href={href} target="_blank" rel="noreferrer" className={LINK}>
      {children}
    </a>
  );
}

/** Cuánto vence cada mes, con los pesos que el Tesoro tiene para pagarlo. */
export function PesoMaturitiesCard({
  debt,
  cash,
  stockDate,
  awaiting,
  issue,
  className,
}: {
  debt: PesoMaturities;
  /** Pesos del Tesoro en el BCRA, en millones. */
  cash: MacroPoint | null;
  /** Último resultado de licitación que está en los montos en circulación. */
  stockDate: string;
  /** Títulos a los que les falta sumar un canje con el BCRA. */
  awaiting: readonly string[];
  issue: string | null;
  className?: string;
}) {
  const [showTable, setShowTable] = useState(false);
  const { months, next, untilElection, twelveMonths, puts, missing } = debt;
  const title = "Pesos que vencen por mes";
  if (months.length === 0) {
    return (
      <MacroCard id="macro-tesoro-vencimientos" title={title} note="Títulos del Tesoro que se pagan en pesos." issue={issue} className={className}>
        <EmptyChart text={EMPTY} />
      </MacroCard>
    );
  }
  const kinds = PESO_KINDS.filter((kind) => months.some((m) => m.byKind[kind] > 0));
  return (
    <MacroCard
      id="macro-tesoro-vencimientos"
      title={title}
      note={`Capital e intereses de los títulos del Tesoro en pesos y dólar linked, en billones, hasta ${formatMonthLabel(months.at(-1)!.month).toLowerCase()}.`}
      issue={issue}
      className={className}
    >
      <Figures
        items={[
          ...(next ? [{ label: `Vence el ${formatDayMonth(next.date)}`, value: pesoText({ amountM: next.amountM ?? 0, estimated: next.estimated }), hint: listText(next.payments.map((p) => p.ticker)) }] : []),
          ...(untilElection ? [{ label: "Hasta la elección", value: pesoText(untilElection), hint: `Se vota el ${shortDate(ELECTION.firstRound)}` }] : []),
          { label: "En 12 meses", value: pesoText(twelveMonths), hint: `Hasta el ${shortDate(twelveMonths.until)}` },
          ...(cash
            ? [
                {
                  label: "Pesos del Tesoro en el BCRA",
                  value: formatMacroValue(cash[1], "ARS_M", { short: true }),
                  hint: `Al ${formatDayMonth(cash[0])}${next?.amountM ? `: el ${formatNumberAR((cash[1] / next.amountM) * 100, 0)}% del ${formatDayMonth(next.date)}` : ""}`,
                },
              ]
            : []),
        ]}
      />
      {showTable ? (
        <DataTable
          caption="Vencimientos del Tesoro en pesos por mes, en billones"
          minHeight="min-h-72"
          rows={months}
          rowKey={(m) => m.month}
          columns={[
            { key: "mes", header: "Mes", align: "left", className: "whitespace-nowrap", cell: (m) => formatMonthLabel(m.month) },
            ...kinds.map((kind): DataColumn<PesoMonth> => ({ key: kind, header: KIND[kind].label, className: "hidden @xl:table-cell", cell: (m) => (m.byKind[kind] > 0 ? inBillions(m.byKind[kind]) : "—") })),
            { key: "total", header: "Total", cell: (m) => inBillions(m.amountM) },
          ]}
        />
      ) : (
        <PesoMaturitiesChart months={months} height="min-h-72" />
      )}
      <TableToggle shown={showTable} onToggle={() => setShowTable((v) => !v)} />
      <HowItWorks>
        Montos en circulación según la <Source href={CALENDAR_PAGES.tesoro}>Secretaría de Finanzas</Source>, con las licitaciones hasta el {formatDateAR(stockDate)}. Incluyen lo que tienen el BCRA, la
        ANSES y otros organismos: Finanzas no publica cuánto es de cada uno.
        <ExchangeNote tickers={awaiting} />{" "}
        ≈ es estimado: CER, TAMAR y dólar siguen lo que descuentan los precios o el REM.
        {puts.map((put) => (
          <span key={put.ticker}>
            {" "}
            El {put.ticker} se puede devolver el {formatDateAR(put.date)}: si lo hacen todos, ese mes suma {formatMacroValue(put.amountM, "ARS_M", { short: true })} más.
          </span>
        ))}
        {missing.length > 0 && ` Sin monto en circulación: ${listText(missing)}.`}
      </HowItWorks>
    </MacroCard>
  );
}

const Dot = ({ color }: { color: string }) => <span aria-hidden className="mr-1.5 inline-block h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: color }} />;

const describeRow = ({ payments, matures }: PesoDueRow) => {
  const tickers = payments.map((p) => p.ticker);
  return matures ? tickers[0] : tickers.length > 3 ? `${tickers.slice(0, 2).join(", ")} y ${tickers.length - 2} más` : listText(tickers);
};
const kindText = ({ payments, matures }: PesoDueRow) => {
  if (!matures) return "Cupones y cuotas";
  const kind = kindOf(payments[0].family)!;
  return (
    <>
      <Dot color={KIND[kind].color} />
      {KIND[kind].label}
    </>
  );
};

/** Cada título que vence, con lo que se acumula desde hoy. */
export function PesoBondsCard({ debt, className }: { debt: PesoMaturities; className?: string }) {
  return (
    <MacroCard
      id="macro-tesoro-bonos"
      title="Qué vence, bono por bono"
      note="Por día de pago, en billones de pesos. El acumulado cuenta desde hoy."
      className={className}
    >
      {debt.rows.length === 0 ? (
        <EmptyChart text={EMPTY} />
      ) : (
        <DataTable
          caption="Títulos del Tesoro en pesos que vencen, por día de pago"
          minHeight="min-h-96"
          rows={debt.rows}
          rowKey={(r) => `${r.date}|${r.payments[0].ticker}`}
          columns={[
            { key: "fecha", header: "Se paga", align: "left", className: "whitespace-nowrap", cell: (r) => shortDate(r.date) },
            { key: "bono", header: "Bono", align: "left", cell: (r) => <span title={r.payments.map((p) => p.ticker).join(", ")}>{describeRow(r)}</span> },
            { key: "tipo", header: "Tipo", align: "left", className: "hidden whitespace-nowrap @xl:table-cell", cell: kindText },
            { key: "monto", header: "Monto", className: "whitespace-nowrap", cell: (r) => `${r.estimated ? "≈" : ""}${inBillions(r.amountM)}` },
            { key: "acumulado", header: "Acumulado", cell: (r) => inBillions(r.runningM, 1) },
          ]}
        />
      )}
    </MacroCard>
  );
}

const MIX: ReadonlyArray<{ family: AuctionRow["family"]; label: string }> = [
  { family: "FIXED", label: "En tasa fija" },
  { family: "CER", label: "En CER" },
  { family: "TAMAR", label: "En TAMAR" },
  { family: "DOLLAR_LINKED", label: "En dólar linked" },
];

/** Las últimas licitaciones, una al lado de la otra. */
export function AuctionsCard({
  auctions,
  calendar,
  untilISO,
  issue,
  className,
}: {
  auctions: readonly AuctionReading[];
  calendar: MacroCalendar;
  /** Hasta dónde se buscan fechas de licitación. */
  untilISO: string;
  issue: string | null;
  className?: string;
}) {
  const next = calendar.auctions.events[0];
  const gap = auctionGap(calendar, untilISO);
  const notes = auctions.flatMap(({ auction }) => (auction.rolloverNote ? [`Renovación del ${formatDayMonth(auction.date)}: ${auction.rolloverNote}`] : []));
  const lines: Array<{ key: string; label: string; cell: (r: AuctionReading) => string }> = [
    { key: "vencia", label: "Vencía, $ bill.", cell: (r) => formatNumberAR(r.auction.maturingBillionsArs, 2) },
    { key: "adjudico", label: "Adjudicó, $ bill.", cell: (r) => formatNumberAR(r.auction.awardedBillionsArs, 2) },
    { key: "renovo", label: "Renovó", cell: (r) => `${formatNumberAR(r.rolloverPct, 0)}%` },
    { key: "neto", label: "Adjudicado menos vencido", cell: (r) => signedText(r.netBillions, 2) },
    { key: "ofertas", label: "Ofertas sobre adjudicado", cell: (r) => `${formatNumberAR(r.bidToCover, 2)}x` },
    { key: "plazo", label: "Plazo promedio, meses", cell: (r) => formatNumberAR(r.averageMonths, 1) },
    { key: "voto", label: "Vence después de la elección", cell: (r) => `${formatNumberAR(r.afterElectionPct, 0)}%` },
    ...MIX.map(({ family, label }) => ({ key: family, label, cell: (r: AuctionReading) => (r.mixPct[family] ? `${formatNumberAR(r.mixPct[family], 0)}%` : "—") })),
  ];
  return (
    <MacroCard
      id="macro-tesoro-licitaciones"
      title="Últimas licitaciones"
      note={next ? `Próxima: ${formatDateAR(next.date)}, liquida el ${formatDayMonth(next.settlement)}.` : gap ? `${gap}.` : "Licitaciones por efectivo del Tesoro."}
      issue={issue}
      className={className}
    >
      <DataTable
        caption="Comparación de las últimas licitaciones del Tesoro"
        rows={lines}
        rowKey={(line) => line.key}
        columns={[
          { key: "que", header: <span className="sr-only">Medida</span>, align: "left", cell: (line) => line.label },
          ...auctions.map(
            (reading): DataColumn<(typeof lines)[number]> => ({
              key: reading.auction.id,
              header: reading.auction.sourceUrl ? <Source href={reading.auction.sourceUrl}>{formatDayMonth(reading.auction.date)}</Source> : formatDayMonth(reading.auction.date),
              cell: (line) => line.cell(reading),
            })
          ),
        ]}
      />
      <div className="mt-auto pt-1">
        <HowItWorks>
          Lo que vencía sale del porcentaje de renovación que informó Finanzas, según la prensa: el comunicado no lo trae. El plazo va ponderado por
          monto y los duales cuentan en la pata en la que se licitaron. {notes.join(" ")}
        </HowItWorks>
      </div>
    </MacroCard>
  );
}

/** Lo que se adjudicó en una licitación, bono por bono, contra la tasa de hoy. */
export function AuctionCutoffsCard({ auctions, priceDate, className }: { auctions: readonly AuctionReading[]; priceDate: string; className?: string }) {
  const [picked, setPicked] = useState<string | null>(null);
  const reading = auctions.find((r) => r.auction.id === picked) ?? auctions[0];
  if (!reading) return null;
  return (
    <MacroCard
      id="macro-tesoro-cortes"
      title="Tasa de corte y tasa de hoy"
      note={`Precios medios del ${formatDayMonth(priceDate)}. Cambio desde el corte, en puntos básicos.`}
      controls={
        <Segmented
          label="Licitación"
          value={reading.auction.id}
          onChange={setPicked}
          options={auctions.map(({ auction }) => ({ value: auction.id, label: formatDayMonth(auction.date) }))}
        />
      }
      className={className}
    >
      <AuctionTable rows={reading.rows} priceDate={priceDate} change />
      <div className="mt-auto pt-1">
        <HowItWorks>
          Los duales van con la pata en la que se licitaron. La tasa de hoy de los TAMAR depende de la TAMAR que se espera hasta el vencimiento.
          {reading.rows.some((r) => r.nowPct === null) && " Con guion, no hay una tasa de hoy para comparar: ya venció, le quedan menos de 15 días o falta el precio de esa pata."}
        </HowItWorks>
      </div>
    </MacroCard>
  );
}

/** "Falta cargar el resultado de la licitación del 13/01/2027." */
export const missingResultText = (dates: readonly string[]): string | null =>
  dates.length === 0 ? null : `Falta cargar el resultado de ${dates.length === 1 ? "la licitación" : "las licitaciones"} del ${listText(dates.map(formatDateAR))}.`;

