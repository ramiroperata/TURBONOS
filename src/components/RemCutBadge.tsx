"use client";

import { formatDateAR } from "@/lib/format";
import { DEFAULT_REM_FRESHNESS, remFreshnessStatus } from "@/lib/remUpdater";

/**
 * Fecha de corte del REM (rem_defaults.json) siempre visible y, si el relevamiento
 * pasó los 35 días (WARN) o los 45 (STALE), un aviso ámbar discreto.
 */
export function RemCutBadge({
  surveyDate,
  ageDays,
  monthsFilledWithLongTerm,
}: {
  surveyDate: string;
  ageDays: number;
  monthsFilledWithLongTerm: number;
}) {
  const status = remFreshnessStatus(ageDays);
  const hint =
    status === "OK"
      ? `Relevamiento REM del ${formatDateAR(surveyDate)} (hace ${ageDays} días).`
      : `Relevamiento del ${formatDateAR(surveyDate)}, hace ${ageDays} días (aviso a los ${DEFAULT_REM_FRESHNESS.warnDays}, vencido a los ${DEFAULT_REM_FRESHNESS.staleDays}). ${monthsFilledWithLongTerm} de los próximos 12 meses se proyectan con el supuesto de largo plazo. Actualizalo con npm run rem:update.`;
  return (
    <>
      <span
        id="rem-cut-date"
        title={hint}
        className="inline-flex items-center rounded-md border border-[var(--border-hairline)] bg-[var(--surface-subtle)] px-2 py-0.5 font-mono text-[0.6875rem] text-[var(--ink-secondary)]"
      >
        Corte REM {formatDateAR(surveyDate)}
      </span>
      {status !== "OK" && (
        <span
          id="rem-freshness-badge"
          title={hint}
          className="inline-flex items-center rounded-md border border-[var(--signal-warn)] bg-[var(--signal-warn-soft)] px-2 py-0.5 text-[0.6875rem] font-semibold text-[var(--signal-warn)]"
        >
          {status === "STALE" ? "REM vencido" : "REM por vencer"} · {ageDays} días
        </span>
      )}
    </>
  );
}
