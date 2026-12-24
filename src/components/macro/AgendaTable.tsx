"use client";

import type { ReactNode } from "react";
import { format, parseISO } from "date-fns";
import { es } from "date-fns/locale";
import { Banknote, CalendarOff, ChartNoAxesColumn, Gavel, type LucideIcon } from "lucide-react";
import { OVERVIEW_NUM, OVERVIEW_TH } from "@/components/macro/overviewParts";
import arsStock from "@/data/outstanding_ars.json";
import type { AgendaFigure, AgendaItem } from "@/engine/macro/agenda";
import type { AgendaRow } from "@/engine/macro/agendaRows";
import type { DuePayment, Payer, PaymentGroup } from "@/engine/macro/payments";
import { formatDateAR, formatMonthLabel, formatNumberAR } from "@/lib/format";
import { formatDayMonth, formatMacroValue, NBSP } from "@/lib/macro/formatMacro";
import { BANK_HOLIDAY, type MarketClosure } from "@/lib/marketClosures";
import type { AuctionInstrument, MacroCalendar, MacroPoint, MacroUnit } from "@/types/macro";
import type { BondType } from "@/types/turbonos";

const dayName = (dateISO: string) => format(parseISO(dateISO), "EEE", { locale: es }).replace(".", "");
const dayText = (dateISO: string) => `${dayName(dateISO)} ${formatDayMonth(dateISO)}`;
export const listText = (items: readonly string[]) => new Intl.ListFormat("es", { type: "conjunction" }).format(items);

const ORDINALS = ["Primer", "Segundo", "Tercer", "Cuarto"];

/** "Dic 26", "Tercer trimestre de 2026" o "Segundo semestre de 2026". */
export function periodLabel({ event, def }: AgendaItem): string {
  if (def.covers === 1) return formatMonthLabel(event.period);
  const order = Number(event.period.slice(5, 7)) / def.covers;
  return `${ORDINALS[order - 1]} ${def.covers === 3 ? "trimestre" : "semestre"} de ${event.period.slice(0, 4)}`;
}

const showFigure = (figure: AgendaFigure | null) => {
  if (!figure) return "—";
  // Sin la unidad en cada celda: los importes son siempre millones de dólares y lo dice la etiqueta.
  return figure.unit === "USD_M" ? formatNumberAR(figure.value, 0) : formatMacroValue(figure.value, figure.unit, { short: true });
};
export const inUsd = (unit: MacroUnit | undefined) => (unit === "USD_M" ? `, US$${NBSP}M` : "");

const PAYER_TEXT: Readonly<Record<Payer, string>> = { TESORO_USD: "Tesoro, en dólares", TESORO_ARS: "Tesoro, en pesos", BCRA: "BCRA, en dólares" };
const payUnit = (payer: Payer): MacroUnit => (payer === "TESORO_ARS" ? "ARS_M" : "USD_M");

/** Hasta cuatro tickers, o dos si va corto; si son más, "Bonares y Globales" o los más grandes. */
function names(payments: readonly DuePayment[], payer: Payer, short: boolean): string {
  const max = short ? 2 : 4;
  if (payments.length <= max) return listText(payments.map((p) => p.ticker));
  if (payer === "BCRA") return "BOPREAL";
  if (payer === "TESORO_USD") {
    return listText([...(payments.some((p) => p.law === "ARG") ? ["Bonares"] : []), ...(payments.some((p) => p.law === "NY") ? ["Globales"] : [])]);
  }
  return listText([...payments.slice(0, max - 1).map((p) => p.ticker), `${payments.length - max + 1} más`]);
}

/** "El Tesoro tiene US$ 1.677 M (18/12)": con qué paga lo que vence en dólares. */
const cashText = (payer: Payer, cash: MacroPoint | null) =>
  payer === "TESORO_USD" && cash ? `El Tesoro tiene ${formatMacroValue(cash[1], "USD_M", { short: true })} (${formatDayMonth(cash[0])})` : null;

const hasCouponsAside = ({ payments }: PaymentGroup) => payments.some((p) => p.matures) && payments.some((p) => !p.matures);

/**
 * "Vence T15E7", "Pagan Bonares y Globales" o las dos cosas. Corto, los cupones van sin verbo, "Bonares y
 * Globales", y no se nombran si ese día también vence algo.
 */
export function paymentTitle({ payments, payer }: PaymentGroup, short = false): string {
  const maturing = payments.filter((p) => p.matures);
  const paying = payments.filter((p) => !p.matures);
  if (short && maturing.length === 0) return names(paying, payer, true);
  const vence = maturing.length > 0 && `Vence${maturing.length > 1 ? "n" : ""} ${names(maturing, payer, short)}`;
  if (vence && (short || paying.length === 0)) return vence;
  const paga = `aga${paying.length > 1 ? "n" : ""} ${names(paying, payer, false)}`;
  return vence ? `${vence}; p${paga}` : `P${paga}`;
}

export function amountText(amountM: number | null, payer: Payer, estimated: boolean): string {
  return amountM === null ? "Sin dato" : `${estimated ? "≈" : ""}${formatMacroValue(amountM, payUnit(payer), { short: true })}`;
}

const FAMILY_TEXT: Readonly<Record<BondType, string>> = {
  FIXED: "Tasa fija",
  CER: "CER",
  TAMAR: "TAMAR",
  DUAL_CER_TAMAR: "Dual CER/TAMAR",
  DUAL_TAMAR_DL: "Dual TAMAR/dólar",
  DOLLAR_LINKED: "Dólar linked",
  HARD_DOLLAR: "En dólares",
  BOPREAL: "BOPREAL",
};
/** El ticker o, si el título es nuevo, "Tasa fija 16/04/2027 (nuevo)". */
const instrumentText = ({ ticker, family, maturity }: AuctionInstrument) => ticker ?? `${FAMILY_TEXT[family]} ${formatDateAR(maturity)} (nuevo)`;

const ICONS: Readonly<Record<AgendaRow["kind"], LucideIcon>> = { dato: ChartNoAxesColumn, licitacion: Gavel, pago: Banknote, feriado: CalendarOff };
const KIND_TEXT: Readonly<Record<AgendaRow["kind"], string>> = { dato: "Dato", licitacion: "Licitación", pago: "Pago", feriado: "Feriado" };

type Size = "panel" | "mesa" | "completa";

/** Debajo de la fecha: la hora o hasta qué día va. En la pantalla de mesa no hay segundo renglón. */
function dateNote(row: AgendaRow, size: Size): string | null {
  if (size === "mesa") return null;
  switch (row.kind) {
    case "dato":
      return row.item.event.time ? `${row.item.event.time} h` : "Sin hora";
    case "licitacion":
      return row.auction.closes && `hasta ${row.auction.closes} h`;
    case "feriado":
      return size === "completa" && row.closure.to !== row.closure.from ? `al ${dayText(row.closure.to)}` : null;
    case "pago":
      return null;
  }
}

/** Qué dice cada renglón cuando la agenda va corta. */
function describeShort(row: AgendaRow, size: Size, cash: MacroPoint | null): { title: string; detail: string | null } {
  switch (row.kind) {
    case "dato": {
      const { def, actual, previous, expected } = row.item;
      const about = periodLabel(row.item) + inUsd((previous ?? expected)?.unit);
      if (actual) return { title: def.label, detail: size === "mesa" ? `Ya salió: ${showFigure(actual)}` : `${about}. Ya salió: ${showFigure(actual)}` };
      return { title: def.label, detail: size === "panel" && previous ? `${about}. Anterior: ${showFigure(previous)}` : about };
    }
    case "licitacion": {
      const { instruments, closes, settlement } = row.auction;
      const offer = instruments.length === 0 ? "Sin llamado todavía" : `${instruments.length} títulos`;
      return { title: "Licitación del Tesoro", detail: size === "mesa" ? (closes ? `${offer}, hasta las ${closes}` : offer) : `${offer}. Liquida el ${dayText(settlement)}` };
    }
    case "feriado": {
      const { from, to, names, tradesUntil } = row.closure;
      if (tradesUntil) return { title: closureTitle(row.closure), detail: null };
      // Con otro feriado al lado, el asueto no agrega nada.
      const own = names.length > 1 ? names.filter((name) => name !== BANK_HOLIDAY) : names;
      return { title: from === to ? "Sin rueda" : `Sin rueda hasta el ${dayText(to)}`, detail: listText(own) || "Feriado" };
    }
    case "pago":
      return { title: paymentTitle(row.group, true), detail: hasCouponsAside(row.group) ? "+ cupones" : cashText(row.group.payer, cash) };
  }
}

const closureTitle = ({ tradesUntil }: MarketClosure) => (tradesUntil ? `Rueda hasta las ${tradesUntil}, sin liquidación` : "Sin rueda");

function describeFull(row: AgendaRow, cash: MacroPoint | null): { title: ReactNode; detail: ReactNode } {
  switch (row.kind) {
    case "dato": {
      const { item } = row;
      const actual = item.actual ? `. Ya salió: ${showFigure(item.actual)}` : "";
      return { title: item.def.label, detail: `${item.def.org} · ${periodLabel(item)}${inUsd((item.previous ?? item.expected)?.unit)}${actual}` };
    }
    case "licitacion": {
      const { instruments, settlement, url } = row.auction;
      return {
        title: "Licitación del Tesoro",
        detail: (
          <>
            {instruments.length === 0 ? "Sin llamado todavía" : listText(instruments.map(instrumentText))}. Liquida el {dayText(settlement)}.{" "}
            <a href={url} target="_blank" rel="noreferrer" className={LINK}>
              {instruments.length === 0 ? "Cronograma" : "Llamado"}
            </a>
          </>
        ),
      };
    }
    case "feriado":
      return { title: closureTitle(row.closure), detail: listText(row.closure.names) || "Feriado" };
    case "pago": {
      const { payments, payer, missing } = row.group;
      const contractual = [...new Set(payments.map((p) => p.contractualDate))].filter((d) => d !== row.date);
      return {
        title: (
          <span className="flex flex-wrap justify-between gap-x-3">
            <span>{paymentTitle(row.group)}</span>
            <span className="font-mono tabular-nums">{amountText(row.group.amountM, payer, row.group.estimated)}</span>
          </span>
        ),
        detail: (
          <>
            {[PAYER_TEXT[payer], cashText(payer, cash)].filter(Boolean).join(". ")}
            {contractual.length > 0 && `. Fecha contractual: ${listText(contractual.map(dayText))}`}
            {payments.length > 1 && (
              <span className="flex flex-wrap gap-x-3">
                {payments.map((p) => (
                  <span key={p.ticker} className="whitespace-nowrap">
                    {p.ticker} {amountText(p.amountM, payer, p.estimated)}
                  </span>
                ))}
              </span>
            )}
            {missing.length > 0 && missing.length < payments.length && (
              <span className="block">El total no incluye {listText(missing)}: falta el monto en circulación.</span>
            )}
          </>
        ),
      };
    }
  }
}

const HEAD = `${OVERVIEW_TH} pl-3 text-right`;

/** La agenda por fecha. En la pantalla general va corta y en la de mesa, además, con un renglón por fila. */
export function AgendaTable({
  rows,
  todayISO,
  treasuryUsd = null,
  size,
}: {
  rows: readonly AgendaRow[];
  todayISO: string;
  /** Dólares del Tesoro en el BCRA. */
  treasuryUsd?: MacroPoint | null;
  size: Size;
}) {
  const full = size === "completa";
  const desk = size === "mesa";
  const pad = desk ? "py-px" : full ? "py-2" : "py-1";
  const hasReleases = rows.some((row) => row.kind === "dato");
  const hasPayments = rows.some((row) => row.kind === "pago");
  const cell = `${OVERVIEW_NUM} align-top ${pad} text-[var(--ink-primary)]`;
  return (
    <table className="w-full border-collapse">
      <caption className="sr-only">Agenda: datos, licitaciones, pagos y feriados</caption>
      <thead>
        <tr className="border-b border-[var(--border-strong)]">
          <th scope="col" className={`${OVERVIEW_TH} text-left`}>
            Fecha
          </th>
          <th scope="col" className={`${OVERVIEW_TH} w-full pl-3 text-left`}>
            Qué
          </th>
          {full && hasReleases && (
            <th scope="col" className={`${HEAD} hidden @xl:table-cell`}>
              Anterior
            </th>
          )}
          {(hasReleases || hasPayments) && (
            <th scope="col" className={HEAD} colSpan={hasReleases ? 1 : 2}>
              {hasReleases ? "REM" : "Monto"}
            </th>
          )}
          {hasReleases && (
            <th scope="col" className={HEAD}>
              Bonos
            </th>
          )}
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => {
          const note = dateNote(row, size);
          const { title, detail } = full ? describeFull(row, treasuryUsd) : describeShort(row, size, treasuryUsd);
          const Icon = ICONS[row.kind];
          const time = desk && row.kind === "dato" ? row.item.event.time : null;
          const hasFigures = row.kind === "dato" && Boolean(row.item.expected ?? row.item.market ?? (full && row.item.previous));
          const detailClass = "text-xs text-[var(--ink-secondary)]";
          return (
            <tr key={row.id} className="border-b border-[var(--border-hairline)] last:border-b-0">
              <td className={`${pad} whitespace-nowrap align-top text-[0.8125rem] text-[var(--ink-primary)]`}>
                {row.date <= todayISO ? <strong className="font-semibold">Hoy{time && ` ${time}`}</strong> : dayText(row.date)}
                {note && <span className="block text-xs text-[var(--ink-secondary)]">{note}</span>}
              </td>
              <th
                scope="row"
                colSpan={hasFigures || (row.kind === "pago" && !full) ? 1 : full && hasReleases ? 4 : 3}
                title={desk ? [row.kind === "pago" ? paymentTitle(row.group) : title, detail, time && `${time} h`].filter(Boolean).join(". ") : undefined}
                className={`${pad} pl-3 text-left align-top text-[0.8125rem] font-normal leading-snug text-[var(--ink-primary)] ${desk ? "max-w-0" : ""}`}
              >
                {desk ? (
                  <span className="block truncate">
                    {title} {detail && <span className={detailClass}>{detail}</span>}
                  </span>
                ) : (
                  <span className="flex gap-2">
                    <Icon role="img" aria-label={KIND_TEXT[row.kind]} className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--ink-secondary)]" />
                    <span className="min-w-0 flex-1">
                      {title}{" "}
                      {detail && <span className={`${detailClass} ${full || row.kind !== "feriado" ? "block" : ""}`}>{detail}</span>}
                    </span>
                  </span>
                )}
              </th>
              {hasFigures && row.kind === "dato" && (
                <>
                  {full && <td className={`${cell} hidden @xl:table-cell`}>{showFigure(row.item.previous)}</td>}
                  <td className={cell}>{showFigure(row.item.expected)}</td>
                  <td className={cell}>{showFigure(row.item.market)}</td>
                </>
              )}
              {row.kind === "pago" && !full && (
                <td
                  colSpan={2}
                  title={row.group.estimated ? "Estimado: depende de un CER, una TAMAR o un dólar que todavía no se publicó" : undefined}
                  className={cell}
                >
                  {amountText(row.group.amountM, row.group.payer, row.group.estimated)}
                </td>
              )}
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

/** Qué no se pudo leer en vivo. null si está todo al día. */
export function agendaIssue({ live, savedOn, auctions }: MacroCalendar): string | null {
  const parts = [
    ...(live ? [] : [`Calendario guardado el ${formatDateAR(savedOn)}.`]),
    ...(auctions.live ? [] : ["Falta consultar si hay un llamado a licitación nuevo."]),
  ];
  return parts.join(" ") || null;
}

/** Por qué no hay licitaciones en la lista. null si el cronograma oficial llega hasta el final o ya hay un llamado posterior. */
export const auctionGap = ({ auctions }: MacroCalendar, untilISO: string): string | null =>
  auctions.until >= untilISO || auctions.events.some((e) => e.date > auctions.until) ? null : `Sin fechas oficiales de licitaciones después del ${formatDateAR(auctions.until)}`;

/** Canje con el BCRA sin monto publicado. No está si el último informe trimestral ya lo cuenta. */
export const EXCHANGE = (arsStock._metadata as { exchange?: { date: string; tickers: string[]; sourceUrl: string } }).exchange;

/** Qué títulos tienen de menos lo que recibió el BCRA en un canje. */
export function ExchangeNote({ tickers }: { tickers: readonly string[] }) {
  if (!EXCHANGE || tickers.length === 0) return null;
  return (
    <>
      {" "}
      Falta sumar lo que recibió el BCRA en el{" "}
      <a href={EXCHANGE.sourceUrl} target="_blank" rel="noreferrer" className={LINK}>
        canje del {formatDayMonth(EXCHANGE.date)}
      </a>{" "}
      en {listText(tickers)}: no se publicó cuánto.
    </>
  );
}

export const LINK = "underline decoration-[var(--border-strong)] underline-offset-4 hover:text-[var(--ink-primary)]";
