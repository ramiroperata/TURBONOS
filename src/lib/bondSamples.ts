import { getMarketSessionAR } from "@/lib/calendarAR";
import { DATA912_CORP_URL } from "@/lib/corporateHistory";
import { isIolLive } from "@/lib/iolClient";
import { fetchIolQuotes } from "@/lib/iolQuotes";
import type { PriceProvider, ProviderFetchResult } from "@/lib/priceFeedResilience";
import { normalizeData912Quote } from "@/lib/priceProviders";
import { fetchBymaQuotes, fetchData912Quotes, fetchData912Rows, type FeedFetchOptions } from "@/lib/publicPriceFeeds";
import type { MarketQuote } from "@/types/turbonos";

export type BondSampleClass = "bond" | "corporate";

/**
 * Fuentes de las muestras de bonos y ONs, con todas sus especies (pesos, MEP y cable), estén o no en el
 * catálogo. Siempre Data912, para que las puntas se puedan comparar entre ruedas. Si falla, los bonos salen
 * de BYMA, que demora 20 minutos, y las ONs de IOL, que no trae volumen: la muestra dice de dónde vino cada una.
 */
export function bondProviders(assetClass: BondSampleClass, options: FeedFetchOptions, now: Date = new Date()): PriceProvider[] {
  const session = getMarketSessionAR(now);
  const assertTraded = (result: ProviderFetchResult) => {
    if (session === "OPEN" && Object.values(result.quotes).every((q) => q.volume === null)) {
      throw new Error("la lista no trae operaciones con la rueda abierta");
    }
    return result;
  };
  if (assetClass === "bond") {
    return [
      { source: "DATA912", enabled: true, fetchQuotes: async (signal) => assertTraded(await fetchData912Quotes(signal, options)) },
      {
        source: "BYMA",
        enabled: true,
        fallbackOnly: true,
        fetchQuotes: (signal) => fetchBymaQuotes(signal, { init: options.init, attemptTimeoutMs: 7_000 }),
      },
    ];
  }
  return [
    {
      source: "DATA912",
      enabled: true,
      fetchQuotes: async (signal) => {
        const quotes: Record<string, MarketQuote> = {};
        for (const row of await fetchData912Rows(DATA912_CORP_URL, options, signal)) {
          const quote = normalizeData912Quote(row, session);
          if (quote) quotes[quote.ticker] = quote;
        }
        return assertTraded({ quotes });
      },
    },
    { source: "IOL", enabled: isIolLive(now), fallbackOnly: true, fetchQuotes: () => fetchIolQuotes("corporate") },
  ];
}
