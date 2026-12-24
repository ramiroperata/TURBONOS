import type { BondType, ScenarioSource } from "@/types/turbonos";

export function SourceBadge({ source }: { source: ScenarioSource }) {
  if (source === "Custom") {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-md border border-amber-300/90 bg-amber-50 px-2 py-0.5 text-[0.6875rem] font-semibold tracking-wide text-amber-800">
        <span className="h-1.5 w-1.5 rounded-full bg-amber-500" />
        Custom
      </span>
    );
  }

  if (source === "Global") {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-md border border-sky-200 bg-sky-50 px-2 py-0.5 text-[0.6875rem] font-semibold tracking-wide text-[var(--brand-accent)]">
        <span className="h-1.5 w-1.5 rounded-full bg-[var(--brand-accent)]" />
        Global
      </span>
    );
  }

  return (
    <span className="inline-flex items-center gap-1.5 rounded-md border border-[var(--border-hairline)] bg-[var(--surface-muted)] px-2 py-0.5 text-[0.6875rem] font-semibold tracking-wide text-[var(--ink-secondary)]">
      <span className="h-1.5 w-1.5 rounded-full bg-[var(--ink-muted)]" />
      REM
    </span>
  );
}

const BOND_TYPE_META: Record<BondType, { label: string; className: string }> = {
  FIXED: {
    label: "FIXED",
    className: "border-[var(--border-hairline)] bg-[var(--surface-subtle)] text-[var(--ink-secondary)]",
  },
  CER: {
    label: "CER",
    className: "border-teal-200/80 bg-teal-50/70 text-teal-800",
  },
  TAMAR: {
    label: "TAMAR",
    className: "border-indigo-200/80 bg-indigo-50/70 text-indigo-800",
  },
  DUAL_CER_TAMAR: {
    label: "DUAL CER",
    className: "border-cyan-200/90 bg-cyan-50/80 text-cyan-800",
  },
  DUAL_TAMAR_DL: {
    label: "DUAL DL",
    className: "border-sky-200/90 bg-sky-50/80 text-[var(--brand-accent)]",
  },
  DOLLAR_LINKED: {
    label: "DL",
    className: "border-amber-200/90 bg-amber-50/70 text-amber-800",
  },
  HARD_DOLLAR: {
    label: "USD",
    className: "border-emerald-200/90 bg-emerald-50/70 text-emerald-800",
  },
  BOPREAL: {
    label: "BOPREAL",
    className: "border-violet-200/90 bg-violet-50/70 text-violet-800",
  },
};

export function BondTypeBadge({ type }: { type: BondType }) {
  const meta = BOND_TYPE_META[type];
  return (
    <span
      className={`inline-flex items-center whitespace-nowrap rounded border px-1.5 py-0.5 font-mono text-[0.625rem] font-semibold tracking-wider ${meta.className}`}
    >
      {meta.label}
    </span>
  );
}
