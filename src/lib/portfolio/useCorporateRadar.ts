"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import type { CorporateRadarResponse } from "@/types/corporateRadar";
import type { BookHolding } from "@/types/portfolio";

export type CorporateRadarLoadStatus = "idle" | "loading" | "ready" | "error";

export interface CorporateRadarState {
  data: CorporateRadarResponse | null;
  status: CorporateRadarLoadStatus;
  hasHoldings: boolean;
  refresh: () => void;
}

const CACHE_TTL_MS = 15 * 60 * 1000;
const MAX_TICKERS_PER_CLASS = 30;

interface CacheEntry {
  at: number;
  data: CorporateRadarResponse;
}

const memoryCache = new Map<string, CacheEntry>();

function sortedTopSymbols(holdings: readonly BookHolding[], holdingClass: "stock" | "cedear" | "on"): string[] {
  const valueBySymbol = new Map<string, number>();
  for (const h of holdings) {
    if (h.holdingClass !== holdingClass) continue;
    if (!(h.quantity > 0 || h.valueArs > 0)) continue;
    const symbol = h.symbol.trim().toUpperCase();
    if (!symbol) continue;
    valueBySymbol.set(symbol, (valueBySymbol.get(symbol) ?? 0) + Math.max(0, h.valueArs));
  }
  return [...valueBySymbol.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, MAX_TICKERS_PER_CLASS)
    .map(([symbol]) => symbol);
}

/**
 * Consulta `/api/portfolio/corporate-radar` solo con los tickers de acciones, CEDEARs y ONs de la cartera,
 * ordenados de mayor a menor peso. Nunca envía cantidades ni costos.
 */
export function useCorporateRadar(holdings: readonly BookHolding[]): CorporateRadarState {
  const { stocks, cedears, ons, requestKey, queryString } = useMemo(() => {
    const s = sortedTopSymbols(holdings, "stock");
    const c = sortedTopSymbols(holdings, "cedear");
    const o = sortedTopSymbols(holdings, "on");
    const key = `s:${s.join(",")}|c:${c.join(",")}|o:${o.join(",")}`;
    const params = new URLSearchParams();
    if (s.length > 0) params.set("stocks", s.join(","));
    if (c.length > 0) params.set("cedears", c.join(","));
    if (o.length > 0) params.set("ons", o.join(","));
    return { stocks: s, cedears: c, ons: o, requestKey: key, queryString: params.toString() };
  }, [holdings]);

  const hasHoldings = stocks.length > 0 || cedears.length > 0 || ons.length > 0;
  const [reloadTick, setReloadTick] = useState(0);
  const [result, setResult] = useState<{
    key: string;
    tick: number;
    data: CorporateRadarResponse | null;
    status: CorporateRadarLoadStatus;
  }>({ key: "", tick: -1, data: null, status: "idle" });

  const refresh = useCallback(() => {
    memoryCache.delete(requestKey);
    setReloadTick((v) => v + 1);
  }, [requestKey]);

  useEffect(() => {
    if (!hasHoldings) return;

    const controller = new AbortController();
    const cached = reloadTick === 0 ? memoryCache.get(requestKey) : undefined;
    const fresh = cached && Date.now() - cached.at < CACHE_TTL_MS ? cached.data : null;

    const load = fresh
      ? Promise.resolve(fresh)
      : fetch(`/api/portfolio/corporate-radar?${queryString}`, { signal: controller.signal }).then(
          async (res) => {
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            const data = (await res.json()) as CorporateRadarResponse;
            memoryCache.set(requestKey, { at: Date.now(), data });
            return data;
          }
        );

    load
      .then((data) => {
        if (controller.signal.aborted) return;
        setResult({ key: requestKey, tick: reloadTick, data, status: "ready" });
      })
      .catch(() => {
        if (controller.signal.aborted) return;
        setResult((prev) => ({
          key: requestKey,
          tick: reloadTick,
          data: prev.key === requestKey ? prev.data : null,
          status: "error",
        }));
      });

    return () => controller.abort();
  }, [hasHoldings, queryString, reloadTick, requestKey]);

  if (!hasHoldings) {
    return { data: null, status: "idle", hasHoldings: false, refresh };
  }

  const matches = result.key === requestKey && result.tick === reloadTick;
  return {
    data: result.key === requestKey ? result.data : null,
    status: matches ? result.status : "loading",
    hasHoldings: true,
    refresh,
  };
}
