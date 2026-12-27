"use client";

import { useMemo, useState } from "react";
import { ebitdaGapReason } from "@/engine/issuerCredit";
import { formatDateAR, formatMonthLabel } from "@/lib/format";
import { CREDIT_METADATA, ISSUER_CREDITS, formatIndicator, indicator, type IndicatorKey } from "./issuerCredits";
import { InfoTip } from "../InfoTip";

const COLUMNS = (
  ["ebitda", "debt", "netDebt", "debtToEbitda", "netDebtToEbitda", "ebitdaToFinanceCosts", "liquidityToShortDebt", "shortDebtPct", "liabilitiesToEquity"] as const
).map(indicator);

type Sort = { key: IndicatorKey | "name"; desc: boolean };

/** Todos los emisores con el último balance, uno al lado del otro. */
export function IssuersTable({ onOpenIssuer }: { onOpenIssuer: (name: string) => void }) {
  const [sort, setSort] = useState<Sort>({ key: "name", desc: false });

  const rows = useMemo(() => {
    const direction = sort.desc ? -1 : 1;
    return [...ISSUER_CREDITS].sort((a, b) => {
      const byName = a.issuer.name.localeCompare(b.issuer.name, "es");
      if (sort.key === "name") return direction * byName;
      const [x, y] = [a.latest?.[sort.key] ?? null, b.latest?.[sort.key] ?? null];
      // Lo que no tiene dato va siempre al final.
      if (x === null || y === null) return x === y ? byName : x === null ? 1 : -1;
      return direction * (x - y) || byName;
    });
  }, [sort]);

  const header = (key: Sort["key"], label: string, help?: string) => (
    <th
      key={key}
      aria-sort={sort.key === key ? (sort.desc ? "descending" : "ascending") : "none"}
      className={key === "name" ? "py-2 pl-2 pr-2" : "px-1.5 py-2 text-right"}
      title={help}
    >
      <button
        type="button"
        onClick={() => setSort((s) => ({ key, desc: s.key === key ? !s.desc : key !== "name" }))}
        className={`cursor-pointer uppercase tracking-wider hover:text-[var(--ink-primary)] ${key === "name" ? "text-left" : "text-right"}`}
      >
        {label}
        {sort.key === key && (sort.desc ? " ↓" : " ↑")}
      </button>
    </th>
  );

  return (
    <div className="space-y-3 p-4">
      <div className="flex items-center gap-0.5 text-[0.6875rem] text-[var(--ink-secondary)]">
        <p>{rows.length} emisores</p>
        <InfoTip label="Datos de los balances">
          Son datos de los balances, no una recomendación ni una calificación. Cada sector se financia distinto: un mismo número no
          dice lo mismo en una petrolera que en una inmobiliaria. EBITDA de los últimos 12 meses. Fuente: {CREDIT_METADATA.source};
          dólares al A3500. Actualizado el {formatDateAR(CREDIT_METADATA.updatedISO)}.
        </InfoTip>
      </div>
      <div className="overflow-x-auto">
        <table id="issuers-table" className="w-full min-w-[60rem] border-collapse text-left text-xs">
          <thead>
            <tr className="border-b border-[var(--border-hairline)] bg-[var(--surface-subtle)] text-[0.625rem] font-semibold text-[var(--ink-muted)]">
              {header("name", "Emisor")}
              <th className="px-1.5 py-2 uppercase tracking-wider">Balance</th>
              {COLUMNS.map((c) => header(c.key, c.short, c.help))}
            </tr>
          </thead>
          <tbody className="divide-y divide-[var(--border-hairline)] font-mono tabular-nums">
            {rows.map((credit) => {
              const { issuer, latest } = credit;
              const gap = ebitdaGapReason(credit);
              return (
                <tr key={issuer.name} onClick={() => onOpenIssuer(issuer.name)} className="cursor-pointer hover:bg-[var(--surface-hover)]">
                  <td className="py-2 pl-2 pr-2 font-sans">
                    <button
                      type="button"
                      aria-label={`Ver ficha de ${issuer.name}`}
                      className="cursor-pointer text-left font-semibold text-[var(--ink-primary)] hover:underline"
                    >
                      {issuer.name}
                    </button>
                    <div className="text-[0.625rem] text-[var(--ink-muted)]">{issuer.sector}</div>
                  </td>
                  <td className="whitespace-nowrap px-1.5 py-2 text-[var(--ink-secondary)]">
                    {latest ? formatMonthLabel(latest.closeISO.slice(0, 7)) : "sin dato"}
                  </td>
                  {COLUMNS.map((c) => {
                    const empty = latest === null || latest[c.key] === null;
                    return (
                      <td
                        key={c.key}
                        title={empty && c.key.toLowerCase().includes("ebitda") ? (gap ?? undefined) : undefined}
                        className={`whitespace-nowrap px-1.5 py-2 text-right ${
                          empty ? "font-sans text-[0.6875rem] text-[var(--ink-muted)]" : "text-[var(--ink-primary)]"
                        }`}
                      >
                        {formatIndicator(credit, latest, c)}
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
