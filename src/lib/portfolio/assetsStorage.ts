import { isValidIsoDate } from "@/lib/isoDate";
import { PORTFOLIO_EXTRA_PREFIX, readRawKey, writeKey } from "@/lib/storage";
import type { AssetClass, AssetIncome, AssetPosition, AssetTrade, Ccy, PortfolioAssets } from "@/types/portfolio";

/** Acciones, CEDEARs, fondos y efectivo de la cartera. Vive en el navegador, como el resto de la cartera. */
const ASSETS_KEY = `${PORTFOLIO_EXTRA_PREFIX}assets`;

const CLASSES: readonly AssetClass[] = ["stock", "cedear", "fci", "cash", "other"];
const isPositive = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v > 0;
const isText = (v: unknown): v is string => typeof v === "string" && v.trim() !== "";

interface Base {
  id: string;
  assetClass: AssetClass;
  symbol: string;
  currency: Ccy;
}

function readBase(raw: Record<string, unknown>): Base | null {
  const { id, assetClass, symbol, currency } = raw;
  if (!isText(id) || !isText(symbol) || !CLASSES.includes(assetClass as AssetClass)) return null;
  if (currency !== "ARS" && currency !== "USD") return null;
  return { id: id.trim(), assetClass: assetClass as AssetClass, symbol: symbol.trim().toUpperCase(), currency };
}

const optional = <K extends string, V>(key: K, value: V | undefined): Partial<Record<K, V>> =>
  value === undefined ? {} : ({ [key]: value } as Record<K, V>);
const nameOf = (raw: Record<string, unknown>) => optional("name", isText(raw.name) ? raw.name.trim() : undefined);
const sourceOf = (raw: Record<string, unknown>) => (raw.source === "cocos" ? ("cocos" as const) : ("manual" as const));

function readPosition(raw: Record<string, unknown>): AssetPosition | null {
  const base = readBase(raw);
  if (!base || !isPositive(raw.quantity)) return null;
  return {
    ...base,
    ...nameOf(raw),
    quantity: raw.quantity,
    ...optional("asOfISO", isValidIsoDate(raw.asOfISO) ? raw.asOfISO : undefined),
    ...optional("avgCost", isPositive(raw.avgCost) ? raw.avgCost : undefined),
    ...optional("costFxMep", isPositive(raw.costFxMep) ? raw.costFxMep : undefined),
    ...optional("refPrice", isPositive(raw.refPrice) ? raw.refPrice : undefined),
    ...optional("refPriceDate", isValidIsoDate(raw.refPriceDate) ? raw.refPriceDate : undefined),
    source: sourceOf(raw),
  };
}

function readTrade(raw: Record<string, unknown>): AssetTrade | null {
  const base = readBase(raw);
  if (!base || !isValidIsoDate(raw.date) || (raw.side !== "BUY" && raw.side !== "SELL")) return null;
  if (!isPositive(raw.quantity) || !isPositive(raw.price) ) return null;
  return {
    ...base,
    ...nameOf(raw),
    date: raw.date,
    side: raw.side,
    quantity: raw.quantity,
    price: raw.price,
    feeAmount: isPositive(raw.feeAmount) ? raw.feeAmount : 0,
    fxMepAtTrade: isPositive(raw.fxMepAtTrade) ? raw.fxMepAtTrade : null,
    source: sourceOf(raw),
  };
}

function readIncome(raw: Record<string, unknown>): AssetIncome | null {
  const base = readBase(raw);
  if (!base || !isValidIsoDate(raw.date)) return null;
  if (typeof raw.amount !== "number" || !Number.isFinite(raw.amount) || raw.amount === 0) return null;
  const kind = raw.kind === "DIVIDEND" || raw.kind === "INTEREST" ? raw.kind : "OTHER";
  return { ...base, date: raw.date, kind, amount: raw.amount, fxMepAtDate: isPositive(raw.fxMepAtDate) ? raw.fxMepAtDate : null };
}

function readList<T>(raw: unknown, read: (item: Record<string, unknown>) => T | null): T[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((item) => (item && typeof item === "object" ? (read(item as Record<string, unknown>) ?? []) : []));
}

/** Descarta lo que no se puede leer, sin tirar el resto. */
export function sanitizePortfolioAssets(raw: unknown): PortfolioAssets {
  const obj = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  return {
    positions: readList(obj.positions, readPosition),
    trades: readList(obj.trades, readTrade).sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id)),
    incomes: readList(obj.incomes, readIncome).sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id)),
  };
}

export const readRawPortfolioAssets = (): string | null => readRawKey(ASSETS_KEY);

export function parsePortfolioAssets(raw: string | null): PortfolioAssets {
  if (!raw) return sanitizePortfolioAssets(null);
  try {
    return sanitizePortfolioAssets(JSON.parse(raw));
  } catch {
    return sanitizePortfolioAssets(null);
  }
}

export function savePortfolioAssets(assets: PortfolioAssets): boolean {
  const clean = sanitizePortfolioAssets(assets);
  const isEmpty = clean.positions.length + clean.trades.length + clean.incomes.length === 0;
  return writeKey(ASSETS_KEY, isEmpty ? null : JSON.stringify(clean));
}

/** Lee lo guardado, aplica el cambio y lo vuelve a guardar. */
export function updatePortfolioAssets(change: (current: PortfolioAssets) => PortfolioAssets): boolean {
  return savePortfolioAssets(change(parsePortfolioAssets(readRawPortfolioAssets())));
}
