"use client";

import { ebitdaGapReason } from "@/engine/issuerCredit";
import { formatDateAR } from "@/lib/format";
import { findIssuerCredit, formatIndicator, indicator } from "./issuerCredits";

const SHOWN = (
  ["ebitda", "netDebt", "netDebtToEbitda", "ebitdaToFinanceCosts", "liabilitiesToEquity", "debtToEbitda", "liquidityToShortDebt", "shortDebtPct"] as const
).map(indicator);
const SHOWN_BANK = (["liquidity", "equityToAssetsPct", "liabilitiesToEquity"] as const).map(indicator);

/** Resumen del emisor dentro del detalle de una ON. */
export function IssuerCreditCard({ issuerName, onOpen }: { issuerName: string; onOpen: () => void }) {
  const credit = findIssuerCredit(issuerName);
  if (!credit?.latest) return null;
  const gap = credit.issuer.isBank ? null : ebitdaGapReason(credit);
  return (
    <section className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-panel)] p-4">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--ink-secondary)]">
          Deuda de {credit.issuer.name} · balance al {formatDateAR(credit.latest.closeISO)}
        </h3>
        <button
          type="button"
          onClick={onOpen}
          className="cursor-pointer rounded-md border border-[var(--border-hairline)] px-2.5 py-1 text-[0.6875rem] font-semibold text-[var(--ink-primary)] hover:bg-[var(--surface-hover)]"
        >
          Ver ficha del emisor
        </button>
      </div>
      <dl className="grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-4">
        {(credit.issuer.isBank ? SHOWN_BANK : SHOWN).map((i) => (
          <div key={i.key} title={i.help}>
            <dt className="text-[0.625rem] uppercase tracking-wider text-[var(--ink-muted)]">{i.short}</dt>
            <dd className="font-mono text-xs font-semibold tabular-nums text-[var(--ink-primary)]">
              {formatIndicator(credit, credit.latest, i)}
            </dd>
          </div>
        ))}
      </dl>
      {gap && <p className="mt-3 text-[0.6875rem] text-[var(--ink-muted)]">Sin EBITDA de 12 meses: {gap}</p>}
    </section>
  );
}
