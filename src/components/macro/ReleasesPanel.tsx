"use client";

import { dayName, periodLabel } from "@/components/macro/AgendaCard";
import { OVERVIEW_NUM, OVERVIEW_TH, OverviewCard } from "@/components/macro/overviewParts";
import type { AgendaFigure, AgendaItem } from "@/engine/macro/agenda";
import type { SurpriseRow } from "@/engine/macro/surprise";
import { formatMonthLabel, formatNumberAR } from "@/lib/format";
import { formatDayMonth, formatMacroValue, signedText } from "@/lib/macro/formatMacro";
import type { MacroUnit } from "@/types/macro";

/** Sin la unidad en cada celda: los importes son siempre millones de dólares y lo dice la etiqueta. */
const compact = (value: number, unit: MacroUnit) => (unit === "USD_M" ? formatNumberAR(value, 0) : formatMacroValue(value, unit, { short: true }));
const showFigure = (figure: AgendaFigure | null) => (figure ? compact(figure.value, figure.unit) : "—");
const inUsd = (unit: MacroUnit | undefined) => (unit === "USD_M" ? ", US$ M" : "");

const UPCOMING = 5;
const HEAD = `${OVERVIEW_TH} pl-3 text-right`;
const ROW = "border-b border-[var(--border-hairline)] last:border-b-0";

/** Lo que sale y lo que acaba de salir, contra lo que se esperaba. */
export function ReleasesPanel({
  items,
  latest = null,
  todayISO,
  issue,
  dense = false,
  className,
  onOpen,
}: {
  items: readonly AgendaItem[];
  /** null si la comparación con el REM ya está en otra tabla de la pantalla. */
  latest?: readonly SurpriseRow[] | null;
  todayISO: string;
  issue: string | null;
  /** En la pantalla de mesa: renglones más bajos. */
  dense?: boolean;
  className?: string;
  onOpen: () => void;
}) {
  const pad = dense ? "py-0.5" : "py-1.5";
  const next = items.filter((item) => item.def.main).slice(0, UPCOMING);
  return (
    <OverviewCard id="macro-resumen-datos" title="Próximos datos" issue={issue} onOpen={onOpen} className={className}>
      {next.length === 0 ? (
        <p className="py-3 text-[0.8125rem] text-[var(--ink-secondary)]">No hay fechas anunciadas para las próximas semanas.</p>
      ) : (
        <table className="w-full border-collapse">
          <caption className="sr-only">Próximas publicaciones y lo que se espera</caption>
          <thead>
            <tr className="border-b border-[var(--border-strong)]">
              <th scope="col" className={`${OVERVIEW_TH} text-left`}>
                Fecha
              </th>
              <th scope="col" className={`${OVERVIEW_TH} pl-3 text-left`}>
                Dato
              </th>
              <th scope="col" className={HEAD}>
                REM
              </th>
              <th scope="col" className={HEAD}>
                Bonos
              </th>
            </tr>
          </thead>
          <tbody>
            {next.map((item) => (
              <tr key={`${item.event.release}-${item.event.period}`} className={ROW}>
                <td className={`${pad} whitespace-nowrap align-top text-[0.8125rem] text-[var(--ink-primary)]`}>
                  {item.event.date === todayISO ? <strong className="font-semibold">Hoy</strong> : `${dayName(item.event.date)} ${formatDayMonth(item.event.date)}`}
                  <span className="block text-xs text-[var(--ink-secondary)]">{item.event.time ? `${item.event.time} h` : "Sin hora"}</span>
                </td>
                <th scope="row" className={`${pad} pl-3 text-left align-top text-[0.8125rem] font-normal leading-snug text-[var(--ink-primary)]`}>
                  {item.def.label}
                  <span className="block text-xs text-[var(--ink-secondary)]">
                    {periodLabel(item)}
                    {inUsd((item.previous ?? item.expected)?.unit)}
                    {item.actual ? `. Ya salió: ${showFigure(item.actual)}` : item.previous ? `. Anterior: ${showFigure(item.previous)}` : ""}
                  </span>
                </th>
                <td className={`${OVERVIEW_NUM} align-top ${pad} text-[var(--ink-primary)]`}>{showFigure(item.expected)}</td>
                <td className={`${OVERVIEW_NUM} align-top ${pad} text-[var(--ink-primary)]`}>{showFigure(item.market)}</td>
              </tr>
            ))}
          </tbody>
        </table>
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
