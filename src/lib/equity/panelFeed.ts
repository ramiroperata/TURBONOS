/**
 * Precios en vivo de acciones y CEDEARs: junta las fuentes, se queda con la especie en pesos y, si nadie
 * contesta, devuelve lo último que llegó.
 */
import { getEquitySessionAR, type MarketSessionAR } from "@/lib/calendarAR";
import { STOCKS_WITH_ADR } from "@/lib/equity/catalog";
import { assetInfo } from "@/lib/portfolio/assetInfo";
import { pesoSymbols } from "@/lib/portfolio/quotes";
import {
  CircuitBreaker,
  SOURCE_LABEL,
  resolvePriceFeed,
  type LiveSourceId,
  type PriceProvider,
  type PriceSnapshot,
  type ProviderFetchResult,
} from "@/lib/priceFeedResilience";
import {
  normalizeBymaQuote,
  normalizeData912Quote,
  parseBymaRows,
  toPositiveNumberOrNull,
  type RawBymaRow,
  type RawData912Quote,
} from "@/lib/priceProviders";
import { fetchData912Rows, type FeedFetchOptions } from "@/lib/publicPriceFeeds";
import type { AdrQuote, EquityList, EquityPanelResponse, EquityQuote, EquitySource } from "@/types/equity";
import type { MarketQuote, PriceFeedMeta } from "@/types/turbonos";

const DATA912_LIVE = "https://data912.com/live";
const DATA912_LISTS: Record<EquityList, string> = { stocks: `${DATA912_LIVE}/arg_stocks`, cedears: `${DATA912_LIVE}/arg_cedears` };

const BYMA_FREE = "https://open.bymadata.com.ar/vanoms-be-core/rest/api/bymadata/free";
const BYMA_LISTS: Record<EquityList, readonly string[]> = {
  stocks: [`${BYMA_FREE}/leading-equity`, `${BYMA_FREE}/general-equity`],
  cedears: [`${BYMA_FREE}/cedears`],
};
/** El panel general viene de a 189 filas y tiene más de 400: sin esto faltan los papeles desde la E. */
const BYMA_PAGE_SIZE = 1000;

/**
 * Sin la caché de Next: cuando la fuente se cae, sigue devolviendo lo guardado como si fuera nuevo, y un precio
 * viejo saldría con la hora de ahora. De no repetir pedidos se ocupa la CDN. Los dos intentos entran en el
 * tiempo máximo de cada proveedor.
 */
const LIVE_OPTIONS: FeedFetchOptions = { init: { cache: "no-store" }, retryDelaysMs: [400], attemptTimeoutMs: 2_000 };

type Quotes = Record<string, MarketQuote>;

// ---------------------------------------------------------------------------
// Lectura de cada fuente
// ---------------------------------------------------------------------------

/**
 * Con el mercado cerrado las fuentes ponen en cero el volumen de toda la lista. Ahí el cero no dice que un papel
 * no operó, y queda en null. Con volumen en la lista, el que no tiene es porque no operó.
 */
function readRows<T>(rows: readonly T[], normalize: (row: T) => MarketQuote | null): Quotes {
  const quotes = rows.flatMap((row) => normalize(row) ?? []);
  const isCleared = !quotes.some((q) => (q.volume ?? 0) > 0);
  const out: Quotes = {};
  for (const q of quotes) out[q.ticker] ??= { ...q, volume: isCleared ? null : (q.volume ?? 0) };
  return out;
}

export const readData912Equity = (rows: readonly RawData912Quote[], session: MarketSessionAR): Quotes =>
  readRows(rows, (row) => normalizeData912Quote(row, session));

export type RawBymaEquityRow = RawBymaRow & { previousClosingPrice?: number | string | null };

/**
 * `normalizeBymaQuote` lleva el monto a valor nominal cada 100, como en los bonos: acá el precio es por papel. La
 * lista tampoco trae la variación, y sale de los dos precios que informa.
 */
function normalizeBymaEquity(row: RawBymaEquityRow, session: MarketSessionAR): MarketQuote | null {
  const quote = normalizeBymaQuote({ ...row, volumeAmount: null }, session);
  if (!quote) return null;
  const amount = toPositiveNumberOrNull(row.volumeAmount);
  const traded = toPositiveNumberOrNull(row.trade);
  const previous = toPositiveNumberOrNull(row.previousClosingPrice);
  return {
    ...quote,
    volume: quote.volume ?? (amount !== null && quote.last !== null ? Math.round(amount / quote.last) : null),
    pctChange: quote.pctChange ?? (traded !== null && previous !== null ? Number(((traded / previous - 1) * 100).toFixed(2)) : null),
  };
}

/** BYMA mezcla especies dadas de baja y de negociación bilateral (AAPLB): solo entran los papeles conocidos. */
export const readBymaEquity = (rows: readonly RawBymaEquityRow[], list: EquityList, session: MarketSessionAR): Quotes =>
  readRows(rows, (row) => {
    const quote = normalizeBymaEquity(row, session);
    return quote && assetInfo(list === "stocks" ? "stock" : "cedear", quote.ticker) ? quote : null;
  });

async function fetchBymaEquity(list: EquityList, session: MarketSessionAR, signal: AbortSignal): Promise<ProviderFetchResult> {
  const results = await Promise.allSettled(
    BYMA_LISTS[list].map(async (url) => {
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json", "User-Agent": "TURBONOS/1.0" },
        body: JSON.stringify({
          excludeZeroPxAndQty: false,
          T2: false,
          T1: true,
          T0: false,
          "Content-Type": "application/json",
          page_number: 1,
          page_size: BYMA_PAGE_SIZE,
        }),
        cache: "no-store",
        signal,
      });
      if (!res.ok) throw new Error(`BYMA respondió HTTP ${res.status}`);
      return parseBymaRows(await res.json());
    })
  );
  const partialErrors = results.flatMap((r) => (r.status === "rejected" ? [String(r.reason)] : []));
  if (partialErrors.length === results.length) throw new Error(partialErrors.join(" · "));
  return { quotes: readBymaEquity(results.flatMap((r) => (r.status === "fulfilled" ? r.value : [])), list, session), partialErrors };
}

// ---------------------------------------------------------------------------
// Estado de cada instancia
// ---------------------------------------------------------------------------

const newBreakers = () => ({ IOL: new CircuitBreaker(), DATA912: new CircuitBreaker(), BYMA: new CircuitBreaker() });
const breakers: Record<EquityList, Partial<Record<LiveSourceId, CircuitBreaker>>> = { stocks: newBreakers(), cedears: newBreakers() };
const adrBreaker = new CircuitBreaker();

/** Los ADR se guardan con las acciones: un dólar implícito con precios de momentos distintos no existió. */
const lastGood: Partial<Record<EquityList, { snapshot: PriceSnapshot; adrs: EquityPanelResponse["adrs"] }>> = {};

function providersOf(list: EquityList, now: Date): PriceProvider[] {
  const session = getEquitySessionAR(now);
  return [
    // Acá va IOL: { source: "IOL", enabled: isIolLive(now, "equity"), fetchQuotes: () => fetchIolQuotes("stock" o "cedear") }.
    {
      source: "DATA912",
      enabled: true,
      fetchQuotes: async (signal) => ({ quotes: readData912Equity(await fetchData912Rows(DATA912_LISTS[list], LIVE_OPTIONS, signal), session) }),
    },
    { source: "BYMA", enabled: true, fallbackOnly: true, fetchQuotes: (signal) => fetchBymaEquity(list, session, signal) },
  ];
}

const ADR_SYMBOLS = STOCKS_WITH_ADR.flatMap((s) => s.adr?.symbol ?? []);

/** Los ADR de las acciones locales. null: la lista no llegó. */
async function fetchAdrs(session: MarketSessionAR): Promise<EquityPanelResponse["adrs"] | null> {
  if (!adrBreaker.canRequest()) return null;
  try {
    const quotes = readData912Equity(await fetchData912Rows(`${DATA912_LIVE}/usa_adrs`, LIVE_OPTIONS), session);
    adrBreaker.recordSuccess();
    return Object.fromEntries(
      ADR_SYMBOLS.flatMap((symbol): Array<[string, AdrQuote]> => {
        const q = quotes[symbol];
        return q ? [[symbol, { symbol, last: q.last, pctChange: dayChange(q) }]] : [];
      })
    );
  } catch (err) {
    adrBreaker.recordFailure();
    console.warn("[equity/panel] No llegaron los ADR:", String(err));
    return null;
  }
}

// ---------------------------------------------------------------------------
// Respuesta
// ---------------------------------------------------------------------------

const SOURCES: Record<LiveSourceId, EquitySource | null> = { PRIMARY: null, IOL: "iol", DATA912: "data912", BYMA: "bymadata" };

/** Sin operaciones, la variación que informa la fuente es la de otra rueda. */
const dayChange = (q: MarketQuote): number | null => (q.volume === 0 ? null : (q.pctChange ?? null));

function toEquityQuote(q: MarketQuote, source: EquitySource): EquityQuote {
  return {
    symbol: q.ticker,
    last: q.last,
    bid: q.bid,
    ask: q.ask,
    bidSize: q.bidSize ?? null,
    askSize: q.askSize ?? null,
    pctChange: dayChange(q),
    volume: q.volume ?? null,
    operations: q.volume === 0 ? 0 : (q.operationsCount ?? null),
    source,
  };
}

const listText = (items: readonly string[]) => new Intl.ListFormat("es", { type: "conjunction" }).format(items);

function describeIssue(meta: PriceFeedMeta, isStored: boolean, hasAdrs: boolean): string | null {
  if (isStored) return "No responde ninguna fuente: son los últimos precios que llegaron.";
  const down = meta.providers.filter((p) => !p.ok).map((p) => SOURCE_LABEL[p.source]);
  const partial = meta.providers.filter((p) => p.ok && p.error).map((p) => SOURCE_LABEL[p.source]);
  const parts = [
    ...(down.length > 0 ? [`${listText(down)} no ${down.length > 1 ? "responden" : "responde"}: precios de ${listText(meta.activeSources.map((s) => SOURCE_LABEL[s]))}.`] : []),
    ...(partial.length > 0 ? [`${listText(partial)} ${partial.length > 1 ? "responden" : "responde"} en parte.`] : []),
    ...(hasAdrs ? [] : ["No llegaron los precios de los ADR."]),
  ];
  return parts.length > 0 ? parts.join(" ") : null;
}

/** null: no contestó nadie y esta instancia no tiene nada guardado. */
export async function loadEquityPanel(list: EquityList, now: Date = new Date()): Promise<EquityPanelResponse | null> {
  const [feed, adrs] = await Promise.all([
    resolvePriceFeed({
      providers: providersOf(list, now),
      breakers: breakers[list],
      catalogTickers: [],
      lastKnownGood: lastGood[list]?.snapshot ?? null,
    }),
    list === "stocks" ? fetchAdrs(getEquitySessionAR(now)) : {},
  ]);
  // Sin precios en vivo ni en memoria, acá van los de las fotos guardadas (source "history", isStored).
  if (!feed.ok) return null;
  if (feed.snapshot) lastGood[list] = { snapshot: feed.snapshot, adrs: adrs ?? {} };

  const quotes: EquityPanelResponse["quotes"] = {};
  for (const symbol of pesoSymbols(Object.values(feed.quotes).map((q) => ({ symbol: q.ticker, c: q.last })))) {
    const source = SOURCES[feed.sourceByTicker[symbol]];
    if (source) quotes[symbol] = toEquityQuote(feed.quotes[symbol], source);
  }
  const used = new Set(Object.values(quotes).map((q) => q.source));
  return {
    list,
    updatedAt: feed.meta.fetchedAt,
    quotes,
    adrs: (feed.servedFromCache ? lastGood[list]?.adrs : adrs) ?? {},
    sources: Object.values(SOURCES).filter((s): s is EquitySource => s !== null && used.has(s)),
    issue: describeIssue(feed.meta, feed.servedFromCache, adrs !== null),
    isStored: feed.servedFromCache,
  };
}

/** Los papeles en pesos de la lista en vivo. Para la historia alcanza con la de hace una hora. */
export async function liveSymbols(list: EquityList): Promise<string[]> {
  return pesoSymbols(await fetchData912Rows(DATA912_LISTS[list], { init: { next: { revalidate: 3600 } }, attemptTimeoutMs: 2_500 }));
}
