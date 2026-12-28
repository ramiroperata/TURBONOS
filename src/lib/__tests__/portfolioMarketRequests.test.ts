import { afterEach, describe, expect, it, vi } from "vitest";
import { MARKET_EPISODES } from "@/data/portfolio/episodes";
import type { FeedKey } from "@/types/portfolio";

vi.mock("@/lib/portfolio/priceHistory", () => ({
  loadCleanHistories: async (keys: string[]) => Object.fromEntries(keys.map((k) => [k, null])),
}));
vi.mock("@/lib/portfolio/quotes", async (original) => ({
  ...(await original<typeof import("@/lib/portfolio/quotes")>()),
  loadQuotesSources: async () => ({
    isPartial: false,
    stocks: [{ symbol: "GGAL", assetClass: "stock", currency: "ARS", last: 1, bid: null, ask: null, pctChange: null, volume: 1 }],
    cedears: [],
    fundRows: [],
  }),
}));

const { fetchEpisodes, fetchQuotes, MAX_EPISODE_KEYS, MAX_QUOTE_FUNDS, MAX_QUOTE_SYMBOLS } = await import("@/lib/portfolio/marketRequests");
const { GET: episodes } = await import("@/app/api/portfolio/episodes/route");
const { GET: quotes } = await import("@/app/api/portfolio/quotes/route");

/** Los pedidos llegan a las rutas de verdad, con sus límites. */
function connect() {
  const urls: string[] = [];
  vi.stubGlobal("fetch", async (url: string) => {
    urls.push(url);
    const request = new Request(`http://localhost${url}`);
    return url.startsWith("/api/portfolio/episodes") ? episodes(request) : quotes(request);
  });
  return urls;
}
const signal = new AbortController().signal;
const named = (count: number, name: (i: number) => string) => Array.from({ length: count }, (_, i) => name(i));

afterEach(() => vi.unstubAllGlobals());

describe("pedidos de Cartera que tienen un máximo", () => {
  it.each([
    [1, 1],
    [MAX_EPISODE_KEYS, 1],
    [MAX_EPISODE_KEYS + 1, 2],
    [130, 3],
  ])("los episodios de %i activos llegan enteros en %i pedidos", async (count, requests) => {
    const urls = connect();
    const keys = named(count, (i) => `stocks:A${i}`) as FeedKey[];
    const data = await fetchEpisodes([...keys, keys[0]], signal);
    expect(urls).toHaveLength(requests);
    expect([...data.missing].sort()).toEqual([...keys].sort());
    expect(Object.keys(data.episodes)).toEqual(MARKET_EPISODES.map((e) => e.id));
  });

  it.each([
    [0, 0, 1],
    [MAX_QUOTE_SYMBOLS, MAX_QUOTE_FUNDS, 1],
    [3, MAX_QUOTE_FUNDS + 1, 2],
    [MAX_QUOTE_SYMBOLS + 1, 3, 2],
  ])("%i símbolos y %i fondos llegan enteros en %i, sin perder ninguno", async (symbolCount, fundCount, requests) => {
    const urls = connect();
    const symbols = named(symbolCount, (i) => `A${i}`);
    const funds = named(fundCount, (i) => `Fondo ${i}`);
    const data = await fetchQuotes(symbols, funds, signal);
    expect(urls).toHaveLength(requests);
    expect([...data.missing].sort()).toEqual([...symbols, ...funds].sort());
    expect(data.universe.stocks).toEqual(["GGAL"]);
  });

  it("lo que se pasa del máximo se rechaza, no se recorta", async () => {
    const ask = (route: typeof quotes, path: string) => route(new Request(`http://localhost${path}`)).then((r) => r.status);
    expect(await ask(quotes, `/api/portfolio/quotes?funds=${named(MAX_QUOTE_FUNDS + 1, (i) => `F${i}`).join(",")}`)).toBe(400);
    expect(await ask(quotes, `/api/portfolio/quotes?symbols=${named(MAX_QUOTE_SYMBOLS + 1, (i) => `A${i}`).join(",")}`)).toBe(400);
    expect(await ask(episodes, `/api/portfolio/episodes?keys=${named(MAX_EPISODE_KEYS + 1, (i) => `stocks:A${i}`).join(",")}`)).toBe(400);
  });

  it("si falla una parte, falla el pedido: no se muestra una cartera a medias como completa", async () => {
    let calls = 0;
    vi.stubGlobal("fetch", async (url: string) => (++calls === 2 ? new Response("{}", { status: 503 }) : episodes(new Request(`http://localhost${url}`))));
    await expect(fetchEpisodes(named(61, (i) => `stocks:A${i}`) as FeedKey[], signal)).rejects.toThrow();
  });
});
