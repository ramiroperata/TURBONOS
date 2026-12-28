import type { PortfolioEpisodesResponse } from "@/engine/portfolio/stress";
import { fetchJson } from "@/lib/poller";
import type { FeedKey, PortfolioQuotesResponse } from "@/types/portfolio";

/**
 * Los pedidos de Cartera que tienen un máximo por consulta. La ruta rechaza lo que se pasa y quien pide lo parte
 * acá, así una cartera grande recibe todo. La historia tiene sus propios lotes en `historyBatcher.ts`.
 */
export const MAX_EPISODE_KEYS = 60;
export const MAX_QUOTE_SYMBOLS = 200;
export const MAX_QUOTE_FUNDS = 40;

const inQuery = (values: readonly string[]) => values.map(encodeURIComponent).join(",");

function batches<T>(items: readonly T[], size: number): T[][] {
  const unique = [...new Set(items)];
  return Array.from({ length: Math.ceil(unique.length / size) }, (_, i) => unique.slice(i * size, (i + 1) * size));
}

/** Con las listas vacías pide igual: la respuesta trae los papeles que cotizan. */
export async function fetchQuotes(symbols: readonly string[], funds: readonly string[], signal: AbortSignal): Promise<PortfolioQuotesResponse> {
  const symbolLots = batches(symbols, MAX_QUOTE_SYMBOLS);
  const fundLots = batches(funds, MAX_QUOTE_FUNDS);
  const [first, ...rest] = await Promise.all(
    Array.from({ length: Math.max(1, symbolLots.length, fundLots.length) }, (_, i) => {
      const query = [
        ["symbols", inQuery(symbolLots[i] ?? [])],
        ["funds", inQuery(fundLots[i] ?? [])],
      ].flatMap(([name, value]) => (value ? [`${name}=${value}`] : []));
      return fetchJson<PortfolioQuotesResponse>(`/api/portfolio/quotes${query.length > 0 ? `?${query.join("&")}` : ""}`, signal);
    })
  );
  return rest.reduce(
    (all, next) => ({
      ...all,
      quotes: { ...all.quotes, ...next.quotes },
      funds: { ...all.funds, ...next.funds },
      missing: [...all.missing, ...next.missing],
    }),
    first
  );
}

export async function fetchEpisodes(keys: readonly FeedKey[], signal: AbortSignal): Promise<PortfolioEpisodesResponse> {
  const [first, ...rest] = await Promise.all(
    batches(keys, MAX_EPISODE_KEYS).map((lot) => fetchJson<PortfolioEpisodesResponse>(`/api/portfolio/episodes?keys=${encodeURIComponent(lot.join(","))}`, signal))
  );
  return rest.reduce(
    (all, next) => ({
      ...all,
      episodes: Object.fromEntries(Object.entries(all.episodes).map(([id, returns]) => [id, { ...returns, ...next.episodes[id] }])),
      missing: [...all.missing, ...next.missing],
    }),
    first
  );
}
