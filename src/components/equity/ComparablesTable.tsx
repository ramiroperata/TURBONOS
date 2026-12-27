"use client";

import type { ReactNode } from "react";
import { medianMetric, type ComparableMetric, type ComparableRow, type ComparableSort, type ComparablesResponse } from "@/engine/equity/comparables";
import { formatDateAR, formatMonthLabel } from "@/lib/format";
import { formatDayMonth } from "@/lib/macro/formatMacro";
import type { EquityRow } from "@/types/equity";
import { SignedNumber } from "../macro/parts";
import { closeMonthText } from "./company/companyFormat";
import { LINK } from "./company/companyParts";
import { accountText, METRIC_TEXT, shortWhy, type ComparableColumn, type ComparableColumnKey, type ComparableTableSpec, type ComparableView } from "./comparablesSpec";
import { Missing, plural, ThinTag } from "./equityParts";
import { ariaSort, CLEAR_OF_STICKY, openFromRow, PaperButton, rowSurface, SortButton, TABLE_BOX, TABLE_DIGITS, TABLE_HEAD } from "./paperTable";

/** Para llegar a la fila de una empresa desde su ficha. */
export const comparableRowId = (symbol: string) => `fundamentales-fila-${symbol}`;

const CHIP = "shrink-0 whitespace-nowrap rounded border px-1 font-sans text-[0.625rem] font-medium leading-[1.4]";

/** La empresa lleva sus cuentas en dólares. Al pie se explica qué cambia. */
export function DollarTag() {
  return (
    <span title="Lleva sus cuentas en dólares: su ROE y sus ventas se miden en dólares." className={`${CHIP} border-[var(--border-strong)] text-[var(--ink-secondary)]`}>
      US$
    </span>
  );
}

function OldPriceTag({ date }: { date: string }) {
  return (
    <span title={`Último precio del ${formatDateAR(date)}: no es de la última rueda.`} className={`${CHIP} border-[var(--signal-warn)] text-[var(--signal-warn)]`}>
      <span className="@max-[40rem]:sr-only">precio </span>
      {formatDayMonth(date)}
    </span>
  );
}

function MetricValue({ row, metric, ccl }: { row: ComparableRow; metric: ComparableMetric; ccl: number | null }) {
  const { value, why } = row.metrics[metric];
  const account = accountText(row, metric, ccl);
  if (value === null) return <Missing text={shortWhy(why!, metric, row)} why={account ? `${why} ${account}.` : why!} />;
  return <span title={account ?? undefined}>{metric === "revenueGrowth" ? <SignedNumber value={value} decimals={1} suffix="%" /> : METRIC_TEXT[metric](value)}</span>;
}

function MedianValue({ rows, metric }: { rows: readonly ComparableRow[]; metric: ComparableMetric }) {
  const { value, why, count } = medianMetric(rows, metric);
  if (value === null) return <span title={why ?? undefined}>—</span>;
  return (
    <>
      {METRIC_TEXT[metric](value)}
      {count < rows.length && (
        <span className="block font-sans text-[0.6875rem] font-normal text-[var(--ink-secondary)]">
          {count} de {rows.length}
        </span>
      )}
    </>
  );
}

const NUMBER = "pl-2.5 @min-[62rem]:pl-3 last:pr-3";
const NAME = "w-full max-w-0 min-w-20 pl-3 text-left font-normal @min-[40rem]:w-auto @min-[40rem]:min-w-[15.25rem] @min-[62rem]:w-[25%] @min-[62rem]:min-w-0";

const LIST = new Intl.ListFormat("es", { type: "conjunction" });

/** Las filas llegan filtradas y ordenadas. */
export function ComparablesTable({
  spec,
  rows,
  papers,
  noteNumbers,
  bankSystem,
  ccl,
  sessionISO,
  sort,
  onSort,
  view,
  openSymbol,
  onOpen,
}: {
  spec: ComparableTableSpec;
  rows: readonly ComparableRow[];
  papers: ReadonlyMap<string, EquityRow>;
  /** Número de la nota al pie de cada papel que tiene una. */
  noteNumbers: ReadonlyMap<string, number>;
  /** Solo en la de bancos. */
  bankSystem: ComparablesResponse["bankSystem"];
  ccl: number | null;
  sessionISO: string;
  sort: ComparableSort;
  onSort: (key: ComparableColumnKey | "symbol") => void;
  /** Las columnas que se ven en el celular. */
  view: ComparableView;
  openSymbol: string | null;
  onOpen: (symbol: string) => void;
}) {
  const { columns, title, views, hasMedian } = spec;
  const lastShown = columns.findLast((c) => c.view === view);
  const columnClass = (c: ComparableColumn) => (c.view !== view ? "@max-[40rem]:hidden" : c === lastShown ? "@max-[40rem]:pr-3" : "");
  const unitOf = ({ key, unit }: ComparableColumn) =>
    bankSystem && (key === "arrears" || key === "coverage") ? `BCRA, ${formatMonthLabel(bankSystem.month).toLowerCase()}` : unit;

  const body = (c: ComparableColumn, row: ComparableRow): ReactNode =>
    c.key === "closeISO" ? (
      <a href={row.structure.filingUrl} target="_blank" rel="noopener noreferrer" title={`Balance de ${row.symbol} al ${formatDateAR(row.structure.closeISO)}, en la CNV`} className={`${LINK} ${CLEAR_OF_STICKY}`}>
        {closeMonthText(row.structure.closeISO)}
      </a>
    ) : (
      <MetricValue row={row} metric={c.key} ccl={ccl} />
    );

  /** Mediana y sistema: no son un papel, no se ordenan ni abren una ficha. */
  const summaryRow = (label: string, hint: string, cell: (key: ComparableMetric) => ReactNode, { isSticky = false, className = "" } = {}) => {
    const line = `border-t border-[var(--border-strong)] bg-[var(--surface-subtle)] py-1.5 align-top ${isSticky ? "bottom-0" : ""}`;
    return (
      <tr className={className}>
        <th scope="row" className={`${line} ${NAME} sticky left-0 z-[2]`}>
          <span className="flex flex-wrap items-baseline gap-x-2 text-[0.8125rem] font-semibold leading-tight text-[var(--ink-primary)]">
            {label}
            <span className="text-[0.6875rem] font-normal text-[var(--ink-secondary)]">{hint}</span>
          </span>
        </th>
        {columns.map((c) => (
          <td key={c.key} className={`${line} ${NUMBER} ${columnClass(c)} ${TABLE_DIGITS} ${isSticky ? "sticky z-[1]" : "relative z-[1]"} font-semibold`}>
            {c.key === "closeISO" ? null : cell(c.key)}
          </td>
        ))}
      </tr>
    );
  };

  return (
    <div className={`macro-scroll ${TABLE_BOX}`}>
      <table className="w-full border-separate border-spacing-0 @min-[62rem]:table-fixed">
        <caption className="sr-only">{`${title}: ${LIST.format(views.map((v) => v.label.toLowerCase()))} de cada empresa`}</caption>
        <thead>
          <tr>
            <th scope="col" aria-sort={ariaSort(sort.key === "symbol", sort.desc)} className={`${TABLE_HEAD} ${NAME} left-0 z-20 align-bottom`}>
              <SortButton label="Papel" isActive={sort.key === "symbol"} desc={sort.desc} align="left" onSort={() => onSort("symbol")} />
            </th>
            {columns.map((c) => (
              <th
                key={c.key}
                scope="col"
                title={c.help}
                aria-sort={ariaSort(sort.key === c.key, sort.desc)}
                className={`${TABLE_HEAD} ${NUMBER} ${columnClass(c)} z-10 align-bottom text-right`}
              >
                <SortButton label={c.label} unit={unitOf(c)} isActive={sort.key === c.key} desc={sort.desc} onSort={() => onSort(c.key)} />
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            const { symbol, name, sector, structure } = row;
            const paper = papers.get(symbol);
            const line = `border-b border-[var(--border-hairline)] py-[0.3125rem] ${rowSurface(symbol === openSymbol)} group-focus-within:bg-[var(--surface-hover)]`;
            const noteNumber = noteNumbers.get(symbol);
            return (
              <tr key={symbol} id={comparableRowId(symbol)} onClick={(e) => openFromRow(e, () => onOpen(symbol))} className="group cursor-pointer">
                <th scope="row" className={`${line} ${NAME} sticky left-0 z-[1]`}>
                  {/* En el celular el nombre baja a su propio renglón. */}
                  <span className="flex items-center gap-x-1.5 @max-[40rem]:flex-wrap">
                    <span className="flex @min-[40rem]:w-12 @min-[40rem]:shrink-0">
                      <PaperButton symbol={symbol} />
                    </span>
                    <span
                      title={sector ? `${name} · ${sector}` : name}
                      className="min-w-0 truncate text-[0.6875rem] leading-tight text-[var(--ink-secondary)] @max-[40rem]:order-last @max-[40rem]:basis-full @min-[40rem]:text-xs"
                    >
                      {name}
                    </span>
                    {structure.base === "USD" && <DollarTag />}
                    {paper?.isThin && <ThinTag />}
                    {paper?.priceDate && paper.priceDate !== sessionISO && <OldPriceTag date={paper.priceDate} />}
                    {noteNumber !== undefined && (
                      <sup title={row.note?.text} className="shrink-0 font-sans text-[0.6875rem] font-semibold leading-none text-[var(--ink-primary)]">
                        <span className="sr-only">Nota </span>
                        {noteNumber}
                      </sup>
                    )}
                  </span>
                </th>
                {columns.map((c) => (
                  <td key={c.key} className={`${line} ${NUMBER} ${columnClass(c)} ${TABLE_DIGITS}`}>
                    {body(c, row)}
                  </td>
                ))}
              </tr>
            );
          })}
        </tbody>
        {hasMedian && (
          <tfoot>
            {summaryRow("Mediana", plural(rows.length, "empresa", "empresas"), (key) => <MedianValue rows={rows} metric={key} />, { isSticky: true })}
            {bankSystem &&
              summaryRow(
                "Sistema",
                "todas las entidades",
                (key) => {
                  const value = key === "arrears" ? bankSystem.irregularPct : key === "coverage" ? bankSystem.coveragePct : undefined;
                  return value === undefined ? null : value === null ? <Missing why="El BCRA no informa este dato." /> : METRIC_TEXT[key](value);
                },
                // Solo trae la mora: en el celular, con otras columnas a la vista, quedaría vacía.
                { className: view === "mora" ? "" : "@max-[40rem]:hidden" }
              )}
          </tfoot>
        )}
      </table>
    </div>
  );
}
