"use client";

import { useCallback, useEffect, useMemo, useSyncExternalStore } from "react";
import { fetchJson, HttpError } from "@/lib/poller";
import {
  MAX_RESEARCH_ASSETS,
  type ResearchAssetId,
  type ResearchHistoryFailure,
  type ResearchHistoryResponse,
  type ResearchRiskFreeInfo,
  type ResearchSeries,
} from "@/types/research";

/** Se espera a que se termine de elegir antes de pedir. */
const DEBOUNCE_MS = 300;
const STALE_MS = 60 * 60_000;

interface Loaded {
  series: Readonly<Record<string, ResearchSeries>>;
  failed: Readonly<Record<string, ResearchHistoryFailure>>;
  loadedAt: Readonly<Record<string, number>>;
  riskFree: ResearchRiskFreeInfo | null;
  /** Falló el pedido entero, no un activo. */
  error: string | null;
}

// Vive mientras la app está abierta: salir de la vista y volver no pide todo de nuevo.
let loaded: Loaded = { series: {}, failed: {}, loadedAt: {}, riskFree: null, error: null };
const listeners = new Set<() => void>();
const publish = (next: Loaded) => {
  loaded = next;
  listeners.forEach((l) => l());
};
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};
const read = () => loaded;

const omit = <T,>(from: Readonly<Record<string, T>>, ids: readonly string[]) => Object.fromEntries(Object.entries(from).filter(([id]) => !ids.includes(id)));

function merge(ids: readonly string[], data: ResearchHistoryResponse) {
  const now = Date.now();
  publish({
    series: { ...omit(loaded.series, ids), ...Object.fromEntries(data.series.map((s) => [s.id, s])) },
    failed: { ...omit(loaded.failed, ids), ...Object.fromEntries(data.failed.map((f) => [f.id, f])) },
    loadedAt: { ...loaded.loadedAt, ...Object.fromEntries(ids.map((id) => [id, now])) },
    riskFree: data.riskFree ?? loaded.riskFree,
    error: null,
  });
}

function chunkIds(ids: readonly string[], size: number): string[][] {
  const chunks: string[][] = [];
  for (let i = 0; i < ids.length; i += size) chunks.push(ids.slice(i, i + size));
  return chunks;
}

const messageOf = (err: unknown) =>
  err instanceof HttpError && err.status === 429
    ? "Se hicieron demasiadas consultas. Probá en un minuto."
    : "No se pudo bajar la historia de precios. Revisá la conexión y reintentá.";

export interface ResearchHistoryState extends Loaded {
  isLoading: boolean;
  /** Vuelve a pedir lo que falló. */
  retry: () => void;
}

/** La historia de los activos pedidos. Baja solo lo que falta, en lotes de hasta MAX_RESEARCH_ASSETS. */
export function useResearchHistory(ids: readonly ResearchAssetId[]): ResearchHistoryState {
  const state = useSyncExternalStore(subscribe, read, read);
  const missing = ids.filter((id) => !state.series[id] && !state.failed[id]);
  const wanted = JSON.stringify([...ids].sort());
  const { error } = state;
  const isPending = missing.length > 0;

  useEffect(() => {
    if (error) return;
    const now = Date.now();
    const pending = (JSON.parse(wanted) as string[]).filter((id) => !(now - (loaded.loadedAt[id] ?? 0) < STALE_MS));
    if (pending.length === 0) return;
    const abort = new AbortController();
    const timer = window.setTimeout(() => {
      void (async () => {
        for (const chunk of chunkIds(pending, MAX_RESEARCH_ASSETS)) {
          if (abort.signal.aborted) return;
          try {
            const data = await fetchJson<ResearchHistoryResponse>(
              `/api/research/history?ids=${chunk.map(encodeURIComponent).join(",")}`,
              abort.signal
            );
            if (!abort.signal.aborted) merge(chunk, data);
          } catch (err: unknown) {
            if (!abort.signal.aborted) publish({ ...loaded, error: messageOf(err) });
            return;
          }
        }
      })();
    }, DEBOUNCE_MS);
    return () => {
      window.clearTimeout(timer);
      abort.abort();
    };
  }, [wanted, error, isPending]);

  const retry = useCallback(() => {
    const failedIds = Object.keys(loaded.failed);
    publish({ ...loaded, failed: {}, loadedAt: omit(loaded.loadedAt, failedIds), error: null });
  }, []);

  return useMemo(() => ({ ...state, isLoading: isPending && error === null, retry }), [state, isPending, error, retry]);
}
