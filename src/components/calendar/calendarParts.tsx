"use client";

import type { ReactNode } from "react";
import { format, parseISO } from "date-fns";
import { es } from "date-fns/locale";
import { Banknote, Building2, CalendarOff, ChartNoAxesColumn, Gavel, Globe, Hourglass, Scale, type LucideIcon } from "lucide-react";
import { CATEGORY_LABEL } from "@/engine/calendar/profiles";
import { isRescheduled } from "@/engine/calendar/tracking";
import type { CalendarCategory, CalendarEvent, DayStatusKind, ImpactLevel, Venue, VenueState } from "@/types/calendar";

export const CATEGORY_STYLE: Readonly<Record<CalendarCategory, { icon: LucideIcon; color: string }>> = {
  MERCADO: { icon: CalendarOff, color: "var(--signal-warn)" },
  TESORO: { icon: Gavel, color: "var(--data-series-1)" },
  MACRO: { icon: ChartNoAxesColumn, color: "var(--data-series-2)" },
  PAGOS: { icon: Banknote, color: "var(--signal-pos)" },
  DERIVADOS: { icon: Hourglass, color: "var(--data-series-5)" },
  REGULACION: { icon: Scale, color: "var(--data-series-4)" },
  INTERNACIONAL: { icon: Globe, color: "var(--data-bopreal)" },
  CORPORATIVO: { icon: Building2, color: "var(--data-series-3)" },
};

export const IMPACT_LABEL: Readonly<Record<ImpactLevel, string>> = { BAJO: "Baja", MEDIO: "Media", ALTO: "Alta", CRITICO: "Crítica" };
const IMPACT_CLASS: Readonly<Record<ImpactLevel, string>> = {
  BAJO: "text-[var(--ink-secondary)]",
  MEDIO: "bg-[var(--surface-muted)] text-[var(--ink-primary)]",
  ALTO: "bg-[var(--signal-warn-soft)] text-[var(--signal-warn)]",
  CRITICO: "bg-[var(--signal-neg-soft)] text-[var(--signal-neg)]",
};

export const CONFIRMATION_LABEL = {
  CONFIRMADO: "Confirmado",
  TENTATIVO: "Tentativo",
  ESTIMADO: "Estimado",
  CANCELADO: "Cancelado",
  MODIFICADO: "Fecha modificada",
} as const;

export const STATUS_LABEL: Readonly<Record<DayStatusKind, string>> = {
  SIN_RUEDA: "Sin rueda",
  RUEDA_SIN_LIQUIDACION: "Rueda sin liquidación",
  NORMAL: "Rueda y liquidación normales",
  HORARIO_ESPECIAL: "Horario especial",
  PENDIENTE: "Pendiente de confirmación",
  FIN_DE_SEMANA: "Fin de semana",
};
/** El color nunca va solo: siempre lo acompaña el nombre del estado o su abreviatura. */
export const STATUS_COLOR: Readonly<Record<DayStatusKind, string>> = {
  SIN_RUEDA: "var(--signal-neg)",
  RUEDA_SIN_LIQUIDACION: "var(--signal-warn)",
  NORMAL: "var(--signal-pos)",
  HORARIO_ESPECIAL: "var(--data-series-2)",
  PENDIENTE: "var(--data-series-5)",
  FIN_DE_SEMANA: "var(--ink-muted)",
};
export const STATUS_SHORT: Readonly<Record<DayStatusKind, string>> = {
  SIN_RUEDA: "Sin rueda",
  RUEDA_SIN_LIQUIDACION: "Sin liquidación",
  NORMAL: "",
  HORARIO_ESPECIAL: "Horario especial",
  PENDIENTE: "A confirmar",
  FIN_DE_SEMANA: "",
};

export const VENUE_LABEL: Readonly<Record<Venue, string>> = {
  BYMA_RUEDA: "Rueda de BYMA",
  BYMA_LIQUIDACION: "Liquidación de BYMA",
  CAJA: "Caja de Valores",
  BANCOS: "Bancos",
  A3: "A3 Mercados",
  CABLE: "Dólar cable",
};
export const VENUE_STATE: Readonly<Record<VenueState, { label: string; color: string }>> = {
  ABIERTO: { label: "Normal", color: "var(--signal-pos)" },
  REDUCIDO: { label: "Horario reducido", color: "var(--signal-warn)" },
  CERRADO: { label: "Cerrado", color: "var(--signal-neg)" },
  PENDIENTE: { label: "Sin confirmar", color: "var(--data-series-5)" },
};

const cap = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
/** "Jueves 24 de diciembre" */
export const longDay = (iso: string) => cap(format(parseISO(iso), "EEEE d 'de' MMMM", { locale: es }));
/** "jue 24/12" */
export const shortDay = (iso: string) => format(parseISO(iso), "EEE dd/MM", { locale: es }).replace(".", "");
export const monthTitle = (iso: string) => cap(format(parseISO(iso), "MMMM yyyy", { locale: es }));
export const monthName = (iso: string) => cap(format(parseISO(iso), "MMMM", { locale: es }));

const BADGE = "inline-flex shrink-0 items-center whitespace-nowrap rounded px-1.5 py-0.5 text-xs font-medium leading-none";

export function ImpactBadge({ level }: { level: ImpactLevel }) {
  return (
    <span className={`${BADGE} ${IMPACT_CLASS[level]}`}>
      <span className="sr-only">Importancia: </span>
      {IMPACT_LABEL[level]}
    </span>
  );
}

/** Solo lo que no está firme: si no dice nada, la fecha está confirmada. */
export function FirmnessBadge({ event, always = false }: { event: CalendarEvent; always?: boolean }) {
  const moved = isRescheduled(event);
  return (
    <>
      {moved && <span className={`${BADGE} border border-[var(--signal-warn)] text-[var(--signal-warn)]`}>{CONFIRMATION_LABEL.MODIFICADO}</span>}
      {(always || event.confirmation !== "CONFIRMADO") && (
        <span
          className={`${BADGE} border ${
            event.confirmation === "CANCELADO"
              ? "border-[var(--signal-neg)] text-[var(--signal-neg)]"
              : event.confirmation === "CONFIRMADO"
                ? "border-[var(--signal-pos)] text-[var(--signal-pos)]"
                : "border-dashed border-[var(--border-strong)] text-[var(--ink-secondary)]"
          }`}
        >
          {CONFIRMATION_LABEL[event.confirmation]}
        </span>
      )}
    </>
  );
}

export function EventRow({ event, onOpen }: { event: CalendarEvent; onOpen: (id: string) => void }) {
  const { icon: Icon, color } = CATEGORY_STYLE[event.category];
  return (
    <button
      type="button"
      onClick={() => onOpen(event.id)}
      className="flex w-full cursor-pointer flex-wrap items-start gap-x-3 gap-y-1 rounded-lg px-2 py-2 sm:flex-nowrap text-left transition-colors hover:bg-[var(--surface-hover)]"
    >
      <span className="w-11 shrink-0 pt-px font-mono text-[0.8125rem] tabular-nums text-[var(--ink-secondary)]">{event.time ?? "—"}</span>
      <Icon aria-hidden className="mt-0.5 h-4 w-4 shrink-0" style={{ color }} />
      <span className="min-w-0 flex-1">
        <span className={`block text-sm leading-snug text-[var(--ink-primary)] ${event.confirmation === "CANCELADO" ? "line-through" : ""}`}>{event.title}</span>
        <span className="block text-[0.8125rem] leading-snug text-[var(--ink-secondary)]">
          {CATEGORY_LABEL[event.category]} · {event.org}
          {event.endDate ? ` · hasta el ${shortDay(event.endDate)}` : ""}
        </span>
      </span>
      <span className="flex w-full flex-wrap gap-1.5 pl-[5.25rem] sm:w-auto sm:shrink-0 sm:justify-end sm:pl-0 sm:pt-0.5">
        <FirmnessBadge event={event} />
        <ImpactBadge level={event.impact.level} />
      </span>
    </button>
  );
}

export function Panel({ className = "", children }: { className?: string; children: ReactNode }) {
  return <section className={`min-w-0 rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-panel)] p-4 shadow-[var(--shadow-card)] ${className}`}>{children}</section>;
}

export function SourceLink({ name, url }: { name: string; url: string | null }) {
  if (!url) return <>{name}</>;
  return (
    <a href={url} target="_blank" rel="noreferrer" className="underline decoration-[var(--border-strong)] underline-offset-4 hover:text-[var(--ink-primary)]">
      {name}
    </a>
  );
}
