/**
 * Los renglones de Acciones y de CEDEARs: junta los precios en vivo con la historia, dice de qué rueda es cada
 * precio y arma retornos, liquidez y dólar implícito. Lo que no se puede saber queda en null.
 */
import { readImpliedFx } from "@/engine/equity/impliedFx";
import { isThinPaper, relativeVolume, spreadPct } from "@/engine/equity/liquidity";
import { periodReturns, withLiveSession, type EquityCurrency, type LiveSession } from "@/engine/equity/periodReturns";
import { medianOf } from "@/engine/macro/trimmedInflation";
import { buildReturnPanel, type ReturnPanel } from "@/engine/portfolio/returnPanel";
import { getLatestSessionISO } from "@/lib/calendarAR";
import { corporateActionsOf, indexPeriodAt, LEADING_INDEX_ID, stockListing } from "@/lib/equity/catalog";
import { cedearOf, cedearRatio, newYorkSymbol } from "@/lib/equity/cedears";
import { assetInfo } from "@/lib/portfolio/assetInfo";
import type { EquityHistoryResponse, EquityList, EquityPanelResponse, EquityPeriod, EquityQuote, EquityRow } from "@/types/equity";
import type { FeedKey } from "@/types/portfolio";

export interface EquityRowsInput {
  list: EquityList;
  /** null: todavía no llegó, o no contestó. */
  panel: EquityPanelResponse | null;
  history: EquityHistoryResponse | null;
  currency: EquityCurrency;
  /** Dólar de los bonos en este momento. */
  fx: { mep: number | null; ccl: number | null };
  /** La rueda en curso o la última. */
  sessionISO: string;
  isOpen: boolean;
  /** Qué parte de la rueda pasó, de 0 a 1. */
  elapsed: number;
}

const isPositive = (v: number | null | undefined): v is number => v !== null && v !== undefined && Number.isFinite(v) && v > 0;
const over = (a: number | null, b: number | null): number | null => (a !== null && isPositive(b) ? a / b : null);

/** Contra qué se compara un papel en Nueva York y cuántos equivalen a uno de allá. null: no hay con qué, o falta el ratio. */
export function newYorkLink(list: EquityList, symbol: string, dateISO: string): { symbol: string; ratio: number } | null {
  if (list === "stocks") return stockListing(symbol)?.adr ?? null;
  const [abroad, terms] = [newYorkSymbol(symbol), cedearRatio(symbol, dateISO)];
  return abroad !== null && terms !== null ? { symbol: abroad, ratio: terms.ratio } : null;
}

// ---------------------------------------------------------------------------
// De qué rueda es cada precio
// ---------------------------------------------------------------------------

/** Rueda de los precios del panel. Los guardados pueden ser de una anterior. null: no se sabe de cuándo son. */
function quotesSession(panel: EquityPanelResponse | null, sessionISO: string): string | null {
  if (!panel?.isStored) return sessionISO;
  const at = Date.parse(panel.updatedAt);
  if (Number.isNaN(at)) return null;
  const stored = getLatestSessionISO(new Date(at));
  return stored < sessionISO ? stored : sessionISO;
}

const reaches = (history: EquityHistoryResponse | null, sessionISO: string) => (history?.dates.at(-1) ?? "") >= sessionISO;

/** Los dos últimos cierres, del más nuevo al más viejo. */
function lastCloses(closes: ReadonlyArray<number | null> | undefined): Array<{ index: number; close: number }> {
  const out: Array<{ index: number; close: number }> = [];
  for (let index = (closes?.length ?? 0) - 1; index >= 0 && out.length < 2; index--) {
    const close = closes![index];
    if (close !== null) out.push({ index, close });
  }
  return out;
}

/** Cierre anterior según la variación que informa la fuente. */
const previousClose = ({ last, pctChange }: EquityQuote): number | null =>
  isPositive(last) && pctChange !== null && pctChange > -100 ? last / (1 + pctChange / 100) : null;

/**
 * La historia todavía no tiene esta rueda y la fuente ya borró el volumen. Un precio distinto del último cierre
 * es nuevo, con un cuidado: la fuente a veces corrige el cierre de un papel que no operó. Se nota porque su
 * variación sigue midiendo contra el cierre de antes. A un papel que opera todos los días no se le pide esa prueba.
 */
function isNewPrice(quote: EquityQuote, key: FeedKey, history: EquityHistoryResponse | null): boolean {
  const [latest, before] = lastCloses(history?.prices[key]);
  if (!latest || !isPositive(quote.last) || quote.last.toFixed(2) === latest.close.toFixed(2)) return false;
  const normal = history?.normal[key];
  const previous = previousClose(quote);
  if (!before || previous === null || (normal && normal.traded === normal.sessions)) return true;
  return Math.abs(previous - latest.close) <= Math.abs(previous - before.close);
}

/** Rueda del precio de `quote`, si los precios son de `session`. null: no se puede saber. */
function quoteDate(quote: EquityQuote, key: FeedKey, history: EquityHistoryResponse | null, session: string): string | null {
  const traded = history?.lastTrades[key]?.date ?? null;
  if (quote.volume !== null) return quote.volume > 0 ? session : traded;
  if (traded === session || reaches(history, session)) return traded;
  return isNewPrice(quote, key, history) ? session : null;
}

// ---------------------------------------------------------------------------
// Retornos
// ---------------------------------------------------------------------------

/** El cierre oficial no se aparta tanto del último operado: si pasa, el papel cambió de unidad. */
const UNIT_JUMP = Math.log(1.5);

/**
 * Por cuánto multiplicar los cierres anteriores si el papel tuvo un split en esta rueda: la historia lo
 * corrige recién cuando la guarda. null: se ve que hubo uno y no se sabe cuál.
 */
function splitToday(quote: EquityQuote, key: FeedKey, history: EquityHistoryResponse, session: string): number | null {
  const lastISO = history.dates.at(-1) ?? "";
  const [latest] = lastCloses(history.prices[key]);
  if (!latest || !isPositive(quote.last) || lastISO >= session) return 1;
  const actions = corporateActionsOf(key).filter((a) => a.date > lastISO && a.date <= session);
  if (actions.length > 0) {
    const factor = actions.reduce<number | null>((f, a) => (f === null || a.factor === null ? null : f * a.factor), 1);
    if (factor === null) return null;
    // La fuente puede haber corregido ya sus cierres.
    const jump = Math.log(quote.last / latest.close);
    return Math.abs(jump) < Math.abs(jump - Math.log(factor)) ? 1 : factor;
  }
  const previous = previousClose(quote);
  return previous !== null && Math.abs(Math.log(previous / latest.close)) > UNIT_JUMP ? null : 1;
}

/**
 * La historia con la rueda en curso: el panel del que salen todos los retornos de la tabla y de la ficha. null
 * sin historia. Con la rueda cerrada y ya guardada mandan los cierres, así da lo mismo que en Cartera.
 */
export function equityReturnPanel(input: Omit<EquityRowsInput, "currency">): ReturnPanel | null {
  const { list, panel, history, fx, sessionISO, isOpen } = input;
  if (!history || history.dates.length === 0) return null;
  const session = quotesSession(panel, sessionISO);
  if (session === null) return buildReturnPanel(history);

  const isClosed = !isOpen && reaches(history, session);
  const live: LiveSession["prices"] = {};
  const prices = { ...history.prices };
  for (const quote of isClosed ? [] : Object.values(panel?.quotes ?? {})) {
    const key: FeedKey = `${list}:${quote.symbol}`;
    const closes = prices[key];
    if (!closes || quoteDate(quote, key, history, session) !== session) continue;
    live[key] = quote.last;
    const factor = splitToday(quote, key, history, session);
    if (factor !== 1) prices[key] = closes.map((c) => (c === null || factor === null ? null : c * factor));
  }
  const isNow = session === sessionISO;
  const rate = (stored: ReadonlyArray<number | null>, now: number | null) =>
    !isNow || (isClosed && (stored.at(-1) ?? null) !== null) ? null : now;
  return withLiveSession(
    { ...history, prices },
    {
      sessionISO: session,
      prices: live,
      mep: rate(history.fx.mep, fx.mep),
      ccl: rate(history.fx.ccl, fx.ccl),
      cer: history.today.date === session ? history.today.cer : null,
    }
  );
}

const EMPTY_PANEL: ReturnPanel = buildReturnPanel({
  updatedAt: "",
  dates: [],
  prices: {},
  currency: {},
  payments: {},
  adjustments: [],
  lastTrades: {},
  missing: [],
  fx: { mep: [], ccl: [], official: [] },
  cer: [],
  rates: { plazoFijo: [], tamar: [] },
});

// ---------------------------------------------------------------------------
// Renglones
// ---------------------------------------------------------------------------

/** Un renglón por papel que cotiza, más los que solo tienen historia. */
export function buildEquityRows(input: EquityRowsInput): EquityRow[] {
  const { list, panel, history, currency, fx, sessionISO, isOpen, elapsed } = input;
  const returnPanel = equityReturnPanel(input) ?? EMPTY_PANEL;
  const session = quotesSession(panel, sessionISO);
  const leaders = new Set(list === "stocks" ? indexPeriodAt(LEADING_INDEX_ID, sessionISO)?.members : []);
  const at = history?.dates.indexOf(sessionISO) ?? -1;

  const build = (symbol: string, quote: EquityQuote | null): EquityRow => {
    const key: FeedKey = `${list}:${symbol}`;
    const closes = history?.prices[key];
    const live = quote && isPositive(quote.last) ? quote.last : null;
    const [latest] = live === null ? lastCloses(closes) : [];
    const last = live ?? latest?.close ?? null;
    const priceDate =
      quote && live !== null
        ? session && quoteDate(quote, key, history, session)
        : latest && history
          ? history.dates[latest.index]
          : null;

    // Los volúmenes guardados de otra rueda no dicen nada de esta.
    const volume = session === sessionISO ? (quote?.volume ?? null) : null;
    const trade = history?.lastTrades[key];
    const traded =
      priceDate === sessionISO ? true : volume === 0 || (priceDate !== null && reaches(history, sessionISO)) ? false : null;
    const turnoverArs =
      last !== null && isPositive(volume)
        ? volume * last
        : traded && trade?.date === sessionISO && last !== null
          ? trade.volume * (closes?.[at] ?? last)
          : traded === false
            ? 0
            : null;

    const dayPct = live !== null && traded ? (quote?.pctChange ?? null) : null;
    const returns = periodReturns(returnPanel, key, currency, dayPct);
    if (dayPct === null && traded !== false) returns.DAY = { pct: null, baseDate: null, missing: "noHistory" };

    // Una punta guardada, o de una rueda que ya cerró, no se puede operar.
    const hasBook = isOpen && panel !== null && !panel.isStored;
    const [bid, ask] = hasBook ? [quote?.bid ?? null, quote?.ask ?? null] : [null, null];
    const info = assetInfo(list === "stocks" ? "stock" : "cedear", symbol);
    // Un cierre de la historia ya está en unidades de hoy; un precio en vivo puede ser de antes de un cambio de ratio.
    const link = newYorkLink(list, symbol, (live !== null ? priceDate : null) ?? sessionISO);
    const normal = history?.normal[key] ?? null;
    const normalUsd = over(normal?.medianArs ?? null, fx.ccl);
    const operations = quote?.operations ?? null;
    return {
      key,
      list,
      symbol,
      name: info?.name ?? symbol,
      sector: info?.sector ?? null,
      isLeader: leaders.has(symbol),
      isEtf: info?.sector?.startsWith("ETF") ?? false,
      last,
      priceDate,
      source: quote && (live !== null || last === null) ? quote.source : "history",
      bid,
      ask,
      spreadPct: spreadPct(bid, ask),
      returns,
      turnoverArs,
      turnoverUsd: over(turnoverArs, fx.ccl),
      normalUsd,
      volumeRatio: relativeVolume(turnoverArs, normal?.medianArs ?? null, elapsed),
      operations,
      isThin: isThinPaper({ normalUsd, normal, operations }),
      implied: link && readImpliedFx({ localArs: last, ratio: link.ratio, usd: panel?.newYork[link.symbol]?.last ?? null }, fx.ccl),
    };
  };

  const quotes = Object.values(panel?.quotes ?? {});
  const quoted = new Set(quotes.map((q) => q.symbol));
  const prefix = `${list}:`;
  const onlyHistory = Object.keys(history?.prices ?? {}).flatMap((key) => {
    const symbol = key.startsWith(prefix) ? key.slice(prefix.length) : null;
    return symbol === null || quoted.has(symbol) ? [] : [symbol];
  });
  return [...quotes.map((q) => build(q.symbol, q)), ...onlyHistory.map((s) => build(s, null))];
}

// ---------------------------------------------------------------------------
// Filtro, orden y resumen
// ---------------------------------------------------------------------------

/** `leaders` y `general` parten las acciones; `shares` y `etfs`, los CEDEARs. */
export type EquityGroup = "all" | "leaders" | "general" | "shares" | "etfs";
export type EquitySortKey = "symbol" | "last" | EquityPeriod | "turnover" | "volumeRatio" | "spread" | "implied";
export interface EquitySort {
  key: EquitySortKey;
  desc: boolean;
}

const IN_GROUP: Record<EquityGroup, (row: EquityRow) => boolean> = {
  all: () => true,
  leaders: (r) => r.isLeader,
  general: (r) => !r.isLeader,
  shares: (r) => !r.isEtf,
  etfs: (r) => r.isEtf,
};

/** Sin mayúsculas, tildes ni signos: "coca cola" encuentra Coca-Cola. */
const words = (text: string) =>
  text.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);

function searchText(row: EquityRow): string {
  const listing = row.list === "stocks" ? stockListing(row.symbol) : null;
  const abroad = row.list === "stocks" ? listing?.adr?.symbol : cedearOf(row.symbol)?.underlying;
  return words(`${row.symbol} ${row.name} ${listing?.company ?? ""} ${abroad ?? ""}`).join(" ");
}

/** `query` mira el código, la empresa y el símbolo en Nueva York. Tienen que estar todas las palabras. */
export function filterEquityRows(
  rows: readonly EquityRow[],
  filter: { group: EquityGroup; query: string; sector: string | null }
): EquityRow[] {
  const asked = words(filter.query);
  return rows.filter((row) => {
    if (!IN_GROUP[filter.group](row) || (filter.sector !== null && row.sector !== filter.sector)) return false;
    if (asked.length === 0) return true;
    const text = searchText(row);
    return asked.every((w) => text.includes(w));
  });
}

const bySymbol = (a: EquityRow, b: EquityRow) => (a.symbol < b.symbol ? -1 : a.symbol > b.symbol ? 1 : 0);

function sortValue(row: EquityRow, key: Exclude<EquitySortKey, "symbol">): number | null {
  switch (key) {
    case "last":
      return row.last;
    case "turnover":
      return row.turnoverArs;
    case "volumeRatio":
      return row.volumeRatio;
    case "spread":
      return row.spreadPct;
    case "implied":
      return row.implied?.implied ?? null;
    default:
      return row.returns[key].pct;
  }
}

/** Lo que no tiene dato va siempre al final. Los empates, por código. */
export function sortEquityRows(rows: readonly EquityRow[], { key, desc }: EquitySort): EquityRow[] {
  if (key === "symbol") return rows.toSorted((a, b) => (desc ? bySymbol(b, a) : bySymbol(a, b)));
  return rows.toSorted((a, b) => {
    const [x, y] = [sortValue(a, key), sortValue(b, key)];
    if (x === null || y === null) return x === y ? bySymbol(a, b) : x === null ? 1 : -1;
    return (desc ? y - x : x - y) || bySymbol(a, b);
  });
}

export interface EquityBreadth {
  up: number;
  down: number;
  flat: number;
  /** No operaron en la rueda, o falta su variación. */
  unknown: number;
  turnoverUsd: number | null;
  medianDayPct: number | null;
}

/** Con dos decimales se lee 0,00%. */
const FLAT_PCT = 0.005;

/** Cuántos suben y cuántos bajan en la rueda, en la moneda elegida. Solo cuentan los que operaron. */
export function equityBreadth(rows: readonly EquityRow[]): EquityBreadth {
  const days = rows.flatMap((r) => r.returns.DAY.pct ?? []);
  const up = days.filter((p) => p >= FLAT_PCT).length;
  const down = days.filter((p) => p <= -FLAT_PCT).length;
  const amounts = rows.flatMap((r) => r.turnoverUsd ?? []);
  return {
    up,
    down,
    flat: days.length - up - down,
    unknown: rows.length - days.length,
    turnoverUsd: amounts.length > 0 ? amounts.reduce((sum, v) => sum + v, 0) : null,
    medianDayPct: days.length > 0 ? medianOf(days) : null,
  };
}
