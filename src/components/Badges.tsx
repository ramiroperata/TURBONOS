import type { BondType, ScenarioSource } from "@/types/turbonos";

export function SourceBadge({ source }: { source: ScenarioSource }) {
  if (source === "Custom") {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-md border border-amber-300/90 bg-amber-50 px-2 py-0.5 text-[11px] font-semibold tracking-wide text-amber-800">
        <span className="h-1.5 w-1.5 rounded-full bg-amber-500" />
        Custom
      </span>
    );
  }

  if (source === "Global") {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-md border border-sky-200 bg-sky-50 px-2 py-0.5 text-[11px] font-semibold tracking-wide text-[#0F4C81]">
        <span className="h-1.5 w-1.5 rounded-full bg-[#0F4C81]" />
        Global
      </span>
    );
  }

  return (
    <span className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 bg-slate-100/90 px-2 py-0.5 text-[11px] font-semibold tracking-wide text-slate-600">
      <span className="h-1.5 w-1.5 rounded-full bg-slate-400" />
      REM
    </span>
  );
}

export function BondTypeBadge({ type }: { type: BondType }) {
  const styles: Record<BondType, string> = {
    FIXED: "border-slate-200 bg-slate-50 text-slate-700",
    CER: "border-teal-200/80 bg-teal-50/70 text-teal-800",
    TAMAR: "border-indigo-200/80 bg-indigo-50/70 text-indigo-800",
  };

  return (
    <span
      className={`inline-flex items-center rounded border px-1.5 py-0.5 font-mono text-[11px] font-medium tracking-wider ${styles[type]}`}
    >
      {type}
    </span>
  );
}
