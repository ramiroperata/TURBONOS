"use client";

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { HistoryState } from "@/components/portfolio/context";
import { buildReturnPanel, type ReturnPanel } from "@/engine/portfolio/returnPanel";
import { getLatestSessionISO } from "@/lib/calendarAR";
import { createPoller, fetchJson } from "@/lib/poller";
import {
  fetchBatchedPortfolioHistory,
  type BatchedHistoryResult,
  type HistoryLoadProgress,
} from "@/lib/portfolio/historyBatcher";
import { getDefaultPortfolioRepository } from "@/lib/portfolio/repository";
import { mergeSplits, parseSplits, readRawSplits, rememberSplits } from "@/lib/portfolio/splitsStorage";
import { subscribeStorage } from "@/lib/storage";
import type { AssetQuote, FeedKey, FundQuote, PortfolioQuotesResponse } from "@/types/portfolio";

export interface PortfolioMarket {
  /** Cómo está el pedido de cotizaciones: sin ellas, una acción o un CEDEAR no tiene precio. */
  quotesStatus: HistoryState["status"];
  quotes: Record<string, AssetQuote>;
  funds: Record<string, FundQuote>;
  universe: PortfolioQuotesResponse["universe"];
  history: HistoryState;
}

const QUOTES_INTERVAL_MS = 60_000;
const HISTORY_INTERVAL_MS = 30 * 60_000;
const getServerNull = () => null;
const NO_KEYS: FeedKey[] = [];
const RETRY_MS = [3_000, 10_000, 30_000] as const;
/** El servidor guarda un minuto una respuesta incompleta: antes de eso daría lo mismo. */
const PARTIAL_RETRY_MS = 2 * 60_000;
const NOTHING_YET: Pick<PortfolioQuotesResponse, "quotes" | "funds" | "universe"> = {
  quotes: {},
  funds: {},
  universe: { stocks: [], cedears: [] },
};

/** El mismo conjunto da siempre el mismo texto: cambiar el orden no vuelve a pedir. */
const canonical = (values: readonly string[]) => JSON.stringify([...new Set(values)].sort());
const listOf = (text: string) => JSON.parse(text) as string[];
const inQuery = (values: readonly string[]) => values.map(encodeURIComponent).join(",");

/** `usePolledJson` con apagado: con `url` en null no pide nada. */
function usePolledWhen<T>(url: string | null, intervalMs: number, onData: (data: T, url: string) => void, onError?: (url: string) => void) {
  const callbacks = useRef({ onData, onError });
  useEffect(() => {
    callbacks.current = { onData, onError };
  });
  useEffect(() => {
    if (url === null) return;
    const poller = createPoller<T>({
      fetcher: (signal) => fetchJson<T>(url, signal),
      onData: (data) => callbacks.current.onData(data, url),
      onError: () => callbacks.current.onError?.(url),
      intervalMs,
      retryMs: RETRY_MS,
      isVisible: () => document.visibilityState !== "hidden",
    });
    const onVisibility = () => poller.onVisibilityChange();
    poller.start();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      poller.stop();
    };
  }, [url, intervalMs]);
}

/**
 * Precios de la Cartera: cotizaciones cada minuto e historia en lotes con caché local cada media hora.
 * Mientras llega la historia de un activo nuevo se sigue viendo la anterior. Con las listas vacías trae
 * igual los papeles que cotizan.
 */
export function usePortfolioMarket(params: { symbols: string[]; funds: string[]; keys: FeedKey[]; enabled: boolean }): PortfolioMarket {
  const { enabled } = params;
  const symbols = canonical(params.symbols);
  const funds = canonical(params.funds);
  const keys = canonical(params.keys);

  const [market, setMarket] = useState<PortfolioQuotesResponse | null>(null);
  const quotesUrl = useMemo(() => {
    const query = [
      ["symbols", inQuery(listOf(symbols))],
      ["funds", inQuery(listOf(funds))],
    ].flatMap(([name, value]) => (value ? [`${name}=${value}`] : []));
    return `/api/portfolio/quotes${query.length > 0 ? `?${query.join("&")}` : ""}`;
  }, [symbols, funds]);
  const [quotesFailed, setQuotesFailed] = useState(false);
  const onQuotes = useCallback((data: PortfolioQuotesResponse) => {
    setMarket(data);
    setQuotesFailed(false);
  }, []);
  usePolledWhen<PortfolioQuotesResponse>(enabled ? quotesUrl : null, QUOTES_INTERVAL_MS, onQuotes, () => setQuotesFailed(true));

  const [loaded, setLoaded] = useState<{ keysKey: string; panel: ReturnPanel; keys: ReadonlySet<string>; failed: FeedKey[]; isPartial: boolean } | null>(null);
  const [failedKey, setFailedKey] = useState<string | null>(null);
  const [progress, setProgress] = useState<HistoryLoadProgress | null>(null);
  const historyKeysKey = useMemo(() => {
    const wanted = listOf(keys) as FeedKey[];
    // Si salió un activo, lo que ya llegó alcanza.
    if (loaded && wanted.every((k) => loaded.keys.has(k))) return loaded.keysKey;
    return keys;
  }, [keys, loaded]);

  useEffect(() => {
    if (!enabled) return;
    const wanted = listOf(historyKeysKey) as FeedKey[];
    const poller = createPoller<BatchedHistoryResult>({
      fetcher: async (signal) => {
        const result = await fetchBatchedPortfolioHistory({
          keys: wanted,
          repo: getDefaultPortfolioRepository(),
          latestSessionISO: getLatestSessionISO(new Date()),
          signal,
          onProgress: setProgress,
        });
        // Si fallaron todos los lotes y no hubo datos útiles, propaga error al poller para reintentar.
        if (result.failedBatches.length > 0 && result.response.dates.length === 0) {
          throw new Error(result.failedBatches[0].error);
        }
        return result;
      },
      onData: (result) => {
        const data = result.response;
        setLoaded({
          keysKey: historyKeysKey,
          panel: buildReturnPanel(data),
          keys: new Set([...Object.keys(data.prices), ...data.missing]),
          failed: result.failedBatches.flatMap((b) => b.keys),
          isPartial: data.isPartial === true,
        });
        setFailedKey(null);
        setProgress(null);
        rememberSplits(data);
      },
      onError: () => {
        setFailedKey(historyKeysKey);
        setProgress(null);
      },
      intervalMs: HISTORY_INTERVAL_MS,
      retryMs: RETRY_MS,
      incomplete: { is: (result) => result.response.isPartial === true, retryMs: PARTIAL_RETRY_MS },
      isVisible: () => document.visibilityState !== "hidden",
    });
    const onVisibility = () => poller.onVisibilityChange();
    poller.start();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      poller.stop();
    };
  }, [enabled, historyKeysKey]);

  const status = loaded?.keysKey === historyKeysKey ? "ready" : failedKey === historyKeysKey ? "error" : "loading";
  const panel = loaded?.panel ?? null;
  const rawSplits = useSyncExternalStore(subscribeStorage, readRawSplits, getServerNull);
  const splits = useMemo(() => {
    const saved = parseSplits(rawSplits);
    return panel ? mergeSplits(saved, panel.history) : saved;
  }, [rawSplits, panel]);
  const failedKeys = status === "error" ? (listOf(historyKeysKey) as FeedKey[]) : (loaded?.failed ?? NO_KEYS);
  const isPartial = loaded?.isPartial ?? false;
  const failedText = canonical(failedKeys);
  const history = useMemo<HistoryState>(
    () => ({ status, panel, splits, progress, failedKeys: listOf(failedText) as FeedKey[], isPartial }),
    [status, panel, splits, progress, failedText, isPartial]
  );
  const { quotes, funds: fundQuotes, universe } = market ?? NOTHING_YET;
  const quotesStatus = quotesFailed ? "error" : market ? "ready" : "loading";
  return { quotesStatus, quotes, funds: fundQuotes, universe, history };
}
