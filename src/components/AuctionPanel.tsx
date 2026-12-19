"use client";

import { useMemo, useState } from "react";
import { Gavel } from "lucide-react";
import type { BondValuation, TreasuryAuction } from "@/types/turbonos";
import { computeAuctionAnalytics } from "@/engine/auctionEngine";
import { formatNumberAR, formatShortDateAR } from "@/lib/format";

interface AuctionPanelProps {
  auctions: TreasuryAuction[];
  valuations: BondValuation[];
  onSelectBond: (ticker: string) => void;
}

export function AuctionPanel({
  auctions,
  valuations,
  onSelectBond,
}: AuctionPanelProps) {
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
    <div className="rounded-xl border border-slate-200/90 bg-white p-4 shadow-[0_1px_2px_rgba(15,23,42,0.03)] sm:p-5 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="flex items-center gap-2 text-sm font-bold tracking-tight text-slate-900">
            <Gavel className="h-4 w-4 text-[#0F4C81]" />
            Última licitación del Tesoro
          </h3>
          <p className="mt-0.5 text-xs font-medium text-slate-600">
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
                  ? "border-[#0F4C81] bg-[#0F4C81] text-white"
                  : "border-slate-200 bg-slate-50 text-slate-600 hover:bg-slate-100"
              }`}
            >
              {a.label}
            </button>
          ))}
        </div>
      </div>

      {/* KPIs */}
      <div className="grid grid-cols-3 gap-2.5 font-mono tabular-nums">
        <div className="rounded-lg border border-slate-200/80 bg-slate-50/60 px-3 py-2">
          <div className="font-sans text-[10px] uppercase tracking-wider text-slate-400">
            Adjudicado
          </div>
          <div className="text-sm font-bold text-slate-900">
            ${formatNumberAR(analytics.auction.awardedBillionsArs, 2)} bill.
          </div>
        </div>
        <div className="rounded-lg border border-slate-200/80 bg-slate-50/60 px-3 py-2">
          <div className="font-sans text-[10px] uppercase tracking-wider text-slate-400">
            Rollover
          </div>
          <div
            className={`text-sm font-bold ${
              analytics.rolloverPct >= 100 ? "text-emerald-700" : "text-slate-900"
            }`}
          >
            {formatNumberAR(analytics.rolloverPct, 0)}%
          </div>
        </div>
        <div className="rounded-lg border border-slate-200/80 bg-slate-50/60 px-3 py-2">
          <div className="font-sans text-[10px] uppercase tracking-wider text-slate-400">
            Bid-to-Cover
          </div>
          <div className="text-sm font-bold text-[#0F4C81]">
            {formatNumberAR(analytics.bidToCover, 2)}x
          </div>
        </div>
      </div>

      {/* Barra apilada horizontal de mix */}
      <div className="space-y-1.5">
        <div className="flex h-2.5 w-full overflow-hidden rounded-full bg-slate-100">
          {analytics.mixByFamily.map((m) => (
            <div
              key={m.family}
              title={`${m.label}: $${formatNumberAR(m.awardedBillionsArs, 2)} bill. (${formatNumberAR(m.sharePct, 1)}%)`}
              style={{ width: `${m.sharePct}%`, backgroundColor: m.color }}
              className="h-full transition-all"
            />
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-3 text-[11px] text-slate-600">
          {analytics.mixByFamily.map((m) => (
            <span key={m.family} className="inline-flex items-center gap-1.5">
              <span
                className="h-2 w-2 rounded-[2px]"
                style={{ backgroundColor: m.color }}
              />
              {m.label}{" "}
              <strong className="font-mono text-slate-800">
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
            <tr className="border-b border-slate-200 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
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
      <tr className="border-t border-slate-200 bg-slate-50/70">
        <td colSpan={4} className="py-1.5 px-2 font-sans text-[11px] text-slate-600">
          <span className="inline-flex items-center gap-1.5 font-semibold text-slate-900">
            <span
              className="h-2 w-2 rounded-[2px]"
              style={{ backgroundColor: group.color }}
            />
            {group.label}
          </span>
          <span className="ml-2 font-mono text-[10px] text-slate-500">
            ${formatNumberAR(group.awardedBillionsArs, 2)} bill. ·{" "}
            {formatNumberAR(group.sharePct, 0)}% {group.rateNote}
          </span>
        </td>
      </tr>
      {group.rows.map((row) => (
        <tr
          key={row.ticker}
          onClick={() => onSelectBond(row.ticker)}
          className="cursor-pointer border-t border-slate-100 transition-colors hover:bg-slate-50"
        >
          <td className="py-2 pr-2 pl-4">
            <span className="font-bold text-slate-900">{row.ticker}</span>
            <span className="ml-2 font-sans text-[11px] text-slate-400">
              {formatShortDateAR(row.maturityDate)}
            </span>
          </td>
          <td className="py-2 px-2 text-right text-slate-700">
            ${formatNumberAR(row.awardedBillionsArs, 2)} bill.
          </td>
          <td className="py-2 px-2 text-right font-bold text-slate-900">
            {row.cutoffDisplayLabel}
          </td>
          <td className="py-2 pl-2 text-right">
            {row.isNew ? (
              <span className="rounded bg-slate-100 px-1.5 py-0.5 font-sans text-[10px] font-medium text-slate-500">
                nueva
              </span>
            ) : row.vsMarketBps !== null ? (
              <span className="inline-flex items-center gap-1.5">
                <strong
                  className={
                    row.vsMarketBps > 0
                      ? "text-emerald-700"
                      : row.vsMarketBps < 0
                        ? "text-rose-700"
                        : "text-slate-600"
                  }
                >
                  {row.vsMarketBps > 0 ? "+" : ""}
                  {Math.round(row.vsMarketBps)} pb
                </strong>
                <span className="text-[10px] text-slate-400">
                  {formatNumberAR(row.secondaryRatePct ?? 0, 2)}%
                </span>
              </span>
            ) : (
              <span className="text-slate-400">—</span>
            )}
          </td>
        </tr>
      ))}
    </>
  );
}
