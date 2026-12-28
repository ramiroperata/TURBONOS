import type { BondType, ScenarioSource } from "@/types/turbonos";

export function SourceBadge({ source }: { source: ScenarioSource }) {
  if (source === "Custom") {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-md border border-[var(--border-strong)] bg-[var(--signal-warn-soft)] px-2 py-0.5 text-[0.6875rem] font-semibold tracking-wide text-[var(--signal-warn)]">
        <span className="h-1.5 w-1.5 rounded-full bg-[var(--signal-warn)]" />
        Custom
      </span>
    );
  }

  if (source === "Global") {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-md border border-[var(--border-strong)] bg-[var(--surface-subtle)] px-2 py-0.5 text-[0.6875rem] font-semibold tracking-wide text-[var(--brand-accent)]">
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
    className: "border-[var(--border-strong)] bg-[var(--surface-subtle)] text-[var(--ink-primary)]",
  },
  TAMAR: {
    label: "TAMAR",
    className: "border-[var(--border-strong)] bg-[var(--surface-subtle)] text-[var(--ink-primary)]",
  },
  DUAL_CER_TAMAR: {
    label: "DUAL CER",
    className: "border-[var(--border-strong)] bg-[var(--surface-subtle)] text-[var(--ink-primary)]",
  },
  DUAL_TAMAR_DL: {
    label: "DUAL DL",
    className: "border-[var(--border-strong)] bg-[var(--surface-subtle)] text-[var(--brand-accent)]",
  },
  DOLLAR_LINKED: {
    label: "DL",
    className: "border-[var(--border-strong)] bg-[var(--signal-warn-soft)] text-[var(--signal-warn)]",
  },
  HARD_DOLLAR: {
    label: "USD",
    className: "border-[var(--border-strong)] bg-[var(--signal-pos-soft)] text-[var(--signal-pos)]",
  },
  BOPREAL: {
    label: "BOPREAL",
    className: "border-[var(--border-strong)] bg-[var(--surface-subtle)] text-[var(--ink-primary)]",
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
