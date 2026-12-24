"use client";

import { useEffect, useRef } from "react";
import { ArrowLeft } from "lucide-react";
import { MACRO_NAV, type MacroTopicId } from "@/components/macro/sections";

/**
 * Los temas, siempre a la vista debajo del encabezado de la app: en el monitoreo general y adentro de
 * cada uno, junto a la flecha para volver. En la computadora entran todos: si falta ancho, en dos renglones.
 * En el celular se corren de costado.
 */
export function TopicNav({ topic, onOpen, onBack }: { topic: MacroTopicId | null; onOpen: (topic: MacroTopicId) => void; onBack?: () => void }) {
  const list = useRef<HTMLUListElement>(null);
  useEffect(() => {
    // Solo de costado: `scrollIntoView` movería también la página.
    const active = list.current?.querySelector<HTMLElement>('[aria-current="page"]');
    if (list.current && active) list.current.scrollLeft = active.offsetLeft - (list.current.clientWidth - active.offsetWidth) / 2;
  }, [topic]);
  return (
    <div className="sticky top-[var(--app-header-height,3rem)] z-20 -mx-4 mb-2.5 flex items-center gap-2 border-b border-[var(--border-hairline)] bg-[var(--surface-canvas)] px-4 py-1.5 sm:-mx-6 sm:px-6">
      {onBack && (
        <button
          type="button"
          onClick={onBack}
          title="Volver al monitoreo general (Escape)"
          className="inline-flex min-h-8 shrink-0 cursor-pointer items-center gap-1.5 self-start rounded-lg border border-[var(--border-hairline)] pl-2 pr-3 text-[0.8125rem] text-[var(--ink-secondary)] lg:max-2xl:pr-2 hover:text-[var(--ink-primary)]"
        >
          <ArrowLeft aria-hidden className="h-4 w-4" />
          <span className="lg:max-2xl:sr-only">Volver</span>
        </button>
      )}
      <nav aria-label="Temas de Macro" className={`min-w-0 flex-1 ${onBack ? "" : "-ml-2.5 lg:max-2xl:-ml-2"}`}>
        <ul ref={list} className="no-scrollbar relative flex gap-0.5 overflow-x-auto lg:flex-wrap">
          {MACRO_NAV.map(({ id, label }) => (
            <li key={id} className="shrink-0">
              <button
                type="button"
                aria-current={id === topic ? "page" : undefined}
                onClick={() => onOpen(id)}
                className={`min-h-8 cursor-pointer whitespace-nowrap rounded-lg px-2.5 text-[0.8125rem] transition-colors hover:text-[var(--ink-primary)] lg:max-2xl:px-2 ${
                  id === topic ? "bg-[var(--surface-hover)] font-medium text-[var(--ink-primary)]" : "text-[var(--ink-secondary)] hover:bg-[var(--surface-subtle)]"
                }`}
              >
                {label}
              </button>
            </li>
          ))}
        </ul>
      </nav>
    </div>
  );
}
