import { formatDateAR } from "@/lib/format";
import type { UstCurve } from "@/types/turbonos";

/** Fuente y fecha de la curva UST detrás de los spreads, el Z-spread y la PD. */
export function UstCurveNote({ ust, className = "" }: { ust: UstCurve; className?: string }) {
  const official = ust.source === "US_TREASURY_OFFICIAL";
  return (
    <p
      data-testid="ust-curve-note"
      className={`text-[0.6875rem] ${official ? "text-[var(--ink-secondary)]" : "text-[var(--signal-warn)]"} ${className}`}
    >
      {official
        ? `Curva UST: Tesoro de EE.UU., oficial al ${formatDateAR(ust.asOfDate)}.`
        : `Curva UST de respaldo, al ${formatDateAR(ust.asOfDate)}: sin datos en vivo del Tesoro de EE.UU.`}
    </p>
  );
}
