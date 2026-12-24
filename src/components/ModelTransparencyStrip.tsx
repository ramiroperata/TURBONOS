"use client";

import { AlertTriangle } from "lucide-react";
import type { ModelTransparency, SensitivityBand } from "@/types/turbonos";
import { formatNumberAR, formatPct } from "@/lib/format";

function formatBandValue(v: number, unit: SensitivityBand["unit"]): string {
  switch (unit) {
    case "pct":
      return formatPct(v, 1);
    case "bps":
      return `${formatNumberAR(v, 0)} pb`;
    case "usd":
      return `US$ ${formatNumberAR(v, 2)}`;
    default:
      return formatNumberAR(v, 2);
  }
}

function BandRow({ band }: { band: SensitivityBand }) {
  const span = band.high - band.low;
  const basePos = span > 1e-12 ? ((band.base - band.low) / span) * 100 : 50;
  return (
    <div className="grid grid-cols-[minmax(0,9rem)_1fr] items-center gap-2 sm:grid-cols-[minmax(0,12rem)_1fr]">
      <span className="truncate text-[0.625rem] text-[var(--ink-muted)]" title={band.metricLabel}>
        {band.metricLabel ?? "Rango"}
      </span>
      <div className="space-y-0.5">
        <div className="relative h-1.5 rounded-full bg-[var(--surface-subtle)]">
          <div className="absolute inset-y-0 left-0 right-0 rounded-full bg-[var(--brand-soft)]" />
          <div
            className="absolute -top-0.5 h-2.5 w-0.5 rounded bg-[var(--brand-accent)]"
            style={{ left: `calc(${Math.min(100, Math.max(0, basePos))}% - 1px)` }}
            aria-hidden
          />
        </div>
        <div className="flex justify-between gap-2 font-mono text-[0.625rem] tabular-nums">
          <span className="text-[var(--ink-secondary)]" title={band.lowLabel}>
            Bajo {formatBandValue(band.low, band.unit)}{" "}
            <span className="text-[var(--ink-muted)]">({band.lowLabel})</span>
          </span>
          <span className="text-[var(--ink-primary)]" title={band.baseLabel}>
            Base <strong>{formatBandValue(band.base, band.unit)}</strong>{" "}
            <span className="text-[var(--ink-muted)]">({band.baseLabel})</span>
          </span>
          <span className="text-right text-[var(--ink-secondary)]" title={band.highLabel}>
            Alto {formatBandValue(band.high, band.unit)}{" "}
            <span className="text-[var(--ink-muted)]">({band.highLabel})</span>
          </span>
        </div>
      </div>
    </div>
  );
}

/**
 * Franja compacta "Supuestos y rango": chips con los supuestos activos, banda
 * Bajo · Base · Alto por métrica y avisos cuando la incertidumbre invalida lecturas finas.
 */
export function ModelTransparencyStrip({
  transparency,
  className = "",
}: {
  transparency: ModelTransparency;
  className?: string;
}) {
  const bands = transparency.bands ?? [];
  return (
    <div
      className={`space-y-1.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-subtle)] px-2.5 py-2 ${className}`}
      aria-label={`Supuestos y rango: ${transparency.modelLabel}`}
    >
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="text-[0.625rem] font-semibold uppercase tracking-wider text-[var(--ink-secondary)]">
          Supuestos y rango
        </span>
        <span className="text-[0.625rem] text-[var(--ink-muted)]">· {transparency.modelLabel}</span>
      </div>
      <div className="flex flex-wrap gap-1">
        {transparency.assumptions.map((a) => (
          <span
            key={a}
            className="rounded border border-[var(--border-hairline)] bg-[var(--surface-panel)] px-1.5 py-0.5 text-[0.625rem] text-[var(--ink-secondary)]"
          >
            {a}
          </span>
        ))}
      </div>
      {bands.map((b) => (
        <BandRow key={`${b.metricLabel ?? ""}-${b.lowLabel}-${b.highLabel}`} band={b} />
      ))}
      {transparency.warnings.length > 0 && (
        <ul className="space-y-0.5">
          {transparency.warnings.map((w) => (
            <li key={w} className="flex items-start gap-1 text-[0.625rem] text-[var(--signal-warn)]">
              <AlertTriangle className="mt-px h-3 w-3 shrink-0" aria-hidden />
              {w}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
