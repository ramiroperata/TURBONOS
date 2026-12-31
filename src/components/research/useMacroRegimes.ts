"use client";

import { useCallback, useEffect, useState } from "react";
import type { MacroRegimesApiResponse } from "@/types/macroRegimes";

export type MacroRegimesStatus = "loading" | "ready" | "error";

export interface MacroRegimesState {
  data: MacroRegimesApiResponse | null;
  status: MacroRegimesStatus;
  refresh: () => void;
}

const CACHE_TTL_MS = 30 * 60 * 1000;
let memoryCache: { at: number; data: MacroRegimesApiResponse } | null = null;

/**
 * Consulta `/api/research/regimes` recién cuando se monta la solapa Regímenes.
 * Mantiene caché en memoria de 30 minutos y evita `setState` sincrónico en el efecto.
 */
export function useMacroRegimes(): MacroRegimesState {
  const [reloadTick, setReloadTick] = useState(0);
  const [result, setResult] = useState<{
    tick: number;
    data: MacroRegimesApiResponse | null;
    status: MacroRegimesStatus;
  }>({ tick: -1, data: null, status: "loading" });

  const refresh = useCallback(() => {
    memoryCache = null;
    setReloadTick((v) => v + 1);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    const fresh =
      reloadTick === 0 && memoryCache && Date.now() - memoryCache.at < CACHE_TTL_MS
        ? memoryCache.data
        : null;

    const load = fresh
      ? Promise.resolve(fresh)
      : fetch("/api/research/regimes", { signal: controller.signal }).then(async (res) => {
          const body = (await res.json()) as MacroRegimesApiResponse;
          if (!res.ok && !body?.us && !body?.ar) throw new Error(`HTTP ${res.status}`);
          if (body.us.months.length > 0 || body.ar.months.length > 0) {
            memoryCache = { at: Date.now(), data: body };
          }
          return body;
        });

    load
      .then((data) => {
        if (controller.signal.aborted) return;
        setResult({ tick: reloadTick, data, status: "ready" });
      })
      .catch(() => {
        if (controller.signal.aborted) return;
        setResult((prev) => ({ tick: reloadTick, data: prev.data, status: "error" }));
      });

    return () => controller.abort();
  }, [reloadTick]);

  return {
    data: result.data,
    status: result.tick === reloadTick ? result.status : "loading",
    refresh,
  };
}
