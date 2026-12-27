/**
 * Precios en vivo de acciones y CEDEARs: junta las fuentes, se queda con la especie en pesos y, si nadie
 * contesta, devuelve lo último que llegó.
 */
import { getEquitySessionAR, getLatestSessionISO, type MarketSessionAR } from "@/lib/calendarAR";
import { hasEnoughOperations, type SpeciesQuote } from "@/engine/equity/cedearSpecies";
import { STOCKS_WITH_ADR } from "@/lib/equity/catalog";
import { CEDEAR_RATIOS, newYorkSymbol } from "@/lib/equity/cedears";
import { equityProviders, type EquityClass } from "@/lib/equity/quotes";
import { readEquityDays } from "@/lib/equity/snapshotStore";
import { assetInfo } from "@/lib/portfolio/assetInfo";
import { groupSpecies, normalizeEquityRows, pesoSymbols } from "@/lib/portfolio/quotes";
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
  parseBymaRows,
  toPositiveNumberOrNull,
  type RawBymaRow,
} from "@/lib/priceProviders";
import { DATA912_EQUITY_URL, fetchData912Rows, type FeedFetchOptions } from "@/lib/publicPriceFeeds";
import type { EquityDay, EquityDayQuote } from "@/types/equityData";
import type { NewYorkQuote, EquityList, EquityPanelResponse, EquityQuote, EquitySource } from "@/types/equity";
import type { MarketQuote, PriceFeedMeta } from "@/types/turbonos";

const CLASS_OF: Record<EquityList, EquityClass> = { stocks: "stock", cedears: "cedear" };
const DATA912_ADRS = "https://data912.com/live/usa_adrs";
/** Los precios de Nueva York de cada lista. Data912 no trae los ETF. */
const NEW_YORK_LISTS: Record<EquityList, readonly string[]> = {
  stocks: [DATA912_ADRS],
  cedears: ["https://data912.com/live/usa_stocks", DATA912_ADRS],
};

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

/**
 * BYMA mezcla especies dadas de baja y de negociación bilateral (AAPLB): solo entran los papeles conocidos. El
 * volumen se lee como en `normalizeEquityRows`: con toda la lista en cero no se sabe quién operó.
 */
export function readBymaEquity(rows: readonly RawBymaEquityRow[], list: EquityList, session: MarketSessionAR): Quotes {
  const quotes = rows.flatMap((row) => {
    const quote = normalizeBymaEquity(row, session);
    return quote && assetInfo(CLASS_OF[list], quote.ticker) ? [quote] : [];
  });
  const isCleared = !quotes.some((q) => (q.volume ?? 0) > 0);
  const out: Quotes = {};
  for (const q of quotes) out[q.ticker] ??= { ...q, volume: isCleared ? null : (q.volume ?? 0) };
  return out;
}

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
const newYorkBreakers: Record<EquityList, CircuitBreaker> = { stocks: new CircuitBreaker(), cedears: new CircuitBreaker() };

/** Los precios de Nueva York se guardan con los de acá: un dólar implícito con precios de momentos distintos no existió. */
const lastGood: Partial<Record<EquityList, { snapshot: PriceSnapshot; newYork: EquityPanelResponse["newYork"] }>> = {};

const providersOf = (list: EquityList, now: Date): PriceProvider[] => [
  ...equityProviders(CLASS_OF[list], "LIVE", LIVE_OPTIONS, now),
  {
    source: "BYMA",
    enabled: true,
    fallbackOnly: true,
    fetchQuotes: (signal) => fetchBymaEquity(list, getEquitySessionAR(now), signal),
  },
];

const NEW_YORK_SYMBOLS: Record<EquityList, readonly string[]> = {
  stocks: STOCKS_WITH_ADR.flatMap((s) => s.adr?.symbol ?? []),
  cedears: Object.keys(CEDEAR_RATIOS.programs).flatMap((symbol) => newYorkSymbol(symbol) ?? []),
};

/** Lo que cada lista compara con Nueva York. null: los precios no llegaron. */
async function fetchNewYork(list: EquityList, session: MarketSessionAR): Promise<EquityPanelResponse["newYork"] | null> {
  const breaker = newYorkBreakers[list];
  if (!breaker.canRequest()) return null;
  try {
    const rows = await Promise.all(NEW_YORK_LISTS[list].map((url) => fetchData912Rows(url, LIVE_OPTIONS)));
    const quotes = normalizeEquityRows(rows.flat(), session);
    breaker.recordSuccess();
    return Object.fromEntries(
      NEW_YORK_SYMBOLS[list].flatMap((symbol): Array<[string, NewYorkQuote]> => {
        const q = quotes[symbol];
        return q ? [[symbol, { symbol, last: q.last, pctChange: dayChange(q) }]] : [];
      })
    );
  } catch (err) {
    breaker.recordFailure();
    console.warn(`[equity/panel] No llegaron los precios de Nueva York (${list}):`, String(err));
    return null;
  }
}

/** Última rueda guardada de cada lista: no cambia después del cierre. */
const savedDays: Partial<Record<EquityList, EquityDay>> = {};
const SAVED_BUDGET_MS = 1_500;

/**
 * Con el mercado cerrado las fuentes borran el volumen, y sin él no se sabe si un precio es de la última rueda. Lo
 * completa la captura diaria de esa rueda, si está. null: no hace falta, no está completa o la base no contesta.
 */
async function savedVolumes(list: EquityList, quotes: Quotes, now: Date): Promise<EquityDay | null> {
  if (getEquitySessionAR(now) === "OPEN" || Object.values(quotes).some((q) => (q.volume ?? null) !== null)) return null;
  const date = getLatestSessionISO(now);
  if (savedDays[list]?.date === date) return savedDays[list];
  const late = new Promise<EquityDay[]>((resolve) => setTimeout(() => resolve([]), SAVED_BUDGET_MS));
  const days = await Promise.race([readEquityDays(CLASS_OF[list], [date]), late]).catch((err) => {
    console.warn("[equity/panel] No se pudo leer la rueda guardada:", String(err));
    return [];
  });
  const day = days.find((d) => d.isFinal) ?? null;
  if (day) savedDays[list] = day;
  return day;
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

/** null: no operó lo suficiente para comparar su precio con el de pesos, o no se sabe. */
const toSpeciesQuote = (q: MarketQuote): SpeciesQuote | null => {
  const operations = q.volume === 0 ? 0 : (q.operationsCount ?? null);
  return hasEnoughOperations(operations) ? { last: q.last, bid: q.bid, ask: q.ask, operations } : null;
};

/** Lo operado de la rueda guardada: con el mercado cerrado la fuente lo borra. */
const withSaved = (q: MarketQuote, day: EquityDayQuote | null | undefined): MarketQuote =>
  day ? { ...q, volume: day.volume, operationsCount: day.operations } : q;

const listText = (items: readonly string[]) => new Intl.ListFormat("es", { type: "conjunction" }).format(items);

function describeIssue(list: EquityList, meta: PriceFeedMeta, isStored: boolean, hasNewYork: boolean): string | null {
  if (isStored) return "No responde ninguna fuente: son los últimos precios que llegaron.";
  const down = meta.providers.filter((p) => !p.ok).map((p) => SOURCE_LABEL[p.source]);
  const partial = meta.providers.filter((p) => p.ok && p.error).map((p) => SOURCE_LABEL[p.source]);
  const parts = [
    ...(down.length > 0 ? [`${listText(down)} no ${down.length > 1 ? "responden" : "responde"}: precios de ${listText(meta.activeSources.map((s) => SOURCE_LABEL[s]))}.`] : []),
    ...(partial.length > 0 ? [`${listText(partial)} ${partial.length > 1 ? "responden" : "responde"} en parte.`] : []),
    ...(hasNewYork ? [] : [list === "stocks" ? "No llegaron los precios de los ADR." : "No llegaron los precios de Nueva York: no hay dólar implícito."]),
  ];
  return parts.length > 0 ? parts.join(" ") : null;
}

/** null: no contestó nadie y esta instancia no tiene nada guardado. */
export async function loadEquityPanel(list: EquityList, now: Date = new Date()): Promise<EquityPanelResponse | null> {
  const [feed, newYork] = await Promise.all([
    resolvePriceFeed({
      providers: providersOf(list, now),
      breakers: breakers[list],
      catalogTickers: [],
      lastKnownGood: lastGood[list]?.snapshot ?? null,
    }),
    fetchNewYork(list, getEquitySessionAR(now)),
  ]);
  if (!feed.ok) return null;
  if (feed.snapshot) lastGood[list] = { snapshot: feed.snapshot, newYork: newYork ?? {} };

  const saved = await savedVolumes(list, feed.quotes, now);
  const quotes: EquityPanelResponse["quotes"] = {};
  const dollarSpecies: EquityPanelResponse["dollarSpecies"] = {};
  for (const [symbol, { ars, ...dollars }] of Object.entries(groupSpecies(feed.quotes))) {
    const source = SOURCES[feed.sourceByTicker[symbol]];
    const day = saved?.papers[symbol];
    if (source) quotes[symbol] = toEquityQuote(withSaved(ars, day?.ars), source);
    const [mep, ccl] = (["mep", "ccl"] as const).map((basis) => dollars[basis] && toSpeciesQuote(withSaved(dollars[basis], day?.[basis])));
    if (list === "cedears" && (mep || ccl)) dollarSpecies[symbol] = { mep, ccl };
  }
  const used = new Set(Object.values(quotes).map((q) => q.source));
  return {
    list,
    updatedAt: feed.meta.fetchedAt,
    quotes,
    newYork: (feed.servedFromCache ? lastGood[list]?.newYork : newYork) ?? {},
    dollarSpecies,
    sources: Object.values(SOURCES).filter((s): s is EquitySource => s !== null && used.has(s)),
    issue: describeIssue(list, feed.meta, feed.servedFromCache, newYork !== null),
    isStored: feed.servedFromCache,
  };
}

/** Los papeles en pesos de la lista en vivo. Para la historia alcanza con la de hace una hora. */
export async function liveSymbols(list: EquityList): Promise<string[]> {
  return pesoSymbols(await fetchData912Rows(DATA912_EQUITY_URL[CLASS_OF[list]], { init: { next: { revalidate: 3600 } }, attemptTimeoutMs: 2_500 }));
}
