"use client";

import { AgendaTable, auctionGap, inUsd } from "@/components/macro/AgendaTable";
import { OVERVIEW_NUM, OVERVIEW_TH, OverviewCard } from "@/components/macro/overviewParts";
import type { AgendaRow } from "@/engine/macro/agendaRows";
import type { SurpriseRow } from "@/engine/macro/surprise";
import { formatMonthLabel, formatNumberAR } from "@/lib/format";
import { formatMacroValue, signedText } from "@/lib/macro/formatMacro";
import type { MacroCalendar, MacroUnit } from "@/types/macro";

/** Sin la unidad en cada celda: los importes son siempre millones de dólares y lo dice la etiqueta. */
const compact = (value: number, unit: MacroUnit) => (unit === "USD_M" ? formatNumberAR(value, 0) : formatMacroValue(value, unit, { short: true }));

/** Los que entran al lado de la tabla de mercado: alcanzan para un mes. */
const UPCOMING = 14;
/** En la pantalla de mesa, unas tres semanas. Con un aviso de las fuentes van menos, para seguir entrando. */
const UPCOMING_DENSE = 9;
const UPCOMING_DENSE_WITH_ISSUE = 7;
const HEAD = `${OVERVIEW_TH} pl-3 text-right`;
const ROW = "border-b border-[var(--border-hairline)] last:border-b-0";

/** Lo que viene, por fecha, y lo que acaba de salir contra lo que se esperaba. */
export function ReleasesPanel({
  rows,
  latest = null,
  calendar,
  untilISO,
  todayISO,
  issue,
  dense = false,
  className,
  onOpen,
}: {
  rows: readonly AgendaRow[];
  /** null si la comparación con el REM ya está en otra tabla de la pantalla. */
  latest?: readonly SurpriseRow[] | null;
  calendar: MacroCalendar;
  /** Hasta dónde llega la agenda. */
  untilISO: string;
  todayISO: string;
  issue: string | null;
  /** En la pantalla de mesa: renglones más bajos. */
  dense?: boolean;
  className?: string;
  onOpen: () => void;
}) {
  const next = rows.filter((row) => row.main).slice(0, dense ? (issue ? UPCOMING_DENSE_WITH_ISSUE : UPCOMING_DENSE) : UPCOMING);
  return (
    <OverviewCard id="macro-resumen-datos" title="Agenda" note={auctionGap(calendar, untilISO) && "Licitaciones: sin fecha oficial"} issue={issue} onOpen={onOpen} className={className}>
      {next.length === 0 ? (
        <p className="py-3 text-[0.8125rem] text-[var(--ink-secondary)]">No hay nada con fecha para las próximas semanas.</p>
      ) : (
        <AgendaTable rows={next} todayISO={todayISO} size={dense ? "mesa" : "panel"} />
      )}
      {latest && <LatestReleases latest={latest} />}
    </OverviewCard>
  );
}

function LatestReleases({ latest }: { latest: readonly SurpriseRow[] }) {
  return (
    <>
      <h4 className="mb-2 mt-4 text-[0.9375rem] font-semibold leading-snug text-[var(--ink-primary)]">Últimos datos contra el REM</h4>
      {latest.length === 0 ? (
        <p className="py-3 text-[0.8125rem] text-[var(--ink-secondary)]">Faltan datos para comparar.</p>
      ) : (
        <table className="w-full border-collapse">
          <caption className="sr-only">Último dato de cada serie que pronostica el REM y su sorpresa en desvíos</caption>
          <thead>
            <tr className="border-b border-[var(--border-strong)]">
              <th scope="col" className={`${OVERVIEW_TH} text-left`}>
                Dato
              </th>
              <th scope="col" className={HEAD}>
                REM
              </th>
              <th scope="col" className={HEAD}>
                Salió
              </th>
              <th scope="col" className={HEAD}>
                Desvíos
              </th>
            </tr>
          </thead>
          <tbody>
            {latest.map(({ id, label, unit, surprise }) => (
              <tr key={id} className={ROW}>
                <th scope="row" className="py-1.5 text-left text-[0.8125rem] font-normal leading-snug text-[var(--ink-primary)]">
                  {label} <span className="whitespace-nowrap text-xs text-[var(--ink-secondary)]">{formatMonthLabel(surprise.date.slice(0, 7))}{inUsd(unit)}</span>
                </th>
                <td className={`${OVERVIEW_NUM} text-[var(--ink-secondary)]`}>{compact(surprise.expected, unit)}</td>
                <td className={`${OVERVIEW_NUM} font-semibold text-[var(--ink-primary)]`}>{compact(surprise.actual, unit)}</td>
                <td className={`${OVERVIEW_NUM} text-[var(--ink-primary)]`}>
                  {surprise.deviations === null ? "—" : signedText(surprise.deviations, 1)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </>
  );
}
