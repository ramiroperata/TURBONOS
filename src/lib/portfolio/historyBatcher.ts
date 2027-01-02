import { subArgSessions } from "@/lib/calendarAR";
import { FLOWS_REVISION } from "@/lib/historyFlowFixes";
import {
  MACRO_SPINE_CONFIG_KEY,
  type MacroSpineCacheEntry,
  type MarketCacheEntry,
  type PortfolioRepository,
} from "@/lib/portfolio/repository";
import { fetchJson } from "@/lib/poller";
import type { FeedKey, HistoryPayment, LastTrade, PortfolioHistoryResponse, PriceAdjustment } from "@/types/portfolio";
import type { NormalTurnover } from "@/types/equity";

/**
 * Descarga en lotes (`25` claves por pedido, concurrencia máxima `2`) con caché persistente en
 * `marketCache` invalidada automáticamente por `FLOWS_REVISION`. Elimina el tope silencioso
 * de `MAX_HISTORY_KEYS = 60` respetando el rate limit de `/api/portfolio/history` (30 rpm).
 */

export const HISTORY_BATCH_SIZE = 25;
export const HISTORY_MAX_CONCURRENCY = 2;

const PARTIAL_FRESH_MS = 60_000;

export interface HistoryLoadProgress {
  loadedKeys: number;
  totalKeys: number;
  completedBatches: number;
  totalBatches: number;
}

export interface BatchedHistoryResult {
  response: PortfolioHistoryResponse;
  fromCacheKeys: FeedKey[];
  fetchedKeys: FeedKey[];
  failedBatches: Array<{ keys: FeedKey[]; error: string }>;
  cacheWarning: string | null;
}

export interface FetchBatchedHistoryParams {
  keys: readonly FeedKey[];
  repo?: PortfolioRepository | null;
  latestSessionISO: string;
  flowsRevision?: number;
  batchSize?: number;
  maxConcurrency?: number;
  fetcher?: (url: string, signal?: AbortSignal) => Promise<PortfolioHistoryResponse>;
  signal?: AbortSignal;
  onProgress?: (progress: HistoryLoadProgress) => void;
  /** Para los tests. */
  nowMs?: number;
}

function chunk<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/** Lo guardado sin que contestaran todas las fuentes vale solo un minuto: después se vuelve a pedir. */
function isFresh(
  entry: { flowsRevision: number; lastDate: string | null; updatedAt: string; isComplete?: boolean } | null | undefined,
  expectedRevision: number,
  minFreshDateISO: string,
  nowMs: number
): boolean {
  if (!entry || entry.flowsRevision !== expectedRevision || entry.lastDate === null || entry.lastDate < minFreshDateISO) return false;
  return entry.isComplete === true || nowMs - Date.parse(entry.updatedAt) < PARTIAL_FRESH_MS;
}

function alignSeries(
  sourceDates: readonly string[],
  sourceValues: ReadonlyArray<number | null> | undefined,
  targetIndex: ReadonlyMap<string, number>,
  out: Array<number | null>
): void {
  if (!sourceValues) return;
  for (let i = 0; i < sourceDates.length; i++) {
    const idx = targetIndex.get(sourceDates[i]);
    if (idx === undefined) continue;
    const val = sourceValues[i];
    if (val !== undefined && val !== null) out[idx] = val;
  }
}

function buildEmptyResponse(updatedAt: string): PortfolioHistoryResponse {
  return {
    updatedAt,
    dates: [],
    prices: {},
    currency: {},
    payments: {},
    adjustments: [],
    lastTrades: {},
    normalTurnover: {},
    missing: [],
    fx: { mep: [], ccl: [], official: [] },
    cer: [],
    rates: { plazoFijo: [], tamar: [] },
  };
}

function mergeHistorySources(params: {
  cachedEntries: readonly MarketCacheEntry[];
  macroSpine: MacroSpineCacheEntry | null;
  batches: readonly PortfolioHistoryResponse[];
  failedKeys: readonly FeedKey[];
  updatedAt: string;
}): PortfolioHistoryResponse {
  const { cachedEntries, macroSpine, batches, failedKeys, updatedAt } = params;
  const dateSet = new Set<string>();
  if (macroSpine) {
    for (const d of macroSpine.dates) dateSet.add(d);
  }
  for (const e of cachedEntries) {
    for (const d of e.dates) dateSet.add(d);
  }
  for (const b of batches) {
    for (const d of b.dates) dateSet.add(d);
  }
  const dates = Array.from(dateSet).sort();
  if (dates.length === 0) {
    const empty = buildEmptyResponse(updatedAt);
    empty.missing = [...new Set(failedKeys)];
    return empty;
  }
  const targetIndex = new Map(dates.map((d, i) => [d, i]));
  const n = dates.length;
  const nulls = () => new Array<number | null>(n).fill(null);

  const fx: PortfolioHistoryResponse["fx"] = { mep: nulls(), ccl: nulls(), official: nulls() };
  const cer = nulls();
  const rates: PortfolioHistoryResponse["rates"] = { plazoFijo: nulls(), tamar: nulls() };

  // Primero el macro spine en caché, luego los lotes recién bajados para que el dato más nuevo prevalezca.
  if (macroSpine) {
    alignSeries(macroSpine.dates, macroSpine.fx.mep, targetIndex, fx.mep);
    alignSeries(macroSpine.dates, macroSpine.fx.ccl, targetIndex, fx.ccl);
    alignSeries(macroSpine.dates, macroSpine.fx.official, targetIndex, fx.official);
    alignSeries(macroSpine.dates, macroSpine.cer, targetIndex, cer);
    alignSeries(macroSpine.dates, macroSpine.rates.plazoFijo, targetIndex, rates.plazoFijo);
    alignSeries(macroSpine.dates, macroSpine.rates.tamar, targetIndex, rates.tamar);
  }
  for (const b of batches) {
    alignSeries(b.dates, b.fx.mep, targetIndex, fx.mep);
    alignSeries(b.dates, b.fx.ccl, targetIndex, fx.ccl);
    alignSeries(b.dates, b.fx.official, targetIndex, fx.official);
    alignSeries(b.dates, b.cer, targetIndex, cer);
    alignSeries(b.dates, b.rates.plazoFijo, targetIndex, rates.plazoFijo);
    alignSeries(b.dates, b.rates.tamar, targetIndex, rates.tamar);
  }

  const prices: Record<string, Array<number | null>> = {};
  const currency: PortfolioHistoryResponse["currency"] = {};
  const payments: Record<string, HistoryPayment[]> = {};
  const lastTrades: Record<string, LastTrade> = {};
  const normalTurnover: Record<string, NormalTurnover> = {};
  const adjustmentMap = new Map<string, PriceAdjustment>();
  const missingSet = new Set<string>(failedKeys);

  const addAdjustment = (adj: PriceAdjustment) => {
    adjustmentMap.set(`${adj.key}|${adj.date}|${adj.factor}`, adj);
  };

  for (const e of cachedEntries) {
    const aligned = nulls();
    alignSeries(e.dates, e.prices, targetIndex, aligned);
    prices[e.feedKey] = aligned;
    currency[e.feedKey] = e.currency;
    payments[e.feedKey] = [...e.payments];
    for (const adj of e.adjustments) addAdjustment(adj);
    if (e.lastTrade) lastTrades[e.feedKey] = e.lastTrade;
    if (e.normalTurnover) normalTurnover[e.feedKey] = e.normalTurnover;
  }

  for (const b of batches) {
    for (const key of b.missing) missingSet.add(key);
    for (const adj of b.adjustments) addAdjustment(adj);
    for (const [key, series] of Object.entries(b.prices)) {
      const aligned = nulls();
      alignSeries(b.dates, series, targetIndex, aligned);
      prices[key] = aligned;
      missingSet.delete(key);
      if (b.currency[key]) currency[key] = b.currency[key];
      payments[key] = b.payments[key] ?? [];
      if (b.lastTrades[key]) lastTrades[key] = b.lastTrades[key];
    }
    // Una ON en pesos no tiene historia de precios guardada, pero sí lo que opera.
    Object.assign(normalTurnover, b.normalTurnover);
  }

  return {
    updatedAt,
    dates,
    prices,
    currency,
    payments,
    adjustments: Array.from(adjustmentMap.values()).sort(
      (a, b) => a.date.localeCompare(b.date) || a.key.localeCompare(b.key)
    ),
    lastTrades,
    normalTurnover,
    missing: Array.from(missingSet).sort(),
    fx,
    cer,
    rates,
  };
}

export async function fetchBatchedPortfolioHistory(
  params: FetchBatchedHistoryParams
): Promise<BatchedHistoryResult> {
  const {
    repo = null,
    latestSessionISO,
    flowsRevision = FLOWS_REVISION,
    batchSize = HISTORY_BATCH_SIZE,
    maxConcurrency = HISTORY_MAX_CONCURRENCY,
    fetcher = (url, signal) => fetchJson<PortfolioHistoryResponse>(url, signal ?? new AbortController().signal),
    signal,
    onProgress,
    nowMs = Date.now(),
  } = params;

  const uniqueKeys = [...new Set(params.keys)].sort();
  const minFreshDateISO = subArgSessions(latestSessionISO, 1);
  let cacheWarning: string | null = null;

  let cachedMap: Record<string, MarketCacheEntry> = {};
  let macroSpine: MacroSpineCacheEntry | null = null;
  if (repo) {
    try {
      [cachedMap, macroSpine] = await Promise.all([
        uniqueKeys.length > 0 ? repo.getMarketCache(uniqueKeys) : Promise.resolve({}),
        repo.getMeta<MacroSpineCacheEntry>(MACRO_SPINE_CONFIG_KEY),
      ]);
    } catch (err) {
      cacheWarning = err instanceof Error ? err.message : String(err);
    }
  }

  const macroFresh = isFresh(macroSpine, flowsRevision, minFreshDateISO, nowMs);
  const fromCacheEntries: MarketCacheEntry[] = [];
  const fromCacheKeys: FeedKey[] = [];
  const missingKeys: FeedKey[] = [];

  for (const key of uniqueKeys) {
    const entry = cachedMap[key];
    if (isFresh(entry, flowsRevision, minFreshDateISO, nowMs)) {
      fromCacheEntries.push(entry);
      fromCacheKeys.push(key);
    } else {
      missingKeys.push(key);
    }
  }

  // Todo servido desde caché sin salir a la red.
  if (missingKeys.length === 0 && macroFresh) {
    onProgress?.({
      loadedKeys: uniqueKeys.length,
      totalKeys: uniqueKeys.length,
      completedBatches: 0,
      totalBatches: 0,
    });
    const response = mergeHistorySources({
      cachedEntries: fromCacheEntries,
      macroSpine,
      batches: [],
      failedKeys: [],
      updatedAt: macroSpine!.updatedAt,
    });
    const isPartial = [macroSpine!, ...fromCacheEntries].some((e) => e.isComplete !== true);
    return {
      response: isPartial ? { ...response, isPartial } : response,
      fromCacheKeys,
      fetchedKeys: [],
      failedBatches: [],
      cacheWarning,
    };
  }

  // Si no hay claves faltantes pero falta el macro spine, hacemos 1 pedido liviano para el eje macro.
  const batchesToFetch: FeedKey[][] =
    missingKeys.length > 0 ? chunk(missingKeys, Math.max(1, batchSize)) : [[]];

  const batchResponses: PortfolioHistoryResponse[] = [];
  const failedBatches: Array<{ keys: FeedKey[]; error: string }> = [];
  const fetchedKeys: FeedKey[] = [];
  const failedKeys: FeedKey[] = [];
  let loadedKeys = fromCacheKeys.length;
  let completedBatches = 0;

  let nextIdx = 0;
  const workerCount = Math.min(Math.max(1, maxConcurrency), batchesToFetch.length);
  const runWorker = async (): Promise<void> => {
    while (nextIdx < batchesToFetch.length) {
      const idx = nextIdx++;
      const batchKeys = batchesToFetch[idx];
      const url = `/api/portfolio/history?keys=${batchKeys.map(encodeURIComponent).join(",")}`;
      try {
        const data = await fetcher(url, signal);
        batchResponses.push(data);
        for (const k of batchKeys) {
          if (data.prices[k]) fetchedKeys.push(k);
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        failedBatches.push({ keys: batchKeys, error: message });
        failedKeys.push(...batchKeys);
      } finally {
        loadedKeys += batchKeys.length;
        completedBatches += 1;
        onProgress?.({
          loadedKeys: Math.min(loadedKeys, uniqueKeys.length),
          totalKeys: uniqueKeys.length,
          completedBatches,
          totalBatches: batchesToFetch.length,
        });
      }
    }
  };
  await Promise.all(Array.from({ length: workerCount }, () => runWorker()));

  const updatedAt = batchResponses[0]?.updatedAt ?? macroSpine?.updatedAt ?? new Date().toISOString();
  // Si ahora falta una fuente, el dólar, el CER y las tasas que ya se tenían siguen valiendo: lo nuevo los pisa.
  const isComplete = failedBatches.length === 0 && batchResponses.every((b) => !b.isPartial);
  const isSpineUsable = macroFresh || (!isComplete && macroSpine?.flowsRevision === flowsRevision);
  const merged = mergeHistorySources({
    cachedEntries: fromCacheEntries,
    macroSpine: isSpineUsable ? macroSpine : null,
    batches: batchResponses,
    failedKeys,
    updatedAt,
  });

  // Guardar entradas nuevas en IndexedDB sin bloquear la respuesta si falla la cuota.
  if (repo && batchResponses.length > 0) {
    try {
      const entriesToSave: MarketCacheEntry[] = [];
      for (const b of batchResponses) {
        const lastDate = b.dates.at(-1) ?? null;
        for (const [rawKey, series] of Object.entries(b.prices)) {
          const feedKey = rawKey as FeedKey;
          entriesToSave.push({
            feedKey,
            flowsRevision,
            updatedAt: b.updatedAt,
            lastDate,
            dates: b.dates,
            prices: series,
            currency: b.currency[rawKey] ?? "ARS",
            payments: b.payments[rawKey] ?? [],
            adjustments: b.adjustments.filter((a) => a.key === feedKey),
            lastTrade: b.lastTrades[rawKey] ?? null,
            normalTurnover: b.normalTurnover?.[rawKey] ?? null,
            isComplete: !b.isPartial,
          });
        }
      }
      if (entriesToSave.length > 0) await repo.putMarketCache(entriesToSave);
      if (merged.dates.length > 0) {
        const nextSpine: MacroSpineCacheEntry = {
          flowsRevision,
          updatedAt: merged.updatedAt,
          lastDate: merged.dates.at(-1) ?? null,
          dates: merged.dates,
          fx: merged.fx,
          cer: merged.cer,
          rates: merged.rates,
          // Con el eje completo ya guardado, un lote incompleto no lo empeora.
          isComplete: batchResponses.some((b) => !b.isPartial) || (macroFresh && macroSpine?.isComplete === true),
        };
        await repo.setMeta(MACRO_SPINE_CONFIG_KEY, nextSpine);
      }
    } catch (err) {
      cacheWarning = err instanceof Error ? err.message : String(err);
    }
  }

  return {
    response: isComplete && fromCacheEntries.every((e) => e.isComplete === true) ? merged : { ...merged, isPartial: true },
    fromCacheKeys,
    fetchedKeys,
    failedBatches,
    cacheWarning,
  };
}
