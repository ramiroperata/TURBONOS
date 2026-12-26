import { getEquitySessionAR } from "@/lib/calendarAR";
import { isIolLive } from "@/lib/iolClient";
import { fetchIolQuotes } from "@/lib/iolQuotes";
import { normalizeEquityRows } from "@/lib/portfolio/quotes";
import type { PriceProvider } from "@/lib/priceFeedResilience";
import { DATA912_EQUITY_URL, fetchData912Rows, type FeedFetchOptions } from "@/lib/publicPriceFeeds";

export type EquityClass = keyof typeof DATA912_EQUITY_URL;

/**
 * Fuentes de precios de acciones o CEDEARs para `resolvePriceFeed`, con todas sus especies.
 *
 * - LIVE, para la pantalla: manda IOL con la rueda abierta (hasta las 18) y Data912 completa volumen y operaciones.
 * - CAPTURE, para lo que se guarda: Data912, y IOL solo si falla. Así las puntas guardadas son siempre de la
 *   misma fuente y se pueden comparar entre ruedas.
 */
export function equityProviders(assetClass: EquityClass, mode: "LIVE" | "CAPTURE", options: FeedFetchOptions, now: Date = new Date()): PriceProvider[] {
  const session = getEquitySessionAR(now);
  return [
    {
      source: "IOL",
      enabled: isIolLive(now, "equity"),
      fallbackOnly: mode === "CAPTURE",
      fetchQuotes: () => fetchIolQuotes(assetClass),
    },
    {
      source: "DATA912",
      enabled: true,
      fetchQuotes: async (signal) => {
        const quotes = normalizeEquityRows(await fetchData912Rows(DATA912_EQUITY_URL[assetClass], options, signal), session);
        // Las muestras empiezan una hora y media después de la apertura: a esa altura alguien operó.
        if (mode === "CAPTURE" && session === "OPEN" && Object.values(quotes).every((q) => q.volume === null)) {
          throw new Error("la lista no trae operaciones con la rueda abierta");
        }
        return { quotes };
      },
    },
  ];
}
