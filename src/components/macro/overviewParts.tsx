"use client";

import { useState, type MouseEvent, type ReactNode } from "react";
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
  controls,
  issue,
  onOpen,
  onOpenTitle,
  className = "",
  children,
}: {
  id: string;
  title: string;
  note?: ReactNode;
  /** Botones junto al título. En el celular bajan a otro renglón. */
  controls?: ReactNode;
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
      <div className={`mb-2 flex justify-between ${controls ? "flex-wrap items-center gap-x-3 gap-y-2" : "items-baseline gap-3"}`}>
        <h3 id={`${id}-titulo`} className={`min-w-0 ${controls ? "flex-1 @2xl:flex-none" : ""} text-[0.9375rem] font-semibold leading-snug text-[var(--ink-primary)]`}>
          {onOpen || onOpenTitle ? (
            <button type="button" onClick={onOpenTitle} className="inline-flex cursor-pointer items-center gap-1 text-left">
              {title}
              <ChevronRight aria-hidden className="h-4 w-4 shrink-0 text-[var(--ink-secondary)] group-hover:text-[var(--ink-primary)]" />
            </button>
          ) : (
            title
          )}
        </h3>
        {controls && <div className="order-last flex w-full flex-wrap items-center gap-2 @2xl:order-none @2xl:w-auto @2xl:flex-1 @2xl:justify-end">{controls}</div>}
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

/** La nota al pie: a la vista, lo que hace falta para leer los números; plegado, cómo se calculan. */
export function Folded({ lead, children }: { lead?: ReactNode; children: ReactNode }) {
  const [isOpen, setIsOpen] = useState(false);
  return (
    <div className="mt-auto pt-2.5 text-xs leading-snug text-[var(--ink-secondary)]">
      <p>
        {lead}
        {lead && " "}
        <button
          type="button"
          aria-expanded={isOpen}
          onClick={(event) => {
            // El panel entero abre el tema: este botón, no.
            event.stopPropagation();
            setIsOpen((v) => !v);
          }}
          className="-my-1 cursor-pointer py-1 underline decoration-[var(--border-strong)] underline-offset-4 hover:text-[var(--ink-primary)]"
        >
          {isOpen ? "Ocultar cómo se calcula" : "Cómo se calcula"}
        </button>
      </p>
      {isOpen && <p className="pt-1.5">{children}</p>}
    </div>
  );
}

export const OVERVIEW_TH = "pb-1.5 text-xs font-medium text-[var(--ink-secondary)]";
export const OVERVIEW_NUM = "pl-2.5 text-right font-mono text-[0.8125rem] tabular-nums whitespace-nowrap";
