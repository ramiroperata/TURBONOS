"use client";

import { bondYieldPct, bondYieldRange } from "@/engine/equity/bondYields";
import type { IssuerCreditPoint } from "@/engine/issuerCredit";
import { usdYieldLabel } from "@/engine/yieldDisplay";
import type { CompanyCredit } from "@/lib/equity/companyData";
import { hasIssuerSheet } from "@/lib/equity/companies";
import { formatDateAR, formatNumberAR, formatPct } from "@/lib/format";
import { formatIndicator, indicator, type Indicator, type IndicatorKey } from "../../credit/indicators";
import { CardNote, DataTable, MacroCard } from "../../macro/parts";
import { HowItWorks } from "../../macro/TrendBlock";
import { Missing, Pending, plural } from "../equityParts";
import { NO_DATA } from "./companyFormat";
import { PairedFigures, SourceLink, TEXT_BUTTON, type CompanyBonds } from "./companyParts";

const SHOWN = (["debt", "netDebt", "netDebtToEbitda", "shortDebtPct", "liquidityToShortDebt", "ebitdaToFinanceCosts"] as const).map(indicator);

/** Por debajo de medio millón de dólares no hay deuda que mirar: Ternium debe centavos y su caja la cubriría 275.000 veces. */
const NO_DEBT_USD_M = 0.5;
const DEBT_SHARES: readonly IndicatorKey[] = ["shortDebtPct", "liquidityToShortDebt"];
const debtText = (credit: CompanyCredit, point: IssuerCreditPoint, item: Indicator) =>
  DEBT_SHARES.includes(item.key) && point.debt !== null && point.debt < NO_DEBT_USD_M ? "sin deuda" : formatIndicator(credit, point, item);

/** "6,1% a 7,9%", o una sola si coinciden. */
export function yieldRangeText(range: { low: number; high: number } | null): string {
  if (!range) return NO_DATA;
  const [low, high] = [formatPct(range.low, 1), formatPct(range.high, 1)];
  return low === high ? low : `${low} a ${high}`;
}

const spreadText = (bps: number | null) => (bps === null ? "—" : `${bps > 0 ? "+" : bps < 0 ? "-" : ""}${formatNumberAR(Math.abs(bps), 0)} pb`);

/** Cuánto debe la empresa, y qué rinde prestarle al lado de lo que gana por acción. */
export function DebtCard({
  credit,
  bonds,
  earningsYieldPct,
  className,
}: {
  credit: CompanyCredit;
  bonds: CompanyBonds;
  /** undefined: la acción no se puede valuar acá, y no hay con qué comparar. */
  earningsYieldPct: number | null | undefined;
  className?: string;
}) {
  const { issuer, latest, yearBefore } = credit;
  const { rows, status, convention, basis, onOpenBond, onOpenIssuer } = bonds;
  const byMaturity = [...rows].sort((a, b) => a.item.maturityDate.localeCompare(b.item.maturityDate));
  const range = bondYieldRange(rows, convention);
  const hasDebt = !issuer.isBank && latest !== null;
  const priceNote = basis === "mep" ? "en dólares MEP" : "en dólares cable";
  return (
    <MacroCard
      id="ficha-deuda"
      title={hasDebt ? (rows.length > 0 ? "Deuda y ONs" : "Deuda") : "Sus ONs"}
      note={
        hasDebt ? (
          <>
            En dólares al tipo de cambio del cierre. <SourceLink href={latest.filing.url}>Balance al {formatDateAR(latest.closeISO)}</SourceLink>
          </>
        ) : (
          "Lo que rinde prestarle en dólares."
        )
      }
      className={className}
    >
      <div className={`grid gap-x-8 gap-y-4 ${hasDebt && rows.length > 0 ? "@4xl:grid-cols-[2fr_3fr]" : ""}`}>
        <div className="min-w-0 empty:hidden">
          {hasDebt && (
            <dl className={`mb-4 grid grid-cols-2 gap-x-4 gap-y-3 last:mb-0 ${rows.length > 0 ? "@lg:grid-cols-3 @4xl:grid-cols-2" : "@lg:grid-cols-3 @4xl:grid-cols-6"}`}>
              {SHOWN.map((i) => (
                <div key={i.key} className="min-w-0">
                  <dt className="text-[0.8125rem] leading-snug text-[var(--ink-secondary)]">{i.label}</dt>
                  <dd>
                    <span className="text-lg font-semibold tabular-nums text-[var(--ink-primary)]">{debtText(credit, latest, i)}</span>
                    {yearBefore && <span className="block text-xs leading-snug text-[var(--ink-secondary)]">un año antes, {debtText(credit, yearBefore, i)}</span>}
                  </dd>
                </div>
              ))}
            </dl>
          )}
          {issuer.note && <p className="mb-3 text-[0.8125rem] leading-snug text-[var(--ink-secondary)] last:mb-0">{issuer.note}</p>}
          {rows.length > 0 && earningsYieldPct !== undefined && (
            <>
              <PairedFigures
                items={[
                  { label: "Prestarle: TIR de sus ONs", value: yieldRangeText(range), hint: range ? `${plural(range.count, "ON", "ONs")} con precio, ${priceNote}` : "ninguna tiene precio" },
                  {
                    label: "Ser socio: rendimiento de ganancias",
                    value: earningsYieldPct === null ? NO_DATA : formatPct(earningsYieldPct, 1),
                    hint: "resultado de 12 meses ÷ valor de mercado",
                  },
                ]}
              />
              <HowItWorks>
                Van juntos y no se restan: la TIR es un pago pactado en dólares; el rendimiento de ganancias es lo que ganó la empresa, no lo que cobra el accionista.
              </HowItWorks>
            </>
          )}
        </div>
        {rows.length > 0 && (
          <div className="min-w-0">
            <DataTable
              caption={`ONs de ${issuer.name}, con su precio y su TIR`}
              rows={byMaturity}
              rowKey={(r) => r.item.ticker}
              columns={[
                {
                  key: "on",
                  header: "ON",
                  align: "left",
                  cell: (r) =>
                    onOpenBond ? (
                      <button
                        type="button"
                        onClick={() => onOpenBond(r.item.ticker)}
                        aria-label={`Ver el detalle de ${r.displayTicker}`}
                        className="cursor-pointer font-mono font-semibold underline decoration-[var(--border-strong)] underline-offset-4 hover:decoration-[var(--ink-primary)]"
                      >
                        {r.displayTicker}
                      </button>
                    ) : (
                      <span className="font-mono font-semibold">{r.displayTicker}</span>
                    ),
                },
                { key: "vence", header: "Vence", className: "whitespace-nowrap !px-1.5 @md:!px-3", cell: (r) => formatDateAR(r.item.maturityDate) },
                {
                  key: "precio",
                  header: "Precio",
                  className: "whitespace-nowrap !px-1.5 @md:!px-3",
                  cell: (r) =>
                    r.price === null ? (
                      status === "loading" ? <Pending /> : <Missing text="sin precio" why="No hay puntas ni operaciones en esta especie." />
                    ) : (
                      <span title={r.priceWarning ?? undefined}>
                        {formatNumberAR(r.price, 2)}
                        <span className="block font-sans text-[0.6875rem] text-[var(--ink-secondary)]">{r.priceLabel.toLowerCase()}</span>
                      </span>
                    ),
                },
                { key: "tir", header: usdYieldLabel(convention), className: "!px-1.5 @md:!px-3", cell: (r) => <span className="font-semibold">{formatPct(bondYieldPct(r, convention), 2)}</span> },
                { key: "ust", header: "vs UST", className: "whitespace-nowrap !pl-1.5 @md:!pl-3", cell: (r) => spreadText(r.spreadOverUstBps) },
              ]}
            />
            {status === "error" && rows.every((r) => r.price === null) && <CardNote>No llegaron los precios de las ONs.</CardNote>}
            <HowItWorks>
              Precio cada 100 nominales, {priceNote}. Último: sin las dos puntas va la última operación, que puede ser de días anteriores. vs UST: diferencia con el bono del Tesoro de EE.UU. de
              la misma vida.
            </HowItWorks>
          </div>
        )}
      </div>
      {onOpenIssuer && hasIssuerSheet(issuer.name) && (
        <button type="button" onClick={() => onOpenIssuer(issuer.name)} className={`${TEXT_BUTTON} mt-2 self-start`}>
          Ver la ficha del emisor, con la evolución de la deuda
        </button>
      )}
    </MacroCard>
  );
}
