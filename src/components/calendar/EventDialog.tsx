"use client";

import { useEffect, useRef } from "react";
import { X } from "lucide-react";
import { CATEGORY_LABEL } from "@/engine/calendar/profiles";
import { CATEGORY_STYLE, FirmnessBadge, ImpactBadge, longDay } from "@/components/calendar/calendarParts";
import { SourceLink } from "@/components/SourceLink";
import { formatDateAR } from "@/lib/format";
import { formatDateTimeAR } from "@/lib/macro/formatMacro";
import type { CalendarChange, CalendarEvent, ImpactAssessment, ImpactLevel } from "@/types/calendar";

const CRITERIA: ReadonlyArray<{ key: keyof ImpactAssessment["scores"]; label: string }> = [
  { key: "operativa", label: "Cambia si se puede operar, liquidar o cobrar" },
  { key: "macro", label: "Peso macroeconómico" },
  { key: "liquidez", label: "Mueve pesos o dólares del mercado" },
  { key: "volatilidad", label: "Puede mover precios" },
  { key: "posiciones", label: "Obliga a decidir sobre las posiciones" },
  { key: "alcance", label: "Cuántos tipos de instrumento toca" },
];

const LEVEL_TEXT: Readonly<Record<ImpactLevel, string>> = { BAJO: "baja", MEDIO: "media", ALTO: "alta", CRITICO: "crítica" };

/** Con hora si se leyó en vivo; solo la fecha si se cargó a mano. */
const when = (iso: string) => (iso.length > 10 ? formatDateTimeAR(iso) : formatDateAR(iso));

function changeText({ kind, from, to }: CalendarChange): string {
  switch (kind) {
    case "FECHA":
      return `Pasó del ${formatDateAR(from!)} al ${formatDateAR(to!)}`;
    case "HORA":
      return `Pasó de las ${from} a las ${to}`;
    case "BAJA":
      return `La fuente dejó de informarla: estaba para el ${formatDateAR(from!)}`;
    case "ALTA":
      return `Apareció para el ${formatDateAR(to!)}`;
  }
}

const LABEL = "text-[0.8125rem] font-medium text-[var(--ink-secondary)]";

function Block({ title, text }: { title: string; text: string | null }) {
  if (!text) return null;
  return (
    <div>
      <h4 className={LABEL}>{title}</h4>
      <p className="mt-0.5 text-sm leading-relaxed text-[var(--ink-primary)]">{text}</p>
    </div>
  );
}

export function EventDialog({ event, onClose, onSelectTicker }: { event: CalendarEvent; onClose: () => void; onSelectTicker: ((ticker: string) => void) | null }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);
  const { icon: Icon, color } = CATEGORY_STYLE[event.category];
  const withYear = (iso: string) => `${longDay(iso)} de ${iso.slice(0, 4)}`;
  const dates = event.endDate ? `${withYear(event.date)} al ${withYear(event.endDate).toLowerCase()}` : withYear(event.date);
  return (
    <dialog
      ref={ref}
      aria-labelledby="evento-titulo"
      onClose={onClose}
      // El fondo es el propio dialog: un clic ahí, y no en el contenido, cierra.
      onClick={(e) => e.target === e.currentTarget && e.currentTarget.close()}
      className="m-auto max-h-[calc(100dvh-2rem)] w-[min(40rem,calc(100vw-2rem))] overflow-y-auto rounded-xl border border-[var(--border-strong)] bg-[var(--surface-elevated)] p-0 text-[var(--ink-primary)] shadow-[var(--shadow-popover)] backdrop:bg-[var(--overlay-scrim)]"
    >
      <div className="p-5">
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0">
            <p className="flex items-center gap-1.5 text-[0.8125rem] text-[var(--ink-secondary)]">
              <Icon aria-hidden className="h-4 w-4" style={{ color }} />
              {CATEGORY_LABEL[event.category]} · {event.subcategory}
            </p>
            <h3 id="evento-titulo" className="mt-1 text-lg font-semibold leading-snug">
              {event.title}
            </h3>
            <p className="mt-1 text-sm">
              {dates}
              {event.time && `, ${event.time} de Buenos Aires`}
              {event.sourceTime && <span className="text-[var(--ink-secondary)]"> ({event.sourceTime})</span>}
            </p>
          </div>
          <button
            type="button"
            onClick={() => ref.current?.close()}
            aria-label="Cerrar"
            className="-mr-1.5 -mt-1.5 flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-lg text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)]"
          >
            <X aria-hidden className="h-4 w-4" />
          </button>
        </div>
        <div className="mt-3 flex flex-wrap gap-1.5">
          <FirmnessBadge event={event} always />
          <ImpactBadge level={event.impact.level} />
        </div>
        {event.confirmationNote && <p className="mt-2 text-[0.8125rem] leading-snug text-[var(--ink-secondary)]">{event.confirmationNote}</p>}

        <div className="mt-4 grid gap-4">
          <Block title="Qué es" text={event.description} />
          <Block title="Qué cambia para operar" text={event.operational ?? "Nada: no toca la rueda ni la liquidación."} />
          <Block title="Por qué puede mover precios" text={event.relevance} />
          {event.facts && event.facts.length > 0 && (
            <dl className="grid grid-cols-[minmax(0,auto)_minmax(0,1fr)] gap-x-4 gap-y-1.5 text-sm">
              {event.facts.map(({ label, value }) => (
                <div key={label} className="contents">
                  <dt className="text-[var(--ink-secondary)]">{label}</dt>
                  <dd>{value}</dd>
                </div>
              ))}
            </dl>
          )}
          <div>
            <h4 className={LABEL}>Instrumentos y mercados</h4>
            <p className="mt-0.5 text-sm">
              {event.instruments.join(", ")}. {event.markets.join(", ")}.
            </p>
            {onSelectTicker && event.tickers && (
              <div className="mt-2 flex flex-wrap gap-1.5">
                {event.tickers.map((ticker) => (
                  <button
                    key={ticker}
                    type="button"
                    onClick={() => onSelectTicker(ticker)}
                    className="min-h-8 cursor-pointer rounded-md border border-[var(--border-strong)] px-2 font-mono text-xs hover:bg-[var(--surface-hover)]"
                  >
                    {ticker}
                  </button>
                ))}
              </div>
            )}
          </div>
          <details className="text-sm">
            <summary className="cursor-pointer text-[0.8125rem] text-[var(--ink-secondary)]">
              Por qué es de importancia {LEVEL_TEXT[event.impact.level]}: {event.impact.total} de 18 puntos
            </summary>
            <dl className="mt-2 grid grid-cols-[1fr_auto] gap-x-4 gap-y-1">
              {CRITERIA.map(({ key, label }) => (
                <div key={key} className="contents">
                  <dt className="text-[var(--ink-secondary)]">{label}</dt>
                  <dd className="font-mono tabular-nums">{event.impact.scores[key]} de 3</dd>
                </div>
              ))}
            </dl>
            <p className="mt-2 text-[0.8125rem] leading-snug text-[var(--ink-secondary)]">
              Es un puntaje propio, igual para todos los eventos del mismo tipo. Ordena qué mirar primero y no anticipa para dónde se mueve el precio.
            </p>
          </details>
          {event.history.length > 0 && (
            <div>
              <h4 className={LABEL}>Cambios</h4>
              <ul className="mt-0.5 grid gap-1 text-sm">
                {event.history.toReversed().map((change, i) => (
                  <li key={i}>
                    {changeText(change)} <span className="text-[var(--ink-secondary)]">({change.sourceUrl ? <SourceLink name={when(change.seenAt)} url={change.sourceUrl} /> : when(change.seenAt)})</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
          <p className="border-t border-[var(--border-hairline)] pt-3 text-[0.8125rem] leading-snug text-[var(--ink-secondary)]">
            Organismo: {event.org}. Fuente: <SourceLink {...event.source} />. Consultada: {when(event.checkedAt)}.
          </p>
        </div>
      </div>
    </dialog>
  );
}
