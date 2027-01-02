"use client";

import type { RiskFreeHistory } from "@/engine/riskFreeHistory";
import type { ReactNode } from "react";
import { formatNumberAR, formatPct } from "@/lib/format";
import type { AlignedDataset, BacktestResult, ResearchRiskFreeInfo, ResearchSeries } from "@/types/research";
import type { LabPortfolio } from "@/lib/research/lab";

/** Un color por lugar, fijo aunque se borre otra cartera. Los tres se distinguen también con daltonismo. */
export const SLOT_COLOR = ["var(--data-series-1)", "var(--data-series-3)", "var(--data-series-5)"] as const;
export const BENCHMARK_COLOR = "var(--ink-secondary)";

/** Las tasas del motor van en fracción. */
export const pct = (value: number | null, decimals = 1, showSign = false) => formatPct(value === null ? null : value * 100, decimals, showSign);
export const num = (value: number | null, decimals = 2) => formatNumberAR(value === null ? null : value + 0, decimals);

/** Lo que se muestra de un número que no se puede calcular. */
export const orNoData = (value: number | null, write: (v: number) => string) => (value === null ? "s/d" : write(value));

export interface PortfolioRun {
  portfolio: LabPortfolio;
  color: string;
  /** null: falta historia de algún activo o la cartera no está completa. */
  result: BacktestResult | null;
  /** Por qué no hay resultado. */
  problem: string | null;
}

/** Paleta extendida para gráficos de pesos por activo (Obsidiana). */
export const ASSET_COLORS = [
  "var(--data-series-1)",
  "var(--data-series-2)",
  "var(--data-series-3)",
  "var(--data-series-4)",
  "var(--data-series-5)",
  "var(--ink-secondary)",
  "var(--ink-muted)",
] as const;

export interface ResearchTabProps {
  runs: PortfolioRun[];
  /** La cartera elegida arriba: sus activos son el universo de Optimización y Riesgo. */
  active: PortfolioRun;
  benchmark: { label: string; result: BacktestResult; returns: readonly number[] } | null;
  /** Ruedas comunes de la vista (para recalcular comparativas de rebalanceo). */
  dataset?: AlignedDataset | null;
  /** Las ruedas comunes, solo con los activos de la cartera elegida. null: falta historia. */
  activeDataset: AlignedDataset | null;
  seriesById: Readonly<Record<string, ResearchSeries>>;
  /** La tasa de hoy: para la frontera y la CML, que miran hacia adelante. */
  riskFree: ResearchRiskFreeInfo | null;
  /** La de cada rueda: para medir lo que ya pasó. */
  riskFreeHistory: RiskFreeHistory | null;
  isLoading: boolean;
}

export const FIELD =
  "min-h-9 w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-panel)] px-2.5 text-[0.8125rem] text-[var(--ink-primary)] hover:border-[var(--border-strong)] focus:border-[var(--brand-accent)] focus:outline-none focus:ring-2 focus:ring-[var(--brand-accent)]/20";
/** Para `NumericInput`, que ya trae el borde. */
export const NUMBER_FIELD = "min-h-9 px-2.5 text-[0.8125rem]";
export const BUTTON =
  "inline-flex min-h-9 cursor-pointer items-center justify-center gap-1.5 rounded-lg border border-[var(--border-strong)] px-3 text-[0.8125rem] font-medium text-[var(--ink-primary)] hover:bg-[var(--surface-subtle)] disabled:cursor-not-allowed disabled:opacity-50";
export const TEXT_BUTTON =
  "inline-flex min-h-8 cursor-pointer items-center text-[0.8125rem] text-[var(--ink-secondary)] underline decoration-[var(--border-strong)] underline-offset-4 hover:text-[var(--ink-primary)]";

export function Field({ label, children, className = "" }: { label: string; children: ReactNode; className?: string }) {
  return (
    <label className={`block min-w-0 ${className}`}>
      <span className="mb-1 block text-xs text-[var(--ink-secondary)]">{label}</span>
      {children}
    </label>
  );
}

/** Los avisos del motor, sin repetir. */
export function Notices({ items }: { items: readonly string[] }) {
  const unique = [...new Set(items)];
  if (unique.length === 0) return null;
  return (
    <ul className="mt-2 list-disc space-y-1 pl-4 text-[0.8125rem] leading-snug text-[var(--ink-secondary)] marker:text-[var(--signal-warn)]">
      {unique.map((text) => (
        <li key={text}>{text}</li>
      ))}
    </ul>
  );
}

export function NameWithDot({ color, name, isDashed = false }: { color: string; name: string; isDashed?: boolean }) {
  return (
    <span className="inline-flex max-w-full items-center gap-1.5">
      <span aria-hidden className={`w-3 shrink-0 border-t-2 ${isDashed ? "border-dashed" : ""}`} style={{ borderColor: color }} />
      <span className="min-w-0 break-words">{name}</span>
    </span>
  );
}
