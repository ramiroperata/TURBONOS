"use client";

import { useMemo, useState } from "react";
import { equityReturnPanel } from "@/engine/equity/equityRows";
import { dayTotalPct } from "@/engine/equity/totalReturn";
import { EQUITY_CURRENCIES, periodReturns, type EquityCurrency } from "@/engine/equity/periodReturns";
import { priceSeries } from "@/engine/equity/priceSeries";
import { stockListing } from "@/lib/equity/catalog";
import { newYorkSymbol } from "@/lib/equity/cedears";
import { referenceOptions } from "@/lib/equity/references";
import { useEquityHistory, type EquityMarket } from "@/lib/equity/useEquityMarket";
import type { EquityHistoryResponse, EquityList, EquityReturns, EquityRow } from "@/types/equity";
import type { FeedKey } from "@/types/portfolio";
import type { CompanyBonds } from "./company/companyParts";
import { useCompanyView } from "./company/useCompanyView";
import type { ChartEvent } from "./EquityChart";
import type { EquitySession, HistoryStatus } from "./equityParts";
import { markOf } from "./MarketCards";
import { useMultipleHistory } from "./useMultipleHistory";
import { useTotalReturn, type PriceBasis } from "./useTotalReturn";

export interface PaperProps {
  /** null: el papel todavía no está en el panel, o ninguna fuente lo trae. */
  row: EquityRow | null;
  symbol: string;
  list: EquityList;
  market: EquityMarket;
  fx: { mep: number | null; ccl: number | null };
  currency: EquityCurrency;
  onChangeCurrency: (currency: EquityCurrency) => void;
  session: EquitySession;
  /** Las ONs de todas las empresas: la ficha toma las suyas. */
  bonds: CompanyBonds;
}

const hasSeries = (history: EquityHistoryResponse | null, key: FeedKey): history is EquityHistoryResponse => history?.prices[key] !== undefined;

/** Lo operado por rueda, alineado con el panel: la rueda en curso no está en la historia y sale de la fila. */
function turnoverFor(history: EquityHistoryResponse, key: FeedKey, dates: readonly string[], row: EquityRow | null): Array<number | null> | undefined {
  const series = history.turnover[key];
  if (!series) return undefined;
  return dates.map((date, i) => (row?.priceDate === date && row.turnoverArs !== null ? row.turnoverArs : (series[i] ?? null)));
}

/** Todo lo que se sabe de un papel. Lo comparten el panel lateral y las solapas: el mismo número en los dos. */
export function usePaper({ row, symbol, list, market, fx, currency, session, bonds }: Omit<PaperProps, "onChangeCurrency">) {
  const key: FeedKey = `${list}:${symbol}`;
  const { panel, history } = market;
  const long = useEquityHistory(key);
  const quote = panel?.quotes[symbol] ?? null;
  const adr = list === "stocks" ? (stockListing(symbol)?.adr ?? null) : null;
  const abroad = list === "cedears" ? newYorkSymbol(symbol) : null;
  const priceUsd = (abroad && panel?.newYork[abroad]?.last) || null;
  const view = useCompanyView({ list, symbol, row, priceUsd, ccl: fx.ccl, bonds, sessionISO: session.iso });
  const [chosenBasis, setBasis] = useState<PriceBasis>("total");
  const total = useTotalReturn({ list, symbol, company: view.company, priceUsd, sessionISO: session.iso });

  // Los retornos salen de la misma historia que la tabla. Mientras esa lista no trajo el papel, sirve la suya.
  const base = hasSeries(history, key) ? history : hasSeries(long.history, key) ? long.history : (history ?? long.history);
  const isWaiting = !hasSeries(base, key) && (long.status === "loading" || market.historyStatus === "loading" || market.historyStatus === "partial");
  const status: HistoryStatus = isWaiting ? "loading" : hasSeries(base, key) || long.status === "ready" || market.historyStatus === "ready" ? "ready" : "error";

  const context = useMemo(
    () => ({ list, panel, fx: { mep: fx.mep, ccl: fx.ccl }, sessionISO: session.iso, isOpen: session.isOpen, elapsed: session.elapsed }),
    [list, panel, fx.mep, fx.ccl, session.iso, session.isOpen, session.elapsed]
  );
  // La variación de la fuente vale si el precio es de esta rueda, con el mismo criterio que la tabla.
  const dayPct = row?.priceDate === session.iso ? (quote?.pctChange ?? null) : null;
  const dayMissing = row?.returns.DAY.missing ?? "noHistory";
  const last = row?.last ?? null;
  const { returns, isTotal, leftOut } = useMemo(() => {
    const table = equityReturnPanel({ ...context, history: base });
    if (!table) return { returns: null, isTotal: false, leftOut: [] };
    const paid = chosenBasis === "total" ? total.apply(table, base?.adjustments ?? []) : null;
    const shownDay = paid && dayPct !== null && last !== null ? dayTotalPct(dayPct, last, paid.paidToday) : dayPct;
    const byCurrency = Object.fromEntries(
      EQUITY_CURRENCIES.map(({ value }) => {
        const all = periodReturns(paid?.panel ?? table, key, value, shownDay);
        return [value, dayPct === null ? { ...all, DAY: { pct: null, baseDate: null, missing: dayMissing } } : all];
      })
    ) as Record<EquityCurrency, EquityReturns>;
    const since = byCurrency.ARS.Y1.baseDate;
    return { returns: byCurrency, isTotal: paid !== null, leftOut: (paid?.leftOut ?? []).filter((d) => since === null || d.date > since) };
  }, [context, base, key, dayPct, dayMissing, chosenBasis, total, last]);

  // El gráfico usa la historia larga. Si no llegó, el año que trae la lista.
  const drawn = hasSeries(long.history, key) ? long.history : base;
  const table = useMemo(() => (drawn ? equityReturnPanel({ ...context, history: drawn }) : null), [context, drawn]);
  const points = useMemo(() => (table && drawn ? priceSeries(table, key, currency, turnoverFor(drawn, key, table.dates, row)) : []), [table, drawn, key, currency, row]);
  const paidPanel = useMemo(() => (table && drawn && chosenBasis === "total" ? (total.apply(table, drawn.adjustments)?.panel ?? null) : null), [table, drawn, chosenBasis, total]);
  const adjusted = useMemo(() => (paidPanel && drawn ? priceSeries(paidPanel, key, currency, turnoverFor(drawn, key, paidPanel.dates, row)) : null), [paidPanel, drawn, key, currency, row]);
  const measured = paidPanel ?? table;
  const pointsCcl = useMemo(() => (measured ? priceSeries(measured, key, "CCL") : []), [measured, key]);
  const pointsReal = useMemo(() => (measured ? priceSeries(measured, key, "REAL") : []), [measured, key]);
  const references = useMemo(() => referenceOptions(list, symbol, session.iso), [list, symbol, session.iso]);
  const adjustments = useMemo(() => (drawn?.adjustments ?? []).filter((a) => a.key === key), [drawn, key]);
  const events = useMemo<ChartEvent[]>(() => adjustments.map((a) => ({ date: a.date, mark: markOf(a) })), [adjustments]);

  // Sin precio ni historia queda lo que es de la empresa: balances y novedades salen de otra fuente.
  const hasNoMarket = !panel && market.panelStatus === "error" && !base && status === "error";

  const emptyText =
    status === "loading" ? "Cargando la historia de precios…" : status === "error" ? "No llegó la historia de precios." : `Ninguna fuente gratuita trae la historia de ${symbol}: solo está el precio de la rueda.`;
  const usesYear = long.status === "error" && hasSeries(drawn, key) && drawn !== long.history;
  const multiples = useMultipleHistory({ list, symbol, view, row, panel: table, us: total.us, priceUsd, ccl: fx.ccl, sessionISO: session.iso });

  return {
    ...{ row, symbol, list, market, fx, currency, session, key, quote, adr, view, total, base, status, context, dayPct, last, returns, leftOut, drawn, table, points, adjusted, pointsCcl, pointsReal, references, adjustments, events, multiples },
    hasNoMarket,
    emptyText,
    chosenBasis,
    setBasis,
    /** Lo que se está mostrando en los retornos: puede no ser lo elegido si faltan los dividendos. */
    returnsBasis: (isTotal ? "total" : "price") as PriceBasis,
    chartIssue: usesYear ? "La historia completa no llegó: se muestra el último año, sin lo operado en cada rueda." : null,
    /** Falta la serie de precios que usan los múltiplos. */
    isLoadingPrices: list === "cedears" ? total.status === "loading" : status === "loading",
  };
}

export type Paper = ReturnType<typeof usePaper>;
