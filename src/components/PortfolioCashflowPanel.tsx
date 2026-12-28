"use client";

import { PutCashflowNote } from "./PutCashflowNote";
import { useMemo, useState } from "react";
import { CalendarDays, Download } from "lucide-react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { computePortfolioCashflowCalendar } from "@/engine/portfolioCashflowEngine";
import { buildPortfolioCashflowIcs, cashflowIcsFileName } from "@/lib/icsExport";
import {
  formatAxisCompact,
  formatDateAR,
  formatMoney,
  formatMonthLabel,
  formatNumberAR,
} from "@/lib/format";
import { moveTab } from "@/lib/tabKeys";
import type {
  BondValuation,
  CurrencySplitTotals,
  PortfolioCashflowStatus,
  PortfolioPosition,
  PortfolioTrade,
} from "@/types/turbonos";
import { InfoTip } from "./InfoTip";

interface PortfolioCashflowPanelProps {
  trades: PortfolioTrade[];
  positions: PortfolioPosition[];
  valuations: BondValuation[];
  valuationDateISO: string;
  mepRate: number | null;
  onSelectBond: (ticker: string) => void;
}

type ChartCurrency = "USD" | "ARS";

const CARD =
  "rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-panel)] shadow-[var(--shadow-card)]";
const RENTA_COLOR = "var(--data-series-2)";
const AMORT_COLOR = "var(--data-series-1)";

const STATUS_BADGE: Record<PortfolioCashflowStatus, { label: string; className: string; title: string }> = {
  CONTRACTUAL: {
    label: "Contractual",
    className: "border-[var(--border-strong)] bg-[var(--surface-subtle)] text-[var(--ink-secondary)]",
    title: "Monto fijo por contrato",
  },
  PROJECTED: {
    label: "Proy. escenario",
    className: "border-[var(--signal-warn)] bg-[var(--signal-warn-soft)] text-[var(--signal-warn)]",
    title: "Depende del sendero de CER, TAMAR o A3500 del escenario",
  },
  CONFIRMED_EX_COUPON: {
    label: "Ex-cupón",
    className: "border-[var(--signal-pos)] bg-[var(--signal-pos-soft)] text-[var(--signal-pos)]",
    title: "El registro ya pasó con tenencia: cobro confirmado, falta el pago",
  },
};

function downloadText(filename: string, content: string, mime: string): void {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

function WindowCard({
  title,
  totals,
  showUsdEquivalent,
}: {
  title: string;
  totals: CurrencySplitTotals;
  showUsdEquivalent: boolean;
}) {
  return (
    <div className={`${CARD} p-3.5 font-mono tabular-nums`}>
      <div className="font-sans text-[0.625rem] font-semibold uppercase tracking-wider text-[var(--ink-rail-muted)]">
        {title}
      </div>
      <div className="mt-1 text-lg font-bold text-[var(--brand-accent)]">
        {formatMoney(totals.usdTotal, "USD", false, 0)}
      </div>
      <div className="text-sm font-semibold text-[var(--ink-primary)]">
        {formatMoney(totals.arsTotal, "ARS", false, 0)}
      </div>
      {showUsdEquivalent && (
        <div className="mt-0.5 font-sans text-[0.6875rem] text-[var(--ink-secondary)]">
          Equiv. {totals.totalUsdEquivalent !== undefined ? formatMoney(totals.totalUsdEquivalent, "USD", false, 0) : "—"}
        </div>
      )}
    </div>
  );
}

/** Pestaña "Mis cobros": calendario personal de renta y amortización por moneda de pago. */
export function PortfolioCashflowPanel({
  trades,
  positions,
  valuations,
  valuationDateISO,
  mepRate,
  onSelectBond,
}: PortfolioCashflowPanelProps) {
  const [showUsdEquivalent, setShowUsdEquivalent] = useState(false);
  const [chartCurrency, setChartCurrency] = useState<ChartCurrency>("USD");
  const [includeRecordReminders, setIncludeRecordReminders] = useState(true);

  const calendar = useMemo(
    () =>
      computePortfolioCashflowCalendar({
        trades,
        legacyPositions: positions,
        valuations,
        todayDate: valuationDateISO,
        mepRate,
      }),
    [trades, positions, valuations, valuationDateISO, mepRate]
  );

  const chartData = useMemo(
    () =>
      calendar.monthlyBuckets
        .map((b) => ({
          month: b.month,
          label: formatMonthLabel(b.month),
          renta: chartCurrency === "USD" ? b.usdInterest : b.arsInterest,
          amortizacion: chartCurrency === "USD" ? b.usdAmortization : b.arsAmortization,
        }))
        .filter((d) => d.renta + d.amortizacion > 0),
    [calendar.monthlyBuckets, chartCurrency]
  );

  const prefix = chartCurrency === "USD" ? "US$" : "$";
  const hasEvents = calendar.events.length > 0;

  const handleExport = () => {
    const ics = buildPortfolioCashflowIcs(calendar.events, {
      includeRecordDateReminders: includeRecordReminders,
    });
    downloadText(cashflowIcsFileName(valuationDateISO), ics, "text/calendar;charset=utf-8");
  };

  return (
    <div className="space-y-4">
      <div className={`${CARD} flex flex-wrap items-center justify-between gap-3 px-4 py-3`}>
        <div>
          <div className="flex items-center gap-0.5">
            <h3 className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-[var(--ink-primary)]">
              <CalendarDays className="h-4 w-4 text-[var(--brand-accent)]" />
              Mis cobros
            </h3>
            <InfoTip label="Mis cobros">
              Renta y amortización de tus nominales con derecho al cobro en cada fecha de registro, en la moneda
              de pago del bono. Los montos de CER, TAMAR y dólar linked siguen el escenario.
            </InfoTip>
          </div>
          <PutCashflowNote tickers={calendar.events.map((e) => e.ticker)} valuations={valuations} />
        </div>
        <div className="flex flex-wrap items-center gap-3 text-xs">
          <label className="inline-flex cursor-pointer items-center gap-1.5 text-[var(--ink-secondary)]">
            <input
              type="checkbox"
              checked={showUsdEquivalent}
              disabled={mepRate === null}
              onChange={(e) => setShowUsdEquivalent(e.target.checked)}
              className="accent-[var(--brand-accent)]"
            />
            Equiv. USD al MEP
            {mepRate !== null && (
              <span className="font-mono text-[0.6875rem] text-[var(--ink-muted)]">
                (${formatNumberAR(mepRate, 2)})
              </span>
            )}
          </label>
          <label className="inline-flex cursor-pointer items-center gap-1.5 text-[var(--ink-secondary)]">
            <input
              type="checkbox"
              checked={includeRecordReminders}
              onChange={(e) => setIncludeRecordReminders(e.target.checked)}
              className="accent-[var(--brand-accent)]"
            />
            Incluir avisos de corte de cupón
          </label>
          <button
            type="button"
            onClick={handleExport}
            disabled={!hasEvents}
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-[var(--border-hairline)] px-2.5 py-1.5 font-semibold text-[var(--ink-primary)] hover:bg-[var(--surface-subtle)] disabled:cursor-not-allowed disabled:opacity-50"
          >
            <Download className="h-3.5 w-3.5" />
            Exportar .ics
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <WindowCard title="Próximos 30 d" totals={calendar.windows.next30Days} showUsdEquivalent={showUsdEquivalent} />
        <WindowCard title="Próximos 90 d" totals={calendar.windows.next90Days} showUsdEquivalent={showUsdEquivalent} />
        <WindowCard title="Próximos 12 meses" totals={calendar.windows.next12Months} showUsdEquivalent={showUsdEquivalent} />
      </div>

      <div className={`${CARD} p-4`}>
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--ink-primary)]">
            Cobros por mes
          </h3>
          <div
            role="tablist"
            aria-label="Moneda del gráfico"
            onKeyDown={(e) => moveTab(e, ["USD", "ARS"] as const, chartCurrency, setChartCurrency)}
            className="inline-flex rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-subtle)] p-0.5 text-[0.6875rem]"
          >
            {(["USD", "ARS"] as const).map((c) => (
              <button
                key={c}
                type="button"
                role="tab"
                aria-selected={chartCurrency === c}
                tabIndex={chartCurrency === c ? 0 : -1}
                onClick={() => setChartCurrency(c)}
                className={`cursor-pointer rounded-md px-2.5 py-1 font-semibold ${
                  chartCurrency === c ? "accent-solid" : "text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                }`}
              >
                {c}
              </button>
            ))}
          </div>
        </div>
        {chartData.length === 0 ? (
          <p className="py-12 text-center text-xs text-[var(--ink-secondary)]">
            Sin cobros futuros en {chartCurrency === "USD" ? "dólares" : "pesos"}.
          </p>
        ) : (
          <div className="h-64">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={chartData} margin={{ top: 8, right: 12, bottom: 4, left: 0 }}>
                <CartesianGrid stroke="var(--border-hairline)" strokeDasharray="3 3" vertical={false} />
                <XAxis dataKey="label" tick={{ fill: "var(--ink-rail-muted)", fontSize: "0.6875rem" }} stroke="var(--border-strong)" />
                <YAxis
                  width={70}
                  tick={{ fill: "var(--ink-rail-muted)", fontSize: "0.6875rem" }}
                  stroke="var(--border-strong)"
                  tickFormatter={(v: number) => formatAxisCompact(v, { prefix })}
                />
                <Tooltip
                  cursor={{ fill: "var(--surface-hover)" }}
                  contentStyle={{
                    background: "var(--surface-elevated)",
                    border: "1px solid var(--border-hairline)",
                    borderRadius: 8,
                    fontSize: "0.75rem",
                  }}
                  labelStyle={{ color: "var(--ink-primary)" }}
                  formatter={(val, name) => [formatMoney(Number(val), chartCurrency), name === "renta" ? "Renta" : "Amortización"]}
                />
                <Legend
                  formatter={(value: string) => (
                    <span className="text-[0.6875rem] text-[var(--ink-secondary)]">
                      {value === "renta" ? "Renta" : "Amortización"}
                    </span>
                  )}
                />
                <Bar dataKey="renta" stackId="cf" fill={RENTA_COLOR} isAnimationActive={false} />
                <Bar dataKey="amortizacion" stackId="cf" fill={AMORT_COLOR} radius={[3, 3, 0, 0]} isAnimationActive={false} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        )}
      </div>

      <div className={`${CARD} overflow-hidden`}>
        <div className="border-b border-[var(--border-hairline)] px-4 py-3">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--ink-primary)]">
            Detalle de cobros ({formatNumberAR(calendar.events.length, 0)})
          </h3>
        </div>
        {!hasEvents ? (
          <p className="py-10 text-center text-xs text-[var(--ink-secondary)]">
            Cargá operaciones en la pestaña Operaciones para ver tus próximos cobros.
          </p>
        ) : (
          <div className="max-h-[26.25rem] overflow-auto">
            <table className="w-full text-xs lg:max-xl:[&_:is(td,th)]:px-1.5">
              <thead className="sticky top-0 bg-[var(--surface-panel)] text-[0.625rem] uppercase tracking-wider text-[var(--ink-rail-muted)]">
                <tr className="border-b border-[var(--border-hairline)]">
                  <th className="px-3 py-2 text-left font-semibold">Pago</th>
                  <th className="px-3 py-2 text-left font-semibold">Bono</th>
                  <th className="px-3 py-2 text-left font-semibold">Registro</th>
                  <th className="px-3 py-2 text-right font-semibold">VN</th>
                  <th className="px-3 py-2 text-right font-semibold">Renta</th>
                  <th className="px-3 py-2 text-right font-semibold">Amortización</th>
                  <th className="px-3 py-2 text-right font-semibold">Total</th>
                  <th className="px-3 py-2 text-left font-semibold">Estado</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-hairline)] font-mono tabular-nums">
                {calendar.events.map((e) => {
                  const badge = STATUS_BADGE[e.status];
                  return (
                    <tr key={`${e.ticker}-${e.paymentDate}`} className="hover:bg-[var(--surface-hover)]">
                      <td className="whitespace-nowrap px-3 py-2 text-[var(--ink-primary)]">
                        {formatDateAR(e.paymentDate)}
                        {e.contractualDate !== e.paymentDate && (
                          <span className="ml-1 font-sans text-[0.625rem] text-[var(--ink-muted)]" title={`Fecha contractual ${formatDateAR(e.contractualDate)}`}>
                            (ctr. {formatDateAR(e.contractualDate)})
                          </span>
                        )}
                      </td>
                      <td className="px-3 py-2">
                        <button
                          type="button"
                          onClick={() => onSelectBond(e.ticker)}
                          className="cursor-pointer font-semibold text-[var(--ink-primary)] hover:text-[var(--brand-accent)]"
                        >
                          {e.ticker}
                        </button>
                        <span className="ml-1.5 font-sans text-[0.6875rem] text-[var(--ink-muted)]">{e.family}</span>
                      </td>
                      <td className="whitespace-nowrap px-3 py-2 text-[var(--ink-secondary)]">{formatDateAR(e.recordDate)}</td>
                      <td className="px-3 py-2 text-right text-[var(--ink-secondary)]">{formatNumberAR(e.eligibleNominals, 0)}</td>
                      <td className="px-3 py-2 text-right text-[var(--ink-primary)]">{formatMoney(e.interestAmount, e.currency)}</td>
                      <td className="px-3 py-2 text-right text-[var(--ink-primary)]">{formatMoney(e.amortizationAmount, e.currency)}</td>
                      <td className="px-3 py-2 text-right font-semibold text-[var(--ink-primary)]">{formatMoney(e.totalAmount, e.currency)}</td>
                      <td className="px-3 py-2 font-sans">
                        <span
                          title={e.projectionDetail ? `${badge.title}. ${e.projectionDetail}` : badge.title}
                          className={`inline-flex whitespace-nowrap rounded border px-1.5 py-0.5 text-[0.625rem] font-semibold ${badge.className}`}
                        >
                          {badge.label}
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
