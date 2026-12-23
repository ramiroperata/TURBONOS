"use client";

import type { MouseEvent, ReactNode } from "react";
import { ChevronRight } from "lucide-react";
import { SourceIssue } from "@/components/macro/parts";

/**
 * Para una superficie que se puede tocar entera. Arrastrar para copiar un número también termina en
 * un clic: en ese caso no abre nada. Con el teclado (`detail` en 0) no hay arrastre.
 */
export const openUnlessSelecting = (open: () => void) => (event: MouseEvent) => {
  if (event.detail > 0 && window.getSelection()?.toString()) return;
  open();
};

/**
 * Panel del monitoreo general. Con `onOpen`, toda la superficie abre el detalle del tema; el título
 * es el botón, para que también se llegue con el teclado.
 */
export function OverviewCard({
  id,
  title,
  note,
  issue,
  onOpen,
  onOpenTitle,
  className = "",
  children,
}: {
  id: string;
  title: string;
  note?: ReactNode;
  issue?: string | null;
  onOpen?: () => void;
  /** Abre solo desde el título, si adentro hay otras cosas para tocar. */
  onOpenTitle?: () => void;
  className?: string;
  children: ReactNode;
}) {
  return (
    <section
      aria-labelledby={`${id}-titulo`}
      onClick={onOpen && openUnlessSelecting(onOpen)}
      className={`flex min-w-0 flex-col rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-panel)] p-3.5 shadow-[var(--shadow-card)] ${
        onOpen ? "group cursor-pointer transition-colors hover:border-[var(--border-strong)]" : ""
      } ${className}`}
    >
      <div className="mb-2 flex items-baseline justify-between gap-3">
        <h3 id={`${id}-titulo`} className="min-w-0 text-[0.9375rem] font-semibold leading-snug text-[var(--ink-primary)]">
          {onOpen || onOpenTitle ? (
            <button type="button" onClick={onOpenTitle} className="inline-flex cursor-pointer items-center gap-1 text-left">
              {title}
              <ChevronRight aria-hidden className="h-4 w-4 shrink-0 text-[var(--ink-secondary)] group-hover:text-[var(--ink-primary)]" />
            </button>
          ) : (
            title
          )}
        </h3>
        {note && <p className="shrink-0 text-right text-xs text-[var(--ink-secondary)]">{note}</p>}
      </div>
      {issue && (
        <div className="-mt-2 mb-2">
          <SourceIssue text={issue} />
        </div>
      )}
      {children}
    </section>
  );
}

export const OVERVIEW_TH = "pb-1.5 text-xs font-medium text-[var(--ink-secondary)]";
export const OVERVIEW_NUM = "pl-2.5 text-right font-mono text-[0.8125rem] tabular-nums whitespace-nowrap";
