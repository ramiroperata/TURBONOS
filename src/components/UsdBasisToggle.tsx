"use client";

import type { UsdPriceBasis } from "@/types/turbonos";

const BASES: Array<{ key: UsdPriceBasis; label: string; title: string }> = [
  { key: "mep", label: "MEP", title: "Curva y precios en dólar MEP (especies D)" },
  { key: "ccl", label: "CCL", title: "Curva y precios en dólar CCL / Cable (especies C)" },
];

/** Selector del dólar en que se muestran precios y TIR de los bonos en dólares. */
export function UsdBasisToggle({
  value,
  onChange,
  idPrefix,
}: {
  value: UsdPriceBasis;
  onChange: (basis: UsdPriceBasis) => void;
  idPrefix: string;
}) {
  return (
    <div
      className="inline-flex rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-subtle)] p-0.5 text-[0.6875rem]"
      role="group"
      aria-label="Dólar MEP o CCL para los bonos en dólares"
    >
      {BASES.map((b) => (
        <button
          key={b.key}
          id={`${idPrefix}-${b.key}`}
          type="button"
          aria-pressed={value === b.key}
          title={b.title}
          onClick={() => onChange(b.key)}
          className={`cursor-pointer rounded-md px-2.5 py-1 font-mono font-semibold transition-colors ${
            value === b.key
              ? "bg-[var(--brand-accent)] text-[var(--brand-ink-on)]"
              : "text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
          }`}
        >
          {b.label}
        </button>
      ))}
    </div>
  );
}
