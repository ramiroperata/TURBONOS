"use client";

import { Fragment } from "react";
import { MarksNote, ROW_NAME, rowClass, RowDate, RowName, type DeskTableProps } from "@/components/macro/deskParts";
import { Move } from "@/components/macro/MarketTable";
import { openUnlessSelecting, OVERVIEW_NUM, OVERVIEW_TH, OverviewCard } from "@/components/macro/overviewParts";
import { Sparkline } from "@/components/macro/parts";
import type { DeskMarketRow } from "@/engine/macro/desk";
import { lastYear, MOVE_SESSIONS, type MoveSessions } from "@/engine/macro/overview";

const MOVE_HEADERS: Record<MoveSessions, string> = { 1: "Rueda", 5: "5 ruedas", 20: "20 ruedas" };
const MOVE_CLASS: Record<MoveSessions, string> = { 1: "", 5: "hidden @xl:table-cell", 20: "" };
/** Sin lugar para la línea quedan el nivel y los cambios, con la fecha debajo del nombre. */
const WIDE = "hidden @min-[40rem]:table-cell";
const EDGE = `pl-3 text-right font-mono text-xs tabular-nums whitespace-nowrap text-[var(--ink-secondary)] ${WIDE}`;

/** Los mercados de la pantalla de mesa. Los números son los del monitoreo general. */
export function DeskMarketTable({ rows, className, ...table }: DeskTableProps & { rows: readonly DeskMarketRow[] }) {
  return (
    <OverviewCard
      id="macro-mesa-mercado"
      title="Mercado"
      note={
        <>
          Elegí un renglón para ver su gráfico<span className="hidden xl:inline"> (↑ ↓)</span>
        </>
      }
      className={`@container ${className ?? ""}`}
    >
      <table className="w-full border-collapse min-[110rem]:grow">
        <caption className="sr-only">Dólar, tasas, riesgo país, reservas y bancos, con sus cambios y su recorrido de 12 meses</caption>
        <thead>
          <tr className="border-b border-[var(--border-strong)]">
            <th scope="col" className={OVERVIEW_TH}>
              <span className="sr-only">Indicador</span>
            </th>
            <th scope="col" className={`${OVERVIEW_TH} pl-3 text-right`}>
              Último
            </th>
            {MOVE_SESSIONS.map((sessions) => (
              <th key={sessions} scope="col" className={`${OVERVIEW_TH} whitespace-nowrap pl-3 text-right ${MOVE_CLASS[sessions]}`}>
                {MOVE_HEADERS[sessions]}
              </th>
            ))}
            <th scope="col" className={`${OVERVIEW_TH} pl-3 text-right ${WIDE}`}>
              Mín.
            </th>
            <th scope="col" className={`${OVERVIEW_TH} pl-2.5 text-center ${WIDE}`}>
              12 meses
            </th>
            <th scope="col" className={`${OVERVIEW_TH} pl-2 text-left ${WIDE}`}>
              Máx.
            </th>
            <th scope="col" className={`${OVERVIEW_TH} pl-3 text-right ${WIDE}`}>
              Fecha
            </th>
          </tr>
        </thead>
        <tbody>
          {[...new Set(rows.map((r) => r.group))].map((group) => (
            <Fragment key={group}>
              <tr>
                <th scope="colgroup" colSpan={9} className="pb-0.5 pt-1.5 text-left text-xs font-medium text-[var(--ink-secondary)]">
                  {group}
                </th>
              </tr>
              {rows
                .filter((r) => r.group === group)
                .map((row) => (
                  <Row key={row.id} row={row} {...table} />
                ))}
            </Fragment>
          ))}
        </tbody>
      </table>
      <p className="mt-auto pt-2 text-xs leading-snug text-[var(--ink-secondary)]">
        <span className="rounded bg-[var(--brand-soft)] px-1 py-0.5 text-[var(--ink-primary)]">Resaltado</span> Más grande que el 95% de los movimientos de 12
        meses. <MarksNote rows={rows} arrivedAt={table.arrivedAt} />
        {rows.some((r) => r.ahead) && "≈ Estimado en vivo. "}
        MEP, CCL y canje con AL30. Compras: cada columna suma lo de esas ruedas. Fuentes: BCRA, Data912, IOL y ArgentinaDatos.
      </p>
    </OverviewCard>
  );
}

function Row({ row, ...table }: { row: DeskMarketRow } & Omit<DeskTableProps, "className">) {
  return (
    <tr onClick={openUnlessSelecting(() => table.onSelect(row.id))} className={rowClass(row.id, table)}>
      <th scope="row" className={`${ROW_NAME} @min-[40rem]:whitespace-nowrap`}>
        <RowName row={row} note={row.note} {...table} />
        <span className="block text-xs leading-snug text-[var(--ink-secondary)] @min-[40rem]:hidden">
          <RowDate when={row.when} delayed={row.delayed} />
        </span>
      </th>
      <td className={`${OVERVIEW_NUM} font-semibold text-[var(--ink-primary)]`}>{row.value ?? "—"}</td>
      {MOVE_SESSIONS.map((sessions) => (
        <td key={sessions} className={`${OVERVIEW_NUM} ${MOVE_CLASS[sessions]}`}>
          <Move move={row.moves[sessions]} />
        </td>
      ))}
      <td className={EDGE}>{row.range?.min ?? ""}</td>
      <td className={`pl-2.5 ${WIDE}`}>
        <Sparkline points={lastYear(row.points)} className="h-5 w-14" />
      </td>
      <td className={`${EDGE} !pl-2 !text-left`}>{row.range?.max ?? ""}</td>
      <td className={`whitespace-nowrap pl-3 pr-1 text-right text-xs text-[var(--ink-secondary)] ${WIDE}`}>
        <RowDate when={row.when} delayed={row.delayed} />
      </td>
    </tr>
  );
}
