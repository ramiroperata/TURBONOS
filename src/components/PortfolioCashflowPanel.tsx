"use client";

import { useMemo, useState } from "react";
import { Download, ExternalLink } from "lucide-react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { CASH_NAME } from "@/engine/portfolio/portfolioState";
import {
  buildPortfolioExtraCashflows,
  type ExtraCashflowWindowTotals,
} from "@/engine/portfolio/upcomingIncome";
import { computePortfolioCashflowCalendar } from "@/engine/portfolioCashflowEngine";
import { dividendsOf } from "@/lib/equity/dividends";
import {
  formatAxisCompact,
  formatDateAR,
  formatMoney,
  formatMonthLabel,
  formatNumberAR,
  formatPct,
} from "@/lib/format";
import { buildPortfolioCashflowIcs, cashflowIcsFileName } from "@/lib/icsExport";
import type { BookHolding } from "@/types/portfolio";
import type { OpenCaucionState } from "@/types/portfolioV2";
import type {
  BondValuation,
  CurrencySplitTotals,
  PortfolioCashflowStatus,
  PortfolioPosition,
  PortfolioTrade,
} from "@/types/turbonos";
import { DataTableBox, PINNED_CELL } from "./dataTable";
import { CardNote, HowItWorks } from "./macro/parts";
import { PLAIN_BUTTON } from "./portfolio/AssetForm";
import {
  Card,
  ChartFrame,
  EmptyChart,
  GRID_PROPS,
  Legend,
  Segmented,
  TooltipBox,
  Y_AXIS_PROPS,
} from "./portfolio/ui";
import { PutCashflowNote } from "./PutCashflowNote";

interface PortfolioCashflowPanelProps {
  trades: PortfolioTrade[];
  positions: PortfolioPosition[];
  valuations: BondValuation[];
  valuationDateISO: string;
  todayISO?: string;
  mepRate: number | null;
  holdings?: readonly BookHolding[];
  openCauciones?: readonly OpenCaucionState[];
  onSelectBond: (ticker: string) => void;
  onSelectEquity?: (paper: { list: "stocks" | "cedears"; symbol: string }) => void;
  onMature?: (eventId: string) => void;
  onOpenOperations?: () => void;
}

type ChartCurrency = "USD" | "ARS";

const CURRENCY_OPTIONS = [
  { value: "USD" as ChartCurrency, label: "USD" },
  { value: "ARS" as ChartCurrency, label: "ARS" },
] as const;

const RENTA_COLOR = "var(--data-series-2)";
const AMORT_COLOR = "var(--data-series-1)";
const NO_HOLDINGS: readonly BookHolding[] = [];
const NO_CAUCIONES: readonly OpenCaucionState[] = [];

const STATUS_BADGE: Record<PortfolioCashflowStatus, { label: string; className: string; title: string }> = {
  CONTRACTUAL: {
    label: "Contractual",
    className: "border-[var(--border-strong)] bg-[var(--surface-subtle)] text-[var(--ink-secondary)]",
    title: "Monto fijo por contrato",
  },
  PROJECTED: {
    label: "Proy. escenario",
    className: "border-[var(--signal-warn)]/40 bg-[var(--signal-warn-soft)] text-[var(--signal-warn)]",
    title: "Depende del sendero de CER, TAMAR o A3500 del escenario",
  },
  CONFIRMED_EX_COUPON: {
    label: "Ex-cupón",
    className: "border-[var(--signal-pos)]/40 bg-[var(--signal-pos-soft)] text-[var(--signal-pos)]",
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

function formatWindowPair(w: ExtraCashflowWindowTotals): string {
  const parts: string[] = [];
  if (w.usdTotal > 0) parts.push(formatMoney(w.usdTotal, "USD", false, 0));
  if (w.arsTotal > 0) parts.push(formatMoney(w.arsTotal, "ARS", false, 0));
  return parts.join(" · ");
}

function WindowCard({
  title,
  totals,
  caucionTotals,
  dividendTotals,
  showUsdEquivalent,
}: {
  title: string;
  totals: CurrencySplitTotals;
  caucionTotals: ExtraCashflowWindowTotals;
  dividendTotals: ExtraCashflowWindowTotals;
  showUsdEquivalent: boolean;
}) {
  const caucionText = formatWindowPair(caucionTotals);
  const dividendText = formatWindowPair(dividendTotals);
  return (
    <div className="min-w-0 rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-panel)] p-3.5 shadow-[var(--shadow-card)]">
      <p className="text-[0.8125rem] text-[var(--ink-secondary)]">{title}</p>
      <p className="mt-1 truncate font-mono text-lg font-semibold tabular-nums text-[var(--ink-primary)]">
        {formatMoney(totals.usdTotal, "USD", false, 0)}
      </p>
      <p className="truncate font-mono text-sm font-medium tabular-nums text-[var(--ink-primary)]">
        {formatMoney(totals.arsTotal, "ARS", false, 0)}
      </p>
      {showUsdEquivalent && (
        <p className="mt-0.5 text-xs text-[var(--ink-secondary)]">
          Equiv. {totals.totalUsdEquivalent !== undefined ? formatMoney(totals.totalUsdEquivalent, "USD", false, 0) : "sin dato"}
        </p>
      )}
      {caucionTotals.count > 0 && caucionText && (
        <p className="mt-1.5 border-t border-[var(--border-hairline)] pt-1.5 text-xs leading-snug text-[var(--ink-secondary)]">
          Cauciones: <span className="font-mono tabular-nums text-[var(--ink-primary)]">{caucionText}</span>
        </p>
      )}
      {dividendTotals.count > 0 && dividendText && (
        <p className={`${caucionTotals.count > 0 ? "mt-0.5" : "mt-1.5 border-t border-[var(--border-hairline)] pt-1.5"} text-xs leading-snug text-[var(--ink-secondary)]`}>
          Div. CNV: <span className="font-mono tabular-nums text-[var(--ink-primary)]">{dividendText}</span>
        </p>
      )}
    </div>
  );
}

interface MonthlyTooltipPayloadItem {
  dataKey?: string | number;
  value?: number | string;
}

function MonthlyTooltip({
  active,
  label,
  payload,
  currency,
}: {
  active?: boolean;
  label?: string;
  payload?: readonly MonthlyTooltipPayloadItem[];
  currency: ChartCurrency;
}) {
  if (!active || !payload || payload.length === 0) return null;
  const rows = payload.map((item) => {
    const isRenta = item.dataKey === "renta";
    return {
      label: isRenta ? "Renta" : "Amortización",
      value: formatMoney(Number(item.value ?? 0), currency),
      color: isRenta ? RENTA_COLOR : AMORT_COLOR,
    };
  });
  return <TooltipBox title={label} rows={rows} />;
}

/** Pestaña "Mis cobros": calendario personal de bonos/ONs, cauciones abiertas y dividendos verificados CNV. */
export function PortfolioCashflowPanel({
  trades,
  positions,
  valuations,
  valuationDateISO,
  todayISO,
  mepRate,
  holdings = NO_HOLDINGS,
  openCauciones = NO_CAUCIONES,
  onSelectBond,
  onSelectEquity,
  onMature,
  onOpenOperations,
}: PortfolioCashflowPanelProps) {
  const [showUsdEquivalent, setShowUsdEquivalent] = useState(false);
  const [chartCurrency, setChartCurrency] = useState<ChartCurrency>("USD");
  const [includeRecordReminders, setIncludeRecordReminders] = useState(true);

  const referenceToday = todayISO ?? valuationDateISO;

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

  const extra = useMemo(
    () =>
      buildPortfolioExtraCashflows({
        holdings,
        openCauciones,
        todayISO: referenceToday,
        dividendsForSymbol: dividendsOf,
      }),
    [holdings, openCauciones, referenceToday]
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
  const hasAnyExportable = hasEvents || extra.cauciones.length > 0 || extra.dividends.length > 0;
  const hasExtra = extra.cauciones.length > 0 || extra.dividends.length > 0;

  const handleExport = () => {
    const ics = buildPortfolioCashflowIcs(calendar.events, {
      includeRecordDateReminders: includeRecordReminders,
      cauciones: extra.cauciones,
      dividends: extra.dividends,
    });
    downloadText(cashflowIcsFileName(valuationDateISO), ics, "text/calendar;charset=utf-8");
  };

  return (
    <div className="space-y-4">
      <Card
        id="pf-cobros-resumen"
        title="Mis cobros"
        note="Renta y amortización de bonos y ONs en su moneda contractual, más cauciones abiertas y dividendos locales verificados."
        controls={
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs">
            <label className="inline-flex min-h-8 cursor-pointer items-center gap-1.5 text-[var(--ink-secondary)]">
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
            <label className="inline-flex min-h-8 cursor-pointer items-center gap-1.5 text-[var(--ink-secondary)]">
              <input
                type="checkbox"
                checked={includeRecordReminders}
                onChange={(e) => setIncludeRecordReminders(e.target.checked)}
                className="accent-[var(--brand-accent)]"
              />
              Avisos de corte de cupón
            </label>
            <button
              type="button"
              onClick={handleExport}
              disabled={!hasAnyExportable}
              className={`${PLAIN_BUTTON} disabled:cursor-not-allowed disabled:opacity-50`}
            >
              <Download aria-hidden className="h-3.5 w-3.5" />
              Exportar .ics
            </button>
          </div>
        }
      >
        <HowItWorks>
          <p>
            <strong>Bonos y ONs:</strong> renta y amortización de tus nominales con derecho al cobro en cada fecha de registro, en la moneda de pago del bono. CER, TAMAR y dólar linked siguen el escenario.
          </p>
          <p>
            <strong>Cauciones abiertas:</strong> capital más interés bruto estimado al vencimiento; no se mezclan con los cupones de las tarjetas de arriba.
          </p>
          <p>
            <strong>Dividendos locales:</strong> avisos verificados de la CNV
            {extra.dividendsUpdatedISO ? ` (actualizado al ${formatDateAR(extra.dividendsUpdatedISO)})` : ""}, estimados sobre tu tenencia actual y sin descontar retenciones. Los dividendos de CEDEARs de EE. UU. no se proyectan automáticamente.
          </p>
        </HowItWorks>
        <PutCashflowNote tickers={calendar.events.map((e) => e.ticker)} valuations={valuations} />
      </Card>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <WindowCard
          title="Próximos 30 d"
          totals={calendar.windows.next30Days}
          caucionTotals={extra.caucionWindows.next30Days}
          dividendTotals={extra.dividendWindows.next30Days}
          showUsdEquivalent={showUsdEquivalent}
        />
        <WindowCard
          title="Próximos 90 d"
          totals={calendar.windows.next90Days}
          caucionTotals={extra.caucionWindows.next90Days}
          dividendTotals={extra.dividendWindows.next90Days}
          showUsdEquivalent={showUsdEquivalent}
        />
        <WindowCard
          title="Próximos 12 meses"
          totals={calendar.windows.next12Months}
          caucionTotals={extra.caucionWindows.next12Months}
          dividendTotals={extra.dividendWindows.next12Months}
          showUsdEquivalent={showUsdEquivalent}
        />
      </div>

      <Card
        id="pf-cobros-mes"
        title="Cobros por mes"
        note="Renta y amortización de bonos y ONs en la moneda de pago."
        controls={
          <Segmented<ChartCurrency>
            label="Moneda del gráfico"
            value={chartCurrency}
            onChange={setChartCurrency}
            options={CURRENCY_OPTIONS}
          />
        }
      >
        {chartData.length === 0 ? (
          <EmptyChart text={`Sin cobros futuros de bonos ni ONs en ${chartCurrency === "USD" ? "dólares" : "pesos"}.`} />
        ) : (
          <>
            <Legend
              items={[
                { label: "Renta", color: RENTA_COLOR, mark: "bar" },
                { label: "Amortización", color: AMORT_COLOR, mark: "bar" },
              ]}
            />
            <ChartFrame
              label={`Cobros mensuales de bonos y ONs en ${chartCurrency === "USD" ? "dólares" : "pesos"}`}
              className="min-h-64"
            >
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={chartData} margin={{ top: 8, right: 12, bottom: 4, left: 0 }}>
                  <CartesianGrid {...GRID_PROPS} />
                  <XAxis dataKey="label" tick={Y_AXIS_PROPS.tick} tickLine={false} axisLine={{ stroke: "var(--border-strong)" }} />
                  <YAxis
                    {...Y_AXIS_PROPS}
                    width={68}
                    tickFormatter={(v: number) => formatAxisCompact(v, { prefix })}
                  />
                  <Tooltip
                    cursor={{ fill: "var(--surface-hover)" }}
                    content={<MonthlyTooltip currency={chartCurrency} />}
                  />
                  <Bar dataKey="renta" stackId="cf" fill={RENTA_COLOR} isAnimationActive={false} />
                  <Bar dataKey="amortizacion" stackId="cf" fill={AMORT_COLOR} radius={[3, 3, 0, 0]} isAnimationActive={false} />
                </BarChart>
              </ResponsiveContainer>
            </ChartFrame>
          </>
        )}
        {hasExtra && (
          <CardNote>Las cauciones abiertas y los dividendos verificados de acciones locales figuran aparte más abajo.</CardNote>
        )}
      </Card>

      {extra.cauciones.length > 0 && (
        <Card
          id="pf-cobros-cauciones"
          title={`Cauciones abiertas (${formatNumberAR(extra.cauciones.length, 0)})`}
          note="Capital más interés bruto estimado al vencimiento."
          className="overflow-clip"
        >
          <DataTableBox>
            <table className="w-full min-w-[38rem] border-collapse text-[0.8125rem]">
              <caption className="sr-only">Vencimientos de cauciones abiertas</caption>
              <thead className="text-[0.6875rem] font-medium uppercase tracking-wider text-[var(--ink-secondary)]">
                <tr>
                  <th scope="col" data-corner className="px-3 py-2 text-left max-md:left-0">
                    Vence
                  </th>
                  <th scope="col" className="px-3 py-2 text-left">
                    Moneda
                  </th>
                  <th scope="col" className="px-3 py-2 text-right">
                    Plazo / TNA
                  </th>
                  <th scope="col" className="px-3 py-2 text-right">
                    Capital
                  </th>
                  <th scope="col" className="px-3 py-2 text-right">
                    Interés bruto
                  </th>
                  <th scope="col" className="px-3 py-2 text-right">
                    Total
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-hairline)] font-mono tabular-nums">
                {extra.cauciones.map((c) => (
                  <tr key={c.eventId} className="group hover:bg-[var(--surface-hover)]">
                    <th scope="row" className={`${PINNED_CELL} whitespace-nowrap px-3 py-2 text-left font-normal text-[var(--ink-primary)]`}>
                      <span>{formatDateAR(c.maturityDate)}</span>
                      {(c.isOverdue || c.isDueToday) && (
                        <span className="block font-sans text-xs text-[var(--signal-warn)]">
                          {c.isOverdue ? "Vencida, falta registrar" : "Vence hoy"}
                          {onMature && (
                            <button
                              type="button"
                              onClick={() => onMature(c.eventId)}
                              className="ml-2 inline-flex min-h-8 cursor-pointer items-center text-[var(--ink-primary)] underline decoration-[var(--border-strong)] underline-offset-4 hover:opacity-80"
                            >
                              Registrar
                            </button>
                          )}
                        </span>
                      )}
                    </th>
                    <td className="whitespace-nowrap px-3 py-2 font-sans text-[var(--ink-secondary)]">{CASH_NAME[c.cashCurrency]}</td>
                    <td className="whitespace-nowrap px-3 py-2 text-right text-[var(--ink-secondary)]">
                      {formatNumberAR(c.termDays, 0)} d · {formatPct(c.tnaPct, 2)}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2 text-right text-[var(--ink-primary)]">
                      {formatMoney(c.principal, c.currency)}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2 text-right text-[var(--ink-secondary)]">
                      {formatMoney(c.expectedInterest, c.currency)}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2 text-right font-semibold text-[var(--ink-primary)]">
                      {formatMoney(c.totalAmount, c.currency)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </DataTableBox>
        </Card>
      )}

      {extra.dividends.length > 0 && (
        <Card
          id="pf-cobros-dividendos"
          title={`Dividendos anunciados (CNV) (${formatNumberAR(extra.dividends.length, 0)})`}
          note={`Avisos verificados de la CNV para tus acciones locales${extra.dividendsUpdatedISO ? ` (actualizado al ${formatDateAR(extra.dividendsUpdatedISO)})` : ""}. El monto estimado usa tu tenencia actual y no descuenta retenciones.`}
          className="overflow-clip"
        >
          <DataTableBox>
            <table className="w-full min-w-[40rem] border-collapse text-[0.8125rem]">
              <caption className="sr-only">Dividendos próximos verificados en la CNV</caption>
              <thead className="text-[0.6875rem] font-medium uppercase tracking-wider text-[var(--ink-secondary)]">
                <tr>
                  <th scope="col" data-corner className="px-3 py-2 text-left max-md:left-0">
                    Fecha
                  </th>
                  <th scope="col" className="px-3 py-2 text-left">
                    Acción
                  </th>
                  <th scope="col" className="px-3 py-2 text-right">
                    Tenencia
                  </th>
                  <th scope="col" className="px-3 py-2 text-right">
                    Por acción
                  </th>
                  <th scope="col" className="px-3 py-2 text-right">
                    Estimado
                  </th>
                  <th scope="col" className="px-3 py-2 text-right">
                    Aviso
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-hairline)] font-mono tabular-nums">
                {extra.dividends.map((d) => (
                  <tr key={d.id} className="group hover:bg-[var(--surface-hover)]">
                    <th scope="row" className={`${PINNED_CELL} whitespace-nowrap px-3 py-2 text-left font-normal text-[var(--ink-primary)]`}>
                      <span>{formatDateAR(d.sortDate)}</span>
                      {d.paymentDate && d.exDate && d.paymentDate !== d.exDate && (
                        <span className="block font-sans text-xs text-[var(--ink-secondary)]">
                          Ex {formatDateAR(d.exDate)}
                        </span>
                      )}
                      {!d.paymentDate && d.exDate && (
                        <span className="block font-sans text-xs text-[var(--ink-secondary)]">Fecha ex</span>
                      )}
                    </th>
                    <td className="px-3 py-2 font-sans">
                      {onSelectEquity ? (
                        <button
                          type="button"
                          onClick={() => onSelectEquity({ list: "stocks", symbol: d.symbol })}
                          className="inline-flex min-h-8 cursor-pointer items-center font-semibold text-[var(--ink-primary)] hover:text-[var(--brand-accent)]"
                        >
                          {d.symbol}
                        </button>
                      ) : (
                        <span className="font-semibold text-[var(--ink-primary)]">{d.symbol}</span>
                      )}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2 text-right text-[var(--ink-secondary)]">
                      {formatNumberAR(d.shares, Number.isInteger(d.shares) ? 0 : 2)}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2 text-right text-[var(--ink-primary)]">
                      {d.kind === "in_kind" ? (
                        <span className="font-sans text-xs text-[var(--ink-secondary)]">en especie</span>
                      ) : d.amountPerShare !== null ? (
                        formatMoney(d.amountPerShare, d.currency, false, 2)
                      ) : (
                        <span className="font-sans text-xs text-[var(--ink-secondary)]">sin dato</span>
                      )}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2 text-right font-semibold text-[var(--ink-primary)]">
                      {d.kind === "in_kind" ? (
                        <span className="font-sans text-xs font-normal text-[var(--ink-secondary)]">en especie</span>
                      ) : d.estimatedTotal !== null && (d.currency === "ARS" || d.currency === "USD") ? (
                        formatMoney(d.estimatedTotal, d.currency)
                      ) : (
                        <span className="font-sans text-xs font-normal text-[var(--ink-secondary)]">sin dato</span>
                      )}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2 text-right font-sans">
                      <a
                        href={d.url}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex min-h-8 items-center gap-1 text-xs text-[var(--ink-secondary)] underline decoration-[var(--border-strong)] underline-offset-4 hover:text-[var(--ink-primary)]"
                      >
                        CNV
                        <ExternalLink aria-hidden className="h-3 w-3" />
                      </a>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </DataTableBox>
        </Card>
      )}

      <Card
        id="pf-cobros-detalle"
        title={`Detalle de cobros (Bonos y ONs) (${formatNumberAR(calendar.events.length, 0)})`}
        note="Cada pago en la fecha hábil efectiva, según los nominales acreditados al corte."
        className="overflow-clip"
      >
        {!hasEvents ? (
          <div className="space-y-3">
            <EmptyChart text="Todavía no hay próximos pagos de bonos ni ONs en esta cartera." />
            {onOpenOperations && (
              <button type="button" onClick={onOpenOperations} className={`${PLAIN_BUTTON} self-start`}>
                Ir a Operaciones
              </button>
            )}
          </div>
        ) : (
          <DataTableBox>
            <table className="w-full min-w-[44rem] border-collapse text-[0.8125rem]">
              <caption className="sr-only">Detalle de próximos cobros de bonos y ONs</caption>
              <thead className="text-[0.6875rem] font-medium uppercase tracking-wider text-[var(--ink-secondary)]">
                <tr>
                  <th scope="col" data-corner className="px-3 py-2 text-left max-md:left-0">
                    Pago
                  </th>
                  <th scope="col" className="px-3 py-2 text-left">
                    Bono
                  </th>
                  <th scope="col" className="px-3 py-2 text-left">
                    Registro
                  </th>
                  <th scope="col" className="px-3 py-2 text-right">
                    VN
                  </th>
                  <th scope="col" className="px-3 py-2 text-right">
                    Renta
                  </th>
                  <th scope="col" className="px-3 py-2 text-right">
                    Amortización
                  </th>
                  <th scope="col" className="px-3 py-2 text-right">
                    Total
                  </th>
                  <th scope="col" className="px-3 py-2 text-left">
                    Estado
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-hairline)] font-mono tabular-nums">
                {calendar.events.map((e) => {
                  const badge = STATUS_BADGE[e.status];
                  return (
                    <tr key={`${e.ticker}-${e.paymentDate}`} className="group hover:bg-[var(--surface-hover)]">
                      <th scope="row" className={`${PINNED_CELL} whitespace-nowrap px-3 py-2 text-left font-normal text-[var(--ink-primary)]`}>
                        {formatDateAR(e.paymentDate)}
                        {e.contractualDate !== e.paymentDate && (
                          <span
                            className="ml-1 font-sans text-[0.6875rem] text-[var(--ink-muted)]"
                            title={`Fecha contractual ${formatDateAR(e.contractualDate)}`}
                          >
                            (ctr. {formatDateAR(e.contractualDate)})
                          </span>
                        )}
                      </th>
                      <td className="whitespace-nowrap px-3 py-2 font-sans">
                        <button
                          type="button"
                          onClick={() => onSelectBond(e.ticker)}
                          className="inline-flex min-h-8 cursor-pointer items-center font-semibold text-[var(--ink-primary)] hover:text-[var(--brand-accent)]"
                        >
                          {e.ticker}
                        </button>
                        <span className="ml-1.5 text-[0.6875rem] text-[var(--ink-muted)]">{e.family}</span>
                      </td>
                      <td className="whitespace-nowrap px-3 py-2 text-[var(--ink-secondary)]">{formatDateAR(e.recordDate)}</td>
                      <td className="whitespace-nowrap px-3 py-2 text-right text-[var(--ink-secondary)]">{formatNumberAR(e.eligibleNominals, 0)}</td>
                      <td className="whitespace-nowrap px-3 py-2 text-right text-[var(--ink-primary)]">{formatMoney(e.interestAmount, e.currency)}</td>
                      <td className="whitespace-nowrap px-3 py-2 text-right text-[var(--ink-primary)]">{formatMoney(e.amortizationAmount, e.currency)}</td>
                      <td className="whitespace-nowrap px-3 py-2 text-right font-semibold text-[var(--ink-primary)]">{formatMoney(e.totalAmount, e.currency)}</td>
                      <td className="px-3 py-2 font-sans">
                        <span
                          title={e.projectionDetail ? `${badge.title}. ${e.projectionDetail}` : badge.title}
                          className={`inline-flex whitespace-nowrap rounded border px-1.5 py-0.5 text-[0.6875rem] font-medium ${badge.className}`}
                        >
                          {badge.label}
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </DataTableBox>
        )}
        {extra.dividends.length === 0 && (extra.hasLocalStocks || extra.hasCedears) && (
          <CardNote>
            {extra.hasLocalStocks
              ? `Sin dividendos próximos verificados en la CNV para tus acciones locales${extra.hasCedears ? ". Los dividendos de CEDEARs de EE. UU. no se proyectan acá." : "."}`
              : "Los dividendos de CEDEARs de EE. UU. no se proyectan acá."}
          </CardNote>
        )}
      </Card>
    </div>
  );
}
