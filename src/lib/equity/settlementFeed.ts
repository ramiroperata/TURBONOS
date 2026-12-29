/**
 * Feed en vivo de puntas CI (T+0) y 24 hs (T+1) para acciones argentinas (Panel Líder + General)
 * y CEDEARs en pesos desde BYMA Open Data.
 *
 * Incluye caché corta en memoria (15 s), deduplicación de consultas concurrentes y respaldo
 * de última lectura buena para tolerar cortes breves del proveedor.
 */
import { getTodayBuenosAiresISO } from "@/engine/dcfEngine";
import type {
  EquitySettlementLeg,
  EquitySettlementPairInput,
} from "@/engine/equity/strategiesSettlement";
import { getMarketSessionAR, isTradingOnlyDay, type MarketSessionAR } from "@/lib/calendarAR";
import { computeQuoteMid } from "@/lib/quoteMid";
import type { EquityList } from "@/types/equity";

const BYMA_BASE = "https://open.bymadata.com.ar/vanoms-be-core/rest/api/bymadata/free";
const BYMA_BODY = JSON.stringify({
  T2: false,
  T1: true,
  T0: true,
  "Content-Type": "application/json",
});

interface RawBymaEquityRow {
  symbol?: unknown;
  settlementType?: unknown;
  denominationCcy?: unknown;
  bidPrice?: unknown;
  offerPrice?: unknown;
  quantityBid?: unknown;
  quantityOffer?: unknown;
  trade?: unknown;
  closingPrice?: unknown;
  previousClosingPrice?: unknown;
  volumeAmount?: unknown;
  tradeHour?: unknown;
}

export interface EquitySettlementSpreadsResponse {
  updatedAt: string;
  source: "bymadata" | "cached";
  ciSession: MarketSessionAR;
  isTradingOnly: boolean;
  pairs: EquitySettlementPairInput[];
  issue: string | null;
}

const CACHE_TTL_MS = 15_000;
let cached: { at: number; data: EquitySettlementSpreadsResponse } | null = null;
let inflight: Promise<EquitySettlementSpreadsResponse | null> | null = null;

function posOrNull(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function nonNegOrNull(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

function buildLeg(row: RawBymaEquityRow, session: MarketSessionAR): EquitySettlementLeg | null {
  const bid = posOrNull(row.bidPrice);
  const ask = posOrNull(row.offerPrice);
  const last = posOrNull(row.trade) ?? posOrNull(row.closingPrice);
  if (bid === null && ask === null && last === null) return null;
  const mid = computeQuoteMid(bid, ask, last, session);
  return {
    bid,
    ask,
    bidSize: nonNegOrNull(row.quantityBid),
    askSize: nonNegOrNull(row.quantityOffer),
    last,
    mid,
    prevClose: posOrNull(row.previousClosingPrice),
    volumeArs: nonNegOrNull(row.volumeAmount),
    tradeHour: typeof row.tradeHour === "string" && row.tradeHour.length > 0 ? row.tradeHour : null,
  };
}

async function fetchBymaPanel(endpoint: string): Promise<RawBymaEquityRow[]> {
  const res = await fetch(`${BYMA_BASE}/${endpoint}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
      "User-Agent": "Mozilla/5.0 TURBONOS/1.0",
    },
    body: BYMA_BODY,
    cache: "no-store",
    signal: AbortSignal.timeout(6_000),
  });
  if (!res.ok) {
    throw new Error(`BYMA ${endpoint} HTTP ${res.status}`);
  }
  const json = (await res.json()) as unknown;
  if (Array.isArray(json)) return json as RawBymaEquityRow[];
  if (json && typeof json === "object" && Array.isArray((json as { data?: unknown }).data)) {
    return (json as { data: RawBymaEquityRow[] }).data;
  }
  return [];
}

function ingestRows(
  target: Map<string, EquitySettlementPairInput>,
  rows: RawBymaEquityRow[],
  list: EquityList,
  isLeader: boolean,
  session: MarketSessionAR
): void {
  for (const row of rows) {
    if (row.denominationCcy !== "ARS") continue;
    const symbol = typeof row.symbol === "string" ? row.symbol.trim().toUpperCase() : "";
    if (!symbol) continue;
    const st = typeof row.settlementType === "string" ? row.settlementType : "";
    if (st !== "1" && st !== "2") continue;

    const leg = buildLeg(row, session);
    if (!leg) continue;

    const key = `${list}:${symbol}`;
    const current = target.get(key) ?? {
      list,
      symbol,
      isLeader,
      ci: null,
      t24: null,
    };
    if (isLeader) current.isLeader = true;
    if (st === "1" && !current.ci) current.ci = leg;
    if (st === "2" && !current.t24) current.t24 = leg;
    target.set(key, current);
  }
}

export async function loadEquitySettlementSpreads(
  nowMs = Date.now()
): Promise<EquitySettlementSpreadsResponse | null> {
  const now = new Date(nowMs);
  const todayISO = getTodayBuenosAiresISO(now);
  const ciSession = getMarketSessionAR(now);
  const isTradingOnly = isTradingOnlyDay(todayISO);

  // En días de negociación sin liquidación no hay contado inmediato vigente.
  if (isTradingOnly) {
    return {
      updatedAt: now.toISOString(),
      source: "bymadata",
      ciSession,
      isTradingOnly: true,
      pairs: [],
      issue: null,
    };
  }

  if (cached && nowMs - cached.at < CACHE_TTL_MS) {
    return cached.data;
  }
  if (inflight) return inflight;

  inflight = (async () => {
    try {
      const [leadRes, genRes, cedRes] = await Promise.allSettled([
        fetchBymaPanel("leading-equity"),
        fetchBymaPanel("general-equity"),
        fetchBymaPanel("cedears"),
      ]);

      const failures: string[] = [];
      const byKey = new Map<string, EquitySettlementPairInput>();

      if (leadRes.status === "fulfilled") {
        ingestRows(byKey, leadRes.value, "stocks", true, ciSession);
      } else {
        failures.push("Panel Líder");
      }
      if (genRes.status === "fulfilled") {
        ingestRows(byKey, genRes.value, "stocks", false, ciSession);
      } else {
        failures.push("Panel General");
      }
      if (cedRes.status === "fulfilled") {
        ingestRows(byKey, cedRes.value, "cedears", false, ciSession);
      } else {
        failures.push("CEDEARs");
      }

      if (failures.length === 3) {
        throw new Error("BYMA Open Data no respondió para acciones ni CEDEARs.");
      }

      const pairs: EquitySettlementPairInput[] = [];
      for (const pair of byKey.values()) {
        if (pair.ci && pair.t24) {
          pairs.push(pair);
        }
      }

      const data: EquitySettlementSpreadsResponse = {
        updatedAt: now.toISOString(),
        source: "bymadata",
        ciSession,
        isTradingOnly: false,
        pairs,
        issue:
          failures.length > 0
            ? `Lectura parcial de BYMA (faltó ${failures.join(" y ")}).`
            : null,
      };
      cached = { at: nowMs, data };
      return data;
    } catch (err) {
      if (cached) {
        return {
          ...cached.data,
          source: "cached",
          ciSession,
          issue:
            err instanceof Error
              ? err.message
              : "BYMA Open Data no respondió; se muestra la última lectura.",
        };
      }
      return null;
    } finally {
      inflight = null;
    }
  })();

  return inflight;
}
