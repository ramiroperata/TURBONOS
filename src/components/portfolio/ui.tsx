"use client";

import type { ReactNode } from "react";

/** Las piezas de la vista Macro, para que Cartera se vea y se use igual. */
export {
  ChartFrame,
  DataTable,
  EmptyChart,
  Figures,
  GRID_PROPS,
  Legend,
  MacroCard as Card,
  MAIN_COLOR,
  monthTicksOf,
  REFERENCE_COLOR,
  Segmented,
  SESSION_AXIS_PROPS,
  SignedNumber,
  SourceIssue,
  TableToggle,
  TooltipBox,
  Y_AXIS_PROPS,
  type DataColumn,
  type Figure,
} from "../macro/parts";

/** Un número grande con su nombre, para la fila de arriba. */
export function Kpi({
  label,
  value,
  hint,
  tone,
}: {
  label: string;
  value: ReactNode;
  hint?: ReactNode;
  /** Verde o rojo según el signo. */
  tone?: number | null;
}) {
  const color =
    tone === undefined || tone === null || tone === 0
      ? "text-[var(--ink-primary)]"
      : tone > 0
        ? "text-[var(--signal-pos)]"
        : "text-[var(--signal-neg)]";
  return (
    <div className="min-w-0 rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-panel)] p-3.5 shadow-[var(--shadow-card)]">
      <p className="text-[0.8125rem] text-[var(--ink-secondary)]">{label}</p>
      <p className={`mt-0.5 truncate text-xl font-semibold tabular-nums ${color}`}>{value}</p>
      {hint && <p className="mt-0.5 text-xs leading-snug text-[var(--ink-secondary)]">{hint}</p>}
    </div>
  );
}

/** "AAPL, KO y 3 más". */
export const listNames = (names: readonly string[]): string =>
  names.length <= 4 ? names.join(", ") : `${names.slice(0, 3).join(", ")} y ${names.length - 3} más`;
