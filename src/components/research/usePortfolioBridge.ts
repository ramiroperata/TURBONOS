"use client";

import { useCallback, useState } from "react";
import { buildPortfolioBook } from "@/engine/portfolio/book";
import { computePortfolioLedgerAnalytics } from "@/engine/portfolioEngine";
import { usePortfolio } from "@/components/portfolio/PortfolioProvider";
import { fetchJson } from "@/lib/poller";
import { parseSplits, readRawSplits } from "@/lib/portfolio/splitsStorage";
import { mapHoldings, type BridgeResult } from "@/lib/research/lab";
import type { PortfolioQuotesResponse } from "@/types/portfolio";
import type { ResearchAssetId } from "@/types/research";
import type { BondValuation, LiveFxSnapshot, MarketQuote, RemDefaults } from "@/types/turbonos";

const TIMEOUT_MS = 15_000;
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
}

/**
 * Lee la Cartera y la pasa a activos de Investigación. Solo lectura: valúa con el mismo libro de Cartera y
 * no usa sus ganchos de precios, porque esos guardan historia y splits en el navegador.
 */
export function usePortfolioBridge(market: BridgeMarket) {
  const { state, whole } = usePortfolio();
  const [isBringing, setIsBringing] = useState(false);
  const { positions, trades, assets } = whole;
  const isEmpty = positions.length + trades.length + assets.positions.length + assets.trades.length === 0;

  const bring = useCallback(
    async (hasRoom: (id: ResearchAssetId, own: ReadonlySet<string>) => boolean): Promise<BroughtPortfolio> => {
      setIsBringing(true);
      try {
        const lots = [...assets.positions, ...assets.trades];
        const symbols = lots.filter((l) => l.assetClass === "stock" || l.assetClass === "cedear").map((l) => l.symbol);
        const funds = lots.filter((l) => l.assetClass === "fci").map((l) => l.symbol);
        const response =
          symbols.length + funds.length === 0
            ? null
            : await fetchJson<PortfolioQuotesResponse>(
                `/api/portfolio/quotes?symbols=${inQuery(symbols)}&funds=${inQuery(funds)}`,
                AbortSignal.timeout(TIMEOUT_MS)
              ).catch(() => "failed" as const);
        const prices = response === "failed" ? null : response;
        const { valuations, quotes, liveFx, officialFx, valuationDateISO, rem } = market;
        const ledger = computePortfolioLedgerAnalytics({
          trades,
          legacyPositions: positions,
          valuations,
          quotes,
          liveFx,
          valuationDateISO,
          indexHistory: { cerByDate: rem.cerByDate, tamarHistory: rem.tamarHistory, fxA3500ByDate: rem.fxA3500ByDate },
        });
        const book = buildPortfolioBook({
          ledger,
          trades,
          valuations,
          quotes,
          assets,
          assetQuotes: prices?.quotes ?? {},
          funds: prices?.funds ?? {},
          adjustments: parseSplits(readRawSplits()).adjustments,
          liveFx,
          officialFx,
          dateISO: valuationDateISO,
        });
        return { ...mapHoldings(book.holdings, hasRoom), quotesFailed: response === "failed" };
      } finally {
        setIsBringing(false);
      }
    },
    [assets, trades, positions, market]
  );

  return { bring, isBringing, isEmpty, isLoading: state.status === "loading" };
}
