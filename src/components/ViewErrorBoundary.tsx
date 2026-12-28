"use client";

import { Component, type ErrorInfo, type ReactNode } from "react";
import { AlertTriangle, RotateCcw } from "lucide-react";

interface ViewErrorBoundaryProps {
  /** Cambia al navegar entre vistas o sub-secciones para limpiar el error automáticamente. */
  resetKey: string;
  viewLabel: string;
  onGoHome?: () => void;
  children: ReactNode;
}

interface ViewErrorBoundaryState {
  error: Error | null;
  errorKey: string | null;
}

/** Aísla fallos de render en una vista para no tirar abajo el rail ni el resto de la plataforma. */
export class ViewErrorBoundary extends Component<ViewErrorBoundaryProps, ViewErrorBoundaryState> {
  state: ViewErrorBoundaryState = { error: null, errorKey: null };

  static getDerivedStateFromError(error: unknown): Partial<ViewErrorBoundaryState> {
    return {
      error: error instanceof Error ? error : new Error(String(error)),
    };
  }

  static getDerivedStateFromProps(
    props: ViewErrorBoundaryProps,
    state: ViewErrorBoundaryState
  ): Partial<ViewErrorBoundaryState> | null {
    if (state.error !== null && state.errorKey !== null && state.errorKey !== props.resetKey) {
      return { error: null, errorKey: null };
    }
    return null;
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    this.setState({ errorKey: this.props.resetKey });
    console.error(`[TURBONOS ViewErrorBoundary: ${this.props.viewLabel}]`, error, info.componentStack);
  }

  private handleRetry = () => {
    this.setState({ error: null, errorKey: null });
  };

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;

    return (
      <section
        role="alert"
        className="mx-auto my-6 max-w-2xl rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-panel)] p-6 shadow-[var(--shadow-card)]"
      >
        <div className="flex items-start gap-3">
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[var(--signal-neg-soft)] text-[var(--signal-neg)]">
            <AlertTriangle aria-hidden className="h-4 w-4" />
          </span>
          <div className="min-w-0 flex-1 space-y-2">
            <h2 className="text-base font-semibold text-[var(--ink-primary)]">
              No se pudo mostrar {this.props.viewLabel}
            </h2>
            <p className="text-sm text-[var(--ink-secondary)]">
              Ocurrió un error inesperado al cargar esta sección. El resto de la plataforma sigue disponible.
            </p>
            {error.message && (
              <p className="break-words rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-muted)] px-3 py-2 font-mono text-[0.75rem] text-[var(--ink-muted)]">
                {error.message}
              </p>
            )}
            <div className="flex flex-wrap items-center gap-2 pt-2">
              <button
                type="button"
                onClick={this.handleRetry}
                className="inline-flex min-h-9 cursor-pointer items-center gap-1.5 rounded-lg bg-[var(--brand-accent)] px-3.5 text-xs font-medium text-[var(--brand-ink-on)] transition-opacity hover:opacity-90"
              >
                <RotateCcw aria-hidden className="h-3.5 w-3.5" />
                Reintentar
              </button>
              {this.props.onGoHome && (
                <button
                  type="button"
                  onClick={() => {
                    this.handleRetry();
                    this.props.onGoHome?.();
                  }}
                  className="inline-flex min-h-9 cursor-pointer items-center rounded-lg border border-[var(--border-hairline)] px-3.5 text-xs font-medium text-[var(--ink-secondary)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--ink-primary)]"
                >
                  Volver a Renta fija
                </button>
              )}
            </div>
          </div>
        </div>
      </section>
    );
  }
}
