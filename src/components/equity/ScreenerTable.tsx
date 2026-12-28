"use client";

import { useState } from "react";
import type { ScreenerRow, ScreenerSort } from "@/engine/equity/screener";
import { Missing, Pending, ThinTag } from "./equityParts";
import { ariaSort, openFromRow, PaperButton, rowSurface, SortButton, TABLE_BOX, TABLE_DIGITS, TABLE_HEAD } from "./paperTable";
import { DollarTag } from "./ComparablesTable";
import { SCREENER_COLUMNS, type ScreenerColumn, type ScreenerView } from "./screenerSpec";

const PAGE_SIZE = 50;
const NUMBER = "pl-2.5 last:pr-3";
const NAME = "w-full max-w-0 min-w-24 pl-3 text-left font-normal @min-[40rem]:w-auto @min-[40rem]:min-w-[15.25rem] @min-[62rem]:w-[19%] @min-[62rem]:min-w-0";

/** Las filas llegan filtradas y ordenadas. */
export function ScreenerTable({
  rows,
  sort,
  onSort,
  view,
  isPending,
  openKey,
  onOpen,
}: {
  rows: readonly ScreenerRow[];
  sort: ScreenerSort;
  onSort: (key: ScreenerSort["key"]) => void;
  /** Las columnas que se ven en el celular. */
  view: ScreenerView;
  /** El dato todavía está llegando. */
  isPending: (row: ScreenerRow, key: ScreenerColumn["key"]) => boolean;
  openKey: string | null;
  onOpen: (symbol: string) => void;
}) {
  const [showAll, setShowAll] = useState(false);
  const lastShown = SCREENER_COLUMNS.findLast((c) => c.view === view);
  const columnClass = (c: ScreenerColumn) => (c.view !== view ? "@max-[40rem]:hidden" : c === lastShown ? "@max-[40rem]:pr-3" : "");
  const cell = (row: ScreenerRow, { key, text }: ScreenerColumn) => {
    const { value, why } = row.metrics[key];
    return value !== null ? text(value) : isPending(row, key) ? <Pending /> : <Missing text="—" why={why!} />;
  };
  return (
    <>
      <div className={`macro-scroll ${TABLE_BOX}`}>
        <table className="w-full border-separate border-spacing-0 @min-[62rem]:table-fixed">
          <caption className="sr-only">Acciones y CEDEARs que pasan el filtro, con sus múltiplos, rentabilidad, caja y tamaño</caption>
          <thead>
            <tr>
              <th scope="col" aria-sort={ariaSort(sort.key === "symbol", sort.desc)} className={`${TABLE_HEAD} ${NAME} left-0 z-20 align-bottom`}>
                <SortButton label="Papel" isActive={sort.key === "symbol"} desc={sort.desc} align="left" onSort={() => onSort("symbol")} />
              </th>
              {SCREENER_COLUMNS.map((c) => (
                <th key={c.key} scope="col" title={c.help} aria-sort={ariaSort(sort.key === c.key, sort.desc)} className={`${TABLE_HEAD} ${NUMBER} ${columnClass(c)} z-10 text-right ${c.key === "marketCap" ? "@min-[62rem]:w-[9%]" : ""} align-bottom`}>
                  <SortButton label={c.label} unit={c.unit} isActive={sort.key === c.key} desc={sort.desc} onSort={() => onSort(c.key)} />
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {(showAll ? rows : rows.slice(0, PAGE_SIZE)).map((row) => {
              const { paper, base, key } = row;
              const line = `border-b border-[var(--border-hairline)] py-[0.3125rem] ${rowSurface(key === openKey)} group-focus-within:bg-[var(--surface-hover)]`;
              return (
                <tr key={key} onClick={(e) => openFromRow(e, () => onOpen(paper.symbol))} className="group cursor-pointer">
                  <th scope="row" className={`${line} ${NAME} sticky left-0 z-[1]`}>
                    <span className="flex items-center gap-x-1.5 @max-[40rem]:flex-wrap">
                      <span className="flex @min-[40rem]:w-12 @min-[40rem]:shrink-0">
                        <PaperButton symbol={paper.symbol} />
                      </span>
                      <span
                        title={[paper.name, paper.list === "cedears" ? "CEDEAR" : "acción argentina", paper.sector].filter(Boolean).join(" · ")}
                        className="min-w-0 truncate text-[0.6875rem] leading-tight text-[var(--ink-secondary)] @max-[40rem]:order-last @max-[40rem]:basis-full @min-[40rem]:text-xs"
                      >
                        {paper.name}
                      </span>
                      {paper.list === "stocks" && base === "USD" && <DollarTag />}
                      {paper.isThin && <ThinTag />}
                    </span>
                  </th>
                  {SCREENER_COLUMNS.map((c) => (
                    <td key={c.key} className={`${line} ${NUMBER} ${columnClass(c)} ${TABLE_DIGITS}`}>
                      {cell(row, c)}
                    </td>
                  ))}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {!showAll && rows.length > PAGE_SIZE && (
        <button
          type="button"
          onClick={() => setShowAll(true)}
          className="min-h-10 w-full cursor-pointer rounded-b-xl px-4 text-[0.8125rem] font-medium text-[var(--brand-accent)] hover:bg-[var(--surface-hover)]"
        >
          Mostrar los {rows.length}
        </button>
      )}
    </>
  );
}
