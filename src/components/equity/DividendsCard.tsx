"use client";

import { useMemo, useState, type ReactNode } from "react";
import { subYears, format, parseISO } from "date-fns";
import { COMAFI_NOTE, netCedearDividend, OTHER_ISSUER_NOTE } from "@/engine/equity/cedearDividends";
import type { ReturnPanel } from "@/engine/portfolio/returnPanel";
import { stockDividends } from "@/engine/equity/totalReturn";
import { cedearOf, newYorkSymbol } from "@/lib/equity/cedears";
import type { CompanyData } from "@/lib/equity/companyData";
import { perShareFactor } from "@/lib/equity/splits";
import type { Loaded } from "@/lib/equity/useCompany";
import { formatDateAR, formatMoney, formatPct } from "@/lib/format";
import { assetInfo } from "@/lib/portfolio/assetInfo";
import type { DividendGap, DividendNotice } from "@/types/equityData";
import type { FeedKey, PriceAdjustment } from "@/types/portfolio";
import type { ResearchSeries } from "@/types/research";
import { DataTable, EmptyChart, Figures, MacroCard, type DataColumn } from "../macro/parts";
import { HowItWorks } from "../macro/TrendBlock";
import { SourceLink, TEXT_BUTTON } from "./company/companyParts";
import { RetryNotice } from "./equityParts";

const FIRST = 6;
const SMALL_AMOUNT = 1;

const amount = (value: number, currency: "ARS" | "USD") => formatMoney(value, currency, false, Math.abs(value) < SMALL_AMOUNT ? 4 : 2);
const yearBefore = (iso: string) => format(subYears(parseISO(iso), 1), "yyyy-MM-dd");

/** Una tabla que arranca corta y se abre. */
function LongTable<Row>({ caption, columns, rows, rowKey }: { caption: string; columns: ReadonlyArray<DataColumn<Row>>; rows: readonly Row[]; rowKey: (row: Row) => string }) {
  const [isOpen, setIsOpen] = useState(false);
  return (
    <>
      <DataTable caption={caption} columns={columns} rows={isOpen ? rows : rows.slice(0, FIRST)} rowKey={rowKey} />
      {rows.length > FIRST && (
        <button type="button" aria-expanded={isOpen} onClick={() => setIsOpen((v) => !v)} className={`${TEXT_BUTTON} mt-1 self-start`}>
          {isOpen ? "Ver menos" : `Ver los ${rows.length}`}
        </button>
      )}
    </>
  );
}

const Small = ({ children }: { children: ReactNode }) => <span className="block text-xs leading-snug text-[var(--ink-secondary)]">{children}</span>;

// ---------------------------------------------------------------------------
// Acciones locales
// ---------------------------------------------------------------------------

type StockRow = { id: string; date: string } & ({ notice: DividendNotice } | { gap: DividendGap });

const dateOf = (n: DividendNotice) => n.exDate ?? n.recordDate ?? n.paymentDate ?? n.filedDate;

/** Lo que pagó una acción, con el aviso de cada pago. */
export function StockDividendsCard({
  symbol,
  company,
  panel,
  adjustments,
  price,
  sessionISO,
  className,
}: {
  symbol: string;
  company: Loaded<CompanyData>;
  /** La historia de precios, para saber qué pagos entran en el retorno. null: no llegó. */
  panel: ReturnPanel | null;
  adjustments: readonly PriceAdjustment[];
  price: number | null;
  sessionISO: string;
  className?: string;
}) {
  const key: FeedKey = `stocks:${symbol}`;
  const dividends = company.data?.dividends ?? null;
  const rows = useMemo<StockRow[]>(
    () =>
      [
        ...(dividends?.notices ?? []).map((notice) => ({ id: notice.id, date: dateOf(notice), notice })),
        ...(dividends?.gaps ?? []).map((gap) => ({ id: `gap-${gap.exDate}`, date: gap.exDate, gap })),
      ].sort((a, b) => b.date.localeCompare(a.date)),
    [dividends]
  );
  const factorOf = (date: string) => perShareFactor(key, date, sessionISO, adjustments);
  const year = useMemo(() => {
    if (!panel || !dividends) return null;
    const { counted, leftOut } = stockDividends(panel, dividends, (date) => perShareFactor(key, date, sessionISO, adjustments));
    const since = yearBefore(sessionISO);
    const inYear = counted.filter((d) => d.date > since);
    return { count: inYear.length, paid: inYear.reduce((sum, d) => sum + d.amount, 0), leftOut: leftOut.filter((d) => d.date > since).length };
  }, [panel, dividends, key, adjustments, sessionISO]);

  const columns: DataColumn<StockRow>[] = [
    {
      key: "ex",
      header: "Fecha ex",
      align: "left",
      cell: (row) => {
        const ex = "gap" in row ? row.gap.exDate : row.notice.exDateVerified ? row.notice.exDate : null;
        if (ex) return <span className="whitespace-nowrap font-mono tabular-nums">{formatDateAR(ex)}</span>;
        return <span className="text-[var(--ink-secondary)]">sin fecha ex confirmada</span>;
      },
    },
    {
      key: "pago",
      header: "Pago",
      cell: (row) => <span className="whitespace-nowrap font-mono tabular-nums">{"notice" in row && row.notice.paymentDate ? formatDateAR(row.notice.paymentDate) : "sin dato"}</span>,
    },
    {
      key: "monto",
      header: "Por acción",
      cell: (row) => {
        if ("gap" in row) return <Small>sin aviso leído en la CNV</Small>;
        const { notice, date } = row;
        if (notice.status !== "verified" || notice.amountPerShare === null) return <Small>{notice.issue ?? "sin confirmar"}</Small>;
        const factor = factorOf(date);
        return (
          <>
            <span className="tabular-nums">{amount(notice.amountPerShare * factor, notice.currency)}</span>
            {notice.kind === "in_kind" && <Small>en especie, al valor del aviso</Small>}
            {Math.abs(factor - 1) > 1e-6 && <Small>{amount(notice.amountPerShare, notice.currency)} por papel de entonces</Small>}
          </>
        );
      },
    },
    { key: "aviso", header: "Fuente", cell: (row) => ("notice" in row ? <SourceLink href={row.notice.url}>Aviso</SourceLink> : "Yahoo") },
  ];

  return (
    <MacroCard
      id="ficha-dividendos"
      title="Dividendos"
      note={dividends ? `Pagos en efectivo y en especie que avisó en la CNV desde el ${formatDateAR(dividends.sinceISO)}. Leídos el ${formatDateAR(dividends.updatedISO)}.` : "Pagos que avisó en la CNV."}
      className={className}
    >
      {!dividends ? (
        company.status === "error" ? <RetryNotice text="No llegaron los dividendos." onRetry={company.refresh} /> : <EmptyChart text="Cargando los dividendos…" />
      ) : rows.length === 0 ? (
        <EmptyChart text={`No encontramos avisos de dividendos de ${symbol} desde el ${formatDateAR(dividends.sinceISO)}.`} />
      ) : (
        <>
          {year && (
            <Figures
              items={[
                { label: "Últimos 12 meses", value: year.count > 0 ? `${amount(year.paid, "ARS")} por acción` : "Sin pagos", hint: year.count > 0 ? `${year.count === 1 ? "un pago" : `${year.count} pagos`}, en pesos de cada fecha` : undefined },
                ...(year.count > 0 && price ? [{ label: "Sobre el precio de hoy", value: formatPct((year.paid / price) * 100, 1), hint: "antes de impuestos" }] : []),
                ...(year.leftOut > 0 ? [{ label: "Sin contar", value: String(year.leftOut), hint: "falta confirmar el monto o la fecha" }] : []),
              ]}
            />
          )}
          <LongTable caption={`Dividendos de ${symbol}, del más nuevo al más viejo`} columns={columns} rows={rows} rowKey={(r) => r.id} />
          <HowItWorks>
            Fecha ex: primera rueda en que comprar ya no da derecho a cobrar. Montos por acción de hoy y antes de impuestos. Al retorno total entran solo los pagos con monto y fecha ex confirmados. La fecha sale de la de
            registro del aviso o, si no la dice, de Yahoo cuando informa el mismo monto.
          </HowItWorks>
        </>
      )}
    </MacroCard>
  );
}

// ---------------------------------------------------------------------------
// CEDEARs
// ---------------------------------------------------------------------------

/** Lo que paga la acción de afuera y cuánto queda por CEDEAR. */
export function CedearDividendsCard({ symbol, us, status, issue, sessionISO, className }: { symbol: string; us: ResearchSeries | null; status: "loading" | "ready" | "missing"; issue: string | null; sessionISO: string; className?: string }) {
  const program = cedearOf(symbol);
  const terms = program?.ratios.findLast(({ from }) => from === null || from <= sessionISO);
  const perCedear = terms ? terms.shares / terms.cedears : null;
  const isComafi = program?.issuer === "comafi";
  const country = assetInfo("cedear", symbol)?.country ?? null;
  // La retención del 30% es la de EE.UU.: de una empresa de otro país no sabemos cuánto le descuentan.
  // Los fondos que cotizan en Nueva York son de EE.UU.
  const isUs = country === "Estados Unidos" || program?.kind === "etf";
  const rows = useMemo(() => [...(us?.dividends ?? [])].reverse(), [us]);
  const since = yearBefore(sessionISO);
  const paid = rows.filter((r) => r.date > since).reduce((sum, r) => sum + r.amount, 0);
  const netOf = (gross: number) => (isComafi && isUs && perCedear !== null ? netCedearDividend(gross * perCedear).net : null);

  const columns: DataColumn<(typeof rows)[number]>[] = [
    { key: "ex", header: "Fecha ex", align: "left", cell: (r) => <span className="whitespace-nowrap font-mono tabular-nums">{formatDateAR(r.date)}</span> },
    { key: "accion", header: "Por acción", cell: (r) => amount(r.amount, "USD") },
    { key: "cedear", header: "Por CEDEAR, bruto", cell: (r) => (perCedear === null ? "sin ratio" : amount(r.amount * perCedear, "USD")) },
    { key: "neto", header: "Por CEDEAR, neto", cell: (r) => { const net = netOf(r.amount); return net === null ? "a confirmar" : amount(net, "USD"); } },
  ];
  const abroad = newYorkSymbol(symbol);
  return (
    <MacroCard id="ficha-dividendos" title="Dividendos" note={`Lo que paga ${abroad ?? "la acción de afuera"} en dólares y lo que llega a cada CEDEAR. Fuente: Yahoo.`} className={className}>
      {!us || !us.dividends ? (
        <EmptyChart text={status === "loading" ? "Cargando los dividendos…" : !abroad ? "No cotiza en Nueva York: no tenemos sus dividendos en dólares." : (issue ?? "La fuente no informa los dividendos.")} />
      ) : rows.length === 0 ? (
        <EmptyChart text={`${abroad} no pagó dividendos desde el ${formatDateAR(us.dates[0])}.`} />
      ) : (
        <>
          <Figures
            items={[
              { label: "Últimos 12 meses, por acción", value: paid > 0 ? amount(paid, "USD") : "Sin pagos" },
              ...(paid > 0 && perCedear !== null ? [{ label: "Por CEDEAR, bruto", value: amount(paid * perCedear, "USD") }] : []),
              ...(paid > 0 && netOf(paid) !== null ? [{ label: "Por CEDEAR, neto", value: amount(netOf(paid)!, "USD"), hint: "63,2% del bruto" }] : []),
            ]}
          />
          <LongTable caption={`Dividendos de ${abroad}, por acción y por CEDEAR`} columns={columns} rows={rows} rowKey={(r) => r.date} />
          <HowItWorks>
            Por acción y por CEDEAR de hoy, con los splits y el ratio actuales.{" "}
            {!isComafi ? `Neto: ${OTHER_ISSUER_NOTE}.` : isUs ? COMAFI_NOTE : `Neto a confirmar: la retención de EE.UU. no aplica igual a una empresa ${country ? `de ${country}` : "sin país cargado"}.`}
          </HowItWorks>
        </>
      )}
    </MacroCard>
  );
}
