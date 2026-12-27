/**
 * Cotizaciones de acciones y CEDEARs (Data912) y valor de las cuotapartes (CNV, vía argentinadatos).
 * Las funciones que leen y emparejan son puras; la descarga está al final.
 */
import type { MarketSessionAR } from "@/lib/calendarAR";
import { normalizeData912Quote, toFiniteNumberOrNull, toPositiveNumberOrNull, type RawData912Quote } from "@/lib/priceProviders";
import { DATA912_EQUITY_URL, fetchData912Rows } from "@/lib/publicPriceFeeds";
import type { AssetQuote, Ccy, PortfolioQuotesResponse } from "@/types/portfolio";
import type { MarketQuote } from "@/types/turbonos";

// ---------------------------------------------------------------------------
// Especies: pesos, D (MEP) y C (cable)
// ---------------------------------------------------------------------------

/** Un papel en pesos vale cientos de veces su especie en dólares: por debajo de esto son dos papeles. */
const MIN_SPECIES_RATIO = 20;
const SPECIES_TOLERANCE = 0.5;

const median = (values: number[]) => values.sort((a, b) => a - b)[Math.floor(values.length / 2)];

/** GOGL está en GOOGL y TGN4 en TGNO4: BYMA abrevia a cuatro letras para sumar la D o la C. */
function isAbbreviation(short: string, full: string): boolean {
  const target = full.replace(".", "");
  if (target[0] !== short[0] || target.length > short.length + 1) return false;
  let at = 0;
  for (const letter of target) if (letter === short[at]) at += 1;
  return at === short.length;
}

/**
 * De cada especie en dólares de una lista, su papel en pesos. La letra no alcanza: YPFD, AMD y BBD son
 * papeles, y BA.C es Bank of America mientras BAC es la especie cable de Boeing. Decide el precio.
 */
export function matchDollarSpecies(prices: ReadonlyMap<string, number | null>): Map<string, { paper: string; basis: "mep" | "ccl" }> {
  const stemOf = (symbol: string) => (/[DC]$/.test(symbol) ? symbol.slice(0, -1).replace(/\.$/, "") : null);
  const ratio = (base: string, symbol: string) => {
    const [b, s] = [prices.get(base), prices.get(symbol)];
    return b && s ? b / s : null;
  };
  const species = new Map<string, { paper: string; basis: "mep" | "ccl" }>();
  const add = (symbol: string, paper: string) => species.set(symbol, { paper, basis: symbol.endsWith("D") ? "mep" : "ccl" });
  const ratios: number[] = [];
  for (const symbol of prices.keys()) {
    const stem = stemOf(symbol);
    if (stem === null || !prices.has(stem)) continue;
    const r = ratio(stem, symbol);
    if (r !== null && r < MIN_SPECIES_RATIO) continue;
    add(symbol, stem);
    if (r !== null) ratios.push(r);
  }
  const usual = ratios.length > 0 ? median(ratios) : null;
  if (usual !== null) {
    const candidates = [...prices.keys()].filter((s) => !species.has(s));
    for (const symbol of candidates) {
      const stem = stemOf(symbol);
      if (stem === null) continue;
      const distance = (full: string) => {
        const r = ratio(full, symbol);
        return r === null ? Infinity : Math.abs(r / usual - 1);
      };
      const papers = candidates.filter((full) => full !== symbol && isAbbreviation(stem, full) && distance(full) < SPECIES_TOLERANCE);
      if (papers.length > 0) add(symbol, papers.reduce((best, full) => (distance(full) < distance(best) ? full : best)));
    }
  }
  return species;
}

const symbolOf = (row: RawData912Quote) => (typeof row.symbol === "string" ? row.symbol.trim().toUpperCase() : "");

/** Los papeles en pesos de una lista, sin sus especies D y C. */
export function pesoSymbols(rows: readonly RawData912Quote[]): string[] {
  const prices = new Map(rows.filter(symbolOf).map((row) => [symbolOf(row), toPositiveNumberOrNull(row.c)]));
  const species = matchDollarSpecies(prices);
  return [...prices.keys()].filter((s) => !species.has(s)).sort();
}

/**
 * Filas de acciones o CEDEARs de Data912, por especie. Con el mercado cerrado Data912 pone en cero el
 * volumen de toda la lista, y deja el precio, la variación y las operaciones, que pueden ser de otra
 * rueda. Ahí el cero no dice que un papel no operó: volumen y operaciones quedan en null. En rueda, un
 * papel sin operaciones tiene volumen 0.
 */
export function normalizeEquityRows(rows: readonly RawData912Quote[], session: MarketSessionAR): Record<string, MarketQuote> {
  const isVolumeCleared = !rows.some((row) => (toFiniteNumberOrNull(row.v) ?? 0) > 0);
  const out: Record<string, MarketQuote> = {};
  for (const row of rows) {
    const quote = normalizeData912Quote(row, session);
    if (!quote) continue;
    const volume = isVolumeCleared ? null : (quote.volume ?? 0);
    out[quote.ticker] = { ...quote, volume, operationsCount: volume ? quote.operationsCount : volume };
  }
  return out;
}

/** Un papel con sus tres especies. `mep` y `ccl` van en null si no están listadas. */
export interface PaperSpecies {
  ars: MarketQuote;
  /** Especie D, en dólares MEP. */
  mep: MarketQuote | null;
  /** Especie C, en dólares cable. */
  ccl: MarketQuote | null;
}

/** Junta cada papel en pesos con su D y su C. Sirve para cualquier fuente: usa solo símbolos y precios. */
export function groupSpecies(quotes: Readonly<Record<string, MarketQuote>>): Record<string, PaperSpecies> {
  const species = matchDollarSpecies(new Map(Object.entries(quotes).map(([symbol, q]) => [symbol, q.last ?? q.mid])));
  // Sin operaciones, la variación que informa la fuente es la de otra rueda.
  const clean = (q: MarketQuote) => (q.volume === 0 ? { ...q, pctChange: null } : q);
  const out: Record<string, PaperSpecies> = {};
  for (const [symbol, quote] of Object.entries(quotes)) {
    if (!species.has(symbol)) out[symbol] = { ars: clean(quote), mep: null, ccl: null };
  }
  for (const [symbol, { paper, basis }] of species) {
    if (out[paper]) out[paper][basis] = clean(quotes[symbol]);
  }
  return out;
}

export function parseAssetQuotes(rows: readonly RawData912Quote[], assetClass: AssetQuote["assetClass"]): Record<string, AssetQuote> {
  // La Cartera no usa el punto medio: la rueda no cambia nada de lo que se lee acá.
  const papers = groupSpecies(normalizeEquityRows(rows, "CLOSED"));
  return Object.fromEntries(
    Object.entries(papers).map(([symbol, { ars }]) => [
      symbol,
      {
        symbol,
        assetClass,
        currency: "ARS",
        last: ars.last,
        bid: ars.bid,
        ask: ars.ask,
        pctChange: ars.pctChange ?? null,
        volume: ars.volume ?? null,
      },
    ])
  );
}

// ---------------------------------------------------------------------------
// Fondos
// ---------------------------------------------------------------------------

export interface FundRow {
  name: string;
  date: string;
  /** Valor de una cuotaparte. */
  price: number;
  isMoneyMarket: boolean;
  /** Moneda explícita de la fuente si vino informada. */
  currency?: Ccy;
}

/** La CNV publica el valor de cada 1.000 cuotapartes. */
const UNITS_PER_VCP = 1000;
/** Con montos redondeados a centavos, el control solo sirve en fondos con patrimonio. */
const MIN_ASSETS_TO_CHECK = 1000;
export const MAX_FUND_AGE_DAYS = 10;

function parseFundCurrencyMetadata(raw: unknown): Ccy | undefined {
  if (typeof raw !== "string") return undefined;
  const text = raw
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim()
    .toUpperCase();
  if (/^(USD|U\$S|US\$|U\$D|DOLAR|DOLARES|DOLLAR)$/.test(text)) return "USD";
  if (/^(ARS|PESO|PESOS|\$)$/.test(text)) return "ARS";
  return undefined;
}

export function parseFundRows(json: unknown, isMoneyMarket: boolean): FundRow[] {
  if (!Array.isArray(json)) return [];
  return (json as Array<Record<string, unknown> | null>).flatMap((row) => {
    const vcp = toPositiveNumberOrNull(row?.vcp);
    if (!row || vcp === null || typeof row.fondo !== "string" || typeof row.fecha !== "string") return [];
    const units = toPositiveNumberOrNull(row.ccp);
    const assets = toPositiveNumberOrNull(row.patrimonio);
    const price = vcp / UNITS_PER_VCP;
    // Si patrimonio sobre cuotapartes da otra cosa, no se sabe en qué unidad vino ese fondo.
    if (units !== null && assets !== null && assets > MIN_ASSETS_TO_CHECK && Math.abs(price / (assets / units) - 1) > 0.05) return [];
    const currency = parseFundCurrencyMetadata(row.moneda);
    return [
      {
        name: row.fondo.replace(/\s+/g, " ").trim(),
        date: row.fecha.slice(0, 10),
        price,
        isMoneyMarket,
        ...(currency !== undefined ? { currency } : {}),
      },
    ];
  });
}

const plain = (name: string) =>
  name
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toUpperCase()
    .replace(/U\$S|US\$|U\$D/g, "USD")
    .replace(/[^A-Z0-9]+/g, " ")
    .trim();

/** La fuente no dice la moneda: es en dólares si el nombre lo dice y no es dólar linked, que cotiza en pesos. */
export function fundCurrency(name: string): Ccy {
  const text = plain(name);
  return /\b(DOLAR|DOLARES|DOLR|DOLLAR|USD)\b/.test(text) && !/\b(LINK|LINKED)\b/.test(text) ? "USD" : "ARS";
}

interface FundName {
  base: string;
  /** "A", "B LEY 27743"… null si el nombre no dice la clase. */
  share: string | null;
}

function splitFundName(name: string): FundName {
  const text = plain(name)
    .replace(/\b(FONDO COMUN DE INVERSION|FCI|F C I)\b/g, " ")
    .replace(/\b27 (\d{3})\b/g, "27$1")
    .replace(/\bLEY N\b/g, "LEY")
    .replace(/\s+/g, " ")
    .trim();
  const at = text.search(/\b(CLASE|CL) /);
  if (at < 0) return { base: text, share: null };
  return { base: text.slice(0, at).trim(), share: text.slice(at).replace(/^(CLASE|CL) /, "").trim() };
}

/**
 * Busca un fondo por su nombre, sin mirar mayúsculas, tildes ni guiones. Si el nombre no dice la clase vale
 * la A, que es la de las personas. Con más de un candidato no elige.
 */
export function matchFund(requested: string, rows: readonly FundRow[], minDate: string): FundRow | null {
  const wanted = splitFundName(requested);
  if (!wanted.base) return null;
  const recent = rows.filter((r) => r.date >= minDate && r.date !== "").map((row) => ({ row, name: splitFundName(row.name) }));
  const family = recent.filter(({ name }) => name.base === wanted.base);
  const exact = family.filter(({ name }) => name.share === wanted.share);
  const pool = exact.length > 0 || wanted.share !== null ? exact : family.length === 1 ? family : family.filter(({ name }) => name.share === "A");
  const distinct = new Set(pool.map(({ row }) => `${row.date}|${row.price}`));
  return distinct.size === 1 ? pool[0].row : null;
}

const minusDays = (iso: string, days: number) => new Date(Date.parse(`${iso}T12:00:00Z`) - days * 86_400_000).toISOString().slice(0, 10);

export interface QuotesInput {
  symbols: readonly string[];
  funds: readonly string[];
  stocks: readonly RawData912Quote[];
  cedears: readonly RawData912Quote[];
  fundRows: readonly FundRow[];
  todayISO: string;
  updatedAt: string;
}

export function buildQuotesPayload(input: QuotesInput): PortfolioQuotesResponse {
  const stocks = parseAssetQuotes(input.stocks, "stock");
  const cedears = parseAssetQuotes(input.cedears, "cedear");
  const quotes: PortfolioQuotesResponse["quotes"] = {};
  const funds: PortfolioQuotesResponse["funds"] = {};
  const missing: string[] = [];
  for (const symbol of new Set(input.symbols)) {
    const quote = stocks[symbol] ?? cedears[symbol];
    if (quote) quotes[symbol] = quote;
    else missing.push(symbol);
  }
  const minDate = minusDays(input.todayISO, MAX_FUND_AGE_DAYS);
  for (const name of new Set(input.funds)) {
    const row = matchFund(name, input.fundRows, minDate);
    if (row) {
      funds[name] = {
        name: row.name,
        price: row.price,
        currency: row.currency ?? fundCurrency(row.name),
        currencySource: row.currency ? "metadata" : "name",
        date: row.date,
        isMoneyMarket: row.isMoneyMarket,
      };
    } else missing.push(name);
  }
  return {
    updatedAt: input.updatedAt,
    quotes,
    funds,
    universe: { stocks: Object.keys(stocks).sort(), cedears: Object.keys(cedears).sort() },
    missing,
  };
}

// ---------------------------------------------------------------------------
// Descarga
// ---------------------------------------------------------------------------

export const FUND_LISTS = ["mercadoDinero", "rentaFija", "rentaMixta", "rentaVariable", "retornoTotal", "otros"] as const;
const FEED_OPTIONS = { init: { next: { revalidate: 60 } }, retryDelaysMs: [400], attemptTimeoutMs: 5000 };

export interface QuotesSources {
  stocks: RawData912Quote[];
  cedears: RawData912Quote[];
  fundRows: FundRow[];
  /** Alguna fuente no contestó. */
  isPartial: boolean;
}

export async function loadQuotesSources(withFunds: boolean): Promise<QuotesSources> {
  const loadFunds = async (list: (typeof FUND_LISTS)[number]) => {
    const res = await fetch(`https://api.argentinadatos.com/v1/finanzas/fci/${list}/ultimo`, {
      headers: { Accept: "application/json", "User-Agent": "TURBONOS/1.0" },
      next: { revalidate: 1800 },
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) throw new Error(`argentinadatos respondió HTTP ${res.status}`);
    return parseFundRows(await res.json(), list === "mercadoDinero");
  };
  const [stocks, cedears, ...funds] = await Promise.allSettled([
    fetchData912Rows(DATA912_EQUITY_URL.stock, FEED_OPTIONS),
    fetchData912Rows(DATA912_EQUITY_URL.cedear, FEED_OPTIONS),
    ...(withFunds ? FUND_LISTS.map(loadFunds) : []),
  ]);
  return {
    stocks: stocks.status === "fulfilled" ? stocks.value : [],
    cedears: cedears.status === "fulfilled" ? cedears.value : [],
    fundRows: funds.flatMap((r) => (r.status === "fulfilled" ? r.value : [])),
    isPartial: [stocks, cedears, ...funds].some((r) => r.status === "rejected"),
  };
}
