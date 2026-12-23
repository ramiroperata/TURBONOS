"use client";

import type { ReactNode } from "react";
import { formatTimeAR } from "@/lib/format";
import type { DeskRowId, Drawable } from "@/engine/macro/desk";

/** Qué comparten las dos tablas de la pantalla de mesa: tocar un renglón lo dibuja en el gráfico. */
export interface DeskTableProps {
  selected: DeskRowId;
  /** Lo que se compara con el elegido. */
  versus: DeskRowId | null;
  onSelect: (id: DeskRowId) => void;
  /** Cuándo entró el último dato de un renglón, si fue hoy. */
  arrivedAt: (row: Drawable) => string | null;
  /** Desde cuándo está abierta la pantalla: lo que entra después se ilumina un momento. */
  openedAt: string;
  className?: string;
}

export const rowButtonId = (id: DeskRowId) => `macro-fila-${id}`;

/** El elegido va con la marca del color de su línea, y el que se compara, con la del suyo. */
export function rowClass(id: DeskRowId, { selected, versus }: Pick<DeskTableProps, "selected" | "versus">): string {
  const mark =
    id === selected
      ? "bg-[var(--surface-hover)] shadow-[inset_0.1875rem_0_0_var(--data-series-1)]"
      : id === versus
        ? "shadow-[inset_0.1875rem_0_0_var(--data-series-2)]"
        : "";
  return `cursor-pointer border-b border-[var(--border-hairline)] transition-colors last:border-b-0 hover:bg-[var(--surface-subtle)] ${mark}`;
}

export const ROW_NAME = "py-[0.1875rem] pl-2 text-left text-sm font-normal leading-snug";

export function RowName({ row, note, selected, arrivedAt, openedAt }: Pick<DeskTableProps, "selected" | "arrivedAt" | "openedAt"> & { row: Drawable; note: string }) {
  const seenAt = arrivedAt(row);
  return (
    <>
      <button
        type="button"
        id={rowButtonId(row.id)}
        aria-pressed={row.id === selected}
        className="cursor-pointer text-left text-[var(--ink-primary)]"
      >
        {row.label}
      </button>
      {note && <span className="text-xs text-[var(--ink-secondary)]">&ensp;{note}</span>}
      {seenAt && (
        // La clave cambia con cada dato: el siguiente se vuelve a iluminar.
        <NewMark key={seenAt} className={`ml-1.5 ${seenAt > openedAt ? "macro-dato-nuevo" : ""}`}>
          <span className="sr-only">Entró hoy a las </span>
          {formatTimeAR(seenAt).slice(0, 5)}
        </NewMark>
      )}
    </>
  );
}

export const NewMark = ({ className = "", children }: { className?: string; children: ReactNode }) => (
  <span className={`whitespace-nowrap rounded bg-[var(--signal-pos-soft)] px-1 py-px text-xs tabular-nums text-[var(--signal-pos)] ${className}`}>{children}</span>
);

/** La fecha en su columna: si el dato está demorado va en naranja, que entra en el mismo lugar que las demás. */
export const RowDate = ({ when, delayed }: { when: string; delayed: boolean }) =>
  delayed ? (
    <span title="Demorado" className="text-[var(--signal-warn)]">
      {when}
      <span className="sr-only">, demorado</span>
    </span>
  ) : (
    when
  );

/** Qué quiere decir cada marca, solo si hay alguna a la vista. */
export function MarksNote({ rows, arrivedAt }: Pick<DeskTableProps, "arrivedAt"> & { rows: ReadonlyArray<Drawable & { delayed: boolean }> }) {
  return (
    <>
      {rows.some((r) => arrivedAt(r)) && (
        <>
          <NewMark>Hora</NewMark> Entró hoy.{" "}
        </>
      )}
      {rows.some((r) => r.delayed) && (
        <>
          <span className="text-[var(--signal-warn)]">Fecha</span> Demorado.{" "}
        </>
      )}
    </>
  );
}
