"use client";

import { useCallback, useState } from "react";
import { bondKey } from "@/engine/portfolio/book";
import { getTodayBuenosAiresISO } from "@/engine/dcfEngine";
import { feedKeyOf } from "@/engine/portfolio/performance";
import { buildReturnPanel } from "@/engine/portfolio/returnPanel";
import { resolveSplits } from "@/engine/portfolio/splits";
import { usePortfolio } from "@/components/portfolio/PortfolioProvider";
import { getLatestSessionISO } from "@/lib/calendarAR";
import { CORPORATE_SUBTYPE } from "@/lib/corporateBonds";
import { stockListing } from "@/lib/equity/catalog";
import { newYorkSymbol, yahooSymbol } from "@/lib/equity/cedears";
import { fetchJson } from "@/lib/poller";
import { buildLedgers, completeEvents, pastIndexesOf, valueBook, wantedFeeds } from "@/lib/portfolio/assembleBook";
import { fetchBatchedPortfolioHistory } from "@/lib/portfolio/historyBatcher";
import { mergeSplits, parseSplits, readRawSplits } from "@/lib/portfolio/splitsStorage";
import { dollarSessions, labelOf, mapHoldings, type BridgeResult } from "@/lib/research/lab";
import type { BookHolding, FeedKey, PortfolioQuotesResponse } from "@/types/portfolio";
import { YAHOO_SYMBOL_RE, type ResearchAssetId } from "@/types/research";
import type { BondValuation, LiveFxSnapshot, MarketQuote, RemDefaults } from "@/types/turbonos";

const TIMEOUT_MS = 15_000;
/** La historia de una cartera grande va en varios pedidos. */
const HISTORY_TIMEOUT_MS = 45_000;
const inQuery = (values: readonly string[]) => [...new Set(values)].map(encodeURIComponent).join(",");

export interface BridgeMarket {
  valuations: BondValuation[];
  quotes: Record<string, MarketQuote>;
  liveFx: LiveFxSnapshot;
  officialFx: number | null;
  valuationDateISO: string;
  rem: RemDefaults;
}

export interface BroughtPortfolio extends BridgeResult {
  /** No llegaron las cotizaciones de acciones, CEDEARs y fondos. */
  quotesFailed: boolean;
  /** No se pudo ver la historia de estos: entran sin saber si la tienen ni si tuvieron un split. */
  unchecked: string[];
}

function resolveYahooForHolding(holdingClass: BookHolding["holdingClass"], symbol: string): string | null {
  const raw = holdingClass === "cedear" ? newYorkSymbol(symbol) : holdingClass === "stock" ? (stockListing(symbol)?.adr?.symbol ?? null) : null;
  const candidate = yahooSymbol(raw)?.toUpperCase() ?? null;
  return candidate && YAHOO_SYMBOL_RE.test(candidate) && !candidate.endsWith(".BA") ? candidate : null;
}

/**
 * Lee la Cartera y la pasa a activos de Investigación. Solo lectura: valúa con el mismo libro de Cartera y
 * no usa sus ganchos de precios, porque esos guardan historia y splits en el navegador. Los splits se piden
 * acá: los guardados solo están si antes se abrió Cartera.
 */
export function usePortfolioBridge(market: BridgeMarket) {
  const { state, whole } = usePortfolio();
  const [isBringing, setIsBringing] = useState(false);
  const isEmpty = whole.positions.length + whole.trades.length + whole.assets.positions.length + whole.assets.trades.length === 0;

  const bring = useCallback(
    async (
      hasRoom: (id: ResearchAssetId, own: ReadonlySet<string>) => boolean,
      preferForeignUsd = true
    ): Promise<BroughtPortfolio> => {
      setIsBringing(true);
      try {
        const { valuations, officialFx, valuationDateISO } = market;
        const catalog = valuations.map((v) => v.bond);
        const { symbols, funds, keys: ownKeys } = wantedFeeds(whole, catalog);
        const bondUsdKeyBySymbol = new Map<string, FeedKey>();
        for (const bond of catalog) {
          const isCorporate = bond.subType === CORPORATE_SUBTYPE;
          if (!bond.tickerMEP) continue;
          const mepKey = feedKeyOf(bondKey(bond.ticker, "mep", isCorporate), catalog);
          if (!mepKey) continue;
          for (const tk of [bond.ticker, bond.tickerMEP, bond.tickerCCL]) {
            if (tk) bondUsdKeyBySymbol.set(tk, mepKey);
          }
        }
        const keys = new Set<FeedKey>(ownKeys);
        for (const t of [...whole.positions, ...whole.trades]) {
          const mepKey = bondUsdKeyBySymbol.get(t.ticker);
          if (mepKey) keys.add(mepKey);
        }
        const [response, history] = await Promise.all([
          symbols.length + funds.length === 0
            ? null
            : fetchJson<PortfolioQuotesResponse>(
                `/api/portfolio/quotes?symbols=${inQuery(symbols)}&funds=${inQuery(funds)}`,
                AbortSignal.timeout(TIMEOUT_MS)
              ).catch(() => "failed" as const),
          // Sin `repo` no lee ni guarda la caché de Cartera.
          fetchBatchedPortfolioHistory({
            keys: [...keys],
            repo: null,
            latestSessionISO: getLatestSessionISO(new Date()),
            signal: AbortSignal.timeout(HISTORY_TIMEOUT_MS),
          }),
        ]);
        const prices = response === "failed" ? null : response;
        const unchecked = new Set(history.failedBatches.flatMap((b) => b.keys));
        const sessions = dollarSessions(history.response);
        const { adjustments, panel, quotes: assetQuotes } = resolveSplits({
          known: mergeSplits(parseSplits(readRawSplits()), history.response).adjustments,
          events: state.events,
          panel: buildReturnPanel(history.response),
          quotes: prices?.quotes ?? {},
          dateISO: valuationDateISO,
        });
        // Los mismos pasos que Cartera. Investigación no cuenta el efectivo.
        const cashMode = "invested_only";
        const past = panel ? pastIndexesOf(panel) : null;
        const completed = completeEvents(state.events, past);
        const bookMarket = { ...market, todayISO: getTodayBuenosAiresISO() };
        const book = valueBook({
          ...buildLedgers({ ...completed, past, adjustments, cashMode, market: bookMarket }),
          legacy: completed.legacy,
          adjustments,
          cashMode,
          panel,
          assetQuotes,
          funds: prices?.funds ?? {},
          officialFx,
          bondHistory: {},
          market: bookMarket,
        });
        const mapped = mapHoldings(
          book.holdings,
          hasRoom,
          (key) => (unchecked.has(key) ? null : (sessions[key] ?? 0)),
          {
            preferForeignUsd,
            resolveBondUsdKey: (symbol, feedKey) => bondUsdKeyBySymbol.get(symbol) ?? feedKey,
            resolveYahooSymbol: resolveYahooForHolding,
          }
        );
        return {
          ...mapped,
          quotesFailed: response === "failed",
          unchecked: mapped.weights
            .filter((w) => w.id.startsWith("turbonos:") && unchecked.has(w.id.slice("turbonos:".length) as FeedKey))
            .map((w) => labelOf(w.id)),
        };
      } finally {
        setIsBringing(false);
      }
    },
    [whole, market, state.events]
  );

  return { bring, isBringing, isEmpty, isLoading: state.status === "loading" };
}
