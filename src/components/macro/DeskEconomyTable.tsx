"use client";

import { MarksNote, ROW_NAME, rowClass, RowDate, RowName, type DeskTableProps } from "@/components/macro/deskParts";
import { openUnlessSelecting, OVERVIEW_NUM, OVERVIEW_TH, OverviewCard } from "@/components/macro/overviewParts";
import { Sparkline } from "@/components/macro/parts";
import type { EconomyRow } from "@/engine/macro/desk";

const LINE_MONTHS = 24;
const WIDE = "hidden @min-[40rem]:table-cell";
const HEAD = `${OVERVIEW_TH} pl-3 text-right`;

/** Los datos mensuales: el último contra el REM, contra el mes anterior y contra un año antes. */
export function DeskEconomyTable({ rows, className, ...table }: DeskTableProps & { rows: readonly EconomyRow[] }) {
  return (
    <OverviewCard id="macro-mesa-economia" title="Economía" className={`@container ${className ?? ""}`}>
      <table className="w-full border-collapse">
        <caption className="sr-only">Inflación, actividad y comercio exterior: último dato, lo que esperaba el REM y datos anteriores</caption>
        <thead>
          <tr className="border-b border-[var(--border-strong)]">
            <th scope="col" className={OVERVIEW_TH}>
              <span className="sr-only">Dato</span>
            </th>
            <th scope="col" className={HEAD}>
              Último
            </th>
            <th scope="col" className={HEAD}>
              REM
            </th>
            <th scope="col" className={HEAD}>
              Desvíos
            </th>
            <th scope="col" className={`${HEAD} ${WIDE}`}>
              Mes anterior
            </th>
            <th scope="col" className={`${HEAD} ${WIDE}`}>
              Un año antes
            </th>
            <th scope="col" className={`${OVERVIEW_TH} pl-4 text-center ${WIDE}`}>
              24 meses
            </th>
            <th scope="col" className={`${HEAD} ${WIDE}`}>
              Mes
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            const when = <RowDate when={row.when} delayed={row.delayed} />;
            const muted = `${OVERVIEW_NUM} text-[var(--ink-secondary)]`;
            return (
              <tr key={row.id} onClick={openUnlessSelecting(() => table.onSelect(row.id))} className={rowClass(row.id, table)}>
                <th scope="row" className={`${ROW_NAME} @min-[40rem]:whitespace-nowrap`}>
                  <RowName row={row} note={row.note} {...table} />
                  <span className="block text-xs leading-snug text-[var(--ink-secondary)] @min-[40rem]:hidden">{when}</span>
                </th>
                <td className={`${OVERVIEW_NUM} font-semibold text-[var(--ink-primary)]`}>{row.value ?? "—"}</td>
                <td className={muted}>{row.expected ?? "—"}</td>
                <td className={muted}>{row.deviations ?? "—"}</td>
                <td className={`${muted} ${WIDE}`}>{row.previous ?? "—"}</td>
                <td className={`${muted} ${WIDE}`}>{row.yearAgo ?? "—"}</td>
                <td className={`pl-4 ${WIDE}`}>
                  <Sparkline points={row.points.slice(-LINE_MONTHS)} className="h-5 w-20" />
                </td>
                <td className={`whitespace-nowrap pl-3 pr-1 text-right text-xs text-[var(--ink-secondary)] ${WIDE}`}>{when}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <p className="pt-1.5 text-xs leading-snug text-[var(--ink-secondary)] empty:hidden">
        <MarksNote rows={rows} arrivedAt={table.arrivedAt} />
      </p>
    </OverviewCard>
  );
}
