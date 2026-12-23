"use client";

import { ArrowLeft } from "lucide-react";
import { useEffect, type ReactNode } from "react";
import { SourceIssue } from "@/components/macro/parts";
import { MACRO_TOPICS, type MacroTopicId } from "@/components/macro/sections";

const BUTTON =
  "inline-flex min-h-9 cursor-pointer items-center rounded-lg border border-[var(--border-hairline)] text-[13px] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]";

/** El detalle de un tema. La flecha queda siempre a la vista, debajo del encabezado de la app. */
export function TopicPage({
  topic,
  notice,
  onBack,
  onOpen,
  children,
}: {
  topic: MacroTopicId;
  /** Falló la última actualización y se muestra lo anterior. */
  notice: string | null;
  onBack: () => void;
  onOpen: (topic: MacroTopicId) => void;
  children: ReactNode;
}) {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      // Con el buscador o un panel abierto, o escribiendo, Escape es de eso.
      const isTyping = event.target instanceof Element && event.target.closest("input, select, textarea") !== null;
      if (!isTyping && !document.querySelector('[role="dialog"]')) onBack();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onBack]);

  return (
    <section aria-labelledby="macro-tema-titulo" className="min-w-0">
      <div className="sticky top-[var(--app-header-height,3rem)] z-20 -mx-4 mb-2 flex items-center gap-3 bg-[var(--surface-canvas)] px-4 py-2 sm:-mx-6 sm:px-6">
        <button type="button" onClick={onBack} title="Volver al monitoreo general (Escape)" className={`${BUTTON} shrink-0 gap-1.5 pl-2 pr-3`}>
          <ArrowLeft aria-hidden className="h-4 w-4" />
          Volver
        </button>
        <h2 id="macro-tema-titulo" tabIndex={-1} className="min-w-0 outline-none truncate text-lg font-semibold leading-snug text-[var(--ink-primary)]">
          {MACRO_TOPICS.find((t) => t.id === topic)?.label}
        </h2>
      </div>
      {notice && (
        <div className="mb-3">
          <SourceIssue text={notice} />
        </div>
      )}
      <div className="grid grid-cols-1 gap-3.5 @4xl:grid-cols-12">{children}</div>
      <nav aria-labelledby="macro-otros-temas" className="mt-6">
        <h3 id="macro-otros-temas" className="mb-2 text-[13px] text-[var(--ink-secondary)]">
          Otros temas
        </h3>
        <ul className="flex flex-wrap gap-1.5">
          {MACRO_TOPICS.filter((t) => t.id !== topic).map(({ id, label }) => (
            <li key={id}>
              <button type="button" onClick={() => onOpen(id)} className={`${BUTTON} px-2.5`}>
                {label}
              </button>
            </li>
          ))}
        </ul>
      </nav>
    </section>
  );
}
