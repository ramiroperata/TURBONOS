import { formatDateAR } from "@/lib/format";
import { isValidIsoDate } from "@/lib/isoDate";
import { normalizeText, textKey } from "@/lib/portfolio/csvTable";
import { PORTFOLIO_EXTRA_PREFIX, readRawKey, writeKey } from "@/lib/storage";
import type { AssetClass, Ccy, PortfolioAssets, PortfolioQuotesResponse } from "@/types/portfolio";
import type { BondCatalogItem, CalculatorSpecies } from "@/types/turbonos";

/**
 * Qué papel es un texto de un archivo ("AL30D", "Galicia (GGAL)", "Cocos Ahorro"). Ante la duda no elige:
 * devuelve los candidatos, y lo que resuelve el usuario queda guardado para la próxima importación.
 */
export type InstrumentRef =
  | { kind: "bond"; ticker: string }
  | { kind: "asset"; assetClass: AssetClass; symbol: string }
  | { kind: "ignore" };

/** Por `textKey` del texto del archivo. */
export type InstrumentAliases = Record<string, InstrumentRef>;

export interface Identification {
  ref: InstrumentRef | null;
  /** Moneda que ya dice el ticker: AL30D es "mep" y AL30C es "ccl". */
  species: CalculatorSpecies | null;
  candidates: InstrumentRef[];
  /** Parece un bono, pero no está en el catálogo: por qué. */
  outside: string | null;
  caucion: "lent" | "borrowed" | null;
}

export interface InstrumentIndex {
  bonds: BondCatalogItem[];
  universe: PortfolioQuotesResponse["universe"];
  /** Fondos y otros papeles que ya están en la cartera. */
  known: InstrumentRef[];
  tickers: Map<string, Array<{ ref: InstrumentRef; species: CalculatorSpecies | null }>>;
  bondNames: Map<string, string[]>;
  todayISO: string;
}

const tickerKey = (text: string): string => text.toUpperCase().replace(/[^A-Z0-9]/g, "");

export function sameRef(a: InstrumentRef | null, b: InstrumentRef | null): boolean {
  if (!a || !b || a.kind !== b.kind) return false;
  if (a.kind === "bond") return a.ticker === (b as typeof a).ticker;
  if (a.kind === "asset") return a.assetClass === (b as typeof a).assetClass && a.symbol === (b as typeof a).symbol;
  return true;
}

const CLASS_NAME: Record<AssetClass, string> = {
  stock: "acción",
  cedear: "CEDEAR",
  fci: "fondo",
  cash: "efectivo",
  other: "otro activo",
};

export function refLabel(ref: InstrumentRef): string {
  if (ref.kind === "ignore") return "No importar";
  if (ref.kind === "bond") return `${ref.ticker} · bono u ON`;
  if (ref.assetClass === "cash") return ref.symbol === "USD" ? "Dólares" : "Pesos";
  return `${ref.symbol} · ${CLASS_NAME[ref.assetClass]}`;
}

export function buildInstrumentIndex(input: {
  catalog: BondCatalogItem[];
  universe: PortfolioQuotesResponse["universe"];
  assets: PortfolioAssets;
  todayISO: string;
}): InstrumentIndex {
  const tickers: InstrumentIndex["tickers"] = new Map();
  const bondNames: InstrumentIndex["bondNames"] = new Map();
  const add = (symbol: string | undefined, ref: InstrumentRef, species: CalculatorSpecies | null) => {
    const key = tickerKey(symbol ?? "");
    if (!key) return;
    const matches = tickers.get(key) ?? [];
    if (!matches.some((m) => sameRef(m.ref, ref))) tickers.set(key, [...matches, { ref, species }]);
  };

  for (const bond of input.catalog) {
    const ref: InstrumentRef = { kind: "bond", ticker: bond.ticker };
    add(bond.ticker, ref, null);
    add(bond.tickerMEP, ref, "mep");
    add(bond.tickerCCL, ref, "ccl");
    const name = textKey(bond.name);
    bondNames.set(name, [...(bondNames.get(name) ?? []), bond.ticker]);
  }

  const saved = [...input.assets.positions, ...input.assets.trades, ...input.assets.incomes];
  const lists = [
    ["stock", input.universe.stocks],
    ["cedear", input.universe.cedears],
  ] as const;
  for (const [assetClass, listed] of lists) {
    // Lo que ya está en la cartera se reconoce aunque no haya llegado la lista de los que cotizan.
    const symbols = new Set([...listed, ...saved.filter((a) => a.assetClass === assetClass).map((a) => a.symbol)]);
    // La lista puede traer las especies en dólares (GGALD) o solo la de pesos. Si las trae, AMD es un papel
    // y no la D de AM, porque también existe AMDD.
    const withDollars = [...symbols].filter((s) => symbols.has(`${s}D`)).length > symbols.size * 0.1;
    const isSpecies = (s: string) => withDollars && /[DC]$/.test(s) && symbols.has(s.slice(0, -1)) && !symbols.has(`${s}D`);
    const own = [...symbols].filter((s) => !isSpecies(s));
    const taken = new Set(own.map(tickerKey));
    for (const symbol of own) {
      const ref: InstrumentRef = { kind: "asset", assetClass, symbol };
      add(symbol, ref, null);
      if (!taken.has(tickerKey(`${symbol}D`))) add(`${symbol}D`, ref, "mep");
      if (!taken.has(tickerKey(`${symbol}C`))) add(`${symbol}C`, ref, "ccl");
    }
  }

  const known: InstrumentRef[] = [];
  for (const a of saved) {
    const ref: InstrumentRef = { kind: "asset", assetClass: a.assetClass, symbol: a.symbol };
    if (a.assetClass !== "cash" && !known.some((k) => sameRef(k, ref))) known.push(ref);
  }
  return { bonds: input.catalog, universe: input.universe, known, tickers, bondNames, todayISO: input.todayISO };
}

// ---------------------------------------------------------------------------
// Reconocimiento
// ---------------------------------------------------------------------------

const CASH_WORDS = new Set(
  "efectivo saldo disponible cash liquidez cuenta en de moneda local extranjera billete peso pesos argentino argentinos ars dolar dolares estadounidense estadounidenses usd mep ccl cable".split(" ")
);

/** Moneda de un texto que nombra solo plata. undefined: no es efectivo; null: es efectivo y no dice cuál. */
function cashCurrency(text: string): Ccy | null | undefined {
  const words = normalizeText(text)
    .replace(/u\$[sd]|us\$/g, " usd ")
    .replace(/\$/g, " pesos ")
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
  if (words.length === 0 || !words.every((w) => CASH_WORDS.has(w))) return undefined;
  if (words.some((w) => /^(dolar|dolares|usd|mep|ccl|cable|extranjera)$/.test(w))) return "USD";
  if (words.some((w) => /^(peso|pesos|ars|local)$/.test(w))) return "ARS";
  return words.some((w) => /^(efectivo|saldo|disponible|cash|liquidez)$/.test(w)) ? null : undefined;
}

/** Palabras que también son tickers, o que en un nombre quieren decir otra cosa. */
const COMMON_WORDS = new Set(
  "ON ONS DE LA EL EN CON LEY NY SA SAU SRL INC CORP ETF ADR FCI CI REAL RENTA CLASE SERIE BONO BONOS TOTAL ALL CASH NOTE NOTES BANCO GRUPO SOL AR ARG USD ARS MEP CCL CABLE VTO TNA TEM CER UVA DUAL".split(" ")
);

const BOND_WORDS = /\b(on|ons|obligacion|obligaciones|negociable|bono|bonos|letra|letras|lecap|boncap|boncer|lecer|bonte|bopreal|bonar|global|lelink|letamar|titulo|deuda|vto|vencimiento)\b/;
const SHARE_WORDS = /\b(accion|acciones|cedear|cedears|ordinaria|ordinarias|ord|esc|voto|votos)\b/;

function looksLikeFund(name: string): boolean {
  if (/\b(fci|fondo|fondos|cuotaparte|cuotapartes|money market|mercado de dinero)\b|^cocos /.test(name)) return true;
  return /\bclase [a-z]$/.test(name) && !BOND_WORDS.test(name) && !SHARE_WORDS.test(name);
}

const LETTER_MONTHS = "EFMAYJLGSOND";

/** Vencimiento de una letra o bono del Tesoro a partir del ticker: S31O5 vence el 31/10/2025. */
function letterMaturity(ticker: string, todayISO: string): string | null {
  const m = /^[STXMDL]Z?(\d{1,2})([EFMAYJLGSOND])(\d)$/.exec(ticker);
  if (!m) return null;
  const thisYear = Number(todayISO.slice(0, 4));
  for (let year = thisYear + 3; year > thisYear - 7; year--) {
    if (year % 10 !== Number(m[3])) continue;
    const date = `${year}-${String(LETTER_MONTHS.indexOf(m[2]) + 1).padStart(2, "0")}-${m[1].padStart(2, "0")}`;
    return isValidIsoDate(date) ? date : null;
  }
  return null;
}

function outsideCatalog(plain: string, tokens: string[], todayISO: string): string | null {
  for (const token of tokens) {
    const maturity = letterMaturity(token, todayISO);
    if (maturity && maturity < todayISO) return `Venció el ${formatDateAR(maturity)}`;
    if (maturity) return "No está en el catálogo de bonos";
  }
  const bondTicker = /^([A-Z]{2}\d{2}|T[ZXM][A-Z0-9]{3}|[A-Z]{3}\d{2}|[A-Z0-9]{4}O)[DC]?$/;
  if (tokens.some((t) => bondTicker.test(t)) || BOND_WORDS.test(plain)) {
    return "No está en el catálogo de bonos: puede haber vencido";
  }
  return null;
}

/** Tickers señalados en el nombre: "Visa (V)", "GGAL - Galicia", "Galicia - GGAL". */
function markedTickers(text: string): string[] {
  const out = [...text.matchAll(/\(([A-Z0-9.]{2,8})\)/g)].map((m) => m[1]);
  const first = /^([A-Z0-9.]{2,8})\s*(?:[-–—|:]\s+|\s[-–—|:]\s*)/.exec(text);
  const last = /\s[-–—|:]\s*([A-Z0-9.]{2,8})$/.exec(text);
  return [...out, ...(first ? [first[1]] : []), ...(last ? [last[1]] : [])].filter((t) => !COMMON_WORDS.has(t));
}

type Match = { ref: InstrumentRef; species: CalculatorSpecies | null };

/** Lo que dice la fila sobre el papel. `category` es la columna de tipo ("CEDEAR", "Bonos"), si la trae. */
export interface InstrumentSource {
  ticker: string;
  name: string;
  category: string;
  currency: Ccy | null;
}

export function identifyInstrument(
  source: InstrumentSource,
  index: InstrumentIndex,
  aliases: InstrumentAliases
): Identification {
  const auto = recognize(source, index);
  const chosen = aliases[instrumentKey(source)];
  if (!chosen) return auto;
  return { ...auto, ref: chosen, species: sameRef(auto.ref, chosen) ? auto.species : null };
}

/** Clave con la que se recuerda la elección del usuario. */
export const instrumentKey = (source: Pick<InstrumentSource, "ticker" | "name">): string => textKey(source.ticker || source.name);

function recognize(source: InstrumentSource, index: InstrumentIndex): Identification {
  const none: Identification = { ref: null, species: null, candidates: [], outside: null, caucion: null };
  const name = source.name || source.ticker;
  const plain = normalizeText(`${source.ticker} ${source.name} ${source.category}`);
  const cashRef = (symbol: Ccy): InstrumentRef => ({ kind: "asset", assetClass: "cash", symbol });

  if (/\bcaucion/.test(plain)) {
    const isUsd = source.currency === "USD" || (source.currency === null && /dolar|usd|u\$s/.test(plain));
    return { ...none, ref: cashRef(isUsd ? "USD" : "ARS"), caucion: /tomador/.test(plain) ? "borrowed" : "lent" };
  }

  const only = (matches: Match[]): Match[] => {
    const wanted = /\bcedears?\b/.test(plain) ? "cedear" : /\baccion(es)?\b/.test(plain) ? "stock" : null;
    const narrowed = wanted ? matches.filter((m) => m.ref.kind === "asset" && m.ref.assetClass === wanted) : [];
    return narrowed.length > 0 ? narrowed : matches;
  };
  const settle = (matches: Match[]): Identification =>
    matches.length === 1
      ? { ...none, ref: matches[0].ref, species: matches[0].species }
      : { ...none, candidates: matches.map((m) => m.ref) };
  const lookup = (tokens: string[]): Match[] => {
    const found: Match[] = [];
    for (const token of tokens) {
      for (const m of index.tickers.get(tickerKey(token)) ?? []) if (!found.some((f) => sameRef(f.ref, m.ref))) found.push(m);
    }
    return only(found);
  };

  for (const exact of [source.ticker, source.name]) {
    if (!exact) continue;
    const cash = cashCurrency(exact);
    if (cash !== undefined) {
      const symbol = cash ?? source.currency;
      return symbol ? { ...none, ref: cashRef(symbol) } : { ...none, candidates: [cashRef("ARS"), cashRef("USD")] };
    }
    const matches = /\s/.test(exact) ? [] : lookup([exact]);
    if (matches.length > 0) return settle(matches);
  }

  const marked = lookup(markedTickers(name));
  if (marked.length > 0) return settle(marked);

  const nameKey = textKey(name);
  const savedFund = index.known.find((k) => k.kind === "asset" && k.assetClass === "fci" && textKey(k.symbol) === nameKey);
  if (savedFund) return { ...none, ref: savedFund };
  if (looksLikeFund(normalizeText(name)) || /\b(fci|fondos?)\b/.test(normalizeText(source.category))) {
    return { ...none, ref: { kind: "asset", assetClass: "fci", symbol: name.toUpperCase() } };
  }

  const named = [...index.bondNames].filter(([key]) => key === nameKey || (key.length >= 12 && nameKey.includes(key)));
  const bondRefs = named.flatMap(([, tickers]) => tickers).map((ticker): Match => ({ ref: { kind: "bond", ticker }, species: null }));
  if (bondRefs.length > 0) return settle(bondRefs);

  const tokens = name.split(/[^A-Za-z0-9.]+/).filter((t) => t.length >= 2 && t === t.toUpperCase());
  const words = tokens.filter((t) => t.length >= 3 && !COMMON_WORDS.has(t));
  const matches = lookup(words);
  // En un nombre todo en mayúsculas cualquier palabra puede coincidir con un ticker: solo se sugiere.
  const isShouting = name === name.toUpperCase();
  const isSure = matches.length === 1 && (!isShouting || words.some((t) => /\d/.test(t) && lookup([t]).length > 0));
  if (isSure) return settle(matches);

  const all = source.ticker ? [source.ticker.toUpperCase(), ...tokens] : tokens;
  const outside = matches.length === 0 && !SHARE_WORDS.test(plain) ? outsideCatalog(plain, all, index.todayISO) : null;
  const onDate = /(\d{1,2})[/-](\d{1,2})[/-](20\d{2})/.exec(name);
  const maturity = onDate && `${onDate[3]}-${onDate[2].padStart(2, "0")}-${onDate[1].padStart(2, "0")}`;
  const sameMaturity = index.bonds
    .filter((b) => b.maturityDate === maturity)
    .map((b): InstrumentRef => ({ kind: "bond", ticker: b.ticker }));
  // Una o dos letras no alcanzan para asignar, pero sirven de sugerencia.
  const letters = [...name.matchAll(/\(([A-Z])\)/g)].map((m) => m[1]);
  const short = [...letters, ...tokens.filter((t) => t.length === 2 && !COMMON_WORDS.has(t))];
  return {
    ...none,
    candidates: [...matches.map((m) => m.ref), ...sameMaturity, ...(matches.length === 0 ? lookup(short) : []).map((m) => m.ref)].slice(0, 6),
    outside: sameMaturity.length > 0 ? null : outside,
  };
}

// ---------------------------------------------------------------------------
// Buscador y elecciones guardadas
// ---------------------------------------------------------------------------

/** Papeles que coinciden con lo que se escribe: primero los que empiezan igual. */
export function searchInstruments(query: string, index: InstrumentIndex, limit = 8): InstrumentRef[] {
  const key = textKey(query);
  if (!key) return [];
  const pool: Array<{ ref: InstrumentRef; symbol: string; name: string }> = [
    ...index.bonds.map((b) => ({ ref: { kind: "bond" as const, ticker: b.ticker }, symbol: textKey(b.ticker), name: textKey(b.name) })),
    ...[...index.tickers.values()].flatMap((matches) =>
      matches.flatMap(({ ref, species }) =>
        ref.kind === "asset" && species === null ? [{ ref, symbol: textKey(ref.symbol), name: "" }] : []
      )
    ),
    ...index.known.flatMap((ref) =>
      ref.kind === "asset" && ref.assetClass !== "stock" && ref.assetClass !== "cedear" ? [{ ref, symbol: textKey(ref.symbol), name: "" }] : []
    ),
  ];
  const rank = (p: (typeof pool)[number]) => (p.symbol === key ? 0 : p.symbol.startsWith(key) ? 1 : p.symbol.includes(key) ? 2 : p.name.includes(key) ? 3 : 9);
  return pool
    .map((p) => ({ p, r: rank(p) }))
    .filter(({ r }) => r < 9)
    .sort((a, b) => a.r - b.r || a.p.symbol.length - b.p.symbol.length || a.p.symbol.localeCompare(b.p.symbol))
    .slice(0, limit)
    .map(({ p }) => p.ref);
}

const ALIASES_KEY = `${PORTFOLIO_EXTRA_PREFIX}aliases`;
const CLASSES: readonly AssetClass[] = ["stock", "cedear", "fci", "cash", "other"];

function readRef(raw: unknown): InstrumentRef | null {
  if (!raw || typeof raw !== "object") return null;
  const { kind, ticker, assetClass, symbol } = raw as Record<string, unknown>;
  if (kind === "ignore") return { kind };
  if (kind === "bond" && typeof ticker === "string" && ticker.trim()) return { kind, ticker: ticker.trim() };
  if (kind === "asset" && typeof symbol === "string" && symbol.trim() && CLASSES.includes(assetClass as AssetClass)) {
    return { kind, assetClass: assetClass as AssetClass, symbol: symbol.trim() };
  }
  return null;
}

export function sanitizeInstrumentAliases(raw: unknown): InstrumentAliases {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  return Object.fromEntries(
    Object.entries(raw).flatMap(([key, value]) => {
      const ref = readRef(value);
      return ref && key ? [[key, ref]] : [];
    })
  );
}

export function parseInstrumentAliases(raw: string | null): InstrumentAliases {
  if (!raw) return {};
  try {
    return sanitizeInstrumentAliases(JSON.parse(raw));
  } catch {
    return {};
  }
}

export const readRawInstrumentAliases = (): string | null => readRawKey(ALIASES_KEY);

export const readInstrumentAliases = (): InstrumentAliases => parseInstrumentAliases(readRawInstrumentAliases());

export function saveInstrumentAliases(aliases: InstrumentAliases): boolean {
  const clean = sanitizeInstrumentAliases(aliases);
  return writeKey(ALIASES_KEY, Object.keys(clean).length > 0 ? JSON.stringify(clean) : null);
}
