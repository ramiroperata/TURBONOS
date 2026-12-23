"use client";

import { useMemo, useState } from "react";
import { Gavel } from "lucide-react";
import type { BondValuation, TreasuryAuction } from "@/types/turbonos";
import type { PrimaryAuctionContext } from "@/engine/primaryAuctionEngine";
import { UpcomingAuctionPanel } from "./UpcomingAuctionPanel";
import { computeAuctionAnalytics } from "@/engine/auctionEngine";
import { formatNumberAR, formatShortDateAR } from "@/lib/format";

interface AuctionPanelProps {
  auctions: TreasuryAuction[];
  valuations: BondValuation[];
  primaryAuctionContext: PrimaryAuctionContext | null;
  onSelectBond: (ticker: string) => void;
}

type AuctionTab = "UPCOMING" | "HISTORY";

export function AuctionPanel({
  auctions,
  valuations,
  primaryAuctionContext,
  onSelectBond,
}: AuctionPanelProps) {
  const [tab, setTab] = useState<AuctionTab>(primaryAuctionContext ? "UPCOMING" : "HISTORY");
  const active: AuctionTab = primaryAuctionContext ? tab : "HISTORY";

  return (
    <div className="space-y-2">
      <div
        className="inline-flex items-center rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-subtle)] p-0.5 text-xs"
        role="tablist"
        aria-label="Licitaciones del Tesoro"
      >
        {(
          [
            ["UPCOMING", "Próxima Licitación"],
            ["HISTORY", "Histórico de Licitaciones"],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={active === id}
            disabled={id === "UPCOMING" && !primaryAuctionContext}
            onClick={() => setTab(id)}
            className={`cursor-pointer rounded-md px-3 py-1 font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
              active === id
                ? "bg-[var(--surface-elevated)] text-[var(--brand-accent)] shadow-[var(--shadow-card)]"
                : "text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
            }`}
          >
            {label}
          </button>
        ))}
      </div>
      {active === "UPCOMING" && primaryAuctionContext ? (
        <UpcomingAuctionPanel context={primaryAuctionContext} valuations={valuations} onSelectBond={onSelectBond} />
      ) : (
        <HistoricalAuctions auctions={auctions} valuations={valuations} onSelectBond={onSelectBond} />
      )}
    </div>
  );
}

function HistoricalAuctions({
  auctions,
  valuations,
  onSelectBond,
}: Omit<AuctionPanelProps, "primaryAuctionContext">) {
  const [selectedId, setSelectedId] = useState<string>(auctions[0]?.id ?? "");

  const activeAuction = useMemo(
    () => auctions.find((a) => a.id === selectedId) ?? auctions[0] ?? null,
    [auctions, selectedId]
  );

  const analytics = useMemo(
    () => (activeAuction ? computeAuctionAnalytics(activeAuction, valuations) : null),
    [activeAuction, valuations]
  );

  if (!analytics) return null;

  return (
    <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-panel)] p-4 shadow-[var(--shadow-card)] sm:p-5 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="flex items-center gap-2 text-sm font-bold tracking-tight text-[var(--ink-primary)]">
            <Gavel className="h-4 w-4 text-[var(--brand-accent)]" />
            Última licitación del Tesoro
          </h3>
          <p className="mt-0.5 text-xs font-medium text-[var(--ink-secondary)]">
            {analytics.headline}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {auctions.map((a) => (
            <button
              key={a.id}
              type="button"
              onClick={() => setSelectedId(a.id)}
              className={`rounded-md border px-2.5 py-1 font-mono text-[11px] font-semibold transition-colors cursor-pointer ${
                a.id === analytics.auction.id
                  ? "border-[var(--brand-accent)] bg-[var(--brand-soft)] text-[var(--brand-accent)]"
                  : "border-[var(--border-hairline)] bg-[var(--surface-subtle)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
              }`}
            >
              {a.label}
            </button>
          ))}
        </div>
      </div>

      {/* KPIs */}
      <div className="grid grid-cols-3 gap-2.5 font-mono tabular-nums">
        <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-subtle)] px-3 py-2">
          <div className="font-sans text-[10px] uppercase tracking-wider text-[var(--ink-muted)]">
            Adjudicado
          </div>
          <div className="text-sm font-bold text-[var(--ink-primary)]">
            ${formatNumberAR(analytics.auction.awardedBillionsArs, 2)} bill.
          </div>
        </div>
        <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-subtle)] px-3 py-2">
          <div className="font-sans text-[10px] uppercase tracking-wider text-[var(--ink-muted)]">
            Rollover
          </div>
          <div
            className={`text-sm font-bold ${
              analytics.rolloverPct >= 100 ? "text-[var(--signal-pos)]" : "text-[var(--ink-primary)]"
            }`}
          >
            {formatNumberAR(analytics.rolloverPct, 0)}%
          </div>
        </div>
        <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-subtle)] px-3 py-2">
          <div className="font-sans text-[10px] uppercase tracking-wider text-[var(--ink-muted)]">
            Bid-to-Cover
          </div>
          <div className="text-sm font-bold text-[var(--brand-accent)]">
            {formatNumberAR(analytics.bidToCover, 2)}x
          </div>
        </div>
      </div>

      {(analytics.auction.rolloverNote || analytics.auction.sourceUrl) && (
        <p className="text-[11px] text-[var(--ink-muted)]">
          {analytics.auction.rolloverNote && <>Rollover: {analytics.auction.rolloverNote} </>}
          {analytics.auction.sourceUrl && (
            <a
              href={analytics.auction.sourceUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="underline hover:text-[var(--ink-primary)]"
            >
              Comunicado de la Secretaría de Finanzas
            </a>
          )}
        </p>
      )}

      {/* Barra apilada horizontal de mix */}
      <div className="space-y-1.5">
        <div className="flex h-2.5 w-full overflow-hidden rounded-full bg-[var(--surface-subtle)]">
          {analytics.mixByFamily.map((m) => (
            <div
              key={m.family}
              title={`${m.label}: $${formatNumberAR(m.awardedBillionsArs, 2)} bill. (${formatNumberAR(m.sharePct, 1)}%)`}
              style={{ width: `${m.sharePct}%`, backgroundColor: m.color }}
              className="h-full transition-all"
            />
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-3 text-[11px] text-[var(--ink-secondary)]">
          {analytics.mixByFamily.map((m) => (
            <span key={m.family} className="inline-flex items-center gap-1.5">
              <span
                className="h-2 w-2 rounded-[2px]"
                style={{ backgroundColor: m.color }}
              />
              {m.label}{" "}
              <strong className="font-mono text-[var(--ink-primary)]">
                {formatNumberAR(m.sharePct, 0)}%
              </strong>
            </span>
          ))}
        </div>
      </div>

      {/* Tabla agrupada */}
      <div className="overflow-x-auto">
        <table className="w-full min-w-[620px] border-collapse text-left text-xs">
          <thead>
            <tr className="border-b border-[var(--border-hairline)] text-[10px] font-semibold uppercase tracking-wider text-[var(--ink-muted)]">
              <th className="py-2 pr-2">Instrumento</th>
              <th className="py-2 px-2 text-right">Adjudicado</th>
              <th className="py-2 px-2 text-right">Corte</th>
              <th className="py-2 pl-2 text-right">Contra el mercado</th>
            </tr>
          </thead>
          <tbody className="font-mono tabular-nums">
            {analytics.groupedInstruments.map((group) => (
              <FragmentGroup
                key={group.family}
                group={group}
                onSelectBond={onSelectBond}
              />
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function FragmentGroup({
  group,
  onSelectBond,
}: {
  group: ReturnType<typeof computeAuctionAnalytics>["groupedInstruments"][number];
  onSelectBond: (ticker: string) => void;
}) {
  return (
    <>
      <tr className="border-t border-[var(--border-hairline)] bg-[var(--surface-subtle)]">
        <td colSpan={4} className="py-1.5 px-2 font-sans text-[11px] text-[var(--ink-secondary)]">
          <span className="inline-flex items-center gap-1.5 font-semibold text-[var(--ink-primary)]">
            <span
              className="h-2 w-2 rounded-[2px]"
              style={{ backgroundColor: group.color }}
            />
            {group.label}
          </span>
          <span className="ml-2 font-mono text-[10px] text-[var(--ink-muted)]">
            ${formatNumberAR(group.awardedBillionsArs, 2)} bill. ·{" "}
            {formatNumberAR(group.sharePct, 0)}% {group.rateNote}
          </span>
        </td>
      </tr>
      {group.rows.map((row) => (
        <tr
          key={row.ticker}
          onClick={() => onSelectBond(row.ticker)}
          className="cursor-pointer border-t border-[var(--border-hairline)] transition-colors hover:bg-[var(--surface-subtle)]"
        >
          <td className="py-2 pr-2 pl-4">
            <span className="font-bold text-[var(--ink-primary)]">{row.ticker}</span>
            <span className="ml-2 font-sans text-[11px] text-[var(--ink-muted)]">
              {formatShortDateAR(row.maturityDate)}
            </span>
          </td>
          <td className="py-2 px-2 text-right text-[var(--ink-secondary)]">
            ${formatNumberAR(row.awardedBillionsArs, 2)} bill.
          </td>
          <td className="py-2 px-2 text-right font-bold text-[var(--ink-primary)]">
            {row.cutoffDisplayLabel}
          </td>
          <td className="py-2 pl-2 text-right">
            {row.isNew ? (
              <span className="rounded bg-[var(--surface-subtle)] px-1.5 py-0.5 font-sans text-[10px] font-medium text-[var(--ink-muted)]">
                nueva
              </span>
            ) : row.vsMarketBps !== null ? (
              <span className="inline-flex items-center gap-1.5">
                <strong
                  className={
                    row.vsMarketBps > 0
                      ? "text-[var(--signal-pos)]"
                      : row.vsMarketBps < 0
                        ? "text-[var(--signal-neg)]"
                        : "text-[var(--ink-secondary)]"
                  }
                >
                  {row.vsMarketBps > 0 ? "+" : ""}
                  {Math.round(row.vsMarketBps)} pb
                </strong>
                <span className="text-[10px] text-[var(--ink-muted)]">
                  {formatNumberAR(row.secondaryRatePct ?? 0, 2)}%
                </span>
              </span>
            ) : (
              <span className="text-[var(--ink-muted)]">—</span>
            )}
          </td>
        </tr>
      ))}
    </>
  );
}
