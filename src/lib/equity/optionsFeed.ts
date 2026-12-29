/**
 * Feed en vivo de la cadena de opciones BYMA desde Data912 (`https://data912.com/live/arg_options`).
 * Usa el mismo cliente con reintentos de `publicPriceFeeds.ts` y caché corta en memoria con respaldo
 * de última lectura buena para no dejar la pantalla vacía ante un corte breve.
 */
import type { OptionQuoteRow } from "@/engine/equity/strategiesOptions";
import { fetchData912Rows } from "@/lib/publicPriceFeeds";

export const DATA912_OPTIONS_URL = "https://data912.com/live/arg_options";

export interface EquityOptionsResponse {
  updatedAt: string;
  source: "data912" | "cached";
  options: OptionQuoteRow[];
  issue: string | null;
}

const CACHE_TTL_MS = 20_000;
let cached: { at: number; data: EquityOptionsResponse } | null = null;
let inflight: Promise<EquityOptionsResponse | null> | null = null;

const posOrNull = (v: number | string | null | undefined): number | null => {
  const n = typeof v === "string" ? Number(v) : v;
  return typeof n === "number" && Number.isFinite(n) && n > 0 ? n : null;
};

const nonNegOrNull = (v: number | string | null | undefined): number | null => {
  const n = typeof v === "string" ? Number(v) : v;
  return typeof n === "number" && Number.isFinite(n) && n >= 0 ? n : null;
};

const finiteOrNull = (v: number | string | null | undefined): number | null => {
  const n = typeof v === "string" ? Number(v) : v;
  return typeof n === "number" && Number.isFinite(n) ? n : null;
};

export async function loadEquityOptions(nowMs = Date.now()): Promise<EquityOptionsResponse | null> {
  if (cached && nowMs - cached.at < CACHE_TTL_MS) {
    return cached.data;
  }
  if (inflight) return inflight;

  inflight = (async () => {
    try {
      const raw = await fetchData912Rows(DATA912_OPTIONS_URL, {
        init: { cache: "no-store" },
        retryDelaysMs: [350],
        attemptTimeoutMs: 6_000,
      });
      const options: OptionQuoteRow[] = [];
      for (const r of raw) {
        const symbol = typeof r.symbol === "string" ? r.symbol.trim().toUpperCase() : "";
        if (!symbol) continue;
        options.push({
          symbol,
          bid: posOrNull(r.px_bid),
          ask: posOrNull(r.px_ask),
          bidSize: nonNegOrNull(r.q_bid),
          askSize: nonNegOrNull(r.q_ask),
          last: posOrNull(r.c),
          volume: nonNegOrNull(r.v),
          operations: nonNegOrNull(r.q_op),
          pctChange: finiteOrNull(r.pct_change),
        });
      }
      const data: EquityOptionsResponse = {
        updatedAt: new Date(nowMs).toISOString(),
        source: "data912",
        options,
        issue: null,
      };
      cached = { at: nowMs, data };
      return data;
    } catch (err) {
      if (cached) {
        return {
          ...cached.data,
          source: "cached",
          issue: err instanceof Error ? err.message : "Data912 opciones no respondió; se muestra la última lectura.",
        };
      }
      return null;
    } finally {
      inflight = null;
    }
  })();

  return inflight;
}
