"use client";

import { useMemo } from "react";
import { benchmarkFeedKeys } from "@/engine/portfolio/returnPanel";
import type { CashMode } from "@/engine/portfolio/returnSeries";
import { resolveSplits } from "@/engine/portfolio/splits";
import { buildLedgers, completeEvents, pastIndexesOf, valueBook, wantedFeeds } from "@/lib/portfolio/assembleBook";
import { projectLegacy } from "@/lib/portfolio/eventAdapters";
import { usePortfolioMarket, type PortfolioMarket } from "@/lib/portfolio/usePortfolioMarket";
import type { Benchmark, PriceAdjustment } from "@/types/portfolio";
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
  const stored = useMemo(() => projectLegacy(storedEvents), [storedEvents]);
  const { positions, assets: storedAssets } = stored;
  const wanted = useMemo(() => {
    const feeds = wantedFeeds(stored, catalog);
    // Primero los benchmarks: de ahí salen también las betas de los escenarios.
    return { ...feeds, keys: [...new Set([...benchmarkFeedKeys(benchmarks), ...feeds.keys])] };
  }, [stored, catalog, benchmarks]);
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

  const past = useMemo(() => (panel ? pastIndexesOf(panel) : null), [panel]);
  const completed = useMemo(() => completeEvents(storedEvents, past), [storedEvents, past]);
  const bookMarket = useMemo(
    () => ({ valuations, quotes, liveFx, valuationDateISO, todayISO, rem }),
    [valuations, quotes, liveFx, valuationDateISO, todayISO, rem]
  );
  const ledgers = useMemo(
    () => buildLedgers({ ...completed, past, adjustments, cashMode, market: bookMarket }),
    [completed, past, adjustments, cashMode, bookMarket]
  );
  const book = useMemo(
    () =>
      valueBook({
        ...ledgers,
        legacy: completed.legacy,
        adjustments,
        cashMode,
        panel,
        assetQuotes: market.quotes,
        funds: market.funds,
        officialFx,
        bondHistory,
        market: bookMarket,
      }),
    [ledgers, completed, adjustments, cashMode, panel, market.quotes, market.funds, officialFx, bondHistory, bookMarket]
  );
  const { unified } = ledgers;
  const { trades } = completed.legacy;

  return { market, positions, trades, storedAssets, unified, book };
}
