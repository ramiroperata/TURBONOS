"use client";

import { useMemo } from "react";
import { bondKey, buildPortfolioBook, sessionVolumes } from "@/engine/portfolio/book";
import { cashResultOf } from "@/engine/portfolio/cashResult";
import { feedKeyOf } from "@/engine/portfolio/performance";
import { cashLinesOf, deriveSystemEvents, withMarketFx, withoutCash } from "@/engine/portfolio/portfolioState";
import { benchmarkFeedKeys } from "@/engine/portfolio/returnPanel";
import type { CashMode } from "@/engine/portfolio/returnSeries";
import { resolveSplits, withoutPendingSplits } from "@/engine/portfolio/splits";
import { buildUnifiedBook } from "@/engine/portfolio/unifiedLedger";
import { computePortfolioLedgerAnalytics } from "@/engine/portfolioEngine";
import { CORPORATE_SUBTYPE } from "@/lib/corporateBonds";
import { projectLegacy } from "@/lib/portfolio/eventAdapters";
import { cclLookup, mepLookup } from "@/lib/portfolio/useMepHistory";
import { usePortfolioMarket, type PortfolioMarket } from "@/lib/portfolio/usePortfolioMarket";
import type { Benchmark, FeedKey, PriceAdjustment } from "@/types/portfolio";
import type { PortfolioEvent } from "@/types/portfolioV2";
import type { BondCatalogItem, BondValuation, HistoricalPoint, LiveFxSnapshot, MarketQuote, RemDefaults } from "@/types/turbonos";

/** Lo que la app ya tiene y hace falta para valuar la cartera. */
export interface PortfolioBookSources {
  catalog: BondCatalogItem[];
  valuations: BondValuation[];
  quotes: Record<string, MarketQuote>;
  liveFx: LiveFxSnapshot;
  /** Dólar oficial mayorista (A3500). null si no hay dato. */
  officialFx: number | null;
  /** Rueda de los precios. */
  valuationDateISO: string;
  todayISO: string;
  rem?: RemDefaults;
  /** Ruedas guardadas de cada bono. */
  bondHistory: Readonly<Record<string, readonly HistoricalPoint[]>>;
}

/**
 * De los eventos guardados al libro valuado, con los precios y la historia que hacen falta. Lo usan Cartera
 * y Macro: las dos muestran la misma tenencia con el mismo valor.
 */
export function usePortfolioBook({
  events: storedEvents,
  cashMode,
  benchmarks,
  enabled = true,
  catalog,
  valuations,
  quotes,
  liveFx,
  officialFx,
  valuationDateISO,
  todayISO,
  rem,
  bondHistory,
}: PortfolioBookSources & {
  events: PortfolioEvent[];
  cashMode: CashMode;
  /** Se pide también su historia. */
  benchmarks: readonly Benchmark[];
  /** false: no pide precios. */
  enabled?: boolean;
}) {
  const { positions, trades: storedTrades, assets: storedAssets } = useMemo(() => projectLegacy(storedEvents), [storedEvents]);

  // Qué precios y qué historia hacen falta sale de lo cargado, no del libro: el libro los necesita.
  const wanted = useMemo(() => {
    const corporates = new Set(catalog.filter((b) => b.subType === CORPORATE_SUBTYPE).map((b) => b.ticker));
    const lots = [...storedAssets.positions, ...[...storedAssets.trades].reverse()];
    const keys = new Set<FeedKey>();
    const add = (key: string) => {
      const feed = feedKeyOf(key, catalog);
      if (feed) keys.add(feed);
    };
    // Primero los benchmarks: de ahí salen también las betas de los escenarios.
    for (const key of benchmarkFeedKeys(benchmarks)) keys.add(key);
    for (const p of positions) add(bondKey(p.ticker, p.species, corporates.has(p.ticker)));
    for (const l of lots) add(`${l.assetClass}:${l.symbol}`);
    for (const t of [...storedTrades].reverse()) add(bondKey(t.ticker, t.species, corporates.has(t.ticker)));
    const symbolsOf = (match: (assetClass: string) => boolean) => [
      ...new Set(lots.filter((l) => match(l.assetClass)).map((l) => l.symbol)),
    ];
    return {
      symbols: symbolsOf((c) => c === "stock" || c === "cedear"),
      funds: symbolsOf((c) => c === "fci"),
      keys: [...keys],
    };
  }, [storedAssets, positions, storedTrades, catalog, benchmarks]);
  const feed = usePortfolioMarket({ ...wanted, enabled });
  const resolved = useMemo(
    () => resolveSplits({ known: feed.history.splits.adjustments, events: storedEvents, panel: feed.history.panel, quotes: feed.quotes, dateISO: valuationDateISO }),
    [feed.history, feed.quotes, storedEvents, valuationDateISO]
  );
  const { panel } = resolved;
  // Los precios llegan cada minuto y los splits casi nunca cambian: sin esto, el libro se rehace cada vez.
  const splitsText = JSON.stringify(resolved.adjustments);
  const adjustments = useMemo(() => JSON.parse(splitsText) as PriceAdjustment[], [splitsText]);
  const history = useMemo(() => ({ ...feed.history, panel, splits: { ...feed.history.splits, adjustments } }), [feed.history, panel, adjustments]);
  const market: PortfolioMarket = { ...feed, quotes: resolved.quotes, history };

  // La historia completa lo que las series del día no traen: el CER y el dólar de los cobros viejos.
  const pastIndexes = useMemo(() => {
    if (!panel) return null;
    const { dates, cer } = panel.history;
    return {
      cerByDate: Object.fromEntries(dates.flatMap((d, i) => (cer[i] === null ? [] : [[d, cer[i]]]))) as Record<string, number>,
      mepAt: mepLookup(panel.history),
      cclAt: cclLookup(panel.history),
    };
  }, [panel]);
  // Lo que falte de MEP y CCL se completa con el cierre de esa fecha, sin tocar lo guardado.
  const events = useMemo(() => withMarketFx(storedEvents, pastIndexes?.mepAt, pastIndexes?.cclAt), [storedEvents, pastIndexes]);
  const { trades, assets } = useMemo(() => projectLegacy(events), [events]);
  const ledger = useMemo(
    () =>
      computePortfolioLedgerAnalytics({
        trades,
        legacyPositions: positions,
        valuations,
        quotes,
        liveFx,
        valuationDateISO,
        indexHistory: {
          cerByDate: { ...pastIndexes?.cerByDate, ...rem?.cerByDate },
          tamarHistory: rem?.tamarHistory,
          fxA3500ByDate: rem?.fxA3500ByDate,
        },
        mepAt: pastIndexes?.mepAt,
        cclAt: pastIndexes?.cclAt,
      }),
    [trades, positions, valuations, quotes, liveFx, valuationDateISO, rem, pastIndexes]
  );
  const volumes = useMemo(
    () => sessionVolumes(valuationDateISO, bondHistory, panel?.history.lastTrades ?? {}),
    [valuationDateISO, bondHistory, panel]
  );
  const unified = useMemo(() => {
    const derived = withMarketFx(deriveSystemEvents({ events, collected: ledger.collectedCashflows, adjustments, todayISO }), pastIndexes?.mepAt, pastIndexes?.cclAt);
    const full = buildUnifiedBook([...withoutPendingSplits(events, adjustments), ...derived], todayISO);
    return cashMode === "full" ? full : withoutCash(full);
  }, [events, ledger, adjustments, todayISO, cashMode, pastIndexes]);
  const book = useMemo(
    () =>
      buildPortfolioBook({
        ledger,
        trades,
        valuations,
        quotes,
        assets,
        assetQuotes: market.quotes,
        funds: market.funds,
        adjustments,
        cashLines: cashLinesOf(unified.cash),
        // Sin caja, el resultado es solo el de los activos.
        cashResult: cashMode === "full" ? cashResultOf(unified, liveFx) : undefined,
        sessionVolumes: volumes,
        liveFx,
        officialFx,
        dateISO: valuationDateISO,
      }),
    [ledger, trades, valuations, quotes, assets, market.quotes, market.funds, adjustments, unified, cashMode, volumes, liveFx, officialFx, valuationDateISO]
  );

  return { market, positions, trades, storedAssets, unified, book };
}
