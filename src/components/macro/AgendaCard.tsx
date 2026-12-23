"use client";

import { useState } from "react";
import { format, parseISO } from "date-fns";
import { es } from "date-fns/locale";
import { DataTable, EmptyChart, MacroCard, type DataColumn } from "@/components/macro/parts";
import { CALENDAR_PAGES, indecCalendarUrl } from "@/data/macro/releases";
import type { AgendaFigure, AgendaItem } from "@/engine/macro/agenda";
import { formatDateAR, formatMonthLabel } from "@/lib/format";
import { formatDayMonth, formatMacroValue } from "@/lib/macro/formatMacro";
import type { MacroCalendar } from "@/types/macro";

export const dayName = (dateISO: string) => format(parseISO(dateISO), "EEE", { locale: es }).replace(".", "");

const ORDINALS = ["Primer", "Segundo", "Tercer", "Cuarto"];

/** "Dic 26", "Tercer trimestre de 2026" o "Segundo semestre de 2026". */
export function periodLabel({ event, def }: AgendaItem): string {
  if (def.covers === 1) return formatMonthLabel(event.period);
  const order = Number(event.period.slice(5, 7)) / def.covers;
  return `${ORDINALS[order - 1]} ${def.covers === 3 ? "trimestre" : "semestre"} de ${event.period.slice(0, 4)}`;
}

const show = (figure: AgendaFigure | null) => (figure ? formatMacroValue(figure.value, figure.unit, { short: true }) : "—");

const COLUMNS: ReadonlyArray<DataColumn<AgendaItem & { isToday: boolean }>> = [
  {
    key: "fecha",
    header: "Fecha",
    align: "left",
    className: "whitespace-nowrap",
    cell: ({ event, isToday }) => (
      <>
        <span className={isToday ? "font-semibold" : undefined}>{isToday ? "Hoy" : `${dayName(event.date)} ${formatDayMonth(event.date)}`}</span>
        <span className="block text-xs text-[var(--ink-secondary)]">{event.time ? `${event.time} h` : "Sin hora"}</span>
      </>
    ),
  },
  {
    key: "dato",
    header: "Dato",
    align: "left",
    className: "w-full",
    cell: (item) => (
      // La tabla pone las celdas de números en monoespaciada: ésta es texto.
      <span className="font-sans">
        {item.def.label}
        <span className="block text-xs text-[var(--ink-secondary)]">
          {item.def.org} · {periodLabel(item)}
        </span>
        {item.actual && <span className="block text-xs font-medium">Ya salió: {show(item.actual)}</span>}
      </span>
    ),
  },
  { key: "anterior", header: "Anterior", className: "hidden whitespace-nowrap @xl:table-cell", cell: ({ previous }) => show(previous) },
  { key: "rem", header: "REM", className: "whitespace-nowrap", cell: ({ expected }) => show(expected) },
  { key: "bonos", header: "Bonos", className: "whitespace-nowrap", cell: ({ market }) => show(market) },
];

export function AgendaCard({
  items,
  calendar,
  todayISO,
  untilISO,
  className,
}: {
  items: readonly AgendaItem[];
  calendar: MacroCalendar;
  todayISO: string;
  /** Hasta dónde llega la lista. */
  untilISO: string;
  className?: string;
}) {
  const [showAll, setShowAll] = useState(false);
  const others = items.filter((item) => !item.def.main).length;
  const rows = items.filter((item) => showAll || item.def.main).map((item) => ({ ...item, isToday: item.event.date === todayISO }));
  const bcraUntil = calendar.coverage.bcra;
  return (
    <MacroCard
      id="macro-agenda"
      title="Qué sale y qué se espera"
      note="Hora de Buenos Aires. REM es la mediana de la última encuesta; Bonos, la inflación que descuentan los precios."
      issue={calendar.live ? null : `No se pudo leer algún calendario oficial. Donde falta, van las fechas guardadas el ${formatDateAR(calendar.savedOn)}.`}
      className={className}
    >
      {rows.length === 0 ? (
        <EmptyChart text="No hay fechas anunciadas para las próximas semanas." />
      ) : (
        <DataTable
          caption="Próximas publicaciones del INDEC y del BCRA"
          rows={rows}
          rowKey={({ event }) => `${event.release}-${event.period}`}
          columns={COLUMNS}
        />
      )}
      {others > 0 && (
        <button
          type="button"
          onClick={() => setShowAll((v) => !v)}
          className="mt-2 inline-flex min-h-8 cursor-pointer items-center self-start text-[13px] text-[var(--ink-secondary)] underline decoration-[var(--border-strong)] underline-offset-4 hover:text-[var(--ink-primary)]"
        >
          {showAll ? "Ver sólo los principales" : `Ver ${others} más: salarios, industria, mayoristas y otros`}
        </button>
      )}
      <p className="mt-auto pt-3 text-[13px] leading-snug text-[var(--ink-secondary)]">
        En la balanza comercial, el REM es la mediana de exportaciones menos la de importaciones.
        {bcraUntil !== null && bcraUntil < untilISO && ` El BCRA todavía no anunció sus fechas después del ${formatDateAR(bcraUntil)}, tampoco la del próximo REM.`}{" "}
        Fechas del{" "}
        <a href={indecCalendarUrl(untilISO.slice(0, 7))} target="_blank" rel="noreferrer" className={LINK}>
          INDEC
        </a>{" "}
        y del{" "}
        <a href={CALENDAR_PAGES.bcra} target="_blank" rel="noreferrer" className={LINK}>
          BCRA
        </a>
        .
      </p>
    </MacroCard>
  );
}

const LINK = "underline decoration-[var(--border-strong)] underline-offset-4 hover:text-[var(--ink-primary)]";
