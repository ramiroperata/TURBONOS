"use client";

import { useMemo } from "react";
import type { ShockContext } from "@/engine/bondShocks";
import { createGlobalFromRem, valuateCatalog, type DiscountCurveResolver } from "@/engine/dcfEngine";
import type { BondCatalogItem, MarketQuote, QuoteQuality, RemDefaults, UsdPriceBasis } from "@/types/turbonos";

/** Lo que hace falta para valuar cada bono con lo que descuenta el mercado. */
export interface BondMarket {
  catalog: BondCatalogItem[];
  quotes: Record<string, MarketQuote>;
  quality: Record<string, QuoteQuality>;
  /** Sendero de inflación, TAMAR y dólar que está en los precios. */
  rem: RemDefaults;
  curve: DiscountCurveResolver;
  usdPriceBasis: UsdPriceBasis;
  /** Cuándo se consultaron los precios. null si todavía no llegaron. */
  updatedAt: string | null;
}

/**
 * Del dato a los bonos: se valúan con lo que descuenta el mercado, no con el escenario que haya editado cada
 * uno. Lo usan Macro y el Resumen de Cartera, para que el mismo movimiento dé la misma plata en las dos.
 */
export function useMarketValuations(bondMarket: BondMarket, sessionISO: string) {
  const ctx = useMemo<ShockContext>(
    () => ({
      rem: bondMarket.rem,
      globalScenario: { ...createGlobalFromRem(bondMarket.rem), discountCurveMode: "market_curve" },
      valuationDateISO: sessionISO,
    }),
    [bondMarket.rem, sessionISO]
  );
  const valuations = useMemo(
    () =>
      valuateCatalog({
        catalog: bondMarket.catalog,
        rem: bondMarket.rem,
        globalScenario: ctx.globalScenario,
        overridesByTicker: {},
        quotes: bondMarket.quotes,
        priceMode: "mid",
        valuationDateISO: sessionISO,
        usdPriceBasis: bondMarket.usdPriceBasis,
        discountCurve: bondMarket.curve,
        quoteQualityByTicker: bondMarket.quality,
      }).filter((v) => v.projectedFlows.length > 0),
    [bondMarket, ctx, sessionISO]
  );
  return { ctx, valuations };
}
