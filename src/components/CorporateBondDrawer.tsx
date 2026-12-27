"use client";

import { useEffect } from "react";
import { X } from "lucide-react";
import { getSpeciesQuoteTicker } from "@/engine/bondCalculator";
import { corporateSpeciesTicker, pricedCorporateSpecies } from "@/engine/corporatePrice";
import { computeFlowRecordDates, resolveRecordDateLag, type RecordDateLag } from "@/engine/couponCutEngine";
import { formatDateAR, formatMoney, formatNumberAR, formatPct } from "@/lib/format";
import { DOLLAR_NAME, usdYieldLabel } from "@/engine/yieldDisplay";
import { getSettlementDateTPlus1 } from "@/engine/dcfEngine";
import type {
  BondCatalogItem,
  BondValuation,
  CorporateBondRow,
  CorporatePurchase,
  ExecutionCostConfig,
  LiveFxSnapshot,
  MarketQuote,
  RemDefaults,
  ScenarioAssumptions,
  UsdPriceBasis,
  UsdYieldConvention,
  UstCurve,
} from "@/types/turbonos";
import { AfterPaint } from "./AfterPaint";
import { BondCalculatorPanel } from "./BondCalculatorPanel";
import { CorporatePurchaseCard } from "./CorporatePurchase";
import { CouponCutBadge, CouponCutCard } from "./CouponCut";
import { LazyIssuerCreditCard } from "./credit/LazyIssuerCreditCard";
import { SourceLink } from "./SourceLink";
import { UstCurveNote } from "./UstCurveNote";
import { CallScenariosCard } from "./YieldToWorst";

interface CorporateBondDrawerProps {
  row: CorporateBondRow;
  purchase: CorporatePurchase;
  marketOpen: boolean;
  executionCosts: ExecutionCostConfig;
  onChangeExecutionCosts: (next: ExecutionCostConfig) => void;
  valuation: BondValuation;
  catalog: BondCatalogItem[];
  quotes: Record<string, MarketQuote>;
  ust: UstCurve;
  rem: RemDefaults;
  globalScenario: ScenarioAssumptions;
  liveFx: LiveFxSnapshot;
  usdPriceBasis: UsdPriceBasis;
  usdYieldConvention: UsdYieldConvention;
  onChangeUsdPriceBasis: (basis: UsdPriceBasis) => void;
  onChangeUsdYieldConvention: (conv: UsdYieldConvention) => void;
  valuationDateISO: string;
  onSelectBond: (ticker: string) => void;
  onOpenIssuer: (issuerName: string) => void;
  onClose: () => void;
}

const formatBps = (bps: number | null) => (bps === null ? "—" : `${bps > 0 ? "+" : ""}${formatNumberAR(bps, 0)} pb`);

/** Cuándo hay que tener la ON para cobrar el pago, según el plazo de registro. */
function recordLagText({ kind, days }: RecordDateLag): string {
  if (days === 1) return kind === "calendar" ? "el día anterior al pago, sea o no hábil" : "el día hábil anterior al pago";
  return `${days} días ${kind === "calendar" ? "corridos" : "hábiles"} antes del pago`;
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0">
      <dt className="text-[0.625rem] uppercase tracking-wider text-[var(--ink-muted)]">{label}</dt>
      <dd className="truncate font-mono text-xs font-semibold tabular-nums text-[var(--ink-primary)]" title={value}>
        {value}
      </dd>
    </div>
  );
}

/** Detalle de una ON: condiciones de emisión, mercado, corte de cupón, calculadora y cronograma. */
export function CorporateBondDrawer({
  row,
  purchase,
  marketOpen,
  executionCosts,
  onChangeExecutionCosts,
  valuation,
  catalog,
  quotes,
  ust,
  rem,
  globalScenario,
  liveFx,
  usdPriceBasis,
  usdYieldConvention,
  onChangeUsdPriceBasis,
  onChangeUsdYieldConvention,
  valuationDateISO,
  onSelectBond,
  onOpenIssuer,
  onClose,
}: CorporateBondDrawerProps) {
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [onClose]);

  const { item } = row;
  const { bond, technicalValue } = valuation;
  const lag = resolveRecordDateLag(bond);
  const recordSource = item.recordDateSource;
  const tir = usdYieldConvention === "sa" ? row.impliedTirSaPct : row.impliedTirTeaPct;

  const flows = bond.cashflows.map((cf) => {
    const { adjustedPaymentDate, recordDate } = computeFlowRecordDates(cf.date, bond);
    const amortization = cf.amortization ?? 0;
    return {
      contractualDate: cf.date,
      paymentDate: adjustedPaymentDate,
      recordDate,
      interest: cf.interest ?? 0,
      amortization,
      residualAfter: (cf.residualBefore ?? 0) - amortization,
      isPaid: adjustedPaymentDate <= valuationDateISO,
    };
  });
  const residualNow = flows.reduce((sum, f) => (f.isPaid ? sum : sum + f.amortization), 0);

  const pricedSpecies = pricedCorporateSpecies({ bond, quotes, residual: residualNow, fxMep: liveFx.mep });
  const otherBasis: UsdPriceBasis = usdPriceBasis === "ccl" ? "mep" : "ccl";
  const otherTicker = corporateSpeciesTicker(item, otherBasis);
  const calculatorTicker = pricedSpecies.length > 0 ? getSpeciesQuoteTicker(bond, pricedSpecies[0]) : null;

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end"
      role="dialog"
      aria-modal="true"
      aria-label={`Detalle de la ON ${row.displayTicker}`}
    >
      {/* Termina donde empieza el panel: el desenfoque se recalcula en cada cuadro al desplazarse, y abajo no se ve. */}
      <div className="fixed inset-y-0 left-0 right-[48rem] bg-[var(--overlay-scrim)] backdrop-blur-[1px]" onClick={onClose} />

      <aside
        id="corporate-bond-drawer"
        className="relative z-10 flex h-full w-full max-w-3xl flex-col border-l border-[var(--border-hairline)] bg-[var(--surface-subtle)] shadow-2xl"
      >
        <div className="flex items-start justify-between gap-3 border-b border-[var(--border-hairline)] bg-[var(--surface-panel)] px-5 py-4">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="font-mono text-xl font-bold tracking-tight text-[var(--ink-primary)]">{row.displayTicker}</h2>
              {row.displayTicker !== item.ticker && (
                <span className="rounded bg-[var(--surface-muted)] px-1.5 py-0.5 font-mono text-[0.6875rem] font-medium text-[var(--ink-secondary)]">
                  Base: {item.ticker}
                </span>
              )}
              <span className="rounded bg-[var(--surface-muted)] px-1.5 py-0.5 text-[0.625rem] font-semibold text-[var(--ink-secondary)]">
                ON · {item.law === "NY" ? "Ley NY" : "Ley AR"}
              </span>
              <CouponCutBadge valuation={valuation} />
            </div>
            <p className="mt-1 text-xs text-[var(--ink-muted)]">
              {item.issuer} · {item.sector} · Vto. {formatDateAR(item.maturityDate)}
            </p>
          </div>
          <button
            id="btn-close-corporate-drawer"
            type="button"
            onClick={onClose}
            aria-label="Cerrar panel lateral"
            className="shrink-0 cursor-pointer rounded-lg border border-[var(--border-hairline)] p-1.5 text-[var(--ink-muted)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4">
          <section className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-panel)] p-4">
            <h3 className="mb-3 text-xs font-semibold uppercase tracking-wider text-[var(--ink-secondary)]">Mercado</h3>
            <dl className="grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-4">
              <Stat label={row.priceLabel} value={formatMoney(row.price, "USD")} />
              <Stat label="Compra / Venta" value={`${formatNumberAR(row.bid, 2)} / ${formatNumberAR(row.ask, 2)}`} />
              <Stat label={`${usdYieldLabel(usdYieldConvention)} a ese precio`} value={formatPct(tir, 2)} />
              <Stat label="Duration mod." value={row.modifiedDuration === null ? "—" : `${formatNumberAR(row.modifiedDuration, 2)} años`} />
              <Stat label="Paridad" value={formatPct(valuation.parityPct, 2)} />
              <Stat label="Valor técnico" value={formatMoney(technicalValue, "USD")} />
              <Stat label="Current yield" value={formatPct(valuation.currentYieldPct, 2)} />
              <Stat label="Interés corrido" value={formatMoney(valuation.accruedInterest, "USD")} />
              <Stat label="Operado (M ARS)" value={formatNumberAR(row.volumeArsM, 1)} />
            </dl>
            {row.priceWarning && <p className="mt-3 text-[0.6875rem] text-[var(--signal-warn)]">{row.priceWarning}.</p>}
            {row.price === null && (
              <div
                id="corporate-no-price"
                className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-dashed border-[var(--border-hairline)] p-3 text-xs text-[var(--ink-secondary)]"
              >
                <p>
                  {row.displayTicker} no tiene precio en {DOLLAR_NAME[usdPriceBasis]}.
                  {calculatorTicker && ` La calculadora parte del precio de ${calculatorTicker}.`}
                </p>
                {pricedSpecies.includes(otherBasis) && (
                  <button
                    type="button"
                    onClick={() => onChangeUsdPriceBasis(otherBasis)}
                    className="cursor-pointer rounded-md border border-[var(--border-hairline)] px-2.5 py-1 font-semibold text-[var(--brand-accent)] hover:bg-[var(--surface-hover)]"
                  >
                    Ver {otherTicker} en {DOLLAR_NAME[otherBasis]}
                  </button>
                )}
              </div>
            )}
            <UstCurveNote ust={ust} className="mt-3" />
          </section>

          <LazyIssuerCreditCard issuerName={item.issuer} onOpen={() => onOpenIssuer(item.issuer)} />

          <CorporatePurchaseCard
            item={item}
            purchase={purchase}
            convention={usdYieldConvention}
            marketOpen={marketOpen}
            costs={executionCosts}
            onChangeCosts={onChangeExecutionCosts}
          />

          <CallScenariosCard
            row={row}
            settlementDate={getSettlementDateTPlus1(valuationDateISO)}
            convention={usdYieldConvention}
          />

          <section className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-panel)] p-4">
            <h3 className="mb-3 text-xs font-semibold uppercase tracking-wider text-[var(--ink-secondary)]">
              Condiciones de emisión
            </h3>
            <dl className="grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-4">
              <Stat label="Cupón" value={formatPct(item.couponTnaPct, 3)} />
              <Stat label="Pagos por año" value={String(item.paymentsPerYear)} />
              <Stat label="Base" value={bond.dayCount ?? "—"} />
              <Stat label="Residual vigente" value={formatPct(residualNow, 2)} />
              <Stat label="Emisión" value={item.issueDate ? formatDateAR(item.issueDate) : "—"} />
              <Stat label="Vencimiento" value={formatDateAR(item.maturityDate)} />
              <Stat label="ISIN" value={item.isin ?? "—"} />
              <Stat label="Especies" value={[item.ticker, item.tickerMEP, item.tickerCCL].filter(Boolean).join(" · ")} />
            </dl>
            <p
              data-testid="corporate-record-date-note"
              className={`mt-3 text-[0.6875rem] ${lag.isDefault ? "text-[var(--signal-warn)]" : "text-[var(--ink-secondary)]"}`}
            >
              {recordSource?.conflict
                ? `Fecha de registro sin verificar: ${recordSource.conflict}. Se usa el día hábil anterior al pago.`
                : lag.isDefault
                  ? "Fecha de registro sin verificar en el prospecto: se usa el día hábil anterior al pago."
                  : `Para cobrar hay que tenerla ${recordLagText(lag)}.`}
              {recordSource && (
                <>
                  {" Fuente: "}
                  <SourceLink name={recordSource.label} url={recordSource.url} />.
                </>
              )}
            </p>
            {item.scheduleSource && (
              <p className="mt-1 text-[0.6875rem] text-[var(--ink-muted)]">Cronograma: {item.scheduleSource}.</p>
            )}
          </section>

          <CouponCutCard valuation={valuation} />

          {pricedSpecies.length > 0 ? (
            <AfterPaint key={bond.ticker} fallback={<div className="min-h-[145rem] sm:min-h-[95rem]" />}>
              <BondCalculatorPanel
                valuation={valuation}
                catalog={catalog}
                rem={rem}
                globalScenario={globalScenario}
                tickerOverride={undefined}
                quotes={quotes}
                liveFx={liveFx}
                usdPriceBasis={usdPriceBasis}
                usdYieldConvention={usdYieldConvention}
                onChangeUsdYieldConvention={onChangeUsdYieldConvention}
                layout="drawer"
                pricedSpecies={pricedSpecies}
                onSelectBond={onSelectBond}
                diagnosticCard={
                  <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-panel)] p-3.5">
                    <div className="text-[0.625rem] font-semibold uppercase tracking-wider text-[var(--ink-muted)]">
                      Spread de crédito
                    </div>
                    <dl className="mt-1.5 grid grid-cols-2 gap-2">
                      <Stat label="vs UST" value={formatBps(row.spreadOverUstBps)} />
                      <Stat label="vs soberana NY" value={formatBps(row.spreadVsSovereignNyBps)} />
                    </dl>
                  </div>
                }
              />
            </AfterPaint>
          ) : (
            <p className="rounded-xl border border-dashed border-[var(--border-hairline)] p-4 text-xs text-[var(--ink-muted)]">
              Sin precio en ninguna especie: la calculadora se habilita cuando haya uno.
            </p>
          )}

          <section className="overflow-hidden rounded-xl border border-[var(--border-hairline)] bg-[var(--surface-panel)]">
            <h3 className="px-4 pb-2 pt-4 text-xs font-semibold uppercase tracking-wider text-[var(--ink-secondary)]">
              Cronograma de pagos (USD c/100 VN)
            </h3>
            <div className="overflow-x-auto">
              <table id="corporate-flows-table" className="w-full min-w-[35rem] text-xs">
                <thead>
                  <tr className="border-y border-[var(--border-hairline)] bg-[var(--surface-subtle)] text-right text-[0.625rem] uppercase tracking-wider text-[var(--ink-muted)]">
                    <th className="py-2 pl-4 pr-2 text-left font-semibold">Pago</th>
                    <th className="px-2 py-2 text-left font-semibold">Registro</th>
                    <th className="px-2 py-2 font-semibold">Renta</th>
                    <th className="px-2 py-2 font-semibold">Amortización</th>
                    <th className="px-2 py-2 font-semibold">Total</th>
                    <th className="py-2 pl-2 pr-4 font-semibold">Residual</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-hairline)] text-right font-mono tabular-nums text-[var(--ink-secondary)]">
                  {flows.map((f) => (
                    <tr key={f.contractualDate} className={f.isPaid ? "opacity-60" : ""}>
                      <td
                        className="py-1.5 pl-4 pr-2 text-left text-[var(--ink-primary)]"
                        title={f.paymentDate === f.contractualDate ? undefined : `Contractual ${formatDateAR(f.contractualDate)}`}
                      >
                        {formatDateAR(f.paymentDate)}
                        {f.isPaid && <span className="ml-1.5 font-sans text-[0.625rem] text-[var(--ink-muted)]">Pagado</span>}
                      </td>
                      <td className="px-2 py-1.5 text-left">{formatDateAR(f.recordDate)}</td>
                      <td className="px-2 py-1.5">{formatNumberAR(f.interest, 4)}</td>
                      <td className="px-2 py-1.5">{f.amortization > 0 ? formatNumberAR(f.amortization, 4) : "—"}</td>
                      <td className="px-2 py-1.5 font-semibold text-[var(--ink-primary)]">
                        {formatNumberAR(f.interest + f.amortization, 4)}
                      </td>
                      <td className="py-1.5 pl-2 pr-4">{formatPct(f.residualAfter, 2)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </div>
      </aside>
    </div>
  );
}
