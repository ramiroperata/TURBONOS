"use client";

import type { ReactNode } from "react";
import { indexPeriodAt, LEADING_INDEX_ID } from "@/lib/equity/catalog";
import type { EquityMarket } from "@/lib/equity/useEquityMarket";
import { formatDateAR } from "@/lib/format";
import { formatDateTimeAR } from "@/lib/macro/formatMacro";
import { assetInfo } from "@/lib/portfolio/assetInfo";
import type { EquityList, EquityRow } from "@/types/equity";
import { SignedNumber, SourceIssue } from "../macro/parts";
import { priceText } from "./EquityChart";
import { CARD, clockAR, Pending, SOURCE_NAME, ThinTag, type EquitySession } from "./equityParts";

const NO_DATA = "sin dato";

// ---------------------------------------------------------------------------
// Quién es
// ---------------------------------------------------------------------------

const BADGE = "whitespace-nowrap rounded border border-[var(--border-strong)] px-1.5 py-0.5 text-[0.6875rem] font-medium text-[var(--ink-secondary)]";

/** Código, empresa, sector y de qué panel es. Va en el encabezado del panel lateral y en el de la página. */
export function EquityIdentity({
  symbol,
  list,
  sessionISO,
  isThin = false,
  heading: Heading = "h2",
}: {
  symbol: string;
  list: EquityList;
  /** null: todavía no se sabe qué rueda es, y con eso qué papeles integran el índice. */
  sessionISO: string | null;
  isThin?: boolean;
  heading?: "h1" | "h2";
}) {
  const info = assetInfo(list === "stocks" ? "stock" : "cedear", symbol);
  const isEtf = info?.sector?.startsWith("ETF") ?? false;
  const index = sessionISO ? indexPeriodAt(LEADING_INDEX_ID, sessionISO) : null;
  const group = list === "cedears" ? (isEtf ? "CEDEAR de ETF" : "CEDEAR") : !index ? null : index.members.includes(symbol) ? "Panel líder (MSCI Merval)" : "Panel general";
  return (
    <div className="min-w-0">
      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
        <Heading className="font-mono text-xl font-bold tracking-tight text-[var(--ink-primary)]">{symbol}</Heading>
        {group && <span className={BADGE}>{group}</span>}
        {isThin && <ThinTag />}
      </div>
      <p className="mt-0.5 text-[0.8125rem] leading-snug text-[var(--ink-secondary)]">
        {[info?.name, info?.sector ?? "Sin clasificar", list === "cedears" ? info?.country : null].filter(Boolean).join(" · ")}
      </p>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Precio
// ---------------------------------------------------------------------------

const DOLLARS = [
  { route: "ccl", label: "CCL" },
  { route: "mep", label: "MEP" },
] as const;

/** De cuándo es el precio y quién lo publica. */
function stampOf(row: EquityRow, market: EquityMarket, session: EquitySession): string {
  const { panel } = market;
  const source = `Fuente: ${SOURCE_NAME[row.source]}`;
  if (row.source === "history") return `${row.priceDate ? `Cierre del ${formatDateAR(row.priceDate)}` : "Sin fecha"}. ${source}`;
  if (panel?.isStored) return `Guardado el ${formatDateTimeAR(panel.updatedAt)}. ${source}`;
  if (row.priceDate === null) return `La fuente no informa de qué rueda es. ${source}`;
  if (row.priceDate === session.iso && session.isOpen && panel) return `Consultado a las ${clockAR(panel.updatedAt)}, con la rueda abierta. ${source}`;
  return `Cierre del ${formatDateAR(row.priceDate)}. ${source}`;
}

export function PriceBlock({ row, dayPct, market, fx, session, company, controls }: { row: EquityRow | null; dayPct: number | null; market: EquityMarket; fx: { mep: number | null; ccl: number | null }; session: EquitySession; company?: ReactNode; controls: ReactNode }) {
  const last = row?.last ?? null;
  const isOld = last !== null && row?.priceDate != null && row.priceDate !== session.iso;
  return (
    <section aria-label="Precio" className={`${CARD} p-4`}>
      <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
        <div className="min-w-0">
          {last !== null ? (
            <p className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
              <span className="text-3xl font-semibold tracking-tight text-[var(--ink-primary)]">{priceText(last, "ARS")}</span>
              <span className="text-base font-semibold tabular-nums">{dayPct !== null ? <SignedNumber value={dayPct} decimals={2} suffix="%" /> : null}</span>
              <span className="text-[0.8125rem] text-[var(--ink-secondary)]">{dayPct !== null ? "en el día, en pesos" : "sin variación del día"}</span>
            </p>
          ) : (
            <p className="text-xl font-semibold text-[var(--ink-secondary)]">{row === null && market.panelStatus === "loading" ? <Pending /> : "Sin precio"}</p>
          )}
          {last !== null && (
            <p className="mt-1 flex flex-wrap gap-x-4 text-[0.8125rem] tabular-nums text-[var(--ink-secondary)]">
              {DOLLARS.map(({ route, label }) => {
                const rate = fx[route];
                return (
                  <span key={route}>
                    {label} <span className="text-[var(--ink-primary)]">{rate ? priceText(last / rate, "CCL") : NO_DATA}</span>
                  </span>
                );
              })}
            </p>
          )}
          {row && last !== null && <p className="mt-1 text-[0.8125rem] text-[var(--ink-secondary)]">{stampOf(row, market, session)}</p>}
          {company}
        </div>
        {controls}
      </div>
      {isOld && (
        <SourceIssue
          text={`No operó en la rueda del ${formatDateAR(session.iso)}: el precio es del ${formatDateAR(row!.priceDate!)}.`}
        />
      )}
      {market.panel?.isStored && <SourceIssue text="Las fuentes en vivo no responden: son los últimos precios guardados." />}
      {market.panel?.issue && !market.panel.isStored && <SourceIssue text={market.panel.issue} />}
      {!market.panel && market.panelStatus === "error" && <SourceIssue text="No llegaron los precios en vivo." />}
    </section>
  );
}
