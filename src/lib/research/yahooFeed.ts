/**
 * Precios diarios en dólares de papeles que cotizan afuera: Yahoo Finance, con Stooq de respaldo. Solo
 * servidor. El símbolo se valida antes de armar la dirección, así que el pedido nunca sale de esos dos sitios.
 *
 * Dos diferencias con lo que uno esperaría de estas fuentes:
 * - A Yahoo se le piden fechas (`period1` y `period2`) y no `range=max`: con `range=max` contesta barras
 *   mensuales aunque se pidan diarias. Si igual no llegan diarias, la serie se rechaza.
 * - Stooq pide una clave desde marzo de 2026 (`STOOQ_API_KEY`). Sin ella contesta una página en lugar del
 *   archivo, y el respaldo queda como no disponible.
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
const YAHOO_KV_TTL_SEC = 18 * 3600;
const STOOQ_KV_TTL_SEC = 2 * 3600;
/** v2: la serie trae también los dividendos. */
const KV_PREFIX = "turbonos:research:v2";
/** Lo que Stooq llama `.us`: hasta cinco letras y, si hace falta, la clase (BRK-B). */
const STOOQ_SYMBOL = /^[A-Z]{1,5}(?:-[A-Z])?$/;
const HEADERS = { "User-Agent": "Mozilla/5.0 (compatible; TURBONOS/1.0)" };
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

const PRICE_ONLY = "Sin dividendos: solo la variación del precio.";

interface Cached {
  series: ResearchSeries;
  savedAtMs: number;
}

const memory = new Map<string, Cached>();
const pending = new Map<string, Promise<ResearchSeries>>();
const yahooBreaker = new SourceBreaker();
const stooqBreaker = new SourceBreaker();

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
async function readStored(source: "yahoo" | "stooq", symbol: string): Promise<ResearchSeries | null> {
  const kv = getKvConfig();
  if (!kv) return null;
  try {
    const raw = await kvCommand(kv, ["GET", `${KV_PREFIX}:${source}:${symbol}`]);
    const parsed: unknown = typeof raw === "string" ? JSON.parse(raw) : null;
    return isSeries(parsed, symbol) ? parsed : null;
  } catch (err) {
    console.warn("[research] No se pudo leer la base:", String(err));
    return null;
  }
}

async function store(source: "yahoo" | "stooq", series: ResearchSeries, ttlSec: number): Promise<void> {
  const kv = getKvConfig();
  if (!kv) return;
  try {
    await kvCommand(kv, ["SET", `${KV_PREFIX}:${source}:${series.symbol}`, JSON.stringify(series), "EX", String(ttlSec)]);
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
// Stooq
// ---------------------------------------------------------------------------

function stooqUrl(symbol: string): string {
  const params = new URLSearchParams({ s: `${symbol.toLowerCase()}.us`, i: "d" });
  const key = process.env.STOOQ_API_KEY?.trim();
  if (key) params.set("apikey", key);
  return `https://stooq.com/q/d/l/?${params}`;
}

/** Contesta 200 también cuando falta la clave o se pasó el cupo: solo vale si empieza con el encabezado. */
export function parseStooqCsv(csv: string, symbol: string, nowMs: number): ResearchSeries {
  const [header = "", ...lines] = csv.trim().split(/\r?\n/);
  const columns = header.split(",").map((c) => c.trim());
  const [dateAt, closeAt] = [columns.indexOf("Date"), columns.indexOf("Close")];
  if (dateAt < 0 || closeAt < 0) throw new SourceError("Stooq no mandó el archivo de precios", true);
  const today = new Date(nowMs).toISOString().slice(0, 10);
  const byDate = new Map<string, number>();
  for (const line of lines) {
    const cells = line.split(",");
    const date = cells[dateAt] ?? "";
    const close = Number(cells[closeAt]);
    // La barra de hoy puede ser de una rueda que todavía no cerró.
    if (ISO_DATE.test(date) && date >= HISTORY_FROM && date < today && isPrice(close)) byDate.set(date, compact(close));
  }
  if (byDate.size < 2) throw new ResearchFeedError("NO_HISTORY", `Stooq no tiene historia de ${symbol}.`);
  const dates = [...byDate.keys()].sort();
  return {
    id: `yahoo:${symbol}`,
    symbol,
    name: presetAsset(`yahoo:${symbol}`)?.name ?? symbol,
    source: "stooq_fallback",
    returnType: "price_return",
    currency: "USD",
    dates,
    values: dates.map((d) => byDate.get(d)!),
    fetchedAt: new Date(nowMs).toISOString(),
    warnings: [`Yahoo no respondió: precios de Stooq. ${PRICE_ONLY}`],
  };
}

async function loadStooq(symbol: string): Promise<ResearchSeries> {
  const stored = await readStored("stooq", symbol);
  if (stored) return stored;
  const now = Date.now();
  const series = await fetchFromSource(
    stooqUrl(symbol),
    "Stooq",
    stooqBreaker,
    { headers: HEADERS, cache: "no-store" },
    async (res) => parseStooqCsv(await res.text(), symbol, now),
    TIMEOUT_MS
  );
  await store("stooq", series, STOOQ_KV_TTL_SEC);
  return series;
}

// ---------------------------------------------------------------------------
// Carga
// ---------------------------------------------------------------------------

/** Demoras, bloqueos y caídas: lo que justifica probar otra fuente. */
const isBlocked = (err: unknown) => err instanceof SourceError && (err.isOutage || err.status === 403);

async function load(symbol: string): Promise<ResearchSeries> {
  const stored = await readStored("yahoo", symbol);
  if (stored) return remember(symbol, stored);
  try {
    const series = await fetchYahoo(symbol);
    await store("yahoo", series, YAHOO_KV_TTL_SEC);
    return remember(symbol, series);
  } catch (err) {
    if (err instanceof ResearchFeedError) throw err;
    if (isBlocked(err) && STOOQ_SYMBOL.test(symbol)) {
      try {
        return remember(symbol, await loadStooq(symbol));
      } catch (fallbackErr) {
        console.warn("[research] Stooq tampoco respondió:", fallbackErr instanceof Error ? fallbackErr.message : "");
      }
    }
    // Un dato viejo con su fecha sirve más que nada.
    const old = memory.get(symbol)?.series;
    if (old) return { ...old, warnings: [...old.warnings, `Las fuentes no responden: va lo último que se bajó, hasta el ${formatDateAR(old.dates.at(-1)!)}.`] };
    throw new ResearchFeedError("SOURCE_UNAVAILABLE", `${symbol}: ni Yahoo ni el respaldo respondieron. Probá en unos minutos.`);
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
