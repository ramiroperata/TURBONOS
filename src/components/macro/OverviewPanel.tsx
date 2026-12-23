"use client";

import { ChevronRight, RefreshCw } from "lucide-react";
import { SourceIssue, Sparkline } from "@/components/macro/parts";
import { MACRO_TOPICS, topicOf, type MacroTopicId } from "@/components/macro/sections";
import type { SeriesStatus } from "@/engine/macro/boardStatus";
import type { OverviewId, OverviewTile } from "@/engine/macro/overview";
import { formatDateTimeAR } from "@/lib/macro/formatMacro";

/** Tarjeta con el detalle de cada indicador. */
const TILE_CARD: Record<OverviewId, string> = {
  dolar: "macro-bandas",
  techo: "macro-bandas",
  riesgo: "macro-riesgo",
  caucion: "macro-pesos",
  inflacion: "macro-ipc",
  "inflacion-12m": "macro-ipc",
  reservas: "macro-puente",
  compras: "macro-compras",
  pesos: "macro-pesos",
  baibar: "macro-pesos",
  comercio: "macro-comercio",
  actividad: "macro-actividad",
};

const BUTTON = "cursor-pointer rounded-lg border border-[var(--border-hairline)] text-[13px] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]";

export function OverviewPanel({
  tiles,
  statuses,
  updatedAt,
  isLoading,
  notice,
  onRefresh,
  onOpen,
}: {
  tiles: readonly OverviewTile[];
  statuses: readonly SeriesStatus[];
  updatedAt: string;
  isLoading: boolean;
  /** Qué falla: la última actualización o alguna fuente de los indicadores. */
  notice: string | null;
  onRefresh: () => void;
  onOpen: (topic: MacroTopicId, cardId?: string) => void;
}) {
  const fresh = statuses.filter((s) => s.freshness.state === "al día").length;
  const allFresh = fresh === statuses.length;

  return (
    <section id="macro-general" aria-labelledby="macro-general-titulo" className="min-w-0">
      <div className="mb-2.5 flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <h2 id="macro-general-titulo" tabIndex={-1} className="outline-none text-lg font-semibold leading-snug text-[var(--ink-primary)]">
          Monitoreo general
        </h2>
        <div className="flex items-center gap-2">
          <button type="button" onClick={() => onOpen("series")} className={`inline-flex min-h-8 items-center gap-2 px-2.5 ${BUTTON}`}>
            <span
              aria-hidden
              className={`h-2 w-2 rounded-full ${allFresh ? "bg-[var(--signal-pos)]" : fresh > 0 ? "bg-[var(--signal-warn)]" : "bg-[var(--signal-neg)]"}`}
            />
            {allFresh ? `${statuses.length} series al día` : `${fresh} de ${statuses.length} series al día`}
          </button>
          <button
            type="button"
            onClick={onRefresh}
            disabled={isLoading}
            aria-label="Actualizar los datos macro"
            title={`Consultado el ${formatDateTimeAR(updatedAt)}`}
            className={`inline-flex h-8 w-8 items-center justify-center disabled:cursor-default disabled:opacity-50 ${BUTTON}`}
          >
            <RefreshCw aria-hidden className={`h-3.5 w-3.5 ${isLoading ? "motion-safe:animate-spin" : ""}`} />
          </button>
        </div>
      </div>
      {notice && (
        <div className="mb-2.5 empty:hidden">
          <SourceIssue text={notice} />
        </div>
      )}
      <ul className="grid grid-cols-2 gap-px overflow-hidden rounded-xl border border-[var(--border-hairline)] bg-[var(--border-hairline)] shadow-[var(--shadow-card)] @2xl:grid-cols-3 @3xl:grid-cols-4 @5xl:grid-cols-6">
        {tiles.map((tile) => (
          <li key={tile.id} className="flex bg-[var(--surface-panel)]">
            <Tile tile={tile} onOpen={onOpen} />
          </li>
        ))}
      </ul>
      <nav aria-labelledby="macro-temas-titulo" className="mt-7">
        <h2 id="macro-temas-titulo" className="mb-2.5 text-lg font-semibold leading-snug text-[var(--ink-primary)]">
          Detalle por tema
        </h2>
        <ul className="grid grid-cols-1 gap-2 @xl:grid-cols-2 @4xl:grid-cols-3">
          {MACRO_TOPICS.map(({ id, label, desc }) => (
            <li key={id} className="flex">
              <button
                type="button"
                onClick={() => onOpen(id)}
                className="group flex w-full min-w-0 cursor-pointer items-center justify-between gap-3 rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-panel)] px-3.5 py-2.5 text-left transition-colors hover:bg-[var(--surface-subtle)]"
              >
                <span className="min-w-0">
                  <span className="block text-sm font-medium text-[var(--ink-primary)]">{label}</span>
                  <span className="mt-0.5 block text-[13px] leading-snug text-[var(--ink-secondary)]">{desc}</span>
                </span>
                <ChevronRight aria-hidden className="h-4 w-4 shrink-0 text-[var(--ink-secondary)] group-hover:text-[var(--ink-primary)]" />
              </button>
            </li>
          ))}
        </ul>
      </nav>
    </section>
  );
}

function Tile({ tile, onOpen }: { tile: OverviewTile; onOpen: (topic: MacroTopicId, cardId?: string) => void }) {
  const card = TILE_CARD[tile.id];
  const topic = topicOf(card);
  return (
    <button
      type="button"
      onClick={() => topic && onOpen(topic, card)}
      className="flex w-full min-w-0 cursor-pointer flex-col p-3 text-left transition-colors hover:bg-[var(--surface-subtle)]"
    >
      <span className="text-[13px] leading-snug text-[var(--ink-secondary)] @2xl:min-h-[2.75em]">{tile.label}</span>
      <span className="mt-1 flex flex-wrap items-baseline gap-x-1.5">
        <span className="text-2xl font-semibold tracking-tight tabular-nums text-[var(--ink-primary)]">{tile.value ?? "—"}</span>
        <span className="text-[13px] text-[var(--ink-secondary)]">{tile.unit}</span>
      </span>
      <span className="mt-0.5 text-[13px] leading-snug text-[var(--ink-secondary)]">{tile.detail}</span>
      <span className="mt-auto block pt-2.5">
        <Sparkline points={tile.spark} />
        <span className="mt-1.5 block text-xs text-[var(--ink-secondary)]">
          {tile.when}
          {tile.delayed && <span className="text-[var(--signal-warn)]"> · demorado</span>}
        </span>
      </span>
    </button>
  );
}
