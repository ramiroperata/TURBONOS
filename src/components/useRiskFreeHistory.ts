"use client";

import { useEffect, useSyncExternalStore } from "react";
import type { RiskFreeHistory } from "@/engine/riskFreeHistory";
import { fetchJson } from "@/lib/poller";
import type { RiskFreeHistoryResponse } from "@/types/research";

const STALE_MS = 6 * 3_600_000;
const RETRY_MS = 60_000;

interface Loaded {
  history: RiskFreeHistory | null;
  fromYear: number;
  loadedAt: number;
  hasFailed: boolean;
}

// Vive mientras la app está abierta: Investigación y Cartera comparten la misma bajada.
let loaded: Loaded = { history: null, fromYear: Infinity, loadedAt: 0, hasFailed: false };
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

export interface RiskFreeHistoryState {
  /** null: todavía no llegó, no hace falta o la fuente no responde. */
  history: RiskFreeHistory | null;
  isLoading: boolean;
}

/** Tasa a 3 meses del Tesoro de EE.UU. de cada rueda desde `fromISO`. Con null no pide nada. */
export function useRiskFreeHistory(fromISO: string | null): RiskFreeHistoryState {
  const state = useSyncExternalStore(subscribe, read, read);
  const year = fromISO === null ? null : Number(fromISO.slice(0, 4));
  const isMissing = year !== null && !(state.fromYear <= year);

  useEffect(() => {
    if (year === null) return;
    const abort = new AbortController();
    let timer: number | undefined;
    const load = async () => {
      if (loaded.fromYear <= year && Date.now() - loaded.loadedAt < STALE_MS) return;
      // Renovar lo vencido no puede achicar lo que ya se tenía.
      const from = Math.min(year, loaded.fromYear);
      try {
        const history = await fetchJson<RiskFreeHistoryResponse>(`/api/risk-free?from=${from}`, abort.signal);
        if (!abort.signal.aborted) publish({ history, fromYear: from, loadedAt: Date.now(), hasFailed: false });
      } catch {
        if (abort.signal.aborted) return;
        publish({ ...loaded, hasFailed: true });
        timer = window.setTimeout(() => void load(), RETRY_MS);
      }
    };
    void load();
    return () => {
      abort.abort();
      window.clearTimeout(timer);
    };
  }, [year]);

  return { history: isMissing ? null : state.history, isLoading: isMissing && !state.hasFailed };
}
