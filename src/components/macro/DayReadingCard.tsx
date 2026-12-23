"use client";

import { RefreshCw } from "lucide-react";
import { SourceIssue, Sparkline } from "@/components/macro/parts";
import type { SeriesStatus } from "@/engine/macro/boardStatus";
import type { DayReading, DayState, DayStateId, ReadingTone } from "@/engine/macro/dayReading";
import { formatDateTimeAR, formatDayMonth } from "@/lib/macro/formatMacro";

const TONE_DOT: Record<ReadingTone, string> = {
  pos: "bg-[var(--signal-pos)]",
  neutral: "bg-[var(--ink-secondary)]",
  warn: "bg-[var(--signal-warn)]",
  neg: "bg-[var(--signal-neg)]",
};

/** Tarjeta que explica cada estado. */
const STATE_SECTION: Record<DayStateId, string> = {
  techo: "macro-bandas",
  compras: "macro-compras",
  reservas: "macro-puente",
  repo: "macro-pesos",
  tasa: "macro-pesos",
  riesgo: "macro-riesgo",
};

export function DayReadingCard({
  reading,
  statuses,
  updatedAt,
  isLoading,
  error,
  issue,
  onRefresh,
  onGoTo,
}: {
  reading: DayReading;
  statuses: readonly SeriesStatus[];
  updatedAt: string;
  isLoading: boolean;
  /** Falló la última actualización y se muestra lo anterior. */
  error: string | null;
  /** Qué falla en las fuentes de los seis estados. */
  issue: string | null;
  onRefresh: () => void;
  onGoTo: (sectionId: string) => void;
}) {
  const fresh = statuses.filter((s) => s.freshness.state === "al día").length;
  const allFresh = fresh === statuses.length;
  const notice = error ? `${error} Seguimos mostrando lo consultado el ${formatDateTimeAR(updatedAt)}.` : issue;

  return (
    <section
      id="macro-lectura"
      aria-labelledby="macro-lectura-titulo"
      className="scroll-mt-28 rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-panel)] p-4 shadow-[var(--shadow-card)]"
    >
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <p className="text-[13px] font-medium text-[var(--ink-secondary)]">Lectura del día</p>
        <div className="flex items-center gap-2 text-[13px] text-[var(--ink-secondary)]">
          <button
            type="button"
            onClick={() => onGoTo("macro-series")}
            className="inline-flex min-h-8 cursor-pointer items-center gap-2 rounded-lg border border-[var(--border-hairline)] px-2.5 hover:text-[var(--ink-primary)]"
          >
            <span aria-hidden className={`h-2 w-2 rounded-full ${allFresh ? TONE_DOT.pos : fresh > 0 ? TONE_DOT.warn : TONE_DOT.neg}`} />
            {allFresh ? `${statuses.length} series al día` : `${fresh} de ${statuses.length} series al día`}
          </button>
          <button
            type="button"
            onClick={onRefresh}
            disabled={isLoading}
            aria-label="Actualizar los datos macro"
            title={`Consultado el ${formatDateTimeAR(updatedAt)}`}
            className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg border border-[var(--border-hairline)] hover:text-[var(--ink-primary)] disabled:cursor-default disabled:opacity-50"
          >
            <RefreshCw aria-hidden className={`h-3.5 w-3.5 ${isLoading ? "motion-safe:animate-spin" : ""}`} />
          </button>
        </div>
      </div>

      <h2
        id="macro-lectura-titulo"
        className="mt-1.5 max-w-[62ch] text-balance text-xl font-medium leading-snug text-[var(--ink-primary)] @3xl:text-2xl"
      >
        {reading.sentences.length > 0 ? reading.sentences.join(" ") : "Todavía no hay datos para la lectura del día."}
      </h2>
      {notice && <SourceIssue text={notice} />}

      <ul className="mt-4 grid grid-cols-2 gap-px overflow-hidden rounded-lg border border-[var(--border-hairline)] bg-[var(--border-hairline)] @3xl:grid-cols-3 @5xl:grid-cols-6">
        {reading.states.map((state) => (
          <li key={state.id} className="flex bg-[var(--surface-panel)]">
            <StateTile state={state} onGoTo={onGoTo} />
          </li>
        ))}
      </ul>
      <details className="group mt-2.5 text-[13px] text-[var(--ink-secondary)]">
        <summary className="inline-flex min-h-8 cursor-pointer items-center underline decoration-[var(--border-strong)] underline-offset-4 hover:text-[var(--ink-primary)]">
          Cómo se decide cada estado
        </summary>
        <dl className="mt-1 grid gap-x-6 gap-y-1.5 @3xl:grid-cols-2">
          {reading.states.map((state) => (
            <div key={state.id}>
              <dt className="inline font-medium text-[var(--ink-primary)]">{state.title}. </dt>
              <dd className="inline">{state.rule}</dd>
            </div>
          ))}
        </dl>
        <p className="mt-2">
          Cada línea muestra el último año. Los límites salen de cómo se movió cada serie en 2026: dicen cómo está hoy
          contra su propia historia, no qué va a pasar.
        </p>
      </details>
    </section>
  );
}

function StateTile({ state, onGoTo }: { state: DayState; onGoTo: (sectionId: string) => void }) {
  return (
    <button
      type="button"
      onClick={() => onGoTo(STATE_SECTION[state.id])}
      className="flex w-full min-w-0 cursor-pointer flex-col p-3 text-left transition-colors hover:bg-[var(--surface-subtle)]"
    >
      <span className="text-[13px] leading-snug text-[var(--ink-secondary)] @3xl:min-h-[2.75em]">{state.title}</span>
      <span className="mt-1.5 flex flex-wrap items-baseline gap-x-1.5">
        <span className="text-2xl font-semibold tracking-tight tabular-nums text-[var(--ink-primary)]">{state.value}</span>
        <span className="text-[13px] text-[var(--ink-secondary)]">{state.unit}</span>
      </span>
      <span className="mt-1 flex items-center gap-1.5 text-sm font-medium text-[var(--ink-primary)]">
        <span aria-hidden className={`h-2 w-2 shrink-0 rounded-full ${TONE_DOT[state.tone]}`} />
        {state.label}
      </span>
      <span className="mt-1 text-[13px] leading-snug text-[var(--ink-secondary)]">{state.context}</span>
      <span className="mt-auto block pt-3">
        <Sparkline points={state.spark} />
        <span className="mt-1.5 block text-xs text-[var(--ink-secondary)]">
          {state.date && formatDayMonth(state.date)}
          {state.delayed && <span className="text-[var(--signal-warn)]"> · demorado</span>}
        </span>
      </span>
    </button>
  );
}
