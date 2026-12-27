/**
 * Precios diarios en dólares de papeles que cotizan afuera: Yahoo Finance. Solo servidor. El símbolo se valida
 * antes de armar la dirección, así que el pedido nunca sale de ese sitio.
 *
 * - A Yahoo se le piden fechas (`period1` y `period2`) y no `range=max`: con `range=max` contesta barras
 *   mensuales aunque se pidan diarias. Si igual no llegan diarias, la serie se rechaza.
 * - No hay otra fuente de respaldo. Si Yahoo no responde va lo último que se guardó, dicho como tal y con su
 *   fecha; si no hay nada guardado, la falla se informa (`RATE_LIMITED` o `UPSTREAM_ERROR`).
 */
import { presetAsset } from "@/data/research/presets";
import { getKvConfig, kvCommand } from "@/lib/kvRest";
import { SourceBreaker, SourceError, fetchFromSource } from "@/lib/macro/sources/sourceFetch";
import { formatDateAR } from "@/lib/format";
import { ResearchFeedError } from "@/lib/research/feedError";
import { YAHOO_SYMBOL_RE, type ResearchSeries } from "@/types/research";

const TIMEOUT_MS = 7000;
/** Desde acá alcanza para varias crisis y la respuesta de 15 activos sigue entrando en lo que admite Vercel. */
const HISTORY_FROM = "2000-01-01";
const MEMORY_TTL_MS = 30 * 60_000;
const MEMORY_MAX = 60;
/** Lo guardado sirve sin volver a preguntar durante 18 horas. */
const STORED_FRESH_MS = 18 * 3_600_000;
/** Y queda un mes más, solo para cuando Yahoo no responde. */
const STORED_TTL_SEC = 30 * 86_400;
/** v2: la serie trae también los dividendos. */
const KV_PREFIX = "turbonos:research:v2";
const HEADERS = { "User-Agent": "Mozilla/5.0 (compatible; TURBONOS/1.0)" };

const PRICE_ONLY = "Sin dividendos: solo la variación del precio.";

interface Cached {
  series: ResearchSeries;
  savedAtMs: number;
}

const memory = new Map<string, Cached>();
const pending = new Map<string, Promise<ResearchSeries>>();
const yahooBreaker = new SourceBreaker();

const compact = (v: number) => Number(v.toPrecision(7));
const isPrice = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v > 0;

function remember(symbol: string, series: ResearchSeries): ResearchSeries {
  memory.delete(symbol);
  memory.set(symbol, { series, savedAtMs: Date.now() });
  if (memory.size > MEMORY_MAX) memory.delete(memory.keys().next().value!);
  return series;
}

// ---------------------------------------------------------------------------
// Base
// ---------------------------------------------------------------------------

function isSeries(v: unknown, symbol: string): v is ResearchSeries {
  const s = v as Partial<ResearchSeries> | null;
  return (
    typeof s === "object" && s !== null && s.symbol === symbol && s.currency === "USD" &&
    Array.isArray(s.dates) && Array.isArray(s.values) && s.dates.length === s.values.length && s.dates.length > 1 && Array.isArray(s.warnings)
  );
}

/** null: no está, no se puede leer o no hay base. Una base caída no impide pedir el dato. */
async function readStored(symbol: string): Promise<ResearchSeries | null> {
  const kv = getKvConfig();
  if (!kv) return null;
  try {
    const raw = await kvCommand(kv, ["GET", `${KV_PREFIX}:yahoo:${symbol}`]);
    const parsed: unknown = typeof raw === "string" ? JSON.parse(raw) : null;
    return isSeries(parsed, symbol) ? parsed : null;
  } catch (err) {
    console.warn("[research] No se pudo leer la base:", String(err));
    return null;
  }
}

async function store(series: ResearchSeries): Promise<void> {
  const kv = getKvConfig();
  if (!kv) return;
  try {
    await kvCommand(kv, ["SET", `${KV_PREFIX}:yahoo:${series.symbol}`, JSON.stringify(series), "EX", String(STORED_TTL_SEC)]);
  } catch (err) {
    console.warn("[research] No se pudo guardar en la base:", String(err));
  }
}

// ---------------------------------------------------------------------------
// Yahoo
// ---------------------------------------------------------------------------

interface YahooChart {
  chart?: {
    result?: Array<{
      meta?: {
        currency?: string;
        dataGranularity?: string;
        gmtoffset?: number;
        longName?: string;
        shortName?: string;
        currentTradingPeriod?: { regular?: { start?: number; end?: number } };
      };
      timestamp?: number[];
      events?: { dividends?: Record<string, { amount?: number; date?: number }> };
      indicators?: { quote?: Array<{ close?: Array<number | null> }>; adjclose?: Array<{ adjclose?: Array<number | null> }> };
    }> | null;
    error?: { code?: string; description?: string } | null;
  };
}

export function yahooUrl(symbol: string, nowMs: number): string {
  const from = Date.parse(`${HISTORY_FROM}T00:00:00Z`) / 1000;
  const to = Math.floor(nowMs / 1000) + 86_400;
  return `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?period1=${from}&period2=${to}&interval=1d&events=div,splits`;
}

const nonUsd = (symbol: string, currency: string) =>
  new ResearchFeedError(
    "NON_USD_CURRENCY",
    `${symbol} cotiza en ${currency} y acá todo se mide en dólares. Usá su ADR, o el papel desde TURBONOS, que va en dólares MEP.`
  );

export function parseYahooChart(json: unknown, symbol: string, nowMs: number): ResearchSeries {
  const chart = (json as YahooChart | null)?.chart;
  const result = chart?.result?.[0];
  if (!result) {
    if (chart?.error?.code === "Not Found") throw new ResearchFeedError("NOT_FOUND", `Yahoo no tiene el símbolo ${symbol}.`);
    throw new SourceError("Yahoo mandó una respuesta ilegible", true);
  }
  const { meta = {}, timestamp = [], indicators, events } = result;
  if (meta.currency !== "USD") throw nonUsd(symbol, meta.currency ?? "una moneda que Yahoo no informa");
  if (meta.dataGranularity !== undefined && meta.dataGranularity !== "1d") {
    throw new SourceError(`Yahoo mandó barras de ${meta.dataGranularity} en lugar de diarias`, false);
  }
  const adjusted = indicators?.adjclose?.[0]?.adjclose;
  const isTotalReturn = adjusted?.some(isPrice) ?? false;
  const levels = (isTotalReturn ? adjusted : indicators?.quote?.[0]?.close) ?? [];

  // Con la rueda abierta, la última barra es el precio de este momento y no un cierre.
  const session = meta.currentTradingPeriod?.regular;
  const isOpen = session?.end !== undefined && session.start !== undefined && nowMs / 1000 < session.end;
  const byDate = new Map<string, number>();
  const dayOf = (ts: number) => new Date((ts + (meta.gmtoffset ?? 0)) * 1000).toISOString().slice(0, 10);
  timestamp.forEach((ts, i) => {
    const value = levels[i];
    if (!isPrice(value) || (isOpen && ts >= session!.start!)) return;
    byDate.set(dayOf(ts), compact(value));
  });
  if (byDate.size < 2) throw new ResearchFeedError("NO_HISTORY", `Yahoo no tiene historia diaria de ${symbol}.`);
  const dates = [...byDate.keys()].sort();
  const dividends = Object.values(events?.dividends ?? {})
    .flatMap(({ amount, date }) => (isPrice(amount) && date !== undefined ? [{ date: dayOf(date), amount: compact(amount) }] : []))
    .sort((a, b) => a.date.localeCompare(b.date));
  return {
    id: `yahoo:${symbol}`,
    symbol,
    name: presetAsset(`yahoo:${symbol}`)?.name ?? meta.longName ?? meta.shortName ?? symbol,
    source: "yahoo",
    returnType: isTotalReturn ? "total_return" : "price_return",
    currency: "USD",
    dates,
    values: dates.map((d) => byDate.get(d)!),
    dividends,
    fetchedAt: new Date(nowMs).toISOString(),
    warnings: isTotalReturn ? [] : [`Yahoo no informa el precio ajustado. ${PRICE_ONLY}`],
  };
}

async function fetchYahoo(symbol: string): Promise<ResearchSeries> {
  const now = Date.now();
  try {
    return await fetchFromSource(
      yahooUrl(symbol, now),
      "Yahoo",
      yahooBreaker,
      { headers: { ...HEADERS, Accept: "application/json" }, cache: "no-store" },
      async (res) => {
        const json: unknown = await res.json();
        // Una moneda o un símbolo que no sirve no es una caída: no tiene que cortar las consultas.
        try {
          return { series: parseYahooChart(json, symbol, now) };
        } catch (err) {
          if (err instanceof ResearchFeedError) return { rejected: err };
          throw err;
        }
      },
      TIMEOUT_MS
    ).then((r) => {
      if ("rejected" in r) throw r.rejected;
      return r.series;
    });
  } catch (err) {
    if (err instanceof SourceError && err.status === 404) throw new ResearchFeedError("NOT_FOUND", `Yahoo no tiene el símbolo ${symbol}.`);
    throw err;
  }
}

// ---------------------------------------------------------------------------
// Carga
// ---------------------------------------------------------------------------

/** Con 429 Yahoo dice que se le pidió demasiado, y con 403 bloquea al servidor: en los dos casos hay que esperar. */
const isRateLimited = (err: unknown) => err instanceof SourceError && (err.status === 429 || err.status === 403);

const isFresh = (series: ResearchSeries) => Date.now() - Date.parse(series.fetchedAt) < STORED_FRESH_MS;

async function load(symbol: string): Promise<ResearchSeries> {
  const stored = await readStored(symbol);
  if (stored && isFresh(stored)) return remember(symbol, stored);
  try {
    const series = await fetchYahoo(symbol);
    await store(series);
    return remember(symbol, series);
  } catch (err) {
    if (err instanceof ResearchFeedError) throw err;
    console.warn(`[research] ${symbol}:`, err instanceof Error ? err.message : "");
    const isLimited = isRateLimited(err);
    const reason = isLimited ? "Yahoo no acepta más pedidos por ahora" : "Yahoo no responde";
    // Un dato viejo con su fecha sirve más que nada. No se recuerda: el próximo pedido vuelve a probar.
    const old = stored ?? memory.get(symbol)?.series;
    if (old) return { ...old, isStored: true, warnings: [...old.warnings, `${reason}: va lo último guardado, con precios hasta el ${formatDateAR(old.dates.at(-1)!)}.`] };
    throw new ResearchFeedError(isLimited ? "RATE_LIMITED" : "UPSTREAM_ERROR", `${symbol}: ${reason} y no hay nada guardado. Probá en unos minutos.`);
  }
}

/** Serie diaria en dólares. Lanza `ResearchFeedError` si no la hay. */
export async function loadYahooSeries(symbol: string): Promise<ResearchSeries> {
  if (!YAHOO_SYMBOL_RE.test(symbol)) throw new ResearchFeedError("INVALID_ID", "El símbolo no es válido.");
  if (symbol.endsWith(".BA")) throw nonUsd(symbol, "pesos");
  const hit = memory.get(symbol);
  if (hit && Date.now() - hit.savedAtMs < MEMORY_TTL_MS) return hit.series;
  // Dos pedidos juntos del mismo papel comparten la descarga.
  const running = pending.get(symbol);
  if (running) return running;
  const task = load(symbol).finally(() => pending.delete(symbol));
  pending.set(symbol, task);
  return task;
}
