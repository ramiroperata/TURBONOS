import type { MarketSessionAR } from "@/lib/calendarAR";
import { computeQuoteMid } from "@/lib/quoteMid";
import type { RawPrimaryBookResponse } from "@/lib/primaryConnector";
import type { MarketQuote } from "@/types/turbonos";

/**
 * Normalización pura de las respuestas de cada proveedor de precios a MarketQuote.
 * Sin fetch ni React: la ruta /api/prices trae el JSON crudo y delega acá.
 */

export type FeedTag = "arg_bonds" | "arg_notes" | "bymadata";

export interface RawData912Quote {
  symbol?: string;
  px_bid?: number | string | null;
  px_ask?: number | string | null;
  q_bid?: number | string | null;
  q_ask?: number | string | null;
  q_op?: number | string | null;
  v?: number | string | null;
  c?: number | string | null;
  pct_change?: number | string | null;
}

export interface RawBymaRow {
  symbol?: string;
  settlementType?: string;
  bidPrice?: number | string | null;
  offerPrice?: number | string | null;
  quantityBid?: number | string | null;
  quantityOffer?: number | string | null;
  trade?: number | string | null;
  closingPrice?: number | string | null;
  volume?: number | string | null;
  volumeAmount?: number | string | null;
  numberOfOrders?: number | string | null;
  variation?: number | string | null;
  imbalance?: number | string | null;
}

export function toPositiveNumberOrNull(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const num = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(num) || num <= 0) return null;
  return num;
}

export function toFiniteNumberOrNull(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const num = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(num)) return null;
  return num;
}

export function computeStaleness(
  bid: number | null,
  ask: number | null,
  volume: number | null,
  operationsCount: number | null
): { isStaleOrIlliquid: boolean; stalenessReason: MarketQuote["stalenessReason"] } {
  if ((volume ?? 0) <= 0 && (operationsCount ?? 0) <= 0) {
    return { isStaleOrIlliquid: true, stalenessReason: "no_volume_today" };
  }
  if (bid === null && ask === null) {
    return { isStaleOrIlliquid: true, stalenessReason: "no_two_sided_book" };
  }
  return { isStaleOrIlliquid: false, stalenessReason: null };
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** Filas crudas de Data912 (array JSON); lanza si el formato no es el esperado. */
export function parseData912Rows(data: unknown, url: string): RawData912Quote[] {
  if (!Array.isArray(data)) {
    throw new Error(`Formato inesperado desde ${url}`);
  }
  return data.filter(isRecord) as RawData912Quote[];
}

/** Filas crudas de BYMA Open Data: array directo o envuelto en { data: [...] }. */
export function parseBymaRows(json: unknown): RawBymaRow[] {
  if (Array.isArray(json)) return json.filter(isRecord) as RawBymaRow[];
  if (isRecord(json) && Array.isArray(json.data)) {
    return json.data.filter(isRecord) as RawBymaRow[];
  }
  return [];
}

export function normalizeData912Quote(
  raw: RawData912Quote,
  session: MarketSessionAR
): MarketQuote | null {
  if (!raw.symbol || typeof raw.symbol !== "string") return null;
  const ticker = raw.symbol.trim().toUpperCase();
  if (!ticker) return null;

  const bid = toPositiveNumberOrNull(raw.px_bid);
  const ask = toPositiveNumberOrNull(raw.px_ask);
  const last = toPositiveNumberOrNull(raw.c);
  const bidSize = toPositiveNumberOrNull(raw.q_bid);
  const askSize = toPositiveNumberOrNull(raw.q_ask);
  const volume = toPositiveNumberOrNull(raw.v);
  const operationsCount = toPositiveNumberOrNull(raw.q_op);
  const pctChange = toFiniteNumberOrNull(raw.pct_change);
  const { isStaleOrIlliquid, stalenessReason } = computeStaleness(
    bid,
    ask,
    volume,
    operationsCount
  );

  return {
    ticker,
    bid,
    ask,
    last,
    mid: computeQuoteMid(bid, ask, last, session),
    bidSize,
    askSize,
    volume,
    pctChange,
    operationsCount,
    quoteSource: "data912",
    isStaleOrIlliquid,
    stalenessReason,
  };
}

export function normalizeBymaQuote(raw: RawBymaRow, session: MarketSessionAR): MarketQuote | null {
  if (!raw.symbol || typeof raw.symbol !== "string") return null;
  // Preferir plazo 24hs (settlementType "2") o no especificado
  const st = String(raw.settlementType ?? "").trim();
  if (st && st !== "2" && st !== "24HS" && st !== "3") return null;
  const ticker = raw.symbol.trim().toUpperCase();
  if (!ticker) return null;

  const bid = toPositiveNumberOrNull(raw.bidPrice);
  const ask = toPositiveNumberOrNull(raw.offerPrice);
  const last = toPositiveNumberOrNull(raw.trade) ?? toPositiveNumberOrNull(raw.closingPrice);
  const mid = computeQuoteMid(bid, ask, last, session);
  const bidSize = toPositiveNumberOrNull(raw.quantityBid);
  const askSize = toPositiveNumberOrNull(raw.quantityOffer);
  const nominalVolume = toPositiveNumberOrNull(raw.volume);
  const volumeAmount = toPositiveNumberOrNull(raw.volumeAmount);
  const refPx = last ?? mid ?? ask ?? bid;
  // MarketQuote.volume siempre en Valor Nominal (VN); BYMA volumeAmount viene en monto efectivo
  const volume =
    nominalVolume ??
    (volumeAmount !== null && refPx !== null && refPx > 0
      ? Math.round((volumeAmount / refPx) * 100)
      : null);
  const operationsCount = toPositiveNumberOrNull(raw.numberOfOrders);
  if (bid === null && ask === null && last === null) return null;

  const { isStaleOrIlliquid, stalenessReason } = computeStaleness(
    bid,
    ask,
    volume,
    operationsCount
  );

  return {
    ticker,
    bid,
    ask,
    last,
    mid,
    bidSize,
    askSize,
    volume,
    pctChange: toFiniteNumberOrNull(raw.variation),
    operationsCount,
    quoteSource: "bymadata",
    isStaleOrIlliquid,
    stalenessReason,
  };
}

/**
 * Punta L1 desde el market data REST de Primary. Primary no informa volumen en
 * BI/OF/LA: la fusión completa volumen y operaciones desde la fuente siguiente.
 */
export function normalizePrimaryQuote(
  ticker: string,
  raw: RawPrimaryBookResponse,
  session: MarketSessionAR
): MarketQuote | null {
  const md = raw.marketData;
  const bidRow = Array.isArray(md?.BI) ? md.BI[0] : undefined;
  const askRow = Array.isArray(md?.OF) ? md.OF[0] : undefined;
  const bid = toPositiveNumberOrNull(bidRow?.price);
  const ask = toPositiveNumberOrNull(askRow?.price);
  const last = toPositiveNumberOrNull(md?.LA?.price);
  if (bid === null && ask === null && last === null) return null;
  const bidSize = toPositiveNumberOrNull(bidRow?.size);
  const askSize = toPositiveNumberOrNull(askRow?.size);
  const { isStaleOrIlliquid, stalenessReason } = computeStaleness(bid, ask, null, null);
  return {
    ticker: ticker.trim().toUpperCase(),
    bid,
    ask,
    last,
    mid: computeQuoteMid(bid, ask, last, session),
    bidSize,
    askSize,
    volume: null,
    pctChange: null,
    operationsCount: null,
    quoteSource: "primary",
    isStaleOrIlliquid,
    stalenessReason,
  };
}
