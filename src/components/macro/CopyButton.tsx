"use client";

import { useEffect, useState } from "react";
import { Check, type LucideIcon } from "lucide-react";

export const DESK_BUTTON =
  "inline-flex min-h-8 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-lg border border-[var(--border-hairline)] px-2.5 text-[0.8125rem] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]";

/** Un botón que copia algo y dice, por dos segundos, si pudo. */
export function CopyButton({ label, title, icon: Icon, onCopy }: { label: string; title?: string; icon: LucideIcon; onCopy: () => Promise<string> }) {
  const [result, setResult] = useState<{ text: string; ok: boolean } | null>(null);
  useEffect(() => {
    if (!result) return;
    const id = window.setTimeout(() => setResult(null), 2000);
    return () => window.clearTimeout(id);
  }, [result]);
  const copy = () =>
    onCopy().then(
      (text) => setResult({ text, ok: true }),
      () => setResult({ text: "No se pudo copiar", ok: false })
    );
  return (
    <button type="button" onClick={copy} title={title} className={DESK_BUTTON}>
      {result?.ok ? <Check aria-hidden className="h-3.5 w-3.5 text-[var(--signal-pos)]" /> : <Icon aria-hidden className="h-3.5 w-3.5" />}
      <span aria-live="polite">{result?.text ?? label}</span>
    </button>
  );
}
