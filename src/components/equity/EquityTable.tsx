"use client";

import { useState, type MouseEvent, type ReactNode } from "react";
import { ArrowDown, ArrowUp } from "lucide-react";
import type { EquitySort, EquitySortKey } from "@/engine/equity/equityRows";
import { MIN_ELAPSED } from "@/engine/equity/liquidity";
import { EQUITY_PERIODS } from "@/engine/equity/periodReturns";
import { stockListing } from "@/lib/equity/catalog";
import { formatAxisCompact, formatMoney, formatNumberAR, formatPct } from "@/lib/format";
import type { EquityPeriod, EquityRow } from "@/types/equity";
import {
  Missing,
  NOT_TRADED_WHY,
  Pending,
  plural,
  PriceDate,
  priceText,
  ReturnValue,
  ThinTag,
  volumeRatioText,
  type EquitySession,
  type HistoryStatus,
} from "./equityParts";
import { missingCedearFx } from "./ImpliedFxCards";

/** Con 418 CEDEARs, los que siguen casi no operan. */
const PAGE_SIZE = 60;

/** El único retorno que entra en el celular, además del día. */
export type CompactPeriod = Extract<EquityPeriod, "W1" | "M1" | "YTD">;
export const COMPACT_PERIODS: readonly CompactPeriod[] = ["W1", "M1", "YTD"];

type ColumnKey = EquitySortKey | "date";

interface Column {
  key: ColumnKey;
  label: string;
  help: string;
}

const PERIOD_HELP: Record<EquityPeriod, string> = {
  DAY: "Contra el cierre de la rueda anterior",
  W1: "Contra el cierre de hace 5 ruedas",
  M1: "Contra el cierre de hace un mes",
  YTD: "Contra el último cierre del año pasado",
  Y1: "Contra el cierre de hace 12 meses",
};
const isPeriod = (key: ColumnKey): key is EquityPeriod => key in PERIOD_HELP;

const COLUMNS: readonly Column[] = [
  { key: "last", label: "Último $", help: "Último precio operado, en pesos" },
  ...EQUITY_PERIODS.map(({ id, label }) => ({ key: id, label, help: PERIOD_HELP[id] })),
  { key: "turnover", label: "Operado US$", help: "Operado en la rueda, en dólares al CCL" },
  { key: "volumeRatio", label: "Contra lo normal", help: "Lo operado sobre la mediana de sus últimas ruedas, a esta altura de la rueda: 1x es lo de siempre" },
  { key: "spread", label: "Spread", help: "Diferencia entre las puntas de compra y de venta sobre el punto medio" },
  { key: "implied", label: "CCL implícito", help: "Pesos por dólar que surgen de comparar el precio de acá con el de Nueva York, y su diferencia contra el CCL de los bonos" },
  { key: "date", label: "Dato", help: "Hora de la consulta o fecha del precio" },
];

/**
 * El ancho de la tabla manda, no el de la pantalla: el menú lateral le saca lugar. Hasta 40rem van cinco
 * columnas; hasta 62rem, todas dentro de un recuadro que se desplaza; de ahí en más entran enteras.
 */
const BOX =
  "@min-[40rem]:@max-[62rem]:max-h-[calc(100dvh-var(--app-header-height,3rem)-2rem)] @min-[40rem]:@max-[62rem]:overflow-auto";
const HEAD = "sticky top-[var(--app-header-height,3rem)] @min-[40rem]:@max-[62rem]:top-0 border-b border-[var(--border-strong)] bg-[var(--surface-panel)]";
const NAME_WIDTH = "w-full max-w-0 min-w-[5.25rem] @min-[40rem]:w-auto @min-[40rem]:max-w-none";
const NUMBER = "pl-2 @min-[40rem]:pl-3 last:pr-3";

function columnClass(key: ColumnKey, compact: CompactPeriod): string {
  if (key === "last" || key === "DAY" || key === compact) return "";
  // En el celular es la última.
  if (key === "turnover") return "@max-[40rem]:pr-3";
  return key === "Y1" ? "@max-[76rem]:hidden" : "@max-[40rem]:hidden";
}

function TurnoverValue({ row, history }: { row: EquityRow; history: HistoryStatus }) {
  if (row.turnoverUsd === 0 || row.turnoverArs === 0) return <Missing text="no operó" why={NOT_TRADED_WHY} />;
  if (row.turnoverUsd === null) {
    if (history === "loading" || history === "partial") return <Pending />;
    return <Missing why={row.turnoverArs === null ? "Ninguna fuente informa lo operado en la última rueda." : "Falta el CCL para pasarlo a dólares."} />;
  }
  const detail = [
    formatMoney(row.turnoverUsd, "USD", false, 0),
    row.turnoverArs === null ? null : formatMoney(row.turnoverArs, "ARS", false, 0),
    row.operations ? plural(row.operations, "operación", "operaciones") : null,
  ];
  return <span title={detail.filter(Boolean).join(" · ")}>{formatAxisCompact(row.turnoverUsd)}</span>;
}

function VolumeRatioValue({ row, history, session }: { row: EquityRow; history: HistoryStatus; session: EquitySession }) {
  if (row.volumeRatio === null) {
    if (row.normalUsd === null && (history === "loading" || history === "partial")) return <Pending />;
    if (row.normalUsd === null) return <Missing why="Falta historia para saber cuánto opera en una rueda normal." />;
    if (session.isOpen && session.elapsed < MIN_ELAPSED) return <Missing text="es temprano" why="Recién empezó la rueda: compararla con una normal todavía no dice nada." />;
    return <Missing why="Falta lo operado en la última rueda." />;
  }
  const normal = row.normalUsd === null ? "" : `Lo normal son ${formatAxisCompact(row.normalUsd, { prefix: "US$" })} por rueda. `;
  return (
    <span title={`${normal}${session.isOpen ? "Se compara con la parte de la rueda que ya pasó." : "Se compara con una rueda entera."}`}>
      {volumeRatioText(row.volumeRatio)}x
    </span>
  );
}

function SpreadValue({ row, session }: { row: EquityRow; session: EquitySession }) {
  if (row.spreadPct === null) {
    return <Missing why={session.isOpen ? "Falta la punta de compra o la de venta." : "Con el mercado cerrado no hay puntas."} />;
  }
  const quotes = row.bid !== null && row.ask !== null ? `Compra ${priceText(row.bid)}, venta ${priceText(row.ask)}` : undefined;
  return <span title={quotes}>{formatPct(row.spreadPct, 2)}</span>;
}

function ImpliedValue({ row }: { row: EquityRow }) {
  if (!row.implied) {
    if (row.list === "cedears") return <Missing {...missingCedearFx(row.symbol)} />;
    return stockListing(row.symbol)?.adr ? (
      <Missing why="Falta el precio de la acción o el del ADR." />
    ) : (
      <Missing text="sin ADR" why="No cotiza en Nueva York: no da un dólar implícito." />
    );
  }
  const { implied, gapPct, isOff } = row.implied;
  return (
    <span title={isOff ? "Se aparta más de 2% del CCL de los bonos: puede ser un precio viejo o poca liquidez." : undefined}>
      {formatNumberAR(implied, 1)}
      <span className={`block text-[0.6875rem] leading-tight ${isOff ? "text-[var(--signal-warn)]" : "text-[var(--ink-secondary)]"}`}>
        {gapPct === null ? "sin CCL" : formatPct(gapPct, 1, true)}
      </span>
    </span>
  );
}

/** La tabla de los dos paneles, acciones y CEDEARs. Recibe las filas ya filtradas y ordenadas. */
export function EquityTable({
  caption,
  rows,
  sort,
  onSort,
  period,
  history,
  session,
  updatedAt,
  openSymbol,
  onOpen,
  allLabel,
}: {
  caption: string;
  rows: readonly EquityRow[];
  sort: EquitySort;
  onSort: (key: EquitySortKey) => void;
  period: CompactPeriod;
  history: HistoryStatus;
  session: EquitySession;
  updatedAt: string | null;
  openSymbol: string | null;
  onOpen: (symbol: string) => void;
  /** "Mostrar los 418" o "Mostrar las 72". */
  allLabel: (count: number) => string;
}) {
  const [showAll, setShowAll] = useState(false);
  const visible = showAll ? rows : rows.slice(0, PAGE_SIZE);

  const openRow = (event: MouseEvent, symbol: string) => {
    // Quien arrastra para copiar un número no quiere abrir la ficha.
    if (event.detail > 0 && window.getSelection()?.toString()) return;
    onOpen(symbol);
  };

  const cell = (row: EquityRow, key: ColumnKey): ReactNode => {
    if (isPeriod(key)) return <ReturnValue period={key} value={row.returns[key]} history={history} />;
    switch (key) {
      case "last":
        return row.last === null ? <Missing text="sin precio" why="Ninguna fuente trae un precio de este papel." /> : priceText(row.last);
      case "turnover":
        return <TurnoverValue row={row} history={history} />;
      case "volumeRatio":
        return <VolumeRatioValue row={row} history={history} session={session} />;
      case "spread":
        return <SpreadValue row={row} session={session} />;
      case "implied":
        return <ImpliedValue row={row} />;
      case "date":
        return <PriceDate date={row.priceDate} session={session} updatedAt={updatedAt} history={history} />;
      default:
        return null;
    }
  };

  const heading = (key: EquitySortKey, label: string) => {
    const isActive = sort.key === key;
    const Arrow = sort.desc ? ArrowDown : ArrowUp;
    return (
      <button
        type="button"
        onClick={() => onSort(key)}
        className={`inline-flex min-h-10 cursor-pointer items-center gap-1 text-xs font-medium leading-tight hover:text-[var(--ink-primary)] ${
          key === "symbol" ? "flex-row-reverse text-left" : "text-right"
        } ${isActive ? "text-[var(--ink-primary)]" : "text-[var(--ink-secondary)]"}`}
      >
        {isActive && <Arrow aria-hidden className="h-3 w-3 shrink-0" />}
        {label}
      </button>
    );
  };
  const ariaSort = (key: ColumnKey) =>
    key === "date" ? undefined : sort.key !== key ? "none" : sort.desc ? "descending" : "ascending";

  return (
    <>
      <div className={`macro-scroll ${BOX}`}>
        <table className="w-full border-separate border-spacing-0">
          <caption className="sr-only">{caption}</caption>
          <thead>
            <tr>
              <th scope="col" aria-sort={ariaSort("symbol")} className={`${HEAD} ${NAME_WIDTH} left-0 z-20 pl-3 text-left`}>
                {heading("symbol", "Papel")}
              </th>
              {COLUMNS.map(({ key, label, help }) => (
                <th
                  key={key}
                  scope="col"
                  title={help}
                  aria-sort={ariaSort(key)}
                  className={`${HEAD} ${NUMBER} ${columnClass(key, period)} z-10 text-right text-xs font-medium text-[var(--ink-secondary)]`}
                >
                  {key === "date" ? label : heading(key, label)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {visible.map((row) => {
              const isOpen = row.symbol === openSymbol;
              const surface = isOpen ? "bg-[var(--surface-hover)]" : "bg-[var(--surface-panel)] group-hover:bg-[var(--surface-hover)]";
              const line = `border-b border-[var(--border-hairline)] py-[0.3125rem] ${surface}`;
              return (
                <tr key={row.key} onClick={(e) => openRow(e, row.symbol)} className="group cursor-pointer">
                  <th scope="row" className={`${line} ${NAME_WIDTH} sticky left-0 z-[1] pl-3 text-left font-normal`}>
                    <span className="flex items-center gap-1.5">
                      {/* Sin acción propia: el clic, o Enter en el teclado, llega a la fila. */}
                      <button
                        type="button"
                        aria-haspopup="dialog"
                        className="cursor-pointer font-mono text-[0.8125rem] font-bold leading-tight text-[var(--ink-primary)] underline-offset-4 group-hover:underline"
                      >
                        <span className="sr-only">Abrir la ficha de </span>
                        {row.symbol}
                      </button>
                      {row.isThin && <ThinTag />}
                    </span>
                    <span
                      title={row.sector ? `${row.name} · ${row.sector}` : row.name}
                      className="block truncate text-[0.6875rem] leading-tight text-[var(--ink-secondary)] @min-[40rem]:w-40 @min-[66rem]:w-52 @min-[76rem]:w-64"
                    >
                      {row.name}
                    </span>
                  </th>
                  {COLUMNS.map(({ key }) => (
                    <td
                      key={key}
                      className={`${line} ${NUMBER} ${columnClass(key, period)} whitespace-nowrap text-right font-mono text-xs leading-tight tabular-nums text-[var(--ink-primary)] @min-[40rem]:text-[0.8125rem]`}
                    >
                      {cell(row, key)}
                    </td>
                  ))}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {rows.length > visible.length && (
        <button
          type="button"
          onClick={() => setShowAll(true)}
          className="min-h-10 w-full cursor-pointer rounded-b-xl px-4 text-[0.8125rem] font-medium text-[var(--brand-accent)] hover:bg-[var(--surface-hover)]"
        >
          {allLabel(rows.length)}
        </button>
      )}
    </>
  );
}
