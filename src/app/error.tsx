"use client";

import Link from "next/link";
import { useEffect } from "react";
import { AlertTriangle, RotateCcw } from "lucide-react";

export default function AppError({
  error,
  retry,
}: {
  error: unknown;
  retry: () => void;
}) {
  useEffect(() => {
    console.error("[TURBONOS error boundary]", error);
  }, [error]);

  const message = error instanceof Error ? error.message : null;
  const digest =
    error instanceof Error && "digest" in error && typeof error.digest === "string"
      ? error.digest
      : null;

  return (
    <main className="flex min-h-screen items-center justify-center bg-[var(--surface-canvas)] p-6">
      <section
        role="alert"
        className="w-full max-w-lg rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-panel)] p-6 shadow-[var(--shadow-card)]"
      >
        <div className="flex items-start gap-3">
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[var(--signal-neg-soft)] text-[var(--signal-neg)]">
            <AlertTriangle aria-hidden className="h-4 w-4" />
          </span>
          <div className="min-w-0 flex-1 space-y-2">
            <h1 className="text-base font-semibold text-[var(--ink-primary)]">
              Ocurrió un error al cargar TURBONOS
            </h1>
            <p className="text-sm text-[var(--ink-secondary)]">
              Puede ser una falla temporal de datos o de conexión. Probá reintentar o volver al inicio.
            </p>
            {(message || digest) && (
              <p className="break-words rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-muted)] px-3 py-2 font-mono text-[0.75rem] text-[var(--ink-muted)]">
                {message ?? "Error inesperado"}
                {digest ? ` · ref: ${digest}` : ""}
              </p>
            )}
            <div className="flex flex-wrap items-center gap-2 pt-2">
              <button
                type="button"
                onClick={() => retry()}
                className="inline-flex min-h-9 cursor-pointer items-center gap-1.5 rounded-lg bg-[var(--brand-accent)] px-3.5 text-xs font-medium text-[var(--brand-ink-on)] transition-opacity hover:opacity-90"
              >
                <RotateCcw aria-hidden className="h-3.5 w-3.5" />
                Reintentar
              </button>
              <Link
                href="/"
                className="inline-flex min-h-9 items-center rounded-lg border border-[var(--border-hairline)] px-3.5 text-xs font-medium text-[var(--ink-secondary)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--ink-primary)]"
              >
                Volver al inicio
              </Link>
            </div>
          </div>
        </div>
      </section>
    </main>
  );
}
