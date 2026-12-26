"use client";

import { useCallback, useMemo, useSyncExternalStore } from "react";
import { mergeEquityHistories } from "@/lib/equity/mergeHistory";
import { createSharedResource, type ResourceState, type SharedResource } from "@/lib/equity/sharedResource";
import { fetchJson } from "@/lib/poller";
import type { EquityHistoryResponse, EquityList, EquityPanelResponse } from "@/types/equity";
import type { FeedKey } from "@/types/portfolio";

export interface EquityMarket {
  panel: EquityPanelResponse | null;
  /** `error`: el último pedido falló. Si hay `panel`, es el anterior. */
  panelStatus: "loading" | "ready" | "error";
  history: EquityHistoryResponse | null;
  /** `partial`: faltan papeles por llegar. */
  historyStatus: "loading" | "partial" | "ready" | "error";
  refresh: () => void;
}

const PANEL_INTERVAL_MS = 30_000;
const HISTORY_INTERVAL_MS = 30 * 60_000;
const RETRY_MS = [3_000, 10_000, 30_000] as const;
const INCOMPLETE_RETRY_MS = 90_000;

/** Lo que ya llegó y sigue vigente no se vuelve a bajar: la historia pesa y cambia una vez por rueda. */
function loadHistory(urlOf: (part: number) => string) {
  const kept = new Map<number, { data: EquityHistoryResponse; at: number }>();
  const isFresh = (part: number) => {
    const hit = kept.get(part);
    return hit !== undefined && !hit.data.isPartial && Date.now() - hit.at < HISTORY_INTERVAL_MS - 1_000;
  };
  return async (signal: AbortSignal, onPart: (data: EquityHistoryResponse) => void): Promise<EquityHistoryResponse> => {
    const read: EquityHistoryResponse[] = [];
    for (let part = 0, parts = 1; part < parts; part++) {
      if (!isFresh(part)) {
        kept.set(part, { data: await fetchJson<EquityHistoryResponse>(urlOf(part), signal), at: Date.now() });
      }
      const { data } = kept.get(part)!;
      parts = data.parts;
      read.push(data);
      if (part + 1 < parts) onPart(mergeEquityHistories(read)!);
    }
    return mergeEquityHistories(read)!;
  };
}

const historyResource = (urlOf: (part: number) => string) =>
  createSharedResource<EquityHistoryResponse>({
    load: loadHistory(urlOf),
    intervalMs: HISTORY_INTERVAL_MS,
    retryMs: RETRY_MS,
    incomplete: { is: (h) => h.isPartial, retryMs: INCOMPLETE_RETRY_MS },
  });

const resources = new Map<string, SharedResource<unknown>>();
function shared<T>(id: string, create: () => SharedResource<T>): SharedResource<T> {
  if (!resources.has(id)) resources.set(id, create());
  return resources.get(id) as SharedResource<T>;
}

const panelOf = (list: EquityList) =>
  shared(`panel:${list}`, () =>
    createSharedResource<EquityPanelResponse>({
      load: (signal) => fetchJson(`/api/equity/panel?list=${list}`, signal, { cache: "no-store" }),
      intervalMs: PANEL_INTERVAL_MS,
      retryMs: RETRY_MS,
    })
  );
const listHistoryOf = (list: EquityList) =>
  shared(`history:${list}`, () => historyResource((part) => `/api/equity/history?list=${list}&part=${part}`));
const paperHistoryOf = (key: FeedKey) =>
  shared(key, () => historyResource(() => `/api/equity/history?key=${encodeURIComponent(key)}`));

const LOADING: ResourceState<never> = { data: null, status: "loading" };
const readLoading = () => LOADING;
const subscribeNothing = () => () => {};

/** null: no pide nada. */
function useResource<T>(resource: SharedResource<T> | null): ResourceState<T> {
  return useSyncExternalStore(resource?.subscribe ?? subscribeNothing, resource?.read ?? readLoading, readLoading);
}

/** Precios en vivo de una lista, cada 30 segundos. */
export function useEquityPanel(list: EquityList, enabled: boolean): { panel: EquityPanelResponse | null; status: EquityMarket["panelStatus"]; refresh: () => void } {
  const resource = enabled ? panelOf(list) : null;
  const { data, status } = useResource(resource);
  const refresh = useCallback(() => resource?.refresh(), [resource]);
  return { panel: data, status: status === "partial" ? "ready" : status, refresh };
}

/** Precios e historia de una lista. Con `enabled` en false no pide nada. */
export function useEquityMarket(list: EquityList, enabled: boolean): EquityMarket {
  const { panel, status: panelStatus, refresh: refreshPanel } = useEquityPanel(list, enabled);
  const resource = enabled ? listHistoryOf(list) : null;
  const { data: history, status: historyStatus } = useResource(resource);
  // Con la historia completa alcanza con renovar los precios: ella cambia una vez por rueda.
  const refresh = useCallback(() => {
    refreshPanel();
    if (resource && resource.read().status !== "ready") resource.refresh();
  }, [refreshPanel, resource]);
  return useMemo(() => ({ panel, panelStatus, history, historyStatus, refresh }), [panel, panelStatus, history, historyStatus, refresh]);
}

/** Historia larga de un papel, desde 2019. */
export function useEquityHistory(key: FeedKey | null): { history: EquityHistoryResponse | null; status: "loading" | "ready" | "error" } {
  const { data, status } = useResource(key ? paperHistoryOf(key) : null);
  return { history: data, status: status === "partial" ? "ready" : status };
}
