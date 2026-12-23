"use client";

import { useMemo, useState } from "react";
import { Calendar, Search, X } from "lucide-react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import outstanding from "@/data/outstanding_usd.json";
import type {
  BondValuation,
  MaturitiesAnalytics,
  TreasuryAuction,
} from "@/types/turbonos";
import { formatDateAR, formatMoney, formatNumberAR, formatShortDateAR, formatAxisCompact } from "@/lib/format";
import { AuctionPanel } from "./AuctionPanel";
import { UpcomingCouponCutsPanel, allProjectedFlows } from "./CouponCut";
import { listUpcomingCouponCuts } from "@/engine/couponCutEngine";
import { getTodayBuenosAiresISO } from "@/engine/dcfEngine";
import type { PrimaryAuctionContext } from "@/engine/primaryAuctionEngine";

interface MaturitiesViewProps {
  analytics: MaturitiesAnalytics;
  lawFilter: "ALL" | "ARG" | "NY" | "BOPREAL";
  onChangeLawFilter: (filter: "ALL" | "ARG" | "NY" | "BOPREAL") => void;
  onSelectBond: (ticker: string) => void;
  auctions?: TreasuryAuction[];
  valuations?: BondValuation[];
  /** Insumos del comparador de la próxima licitación (null: solo histórico). */
  primaryAuctionContext?: PrimaryAuctionContext | null;
}

const STOCK = outstanding._metadata.sources;

type PaymentTypeFilter = "ALL" | "COUPON" | "AMORT";

function fmtUsdM(val: number): string {
  return `US$${new Intl.NumberFormat("es-AR", {
    maximumFractionDigits: 0,
  }).format(Math.round(val))} M`;
}

const CUT_WINDOW_BDAYS = 10;

export function MaturitiesView({
  analytics,
  lawFilter,
  onChangeLawFilter,
  onSelectBond,
  auctions,
  valuations,
  primaryAuctionContext,
}: MaturitiesViewProps) {
  const [searchQuery, setSearchQuery] = useState("");
  const [familyFilter, setFamilyFilter] = useState("ALL");
  const [paymentType, setPaymentType] = useState<PaymentTypeFilter>("ALL");

  const familyOptions = useMemo(() => {
    const set = new Set<string>();
    for (const r of analytics.scheduleRows) set.add(r.familyLabel);
    return Array.from(set).sort();
  }, [analytics.scheduleRows]);

  const todayISO = getTodayBuenosAiresISO();
  const upcomingCuts = useMemo(() => {
    if (!valuations || valuations.length === 0) return [];
    const flows: Record<string, BondValuation["projectedFlows"]> = {};
    for (const v of valuations) flows[v.bond.ticker] = allProjectedFlows(v);
    return listUpcomingCouponCuts(
      valuations.map((v) => v.bond),
      todayISO,
      { windowBdays: CUT_WINDOW_BDAYS, projectedFlowsByTicker: flows }
    ).map((info) => ({ info, quoteTicker: info.ticker }));
  }, [valuations, todayISO]);

  const filteredSchedule = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return analytics.scheduleRows.filter((row) => {
      if (familyFilter !== "ALL" && row.familyLabel !== familyFilter) return false;
      if (paymentType === "COUPON" && row.couponPer100 <= 0.005) return false;
      if (paymentType === "AMORT" && row.amortizationPer100 <= 0.005) return false;
      if (q && !row.ticker.toLowerCase().includes(q) && !row.familyLabel.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
  }, [analytics.scheduleRows, familyFilter, paymentType, searchQuery]);

  const visibleRows = filteredSchedule.slice(0, 120);

  return (
    <section aria-label="Perfil de vencimientos y calendario de pagos" className="space-y-4">
      <UpcomingCouponCutsPanel items={upcomingCuts} onSelectBond={onSelectBond} windowBdays={CUT_WINDOW_BDAYS} />

      {/* Perfil anual de vencimientos USD (2026–2046) */}
      <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-panel)] p-4 shadow-[0_1px_2px_rgba(15,23,42,0.03)] sm:p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-bold tracking-tight text-[var(--ink-primary)]">
              Pagos por año (Hard Dollar + BOPREAL)
            </h2>
            <p className="text-xs text-[var(--ink-muted)]">
              {analytics.bondCount} especies · Total{" "}
              <strong className="font-mono text-[var(--ink-primary)]">
                {fmtUsdM(analytics.totalCapitalUsdM + analytics.totalInterestUsdM)}
              </strong>{" "}
              (capital {fmtUsdM(analytics.totalCapitalUsdM)} · renta{" "}
              {fmtUsdM(analytics.totalInterestUsdM)})
            </p>
            <p className="mt-1 text-[11px] text-[var(--ink-muted)]">
              En circulación, con lo que tiene el sector público: Secretaría de Finanzas al {formatDateAR(STOCK.tesoro.asOf)}
              {" "}(AO29, al {formatDateAR(STOCK.AO29.asOf)}) y BCRA al {formatDateAR(STOCK.bopreal.asOf)}. En el BOPREAL el
              total de cada serie es del BCRA; el reparto entre clases es estimado.
            </p>
          </div>

          <div
            className="inline-flex flex-wrap items-center rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-subtle)] p-0.5 text-xs"
            role="group"
            aria-label="Filtrar vencimientos por legislación"
          >
            {(
              [
                { key: "ALL" as const, label: "Todos (21 USD)" },
                { key: "ARG" as const, label: "Ley Argentina" },
                { key: "NY" as const, label: "Ley Nueva York" },
                { key: "BOPREAL" as const, label: "BOPREAL" },
              ] as const
            ).map((opt) => (
              <button
                key={opt.key}
                id={`maturities-law-${opt.key.toLowerCase()}`}
                type="button"
                onClick={() => onChangeLawFilter(opt.key)}
                className={`rounded-md px-2.5 py-1 font-semibold transition-colors cursor-pointer ${
                  lawFilter === opt.key
                    ? "bg-[var(--brand-accent)] text-[var(--brand-ink-on)] shadow-xs"
                    : "text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)]"
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
          {/* Gráfico apilado Capital vs Renta */}
          <div className="lg:col-span-7">
            <div className="h-[280px] w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart
                  data={analytics.byYear}
                  margin={{ top: 10, right: 12, left: 0, bottom: 4 }}
                >
                  <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="var(--border-hairline)" />
                  <XAxis
                    dataKey="year"
                    tick={{ fontSize: 10, fill: "var(--ink-secondary)", fontFamily: "var(--font-mono)" }}
                    tickLine={false}
                    axisLine={{ stroke: "var(--border-strong)" }}
                  />
                  <YAxis
                    width={80}
                    tick={{ fontSize: 10, fill: "var(--ink-muted)", fontFamily: "var(--font-mono)" }}
                    tickLine={false}
                    axisLine={false}
                    tickFormatter={(v: number) => formatAxisCompact(v * 1_000_000, { prefix: "US$" })}
                  />
                  <Tooltip
                    cursor={{ fill: "var(--surface-subtle)" }}
                    content={({ active, payload }) => {
                      if (!active || !payload || payload.length === 0) return null;
                      const b = payload[0].payload as (typeof analytics.byYear)[number];
                      return (
                        <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-panel)] px-3 py-2 text-xs shadow-md font-mono tabular-nums">
                          <div className="font-bold text-[var(--ink-primary)]">{b.year}</div>
                          <div className="mt-1 space-y-0.5">
                            <div className="flex justify-between gap-4 text-[var(--data-series-2)]">
                              <span>Capital</span>
                              <span className="font-bold">{fmtUsdM(b.capitalUsdM)}</span>
                            </div>
                            <div className="flex justify-between gap-4 text-[var(--data-series-1)]">
                              <span>Renta</span>
                              <span className="font-bold">{fmtUsdM(b.interestUsdM)}</span>
                            </div>
                            <div className="flex justify-between gap-4 border-t border-[var(--border-hairline)] pt-1 font-bold text-[var(--ink-primary)]">
                              <span>Total</span>
                              <span>{fmtUsdM(b.totalUsdM)}</span>
                            </div>
                          </div>
                        </div>
                      );
                    }}
                  />
                  <Bar
                    dataKey="capitalUsdM"
                    name="Capital"
                    stackId="usd"
                    fill="var(--data-series-2)"
                    isAnimationActive={false}
                  />
                  <Bar
                    dataKey="interestUsdM"
                    name="Renta"
                    stackId="usd"
                    fill="var(--data-series-1)"
                    radius={[3, 3, 0, 0]}
                    isAnimationActive={false}
                  />
                </BarChart>
              </ResponsiveContainer>
            </div>
            <div className="mt-1 flex items-center justify-center gap-4 text-[11px] text-[var(--ink-muted)]">
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-xs bg-[var(--data-series-2)]" />
                Capital
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-xs bg-[var(--data-series-1)]" />
                Renta
              </span>
              <span className="text-[var(--ink-muted)]">· en millones de USD (stock ref.)</span>
            </div>
          </div>

          {/* 4 KPIs + Próximos pagos */}
          <div className="flex flex-col gap-3 lg:col-span-5">
            <div className="grid grid-cols-2 gap-2.5 rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-subtle)] p-3">
              <div>
                <div className="text-[10px] font-semibold uppercase tracking-wider text-[var(--ink-muted)]">
                  Capital por pagar
                </div>
                <div className="mt-0.5 font-mono text-sm font-bold tabular-nums text-[var(--ink-primary)]">
                  {fmtUsdM(analytics.totalCapitalUsdM)}
                </div>
              </div>
              <div>
                <div className="text-[10px] font-semibold uppercase tracking-wider text-[var(--ink-muted)]">
                  Renta por pagar
                </div>
                <div className="mt-0.5 font-mono text-sm font-bold tabular-nums text-[var(--ink-primary)]">
                  {fmtUsdM(analytics.totalInterestUsdM)}
                </div>
              </div>
              <div>
                <div className="text-[10px] font-semibold uppercase tracking-wider text-[var(--ink-muted)]">
                  Próximos 12 meses
                </div>
                <div className="mt-0.5 font-mono text-sm font-bold tabular-nums text-[var(--brand-accent)]">
                  {fmtUsdM(analytics.next12mUsdM)}
                </div>
              </div>
              <div>
                <div className="text-[10px] font-semibold uppercase tracking-wider text-[var(--ink-muted)]">
                  Último pago
                </div>
                <div className="mt-0.5 font-mono text-sm font-bold tabular-nums text-[var(--ink-primary)]">
                  {analytics.lastPaymentDate
                    ? formatShortDateAR(analytics.lastPaymentDate)
                    : "—"}
                </div>
              </div>
            </div>

            <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-panel)]">
              <div className="border-b border-[var(--border-hairline)] px-3 py-2 text-[11px] font-semibold uppercase tracking-wider text-[var(--ink-muted)]">
                Próximos pagos USD
              </div>
              <div className="divide-y divide-[var(--border-hairline)]">
                {analytics.upcomingUsd.slice(0, 7).map((up) => (
                  <div
                    key={up.date}
                    className="flex items-center justify-between gap-2 px-3 py-2 text-xs"
                  >
                    <span className="font-mono font-semibold text-[var(--ink-primary)] shrink-0">
                      {formatShortDateAR(up.date)}
                    </span>
                    <span className="font-mono font-bold tabular-nums text-[var(--ink-primary)] shrink-0">
                      {fmtUsdM(up.totalUsdM)}
                    </span>
                    <span
                      className="truncate text-right font-mono text-[10px] text-[var(--ink-muted)]"
                      title={up.tickers.join(", ")}
                    >
                      {up.tickers.slice(0, 3).join(", ")}
                      {up.tickers.length > 3 ? ` +${up.tickers.length - 3}` : ""}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      </div>

      {auctions && auctions.length > 0 && valuations && (
        <AuctionPanel
          auctions={auctions}
          valuations={valuations}
          primaryAuctionContext={primaryAuctionContext ?? null}
          onSelectBond={onSelectBond}
        />
      )}

      {/* Calendario completo filtrable (74 bonos ARS + USD) */}
      <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-panel)] shadow-[0_1px_2px_rgba(15,23,42,0.03)] overflow-hidden">
        <div className="flex flex-col gap-3 border-b border-[var(--border-hairline)] px-4 py-3 sm:px-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="flex items-center gap-1.5 text-sm font-bold text-[var(--ink-primary)]">
                <Calendar className="h-4 w-4 text-[var(--brand-accent)]" />
                Calendario de pagos
              </h3>
              <p className="text-xs text-[var(--ink-muted)]">
                Mostrando {visibleRows.length} de {filteredSchedule.length} pagos futuros (catálogo completo ARS + USD)
              </p>
            </div>

            <div className="relative w-full sm:w-56">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--ink-muted)]" />
              <input
                id="calendar-search-bond"
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Buscar un bono…"
                className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-subtle)] py-1.5 pl-8 pr-7 text-xs focus:border-[var(--brand-accent)] focus:bg-[var(--surface-panel)] focus:outline-none focus:ring-2 focus:ring-[var(--brand-accent)]/15"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery("")}
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-[var(--ink-muted)] hover:text-[var(--ink-primary)] cursor-pointer"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs">
            <select
              id="calendar-family-select"
              value={familyFilter}
              onChange={(e) => setFamilyFilter(e.target.value)}
              className="rounded-md border border-[var(--border-hairline)] bg-[var(--surface-panel)] px-2.5 py-1 text-xs font-medium text-[var(--ink-secondary)] focus:border-[var(--brand-accent)] focus:outline-none cursor-pointer"
            >
              <option value="ALL">Todas las familias</option>
              {familyOptions.map((fam) => (
                <option key={fam} value={fam}>
                  {fam}
                </option>
              ))}
            </select>

            <div className="inline-flex items-center rounded-md border border-[var(--border-hairline)] bg-[var(--surface-subtle)] p-0.5">
              {(
                [
                  { key: "ALL" as const, label: "Todo" },
                  { key: "COUPON" as const, label: "Renta" },
                  { key: "AMORT" as const, label: "Amortización" },
                ] as const
              ).map((pt) => (
                <button
                  key={pt.key}
                  type="button"
                  onClick={() => setPaymentType(pt.key)}
                  className={`rounded px-2.5 py-0.5 font-medium transition-colors cursor-pointer ${
                    paymentType === pt.key
                      ? "bg-[var(--surface-panel)] text-[var(--ink-primary)] shadow-xs"
                      : "text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
                  }`}
                >
                  {pt.label}
                </button>
              ))}
            </div>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full min-w-[740px] border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-[var(--border-hairline)] bg-[var(--surface-subtle)] text-[10px] font-semibold uppercase tracking-wider text-[var(--ink-muted)]">
                <th className="px-4 py-2.5">Fecha hábil</th>
                <th className="px-2 py-2.5">Bono</th>
                <th className="px-2 py-2.5">Familia</th>
                <th className="px-2 py-2.5 text-right">Saldo VN</th>
                <th className="px-2 py-2.5 text-right">Renta</th>
                <th className="px-2 py-2.5 text-right">Amortización</th>
                <th className="px-4 py-2.5 text-right">Total (c/ 100 VN)</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border-hairline)] font-mono tabular-nums">
              {visibleRows.map((row, idx) => {
                const showDate = idx === 0 || visibleRows[idx - 1].date !== row.date;
                return (
                  <tr
                    key={`${row.date}-${row.ticker}-${idx}`}
                    onClick={() => onSelectBond(row.ticker)}
                    className="cursor-pointer transition-colors hover:bg-[var(--surface-hover)]"
                  >
                    <td className="px-4 py-2 font-semibold text-[var(--ink-primary)]">
                      {showDate ? formatShortDateAR(row.date) : ""}
                    </td>
                    <td className="px-2 py-2 font-bold text-[var(--brand-accent)]">
                      {row.ticker}
                    </td>
                    <td className="px-2 py-2 font-sans text-[var(--ink-muted)]">
                      {row.familyLabel}
                      {row.currency === "USD" && (
                        <span className="ml-1.5 rounded bg-[var(--surface-muted)] px-1 py-0.5 font-mono text-[9px] text-[var(--ink-muted)]">
                          Ley {row.law}
                        </span>
                      )}
                    </td>
                    <td className="px-2 py-2 text-right text-[var(--ink-muted)]">
                      {formatNumberAR(row.residualPct, 2)}
                    </td>
                    <td className="px-2 py-2 text-right text-[var(--ink-secondary)]">
                      {row.couponPer100 > 0.005
                        ? formatMoney(row.couponPer100, row.currency)
                        : "—"}
                    </td>
                    <td className="px-2 py-2 text-right text-[var(--ink-secondary)]">
                      {row.amortizationPer100 > 0.005
                        ? formatMoney(row.amortizationPer100, row.currency)
                        : "—"}
                    </td>
                    <td className="px-4 py-2 text-right font-bold text-[var(--ink-primary)]">
                      {formatMoney(row.totalPer100, row.currency)}
                      {row.stockAmountUsdM !== null && (
                        <span
                          title={`Equivalente stock emitido ${formatDateAR(row.contractualDate)}`}
                          className="ml-2 font-normal text-[10px] text-[var(--ink-muted)]"
                        >
                          ({fmtUsdM(row.stockAmountUsdM)})
                        </span>
                      )}
                    </td>
                  </tr>
                );
              })}
              {visibleRows.length === 0 && (
                <tr>
                  <td colSpan={7} className="px-4 py-8 text-center font-sans text-[var(--ink-muted)]">
                    No hay pagos que coincidan con los filtros seleccionados.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </section>
  );
}
