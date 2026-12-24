"use client";

import marketDays from "@/data/calendar/market_days.json";
import { SourceLink } from "@/components/calendar/calendarParts";
import { formatDateAR } from "@/lib/format";
import { formatDateTimeAR } from "@/lib/macro/formatMacro";
import type { SourceStatus } from "@/types/calendar";

const when = (iso: string) => (iso.length > 10 ? formatDateTimeAR(iso) : formatDateAR(iso));

function stateOf({ mode, ok }: SourceStatus): { label: string; color: string } {
  if (mode === "manual") return { label: "Se carga a mano", color: "var(--data-series-2)" };
  if (mode === "regla") return { label: "Se calcula", color: "var(--ink-muted)" };
  return ok ? { label: "Se lee sola", color: "var(--signal-pos)" } : { label: "No respondió", color: "var(--signal-warn)" };
}

/** De dónde sale cada parte, hasta qué fecha llega y si hoy se pudo leer. */
export function SourcesPanel({ sources, tracking }: { sources: readonly SourceStatus[]; tracking: boolean }) {
  return (
    <div className="grid gap-5 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
      <div className="min-w-0">
        <h3 className="text-[0.9375rem] font-semibold text-[var(--ink-primary)]">De dónde sale cada fecha</h3>
        <ul className="mt-1 divide-y divide-[var(--border-hairline)]">
          {sources.map((s) => {
            const state = stateOf(s);
            return (
              <li key={s.id} className="grid gap-x-4 py-2 text-[0.8125rem] leading-snug sm:grid-cols-[minmax(0,1fr)_9rem]">
                <div>
                  <p className="text-[var(--ink-primary)]">
                    <SourceLink name={s.name} url={s.url} />
                  </p>
                  <p className="text-[var(--ink-secondary)]">{s.note}</p>
                </div>
                <div className="text-[var(--ink-secondary)]">
                  <p className="flex items-center gap-1.5 text-[var(--ink-primary)]">
                    <span aria-hidden className="h-2 w-2 rounded-full" style={{ backgroundColor: state.color }} />
                    {state.label}
                  </p>
                  <p>Consultada: {when(s.checkedAt)}</p>
                  {s.until && <p>Llega al {formatDateAR(s.until)}</p>}
                </div>
              </li>
            );
          })}
        </ul>
        <p className="mt-2 text-[0.8125rem] leading-snug text-[var(--ink-secondary)]">
          {tracking
            ? "Cada lectura se compara con la anterior: los cambios de fecha, de hora y las bajas quedan en la ficha del evento."
            : "Todavía no hay una lectura anterior guardada: los cambios se detectan desde la próxima."}
        </p>
      </div>
      <div className="min-w-0">
        <h3 className="text-[0.9375rem] font-semibold text-[var(--ink-primary)]">Horarios de BYMA</h3>
        <dl className="mt-1 divide-y divide-[var(--border-hairline)] text-[0.8125rem]">
          {(marketDays.hours.rows as Array<[string, string]>).map(([what, hours]) => (
            <div key={what} className="flex justify-between gap-4 py-1.5">
              <dt className="text-[var(--ink-secondary)]">{what}</dt>
              <dd className="text-right text-[var(--ink-primary)]">{hours}</dd>
            </div>
          ))}
        </dl>
        <p className="mt-2 text-[0.8125rem] text-[var(--ink-secondary)]">
          <SourceLink {...marketDays.hours.source} />
        </p>
      </div>
    </div>
  );
}
