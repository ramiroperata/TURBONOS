"use client";

import { useState } from "react";
import { ChevronDown, CircleAlert, CircleCheck, TriangleAlert } from "lucide-react";
import { cashName } from "@/engine/portfolio/portfolioState";
import type { HealthIndicator, HealthSeverity } from "@/engine/portfolio/health";
import { formatMoney } from "@/lib/format";
import { eventNames } from "@/lib/portfolio/migrationReview";
import type { PortfolioV2Reading } from "./context";
import type { PortfolioNotice } from "./NoticeStack";
import { usePortfolio } from "./PortfolioProvider";
import { listNames } from "./ui";

const ICON = { ok: CircleCheck, warn: TriangleAlert, error: CircleAlert } as const;
const COLOR: Record<HealthSeverity, string> = { ok: "text-[var(--signal-pos)]", warn: "text-[var(--signal-warn)]", error: "text-[var(--signal-neg)]" };
const FRAME: Record<HealthSeverity, string> = {
  ok: "border-[var(--border-hairline)]",
  warn: "border-[var(--signal-warn)]",
  error: "border-[var(--signal-neg)]",
};
const TITLE: Record<HealthSeverity, string> = { ok: "Los datos están completos", warn: "Hay datos para revisar", error: "Hay datos que cambian el resultado" };
const SEVERITY_NAME: Record<HealthSeverity, string> = { ok: "bien", warn: "para revisar", error: "con error" };
const NAMES_SHOWN = 6;
const ACTION =
  "inline-flex min-h-9 cursor-pointer items-center rounded-lg border border-[var(--border-strong)] px-3 text-[0.8125rem] font-medium text-[var(--ink-primary)] hover:bg-[var(--surface-subtle)]";

/** Las dos salidas a una caja negativa. La app nunca inventa el depósito que falta. */
export function CashActions({ onDeposit }: { onDeposit: () => void }) {
  const { store, state } = usePortfolio();
  return (
    <div className="flex flex-wrap gap-2">
      <button type="button" onClick={onDeposit} className={ACTION}>
        Cargar un depósito o saldo inicial
      </button>
      {state.cashMode === "full" && (
        <button type="button" onClick={() => void store.setCashMode("invested_only")} className={ACTION}>
          Medir sobre capital invertido (sin caja)
        </button>
      )}
    </div>
  );
}

/** Calidad de los datos: una línea arriba del Resumen y, abierta, los ocho controles. */
export function HealthPanel({
  v2,
  onDeposit,
  extraNotices = [],
}: {
  v2: PortfolioV2Reading;
  onDeposit: () => void;
  extraNotices?: readonly PortfolioNotice[];
}) {
  const { health, unified, snapshot } = v2;
  const { state } = usePortfolio();
  const [isOpen, setIsOpen] = useState(false);
  const effectiveStatus: HealthSeverity = health.overallStatus === "ok" && extraNotices.length > 0 ? "warn" : health.overallStatus;
  const Icon = ICON[effectiveStatus];
  const cash = health.indicators.find((i) => i.id === "negative_cash")!;
  const hasNegativeCash = cash.severity !== "ok";
  const urgentNotices = extraNotices.filter((n) => n.urgent);
  const nonUrgentNotices = extraNotices.filter((n) => !n.urgent);

  const namesOf = (i: HealthIndicator): string[] => {
    if (i.id === "negative_cash") {
      return snapshot.quality.negativeCashAccounts.map((a) => {
        const account = state.accounts.find((x) => x.id === a.accountId)?.label ?? "Cuenta";
        return `${account}: ${formatMoney(a.balance, a.currency === "ARS" ? "ARS" : "USD", false, 0)} en ${cashName(a.currency)}`;
      });
    }
    if (i.id === "missing_historical_fx") return [...new Set(eventNames(i.affectedIds, unified.auditLog))];
    const symbols = new Map(unified.lots.map((l) => [l.instrument.instrumentId, l.instrument.symbol]));
    return [...new Set(i.affectedIds.map((id) => symbols.get(id) ?? id))];
  };
  const counts = [
    health.errorCount > 0 ? `${health.errorCount} con error` : null,
    health.warnCount > 0 ? `${health.warnCount} para revisar` : null,
    `${health.okCount} bien`,
  ].filter((t) => t !== null);
  const noticesSummary =
    extraNotices.length > 0
      ? ` · ${extraNotices.length} ${extraNotices.length === 1 ? "aviso" : "avisos"} (${listNames(extraNotices.map((n) => n.title))})`
      : "";

  return (
    <section aria-label="Calidad de los datos" className={`rounded-xl border bg-[var(--surface-panel)] ${FRAME[effectiveStatus]}`}>
      <button
        type="button"
        aria-expanded={isOpen}
        aria-controls="pf-salud"
        onClick={() => setIsOpen((v) => !v)}
        className="flex min-h-11 w-full cursor-pointer items-center gap-2.5 px-3 py-2 text-left text-[0.8125rem] text-[var(--ink-primary)]"
      >
        <Icon aria-hidden className={`h-4 w-4 shrink-0 ${COLOR[effectiveStatus]}`} />
        <span className="min-w-0 flex-1">
          <strong className="font-semibold">{TITLE[effectiveStatus]}.</strong>{" "}
          <span className="text-[var(--ink-secondary)]">
            {counts.join(", ")}
            {noticesSummary}.
          </span>
        </span>
        <ChevronDown aria-hidden className={`h-4 w-4 shrink-0 text-[var(--ink-secondary)] transition-transform ${isOpen ? "rotate-180" : ""}`} />
      </button>
      {cash.severity === "error" && (
        <div className="space-y-2 border-t border-[var(--border-hairline)] px-3 py-2.5 text-[0.8125rem] text-[var(--ink-primary)]">
          <p>
            <strong className="font-semibold">Caja negativa.</strong> Hay compras sin el depósito que las pagó, y el patrimonio da de menos: {namesOf(cash).slice(0, 3).join("; ")}.
          </p>
          <CashActions onDeposit={onDeposit} />
        </div>
      )}
      {urgentNotices.length > 0 && (
        <ul role="status" className="space-y-2 border-t border-[var(--border-hairline)] bg-[var(--signal-warn-soft)] px-3 py-2.5 text-[0.8125rem] text-[var(--ink-primary)]">
          {urgentNotices.map((n) => (
            <li key={n.title}>{n.body}</li>
          ))}
        </ul>
      )}
      {isOpen && (
        <div id="pf-salud" className="border-t border-[var(--border-hairline)]">
          {nonUrgentNotices.length > 0 && (
            <div className="border-b border-[var(--border-hairline)] bg-[var(--signal-warn-soft)] px-3 py-2.5">
              <h4 className="mb-1.5 text-xs font-semibold uppercase tracking-wider text-[var(--ink-secondary)]">Avisos operativos</h4>
              <ul className="space-y-1.5 text-[0.8125rem] text-[var(--ink-primary)]">
                {nonUrgentNotices.map((n) => (
                  <li key={n.title}>{n.body}</li>
                ))}
              </ul>
            </div>
          )}
          <ul className="grid gap-x-8 px-3 lg:grid-cols-2">
            {health.indicators.map((i) => {
              const RowIcon = ICON[i.severity];
              const names = i.severity === "ok" ? [] : namesOf(i);
              return (
                <li key={i.id} className="flex gap-2.5 border-b border-[var(--border-hairline)] py-2.5 text-[0.8125rem] last:border-b-0">
                  <RowIcon aria-hidden className={`mt-0.5 h-4 w-4 shrink-0 ${COLOR[i.severity]}`} />
                  <div className="min-w-0">
                    <h4 className="font-medium text-[var(--ink-primary)]">
                      {i.label}
                      <span className="sr-only">, {SEVERITY_NAME[i.severity]}</span>
                    </h4>
                    <p className="text-[var(--ink-secondary)]">{i.summary}</p>
                    {names.length > 0 && (
                      <p className="text-[var(--ink-primary)]">
                        {names.slice(0, NAMES_SHOWN).join(", ")}
                        {names.length > NAMES_SHOWN && ` y ${names.length - NAMES_SHOWN} más`}
                      </p>
                    )}
                    {i.action && <p className="text-xs text-[var(--ink-secondary)]">{i.action}</p>}
                    {i.id === "negative_cash" && hasNegativeCash && cash.severity === "warn" && (
                      <div className="mt-2">
                        <CashActions onDeposit={onDeposit} />
                      </div>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </section>
  );
}
