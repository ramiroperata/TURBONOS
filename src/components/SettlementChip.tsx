import { Calendar } from "lucide-react";
import { getSettlementDateTPlus1 } from "@/engine/dcfEngine";
import { formatDateAR } from "@/lib/format";

/** Liquidación con la que se calculan las tasas. Antes de abrir la rueda aclara de qué cierre son los precios. */
export function SettlementChip({
  valuationDateISO,
  todayISO,
  className,
}: {
  valuationDateISO: string;
  todayISO: string;
  className: string;
}) {
  return (
    <div
      className={`hidden items-center gap-1.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-subtle)] px-2 py-1 text-xs text-[var(--ink-muted)] ${className}`}
    >
      <Calendar className="h-3.5 w-3.5" />
      {valuationDateISO < todayISO && <span className="hidden lg:inline">Precios del {formatDateAR(valuationDateISO).slice(0, 5)}</span>}
      <span>T+1</span>
      <span className="font-mono font-semibold tabular-nums text-[var(--ink-primary)]">
        {formatDateAR(getSettlementDateTPlus1(valuationDateISO))}
      </span>
    </div>
  );
}
