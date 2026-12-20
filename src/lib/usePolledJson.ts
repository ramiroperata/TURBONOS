"use client";

import { useCallback, useEffect, useRef } from "react";
import { createPoller, fetchJson, type Poller } from "@/lib/poller";

interface UsePolledJsonOptions<T> {
  /** null = una sola consulta al montar. */
  intervalMs: number | null;
  onData: (data: T) => void;
  onError?: (err: unknown) => void;
  onSettled?: () => void;
  init?: RequestInit;
}

/**
 * Consulta JSON periódica con orden garantizado (ver createPoller).
 * Los callbacks se leen por ref: cambiarlos no reinicia el polling.
 */
export function usePolledJson<T>(
  url: string,
  { intervalMs, onData, onError, onSettled, init }: UsePolledJsonOptions<T>
): { refresh: () => Promise<void> } {
  const cbRef = useRef({ onData, onError, onSettled, init });
  useEffect(() => {
    cbRef.current = { onData, onError, onSettled, init };
  });
  const pollerRef = useRef<Poller | null>(null);

  useEffect(() => {
    const poller = createPoller<T>({
      fetcher: (signal) => fetchJson<T>(url, signal, cbRef.current.init),
      onData: (d) => cbRef.current.onData(d),
      onError: (e) => cbRef.current.onError?.(e),
      onSettled: () => cbRef.current.onSettled?.(),
      intervalMs,
      isVisible: () => document.visibilityState !== "hidden",
    });
    pollerRef.current = poller;
    poller.start();
    const onVis = () => poller.onVisibilityChange();
    document.addEventListener("visibilitychange", onVis);
    return () => {
      document.removeEventListener("visibilitychange", onVis);
      poller.stop();
      if (pollerRef.current === poller) pollerRef.current = null;
    };
  }, [url, intervalMs]);

  const refresh = useCallback(
    () => pollerRef.current?.refresh() ?? Promise.resolve(),
    []
  );
  return { refresh };
}
