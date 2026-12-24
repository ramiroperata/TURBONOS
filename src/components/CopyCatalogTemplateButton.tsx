"use client";

import { useEffect, useState } from "react";
import { Check, ClipboardCopy } from "lucide-react";
import { buildMissingTickersTemplate } from "@/lib/catalogBuilder";

/**
 * Copia al portapapeles la plantilla JSON para dar de alta los tickers sin catalogar
 * con `npm run catalog:add`. La plantilla solo trae los tickers: el resto se completa
 * con el prospecto.
 */
export function CopyCatalogTemplateButton({ tickers }: { tickers: string[] }) {
  const [state, setState] = useState<"idle" | "copied" | "error">("idle");

  useEffect(() => {
    if (state === "idle") return;
    const id = window.setTimeout(() => setState("idle"), 2000);
    return () => window.clearTimeout(id);
  }, [state]);

  const handleCopy = async () => {
    const text = `${JSON.stringify(buildMissingTickersTemplate(tickers), null, 2)}\n`;
    try {
      await navigator.clipboard.writeText(text);
      setState("copied");
    } catch {
      setState("error");
    }
  };

  return (
    <button
      id="btn-copy-catalog-template"
      type="button"
      onClick={handleCopy}
      title="Copia una plantilla JSON para npm run catalog:add con estos tickers"
      className="mt-2 inline-flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-md border border-[var(--border-hairline)] bg-[var(--surface-panel)] px-2 py-1 text-[0.6875rem] font-semibold text-[var(--ink-secondary)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--ink-primary)]"
    >
      {state === "copied" ? (
        <Check className="h-3.5 w-3.5 text-[var(--signal-pos)]" />
      ) : (
        <ClipboardCopy className="h-3.5 w-3.5" />
      )}
      <span aria-live="polite">
        {state === "copied" ? "Plantilla copiada" : state === "error" ? "No se pudo copiar" : "Copiar plantilla CLI"}
      </span>
    </button>
  );
}
