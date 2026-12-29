"use client";

import { useMemo, useState } from "react";
import { ratioNotices } from "@/engine/equity/ratioNotices";
import type { ScreenerDividends } from "@/engine/equity/screener";
import {
  buildDividendEvents,
  buildInsiderClusters,
  computeMarketRegime,
  type RegimeInputItem,
} from "@/engine/equity/strategiesRegime";
import { CORPORATE_ACTIONS } from "@/lib/equity/catalog";
import { CEDEAR_RATIOS } from "@/lib/equity/cedears";
import { formatDateAR, formatMoney, formatNumberAR, formatPct } from "@/lib/format";
import type { InsiderTrade } from "@/types/insiders";
import { SEGMENT_ON } from "../../segmented";
import { CARD, Stat, StatStrip, TableSkeleton } from "../equityParts";
import { noticeText } from "../RatioNotices";

function stretchTone(z: number | null) {
  if (z === null) return "text-[var(--ink-muted)]";
  if (z <= -1.5) return "font-semibold text-[var(--signal-pos)]";
  if (z >= 1.5) return "font-semibold text-[var(--signal-warn)]";
  return "text-[var(--ink-secondary)]";
}

export function RegimeEventsTab({
  mervalItems,
  cedearItems,
  insiderTrades,
  dividendsBySymbol,
  sessionISO,
  isLoading,
  onOpen,
}: {
  mervalItems: readonly RegimeInputItem[];
  cedearItems: readonly RegimeInputItem[];
  insiderTrades: readonly InsiderTrade[];
  dividendsBySymbol: Readonly<Record<string, ScreenerDividends>>;
  sessionISO: string;
  isLoading: boolean;
  onOpen: (symbol: string) => void;
}) {
  const [basket, setBasket] = useState<"merval" | "cedears">("merval");

  const mervalRegime = useMemo(() => computeMarketRegime("MSCI Merval", mervalItems), [mervalItems]);
  const cedearRegime = useMemo(() => computeMarketRegime("CEDEARs líquidos", cedearItems), [cedearItems]);
  const activeRegime = basket === "merval" ? mervalRegime : cedearRegime;

  const insiderClusters = useMemo(
    () => buildInsiderClusters(insiderTrades, sessionISO, 90),
    [insiderTrades, sessionISO]
  );
  const dividendEvents = useMemo(
    () => buildDividendEvents(dividendsBySymbol, sessionISO, 45),
    [dividendsBySymbol, sessionISO]
  );
  const ratioEvents = useMemo(
    () => ratioNotices(CORPORATE_ACTIONS, CEDEAR_RATIOS, sessionISO),
    [sessionISO]
  );

  if (isLoading && activeRegime.rows.length === 0) {
    return <TableSkeleton label="Calculando régimen de amplitud, correlación y eventos" />;
  }

  return (
    <div className="space-y-4">
      {/* Selector de canasta y KPIs de Régimen */}
      <div className={`${CARD} flex flex-wrap items-center justify-between gap-2 p-3`}>
        <div className="inline-flex rounded-lg bg-[var(--surface-subtle)] p-0.5" role="group" aria-label="Canasta de amplitud">
          {(
            [
              { id: "merval", label: `MSCI Merval (${mervalRegime.memberCount})` },
              { id: "cedears", label: `CEDEARs líquidos (${cedearRegime.memberCount})` },
            ] as const
          ).map((opt) => (
            <button
              key={opt.id}
              type="button"
              onClick={() => setBasket(opt.id)}
              className={`min-h-8 cursor-pointer rounded-md px-3 text-xs font-medium transition-colors ${
                basket === opt.id ? SEGMENT_ON : "text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>
        <span className="rounded-md bg-[var(--surface-muted)] px-2.5 py-1 text-xs font-medium text-[var(--ink-primary)]">
          Régimen: {activeRegime.regimeLabel}
        </span>
      </div>

      <StatStrip label="Indicadores de amplitud y correlación en USD CCL">
        <Stat
          label="Sobre SMA50"
          value={activeRegime.pctAboveSma50 === null ? "—" : formatPct(activeRegime.pctAboveSma50, 0)}
          hint={`${activeRegime.measuredSma50} medidos`}
        />
        <Stat
          label="Sobre SMA200"
          value={activeRegime.pctAboveSma200 === null ? "—" : formatPct(activeRegime.pctAboveSma200, 0)}
          hint={`${activeRegime.measuredSma200} medidos`}
        />
        <Stat
          label="Correlación media (60r)"
          value={activeRegime.avgPairwiseCorr60 === null ? "—" : formatNumberAR(activeRegime.avgPairwiseCorr60, 2)}
          hint={
            activeRegime.avgPairwiseCorrFull === null
              ? undefined
              : `Histórica ~1A: ${formatNumberAR(activeRegime.avgPairwiseCorrFull, 2)}`
          }
        />
        <Stat
          label="Dispersión (21r)"
          value={activeRegime.dispersion21dPct === null ? "—" : formatPct(activeRegime.dispersion21dPct, 1)}
          hint="Desvío estándar entre miembros"
        />
        <Stat
          label="Cerca de máx. / mín. 52s"
          value={`${activeRegime.near52wHighCount} / ${activeRegime.near52wLowCount}`}
          hint="A ≤5% del máx. / ≤10% del mín."
        />
      </StatStrip>

      {/* Tabla de Estiramiento de Corto Plazo */}
      <section className={`${CARD} overflow-hidden`}>
        <div className="border-b border-[var(--border-hairline)] px-4 py-3">
          <h3 className="text-sm font-semibold text-[var(--ink-primary)]">
            Estiramiento normalizado por volatilidad y cercanía a máximos 52 semanas ({activeRegime.label})
          </h3>
          <p className="mt-0.5 text-xs text-[var(--ink-secondary)]">
            `Z 20r` mide la distancia a la SMA20 dividida por la volatilidad realizada de 20 ruedas en USD CCL. Ordenado por mayor estiramiento absoluto.
          </p>
        </div>
        {activeRegime.rows.length === 0 ? (
          <p className="px-4 py-8 text-center text-xs text-[var(--ink-secondary)]">
            Sin historia suficiente en dólares CCL para esta canasta.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-xs">
              <thead>
                <tr className="border-b border-[var(--border-hairline)] text-[0.625rem] uppercase tracking-wider text-[var(--ink-muted)]">
                  <th className="px-3 py-2 text-left font-semibold">Papel</th>
                  <th className="px-2 py-2 text-right font-semibold">Z vs SMA20</th>
                  <th className="px-2 py-2 text-right font-semibold">Dist. SMA20</th>
                  <th className="px-2 py-2 text-right font-semibold">Dist. SMA50</th>
                  <th className="px-2 py-2 text-right font-semibold">Dist. SMA200</th>
                  <th className="px-2 py-2 text-right font-semibold">5 ruedas</th>
                  <th className="px-2 py-2 text-right font-semibold">21 ruedas</th>
                  <th className="px-3 py-2 text-right font-semibold">Desde máx. 52s</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-hairline)] font-mono tabular-nums">
                {activeRegime.rows.slice(0, 35).map((r) => (
                  <tr
                    key={r.key}
                    onClick={() => onOpen(r.symbol)}
                    className="cursor-pointer transition-colors hover:bg-[var(--surface-subtle)]"
                  >
                    <td className="px-3 py-2 font-sans">
                      <span className="font-semibold text-[var(--ink-primary)]">{r.symbol}</span>
                      <span className="block max-w-[10.5rem] truncate text-[0.6875rem] text-[var(--ink-muted)]">
                        {r.sector ?? r.name}
                      </span>
                    </td>
                    <td className={`px-2 py-2 text-right ${stretchTone(r.stretchZ20)}`}>
                      {r.stretchZ20 === null
                        ? "—"
                        : `${r.stretchZ20 > 0 ? "+" : ""}${formatNumberAR(r.stretchZ20, 2)}σ`}
                    </td>
                    <td className="px-2 py-2 text-right text-[var(--ink-primary)]">
                      {r.distSma20Pct === null ? "—" : formatPct(r.distSma20Pct, 1, true)}
                    </td>
                    <td className="px-2 py-2 text-right text-[var(--ink-secondary)]">
                      {r.distSma50Pct === null ? "—" : formatPct(r.distSma50Pct, 1, true)}
                    </td>
                    <td className="px-2 py-2 text-right text-[var(--ink-secondary)]">
                      {r.distSma200Pct === null ? "—" : formatPct(r.distSma200Pct, 1, true)}
                    </td>
                    <td className="px-2 py-2 text-right text-[var(--ink-secondary)]">
                      {r.ret5dPct === null ? "—" : formatPct(r.ret5dPct, 1, true)}
                    </td>
                    <td className="px-2 py-2 text-right text-[var(--ink-secondary)]">
                      {r.ret21dPct === null ? "—" : formatPct(r.ret21dPct, 1, true)}
                    </td>
                    <td className="px-3 py-2 text-right text-[var(--ink-secondary)]">
                      {r.from52wHighPct === null ? "—" : formatPct(r.from52wHighPct, 1)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Radar Event-Driven: Insiders + Dividendos + Cambios de Ratio */}
      <div className="grid gap-4 lg:grid-cols-2">
        <section className={`${CARD} p-4`}>
          <div className="mb-2.5 flex items-baseline justify-between gap-2">
            <h3 className="text-sm font-semibold text-[var(--ink-primary)]">Insiders SEC (últimos 90 días)</h3>
            <span className="text-[0.6875rem] text-[var(--ink-muted)]">Excluye planes 10b5-1 en clusters y sospechosos</span>
          </div>
          {insiderClusters.length === 0 ? (
            <p className="text-xs text-[var(--ink-secondary)]">
              Sin compras o ventas informadas en Form 4 durante los últimos 90 días.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-xs">
                <thead>
                  <tr className="border-b border-[var(--border-hairline)] text-[0.625rem] uppercase tracking-wider text-[var(--ink-muted)]">
                    <th className="py-1.5 pr-2 text-left font-semibold">Emisor</th>
                    <th className="px-2 py-1.5 text-right font-semibold">Compras / Ventas</th>
                    <th className="px-2 py-1.5 text-right font-semibold">Flujo neto US$</th>
                    <th className="py-1.5 pl-2 text-right font-semibold">Última</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-hairline)] font-mono tabular-nums">
                  {insiderClusters.slice(0, 12).map((c) => (
                    <tr key={c.ticker}>
                      <td className="py-2 pr-2 font-sans">
                        <div className="flex items-center gap-1.5">
                          <span className="font-semibold text-[var(--ink-primary)]">{c.ticker}</span>
                          {c.isClusterBuy && (
                            <span className="rounded bg-[var(--signal-pos-soft)] px-1.5 py-0.5 text-[0.625rem] font-semibold text-[var(--signal-pos)]">
                              Cluster ({c.distinctDiscretionaryBuyers})
                            </span>
                          )}
                        </div>
                        <span className="block max-w-[11rem] truncate text-[0.6875rem] text-[var(--ink-muted)]">
                          {c.company}
                        </span>
                      </td>
                      <td className="px-2 py-2 text-right text-[var(--ink-secondary)]">
                        {c.buyTrades} / {c.sellTrades}
                      </td>
                      <td
                        className={`px-2 py-2 text-right font-semibold ${
                          c.netUsd > 0
                            ? "text-[var(--signal-pos)]"
                            : c.netUsd < 0
                              ? "text-[var(--signal-neg)]"
                              : "text-[var(--ink-secondary)]"
                        }`}
                      >
                        {formatMoney(c.netUsd, "USD", true, 0)}
                      </td>
                      <td className="py-2 pl-2 text-right text-[var(--ink-muted)]">
                        {formatDateAR(c.lastTradeDate)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <section className={`${CARD} space-y-4 p-4`}>
          <div>
            <div className="mb-2 flex items-baseline justify-between gap-2">
              <h3 className="text-sm font-semibold text-[var(--ink-primary)]">Dividendos locales (±45 días)</h3>
              <span className="text-[0.6875rem] text-[var(--ink-muted)]">Avisos CNV con fecha ex</span>
            </div>
            {dividendEvents.length === 0 ? (
              <p className="text-xs text-[var(--ink-secondary)]">
                No hay cortes de dividendos locales registrados en esta ventana de 45 días.
              </p>
            ) : (
              <ul className="divide-y divide-[var(--border-hairline)] text-xs">
                {dividendEvents.slice(0, 8).map((ev, idx) => (
                  <li
                    key={`${ev.symbol}-${ev.exDate}-${idx}`}
                    onClick={() => onOpen(ev.symbol)}
                    className="flex cursor-pointer items-center justify-between gap-2 py-2 hover:bg-[var(--surface-subtle)]"
                  >
                    <div className="min-w-0">
                      <span className="font-semibold text-[var(--ink-primary)]">{ev.symbol}</span>{" "}
                      <span className="text-[var(--ink-secondary)]">
                        Ex {formatDateAR(ev.exDate)}
                        {ev.isUpcoming ? ` (en ${ev.daysFromToday} d)` : ""}
                      </span>
                      {ev.status !== "verified" && (
                        <span className="ml-1.5 rounded bg-[var(--signal-warn-soft)] px-1 py-0.5 text-[0.625rem] text-[var(--signal-warn)]">
                          sin verificar
                        </span>
                      )}
                    </div>
                    <span className="shrink-0 font-mono text-[var(--ink-primary)]">
                      {ev.amountPerShare === null
                        ? ev.kind === "in_kind"
                          ? "En especie"
                          : "s/d"
                        : `${ev.currency} ${formatNumberAR(ev.amountPerShare, 2)}`}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="border-t border-[var(--border-hairline)] pt-3">
            <h3 className="mb-2 text-sm font-semibold text-[var(--ink-primary)]">
              Cambios de ratio y splits de CEDEARs
            </h3>
            {ratioEvents.length === 0 ? (
              <p className="text-xs text-[var(--ink-secondary)]">
                Sin cambios de ratio ni splits anunciados o recientes (30 días).
              </p>
            ) : (
              <ul className="space-y-1.5 text-xs text-[var(--ink-secondary)]">
                {ratioEvents.map((n) => (
                  <li key={`${n.symbol}-${n.date}`} className="rounded-lg bg-[var(--surface-subtle)] px-2.5 py-1.5">
                    {noticeText(n)}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
