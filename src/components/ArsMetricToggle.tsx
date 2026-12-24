"use client";

import type { ArsYieldMetric } from "@/types/turbonos";
import { ARS_METRICS, ARS_METRIC_LABEL } from "@/engine/yieldDisplay";

const METRIC_TITLE: Record<ArsYieldMetric, string> = {
  tna: "Tasa nominal anual: 12 × TEM",
  tem: "Tasa efectiva mensual (30 días)",
  tea: "Tasa efectiva anual (365 días)",
};

/** Selector de la unidad en que se muestran las tasas nominales en pesos. */
export function ArsMetricToggle({
  value,
  onChange,
  idPrefix,
}: {
  value: ArsYieldMetric;
  onChange: (metric: ArsYieldMetric) => void;
  idPrefix: string;
}) {
  return (
    <div
      className="inline-flex rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-subtle)] p-0.5 text-[0.6875rem]"
      role="group"
      aria-label="Tasa en pesos: TNA, TEM o TEA"
    >
      {ARS_METRICS.map((m) => (
        <button
          key={m}
          id={`${idPrefix}-${m}`}
          type="button"
          aria-pressed={value === m}
          title={METRIC_TITLE[m]}
          onClick={() => onChange(m)}
          className={`cursor-pointer rounded-md px-2 py-1 font-mono font-semibold transition-colors ${
            value === m
              ? "bg-[var(--brand-accent)] text-[var(--brand-ink-on)]"
              : "text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
          }`}
        >
          {ARS_METRIC_LABEL[m]}
        </button>
      ))}
    </div>
  );
}
