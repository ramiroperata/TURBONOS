"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useSyncExternalStore } from "react";
import { ArrowLeft, RefreshCw } from "lucide-react";
import { buildEquityRows } from "@/engine/equity/equityRows";
import { getEquitySessionAR, getEquitySessionElapsedAR, getLatestSessionISO } from "@/lib/calendarAR";
import { parseEquityCurrency, readRawEquityCurrency, saveEquityCurrency } from "@/lib/equity/viewPrefs";
import { useEquityHistory, useEquityPanel, type EquityMarket } from "@/lib/equity/useEquityMarket";
import { useIssuerBonds } from "@/lib/equity/useCompany";
import { useLiveFx } from "@/lib/equity/useLiveFx";
import { formatNumberAR } from "@/lib/format";
import { subscribeStorage } from "@/lib/storage";
import type { EquityList } from "@/types/equity";
import type { BondCatalogItem, CorporateBondItem } from "@/types/turbonos";
import type { CompanyBonds } from "./company/companyParts";
import { EQUITY_SECTIONS, sectionOfSymbol, writeEquityPlace } from "./equityLocation";
import { EquityProfile } from "./EquityProfile";
import { clockAR, TableSkeleton, type EquitySession } from "./equityParts";
import { EquityIdentity } from "./PriceBlock";

const MINUTE_MS = 60_000;

const subscribeClock = (onTick: () => void) => {
  const timer = window.setInterval(onTick, MINUTE_MS / 4);
  return () => window.clearInterval(timer);
};
const readMinute = () => Math.floor(Date.now() / MINUTE_MS);

/** La rueda de ahora. null en el HTML del servidor, que se arma en el build y no sabe qué día es. */
function useEquitySession(): EquitySession | null {
  const minute = useSyncExternalStore<number | null>(subscribeClock, readMinute, () => null);
  return useMemo(() => {
    if (minute === null) return null;
    const now = new Date(minute * MINUTE_MS);
    return { iso: getLatestSessionISO(now), isOpen: getEquitySessionAR(now) === "OPEN", elapsed: getEquitySessionElapsedAR(now) };
  }, [minute]);
}

/** Vuelve a la lista del papel: el panel o los CEDEARs. */
function backLink(symbol: string): { href: string; label: string } {
  const section = sectionOfSymbol(symbol) ?? "panel";
  const params = new URLSearchParams({ view: "equity" });
  writeEquityPlace(params, { section, symbol: null });
  return { href: `/?${params}`, label: section === "panel" ? "Acciones" : (EQUITY_SECTIONS.find((s) => s.id === section)?.label ?? "Acciones") };
}

/** La ficha de un papel en su propia página, para compartir el enlace. */
export function EquityPageClient({
  symbol,
  list,
  fxBonds,
  issuerBonds,
}: {
  symbol: string;
  list: EquityList;
  fxBonds: BondCatalogItem[];
  /** Las ONs de la empresa. */
  issuerBonds: CorporateBondItem[];
}) {
  const session = useEquitySession();
  const fx = useLiveFx(fxBonds);
  const live = useEquityPanel(list, true);
  const { history, status: historyStatus } = useEquityHistory(`${list}:${symbol}`);
  const rawCurrency = useSyncExternalStore(subscribeStorage, readRawEquityCurrency, () => null);
  const currency = parseEquityCurrency(rawCurrency);

  const market = useMemo<EquityMarket>(
    () => ({ panel: live.panel, panelStatus: live.status, history, historyStatus, refresh: live.refresh }),
    [live.panel, live.status, live.refresh, history, historyStatus]
  );
  const row = useMemo(() => {
    if (!session) return null;
    const rows = buildEquityRows({
      list,
      panel: live.panel,
      history,
      currency,
      fx: { mep: fx.mep, ccl: fx.ccl },
      sessionISO: session.iso,
      isOpen: session.isOpen,
      elapsed: session.elapsed,
    });
    return rows.find((r) => r.symbol === symbol) ?? null;
  }, [session, list, live.panel, history, currency, fx.mep, fx.ccl, symbol]);
  const { rows: bondRows, status: bondStatus } = useIssuerBonds(issuerBonds, { mep: fx.mep, sessionISO: session?.iso ?? null });
  const bonds = useMemo<CompanyBonds>(() => ({ rows: bondRows, status: bondStatus, basis: "mep", convention: "tea" }), [bondRows, bondStatus]);
  const back = backLink(symbol);
  const router = useRouter();

  return (
    <div className="turbonos-shell flex min-h-screen flex-col bg-[var(--surface-canvas)] text-[var(--ink-primary)]">
      <header className="sticky top-0 z-30 border-b border-[var(--border-hairline)] bg-[var(--surface-panel)]">
        <div className="mx-auto flex w-full max-w-7xl flex-wrap items-center justify-between gap-x-4 gap-y-2.5 px-4 py-3 sm:px-6">
          <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2.5">
            <Link
              href={back.href}
              className="inline-flex min-h-8 items-center gap-1.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--surface-subtle)] px-2.5 text-[0.8125rem] font-medium text-[var(--ink-secondary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]"
            >
              <ArrowLeft aria-hidden className="h-3.5 w-3.5" />
              {back.label}
            </Link>
            <EquityIdentity symbol={symbol} list={list} sessionISO={session?.iso ?? null} isThin={row?.isThin} heading="h1" />
          </div>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[0.8125rem] text-[var(--ink-secondary)]">
            {([["MEP", fx.mep], ["CCL", fx.ccl]] as const).map(([label, value]) => (
              <span key={label} className="whitespace-nowrap">
                {label}{" "}
                <span className="font-mono tabular-nums text-[var(--ink-primary)]">
                  {value !== null ? `$${formatNumberAR(value, 2)}` : fx.status === "loading" ? "…" : "sin dato"}
                </span>
              </span>
            ))}
            <button
              type="button"
              onClick={live.refresh}
              className="inline-flex min-h-8 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-lg border border-[var(--border-hairline)] px-2.5 text-[0.8125rem] font-medium transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]"
            >
              <RefreshCw aria-hidden className="h-3.5 w-3.5" />
              Actualizar
              {live.panel && <span className="font-mono tabular-nums">{clockAR(live.panel.updatedAt)}</span>}
            </button>
          </div>
        </div>
      </header>
      <main className="mx-auto w-full max-w-7xl flex-1 px-4 py-5 sm:px-6">
        {session ? (
          <EquityProfile
            row={row}
            symbol={symbol}
            list={list}
            market={market}
            fx={fx}
            currency={currency}
            onChangeCurrency={saveEquityCurrency}
            session={session}
            bonds={bonds}
            onOpenPaper={(other) => router.push(`/accion/${other}`)}
          />
        ) : (
          <TableSkeleton label="Cargando la ficha" />
        )}
      </main>
    </div>
  );
}
