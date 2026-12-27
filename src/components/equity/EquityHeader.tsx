"use client";

import type { ReactNode } from "react";
import { EQUITY_CURRENCIES, type EquityCurrency } from "@/engine/equity/periodReturns";
import { equityCloseMinutesAR, MARKET_CLOSE_MINUTES_AR } from "@/lib/calendarAR";
import type { EquityMarket } from "@/lib/equity/useEquityMarket";
import { formatDateAR } from "@/lib/format";
import { Segmented, SourceIssue } from "../macro/parts";
import { EQUITY_SECTIONS, type EquitySection } from "./equityLocation";
import { CARD, clockAR, hourText, SOURCE_NAME, type EquitySession } from "./equityParts";

/** Las secciones de Acciones, para cuando el menú lateral no está a la vista. */
export function EquitySectionTabs({
  section,
  onChange,
  className = "",
}: {
  section: EquitySection;
  onChange: (section: EquitySection) => void;
  className?: string;
}) {
  return (
    <nav aria-label="Secciones de acciones" className={`${CARD} no-scrollbar flex gap-1 overflow-x-auto p-1 ${className}`}>
      {EQUITY_SECTIONS.map(({ id, label }) => (
        <button
          key={id}
          id={`equity-seccion-${id}`}
          type="button"
          aria-current={section === id ? "page" : undefined}
          onClick={() => onChange(id)}
          className={`min-h-9 shrink-0 cursor-pointer whitespace-nowrap rounded-lg px-2.5 text-[0.8125rem] font-medium transition-colors sm:px-3 ${
            section === id
              ? "accent-solid"
              : "text-[var(--ink-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--ink-primary)]"
          }`}
        >
          {label}
        </button>
      ))}
    </nav>
  );
}

function sessionText({ iso, isOpen }: EquitySession, hasPrices: boolean): string {
  const close = equityCloseMinutesAR(iso);
  if (isOpen) return close === null ? "Rueda abierta" : `Rueda abierta hasta las ${hourText(close)}`;
  const early = close !== null && close < MARKET_CLOSE_MINUTES_AR ? `, que fue a las ${hourText(close)}` : "";
  if (!hasPrices) return `Mercado cerrado: la última rueda fue la del ${formatDateAR(iso)}`;
  return `Mercado cerrado: precios del cierre del ${formatDateAR(iso)}${early}`;
}

/** De qué fuente son los precios y cuándo se pidieron. */
function sourceText({ panel, panelStatus }: EquityMarket, todayISO: string): string {
  if (!panel) return panelStatus === "error" ? "Los precios en vivo no responden" : "Buscando los precios…";
  const at = panel.updatedAt;
  const day = new Date(Date.parse(at) - 3 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const when = day === todayISO ? `a las ${clockAR(at)}` : `el ${formatDateAR(day)} a las ${clockAR(at)}`;
  if (panel.isStored) return `Últimos precios guardados, ${when}`;
  return `${panel.sources.map((s) => SOURCE_NAME[s]).join(" y ")}, consultado ${when}`;
}

/** Estado de la rueda, de dónde salen los precios y la moneda en que se miden los retornos. */
export function EquityHeader({
  title,
  session,
  market,
  todayISO,
  currency,
  onChangeCurrency,
  aside,
}: {
  title: string;
  session: EquitySession;
  market: EquityMarket;
  todayISO: string;
  /** null: la sección no muestra retornos. */
  currency: EquityCurrency | null;
  onChangeCurrency: (currency: EquityCurrency) => void;
  /** Lo que la sección agrega al estado de la rueda. */
  aside?: ReactNode;
}) {
  const { panel, panelStatus, history } = market;
  const hasPrices = panel !== null || history !== null || panelStatus !== "error";
  const issue =
    panel && panelStatus === "error" ? `No se pudieron actualizar los precios: son los de las ${clockAR(panel.updatedAt)}.` : (panel?.issue ?? null);
  return (
    <header className={`${CARD} px-3.5 py-2.5`}>
      <h2 className="sr-only">{title}</h2>
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2.5">
        <div className="min-w-0">
          <p className="flex items-baseline gap-2 text-sm font-medium leading-snug text-[var(--ink-primary)]">
            <span
              aria-hidden
              className={`h-2 w-2 shrink-0 rounded-full ${session.isOpen ? "bg-[var(--signal-pos)]" : "bg-[var(--ink-muted)]"}`}
            />
            {sessionText(session, hasPrices)}
          </p>
          <p className="mt-0.5 pl-4 text-xs leading-snug text-[var(--ink-secondary)]">{sourceText(market, todayISO)}</p>
        </div>
        {currency && (
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
            <span aria-hidden className="text-xs text-[var(--ink-secondary)]">
              Retornos en
            </span>
            <Segmented
              label="Moneda de los retornos"
              options={EQUITY_CURRENCIES}
              value={currency}
              onChange={onChangeCurrency}
            />
          </div>
        )}
        {aside}
      </div>
      {issue && <SourceIssue text={issue} />}
    </header>
  );
}
