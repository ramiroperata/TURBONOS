"use client";

import { useMemo, useState } from "react";
import type { ScreenerRow } from "@/engine/equity/screener";
import { buildCapitalStructureDashboard } from "@/engine/equity/strategiesCapitalStructure";
import { paperOfIssuer } from "@/lib/equity/companies";
import { formatDateAR, formatNumberAR, formatPct } from "@/lib/format";
import type { CompanyBonds } from "../company/companyParts";
import { SEGMENT_ON } from "../../segmented";
import { CARD, Stat, StatStrip, TableSkeleton } from "../equityParts";

function erpTone(v: number | null) {
  if (v === null || !Number.isFinite(v)) return "text-[var(--ink-muted)]";
  if (v >= 3) return "font-semibold text-[var(--signal-pos)]";
  if (v < 0) return "font-semibold text-[var(--signal-warn)]";
  return "text-[var(--ink-primary)]";
}

export function CapitalStructureTab({
  bonds,
  screenerRows,
  isLoading,
  onOpen,
}: {
  bonds: CompanyBonds;
  screenerRows: readonly ScreenerRow[];
  isLoading: boolean;
  onOpen: (symbol: string) => void;
}) {
  const [sortBy, setSortBy] = useState<"erpFcf" | "erpEarnings" | "onYtm" | "leverage">("erpFcf");

  const dashboard = useMemo(
    () =>
      buildCapitalStructureDashboard({
        bondRows: bonds.rows,
        screenerRows,
        convention: bonds.convention,
        paperOfIssuer,
      }),
    [bonds.rows, screenerRows, bonds.convention]
  );

  const sortedRows = useMemo(() => {
    return [...dashboard.rows].sort((a, b) => {
      if (sortBy === "erpEarnings") return (b.erpEarningsPp ?? -Infinity) - (a.erpEarningsPp ?? -Infinity);
      if (sortBy === "onYtm") return b.onYtmRefPct - a.onYtmRefPct;
      if (sortBy === "leverage") return (b.netDebtToEbitda ?? -Infinity) - (a.netDebtToEbitda ?? -Infinity);
      return (b.erpFcfPp ?? -Infinity) - (a.erpFcfPp ?? -Infinity);
    });
  }, [dashboard.rows, sortBy]);

  if (isLoading && dashboard.rows.length === 0) {
    return <TableSkeleton label="Cruzando acciones con la curva de ONs de cada emisor" />;
  }

  const convLabel = bonds.convention === "sa" ? "TIR SA" : "TIR TEA";
  const basisLabel = bonds.basis === "ccl" ? "CCL" : "MEP";

  return (
    <div className="space-y-3.5">
      <StatStrip label="Resumen de estructura de capital (Acción vs ON)">
        <Stat label="Emisores cruzados" value={formatNumberAR(dashboard.rows.length, 0)} hint="Con acción y ON valuada" />
        <Stat
          label={`Mediana ${convLabel} ON`}
          value={dashboard.medianOnYtmPct === null ? "—" : formatPct(dashboard.medianOnYtmPct, 2)}
          hint={`En USD (${basisLabel})`}
        />
        <Stat
          label="Mediana ERP (E/P − ON)"
          value={
            dashboard.medianErpEarningsPp === null
              ? "—"
              : `${dashboard.medianErpEarningsPp > 0 ? "+" : ""}${formatNumberAR(dashboard.medianErpEarningsPp, 1)} pp`
          }
          hint="Earnings Yield menos TIR ON"
        />
        <Stat
          label="Mediana ERP (FCF − ON)"
          value={
            dashboard.medianErpFcfPp === null
              ? "—"
              : `${dashboard.medianErpFcfPp > 0 ? "+" : ""}${formatNumberAR(dashboard.medianErpFcfPp, 1)} pp`
          }
          hint="FCF Yield menos TIR ON"
        />
      </StatStrip>

      <div className={`${CARD} flex flex-wrap items-center justify-between gap-2 p-3`}>
        <p className="text-xs text-[var(--ink-secondary)]">
          Compara el rendimiento implícito de la acción (E/P, FCF Yield y Dividendo) contra la {convLabel} en USD ({basisLabel}) de la ON más operada del mismo emisor.
        </p>
        <div className="inline-flex rounded-lg bg-[var(--surface-subtle)] p-0.5" role="group" aria-label="Ordenar emisores">
          {(
            [
              { id: "erpFcf", label: "ERP FCF" },
              { id: "erpEarnings", label: "ERP E/P" },
              { id: "onYtm", label: "TIR ON" },
              { id: "leverage", label: "Deuda/EBITDA" },
            ] as const
          ).map((opt) => (
            <button
              key={opt.id}
              type="button"
              onClick={() => setSortBy(opt.id)}
              className={`min-h-7 cursor-pointer rounded-md px-2.5 text-xs font-medium transition-colors ${
                sortBy === opt.id ? SEGMENT_ON : "text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>
      </div>

      <section className={`${CARD} overflow-hidden`}>
        <div className="border-b border-[var(--border-hairline)] px-4 py-3">
          <h3 className="text-sm font-semibold text-[var(--ink-primary)]">
            Estructura de Capital: Equity vs Crédito Corporativo
          </h3>
          <p className="mt-0.5 text-xs text-[var(--ink-secondary)]">
            Un clic en el ticker abre la ficha de la acción; un clic en la ON abre el perfil crediticio del emisor.
          </p>
        </div>
        {sortedRows.length === 0 ? (
          <p className="px-4 py-8 text-center text-xs text-[var(--ink-secondary)]">
            Todavía no hay emisores con precios simultáneos de acción y ONs verificadas.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-xs">
              <thead>
                <tr className="border-b border-[var(--border-hairline)] text-[0.625rem] uppercase tracking-wider text-[var(--ink-muted)]">
                  <th className="px-3 py-2 text-left font-semibold">Emisor / Papel</th>
                  <th className="px-2 py-2 text-left font-semibold">ON ref.</th>
                  <th className="px-2 py-2 text-right font-semibold">{convLabel} ON</th>
                  <th className="px-2 py-2 text-right font-semibold">E/P</th>
                  <th className="px-2 py-2 text-right font-semibold">ERP E/P</th>
                  <th className="px-2 py-2 text-right font-semibold">FCF Yield</th>
                  <th className="px-2 py-2 text-right font-semibold">ERP FCF</th>
                  <th className="px-2 py-2 text-right font-semibold">Div. Yield</th>
                  <th className="px-2 py-2 text-right font-semibold">DN / EBITDA</th>
                  <th className="px-3 py-2 text-left font-semibold">Lectura</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-hairline)] font-mono tabular-nums">
                {sortedRows.map((r) => (
                  <tr
                    key={`${r.list}:${r.symbol}`}
                    onClick={() => onOpen(r.symbol)}
                    className="cursor-pointer transition-colors hover:bg-[var(--surface-subtle)]"
                  >
                    <td className="px-3 py-2 font-sans">
                      <div className="flex items-center gap-1.5">
                        <span className="font-semibold text-[var(--ink-primary)]">{r.symbol}</span>
                        <span className="rounded bg-[var(--surface-muted)] px-1 py-0.5 text-[0.625rem] text-[var(--ink-muted)]">
                          {r.base ?? "s/d"}
                        </span>
                      </div>
                      <span className="block max-w-[11rem] truncate text-[0.6875rem] text-[var(--ink-muted)]">
                        {r.issuer}
                      </span>
                    </td>
                    <td className="px-2 py-2 font-sans">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          bonds.onOpenIssuer?.(r.issuer);
                        }}
                        disabled={!bonds.onOpenIssuer}
                        className="cursor-pointer font-mono font-semibold text-[var(--ink-primary)] underline decoration-[var(--border-strong)] underline-offset-2 disabled:cursor-default disabled:no-underline"
                      >
                        {r.refBondTicker}
                      </button>
                      <span className="block text-[0.6875rem] text-[var(--ink-muted)]">
                        Ley {r.refBondLaw} · vto. {formatDateAR(r.refBondMaturity)} ({r.bondCount})
                      </span>
                    </td>
                    <td className="px-2 py-2 text-right">
                      <div className="font-semibold text-[var(--ink-primary)]">{formatPct(r.onYtmRefPct, 2)}</div>
                      {r.bondCount > 1 && (
                        <div className="text-[0.6875rem] text-[var(--ink-muted)]">
                          {formatNumberAR(r.onYtmLowPct, 1)}–{formatNumberAR(r.onYtmHighPct, 1)}%
                        </div>
                      )}
                    </td>
                    <td className="px-2 py-2 text-right text-[var(--ink-secondary)]">
                      {r.earningsYieldPct === null ? "—" : formatPct(r.earningsYieldPct, 1)}
                    </td>
                    <td className={`px-2 py-2 text-right ${erpTone(r.erpEarningsPp)}`}>
                      {r.erpEarningsPp === null
                        ? "—"
                        : `${r.erpEarningsPp > 0 ? "+" : ""}${formatNumberAR(r.erpEarningsPp, 1)} pp`}
                    </td>
                    <td className="px-2 py-2 text-right text-[var(--ink-secondary)]">
                      {r.fcfYieldPct === null ? "—" : formatPct(r.fcfYieldPct, 1)}
                    </td>
                    <td className={`px-2 py-2 text-right ${erpTone(r.erpFcfPp)}`}>
                      {r.erpFcfPp === null
                        ? "—"
                        : `${r.erpFcfPp > 0 ? "+" : ""}${formatNumberAR(r.erpFcfPp, 1)} pp`}
                    </td>
                    <td className="px-2 py-2 text-right text-[var(--ink-secondary)]">
                      {r.dividendYieldPct === null ? "—" : formatPct(r.dividendYieldPct, 1)}
                    </td>
                    <td className="px-2 py-2 text-right text-[var(--ink-secondary)]">
                      {r.netDebtToEbitda === null ? "—" : `${formatNumberAR(r.netDebtToEbitda, 1)}x`}
                    </td>
                    <td className="px-3 py-2 font-sans">
                      <div className="flex flex-wrap gap-1">
                        {r.tags.map((tag) => (
                          <span
                            key={tag}
                            className="rounded bg-[var(--surface-muted)] px-1.5 py-0.5 text-[0.6875rem] text-[var(--ink-secondary)]"
                          >
                            {tag}
                          </span>
                        ))}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p className="border-t border-[var(--border-hairline)] px-4 py-2.5 text-[0.6875rem] text-[var(--ink-muted)]">
          En emisores con balance en ARS (NIC 29), E/P y FCF Yield son rendimientos reales mientras la TIR de la ON es en dólares nominales. Diagnóstico descriptivo, sin recomendación de compra ni venta.
        </p>
      </section>
    </div>
  );
}
