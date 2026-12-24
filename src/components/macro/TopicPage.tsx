"use client";

import { useEffect, type ReactNode } from "react";
import { SourceIssue } from "@/components/macro/parts";
import { MACRO_TOPICS, type MacroTopicId } from "@/components/macro/sections";
import { TopicNav } from "@/components/macro/TopicNav";

/** El detalle de un tema. La flecha y los otros temas quedan siempre a la vista, debajo del encabezado de la app. */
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
      <TopicNav topic={topic} onOpen={onOpen} onBack={onBack} />
      <h2 id="macro-tema-titulo" tabIndex={-1} className="mb-2.5 outline-none text-lg font-semibold leading-snug text-[var(--ink-primary)]">
        {MACRO_TOPICS.find((t) => t.id === topic)?.label}
      </h2>
      {notice && (
        <div className="mb-3">
          <SourceIssue text={notice} />
        </div>
      )}
      <div className="grid grid-cols-1 gap-3.5 @4xl:grid-cols-12">{children}</div>
    </section>
  );
}
