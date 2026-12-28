"use client";

import { useEffect, useRef, useState } from "react";
import { ChevronDown, RefreshCw } from "lucide-react";
import { formatTimeAR } from "@/lib/format";
import type { PriceStatus } from "@/lib/priceStatus";
import type { UncatalogedTickerInfo } from "@/types/turbonos";
import { CopyCatalogTemplateButton } from "./CopyCatalogTemplateButton";

const STATUS: Record<PriceStatus, { label: string; dot: string }> = {
  loading: { label: "Cargando", dot: "bg-[var(--signal-warn)]" },
  live: { label: "Al día", dot: "bg-[var(--signal-pos)]" },
  stale: { label: "Atrasados", dot: "bg-[var(--signal-warn)]" },
  down: { label: "Sin precios", dot: "bg-[var(--signal-neg)]" },
};

interface PriceStatusBadgeProps {
  status: PriceStatus;
  source: string;
  updatedAt: string | null;
  isRefreshing: boolean;
  onRefresh: () => void;
  /** Especies del catálogo sin operaciones o sin puntas. */
  staleCount: number;
  uncataloged: UncatalogedTickerInfo[];
  /** Curvas principales que se calibraron con pocas cotizaciones limpias, y con cuáles. */
  thinCurves: Array<{ label: string; detail: string }>;
}

/** Estado de los precios, igual en toda la app: a la vista, si están al día y de qué hora son; el resto se abre. */
export function PriceStatusBadge({ status, source, updatedAt, isRefreshing, onRefresh, staleCount, uncataloged, thinCurves }: PriceStatusBadgeProps) {
  const [isOpen, setIsOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!isOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) setIsOpen(false);
    };
    // En la captura y sin dejarlo seguir: en Macro, Escape también vuelve al monitoreo general.
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      setIsOpen(false);
      trigger.current?.focus();
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown, true);
    };
  }, [isOpen]);

  const time = updatedAt ? formatTimeAR(updatedAt) : null;
  // Con precios al día pero pocas puntas, las tasas de la curva valen menos: se avisa sin abrir nada.
  const isThin = status === "live" && thinCurves.length > 0;
  const { label, dot } = isThin ? { label: "Poca liquidez", dot: "bg-[var(--signal-warn)]" } : STATUS[status];
  return (
    <div
      ref={root}
      className="relative flex items-center gap-1 rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-panel)] py-1 pl-2 pr-1.5 text-xs pointer-coarse:py-0"
    >
      <button
        ref={trigger}
        id="btn-price-status"
        type="button"
        aria-expanded={isOpen}
        aria-label={`Precios: ${label}${time ? `, de las ${time}` : ""}. Ver detalle`}
        onClick={() => setIsOpen((open) => !open)}
        className="inline-flex cursor-pointer items-center gap-1.5 whitespace-nowrap rounded text-[0.6875rem] text-[var(--ink-secondary)] transition-colors hover:text-[var(--ink-primary)]"
      >
        <span aria-hidden className={`h-2 w-2 shrink-0 rounded-full ${dot}`} />
        <span className={status === "live" && !isThin ? "hidden sm:inline" : isThin ? "text-[var(--signal-warn)]" : ""}>{label}</span>
        {time && <span className="font-mono tabular-nums">{time.slice(0, 5)}</span>}
        <ChevronDown aria-hidden className="h-3 w-3 text-[var(--ink-muted)]" />
      </button>
      <button
        id="btn-refresh-prices"
        type="button"
        onClick={onRefresh}
        disabled={isRefreshing}
        title="Actualizar cotizaciones ahora"
        aria-label="Actualizar cotizaciones ahora"
        className="cursor-pointer rounded p-0.5 text-[var(--ink-muted)] transition-colors hover:bg-[var(--surface-subtle)] hover:text-[var(--ink-primary)] disabled:opacity-50"
      >
        <RefreshCw className={`h-3.5 w-3.5 ${isRefreshing ? "motion-safe:animate-spin" : ""}`} />
      </button>

      {isOpen && (
        <div
          role="group"
          aria-label="Detalle de los precios"
          className="absolute right-0 top-full z-50 mt-2 max-h-[calc(100dvh-6rem)] w-80 overflow-y-auto max-w-[calc(100vw-2rem)] rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-elevated)] p-3 shadow-[var(--shadow-popover)]"
        >
          <dl className="space-y-1.5 text-[0.6875rem]">
            <Row name="Fuente" value={time ? source : "—"} />
            <Row name="Última consulta" value={time ?? "—"} />
            <Row name="Especies sin operaciones o sin puntas" value={time ? String(staleCount) : "—"} />
          </dl>
          {time && thinCurves.length > 0 && (
            <div className="mt-3 border-t border-[var(--border-hairline)] pt-3 text-[0.6875rem]">
              <h3 className="font-semibold text-[var(--signal-warn)]">Curvas armadas con pocas cotizaciones</h3>
              {thinCurves.map((c) => (
                <p key={c.label} className="mt-1 leading-relaxed text-[var(--ink-secondary)]">
                  <span className="text-[var(--ink-primary)]">{c.label}:</span> {c.detail}
                </p>
              ))}
            </div>
          )}
          {uncataloged.length > 0 && (
            <div className="mt-3 border-t border-[var(--border-hairline)] pt-3">
              <h3 className="text-[0.6875rem] font-semibold text-[var(--ink-primary)]">
                Con operaciones hoy y sin cargar en el catálogo ({uncataloged.length})
              </h3>
              <ul className="my-2 space-y-1 font-mono text-[0.6875rem]">
                {uncataloged.map((u) => (
                  <li
                    key={u.ticker}
                    className="flex items-center justify-between rounded border border-[var(--border-hairline)] bg-[var(--surface-panel)] px-2 py-1"
                  >
                    <span className="font-bold text-[var(--ink-primary)]">{u.ticker}</span>
                    <span className="text-[0.625rem] text-[var(--ink-secondary)]">
                      {u.operationsCount ? `${u.operationsCount} ops` : u.feed}
                    </span>
                  </li>
                ))}
              </ul>
              <CopyCatalogTemplateButton tickers={uncataloged.map((u) => u.ticker)} />
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function Row({ name, value }: { name: string; value: string }) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <dt className="text-[var(--ink-secondary)]">{name}</dt>
      <dd className="shrink-0 font-mono tabular-nums text-[var(--ink-primary)]">{value}</dd>
    </div>
  );
}
