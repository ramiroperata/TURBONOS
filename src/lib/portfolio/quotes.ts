/**
 * Cotizaciones de acciones y CEDEARs (Data912) y valor de las cuotapartes (CNV, vía argentinadatos).
 * Las funciones que leen y emparejan son puras; la descarga está al final.
 */
import { toFiniteNumberOrNull, toPositiveNumberOrNull, type RawData912Quote } from "@/lib/priceProviders";
import { fetchData912Rows } from "@/lib/publicPriceFeeds";
import type { AssetQuote, Ccy, PortfolioQuotesResponse } from "@/types/portfolio";

// ---------------------------------------------------------------------------
// Especies en pesos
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
 * Los papeles en pesos de una lista, sin las especies D (MEP) y C (cable). La letra no alcanza: YPFD, AMD y
 * BBD son papeles, y BA.C es Bank of America mientras BAC es la especie cable de Boeing. Decide el precio.
 */
export function pesoSymbols(rows: readonly RawData912Quote[]): string[] {
  const prices = new Map<string, number | null>();
  for (const row of rows) {
    if (typeof row.symbol === "string" && row.symbol.trim()) prices.set(row.symbol.trim().toUpperCase(), toPositiveNumberOrNull(row.c));
  }
  const stemOf = (symbol: string) => (/[DC]$/.test(symbol) ? symbol.slice(0, -1).replace(/\.$/, "") : null);
  const ratio = (base: string, symbol: string) => {
    const [b, s] = [prices.get(base), prices.get(symbol)];
    return b && s ? b / s : null;
  };
  const species = new Set<string>();
  const ratios: number[] = [];
  for (const symbol of prices.keys()) {
    const stem = stemOf(symbol);
    if (stem === null || !prices.has(stem)) continue;
    const r = ratio(stem, symbol);
    if (r !== null && r < MIN_SPECIES_RATIO) continue;
    species.add(symbol);
    if (r !== null) ratios.push(r);
  }
  const usual = ratios.length > 0 ? median(ratios) : null;
  if (usual !== null) {
    const candidates = [...prices.keys()].filter((s) => !species.has(s));
    for (const symbol of candidates) {
      const stem = stemOf(symbol);
      if (stem === null) continue;
      const isShort = candidates.some((full) => {
        if (full === symbol || !isAbbreviation(stem, full)) return false;
        const r = ratio(full, symbol);
        return r !== null && Math.abs(r / usual - 1) < SPECIES_TOLERANCE;
      });
      if (isShort) species.add(symbol);
    }
  }
  return [...prices.keys()].filter((s) => !species.has(s)).sort();
}

/**
 * Con el mercado cerrado Data912 pone en cero el volumen de toda la lista, y deja el precio y la variación.
 * Ahí el cero no dice que un papel no operó: queda en null, y el libro lo resuelve con la historia.
 */
export function parseAssetQuotes(rows: readonly RawData912Quote[], assetClass: AssetQuote["assetClass"]): Record<string, AssetQuote> {
  const symbols = new Set(pesoSymbols(rows));
  const isVolumeCleared = !rows.some((row) => (toFiniteNumberOrNull(row.v) ?? 0) > 0);
  const out: Record<string, AssetQuote> = {};
  for (const row of rows) {
    const symbol = typeof row.symbol === "string" ? row.symbol.trim().toUpperCase() : "";
    if (!symbols.has(symbol)) continue;
    const volume = isVolumeCleared ? null : (toFiniteNumberOrNull(row.v) ?? 0);
    out[symbol] = {
      symbol,
      assetClass,
      currency: "ARS",
      last: toPositiveNumberOrNull(row.c),
      bid: toPositiveNumberOrNull(row.px_bid),
      ask: toPositiveNumberOrNull(row.px_ask),
      // Sin operaciones, la variación que informa Data912 es la de otra rueda.
      pctChange: volume === 0 ? null : toFiniteNumberOrNull(row.pct_change),
      volume,
    };
  }
  return out;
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
}

/** La CNV publica el valor de cada 1.000 cuotapartes. */
const UNITS_PER_VCP = 1000;
/** Con montos redondeados a centavos, el control solo sirve en fondos con patrimonio. */
const MIN_ASSETS_TO_CHECK = 1000;
export const MAX_FUND_AGE_DAYS = 10;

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
    return [{ name: row.fondo.replace(/\s+/g, " ").trim(), date: row.fecha.slice(0, 10), price, isMoneyMarket }];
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
    if (row) funds[name] = { name: row.name, price: row.price, currency: fundCurrency(row.name), date: row.date, isMoneyMarket: row.isMoneyMarket };
    else missing.push(name);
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

const FUND_LISTS = ["mercadoDinero", "rentaFija", "rentaMixta", "rentaVariable"] as const;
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
    fetchData912Rows("https://data912.com/live/arg_stocks", FEED_OPTIONS),
    fetchData912Rows("https://data912.com/live/arg_cedears", FEED_OPTIONS),
    ...(withFunds ? FUND_LISTS.map(loadFunds) : []),
  ]);
  return {
    stocks: stocks.status === "fulfilled" ? stocks.value : [],
    cedears: cedears.status === "fulfilled" ? cedears.value : [],
    fundRows: funds.flatMap((r) => (r.status === "fulfilled" ? r.value : [])),
    isPartial: [stocks, cedears, ...funds].some((r) => r.status === "rejected"),
  };
}
