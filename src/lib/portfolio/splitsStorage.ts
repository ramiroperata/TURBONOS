import { PORTFOLIO_EXTRA_PREFIX, readRawKey, writeKey } from "@/lib/storage";
import type { BookHolding, FeedKey, PortfolioHistoryResponse, PriceAdjustment } from "@/types/portfolio";

/**
 * Los splits salen de la historia de precios, que tarda unos segundos o puede no llegar. Sin ellos, lo
 * comprado antes de un split queda con la cantidad vieja contra el precio nuevo. Por eso se guardan los
 * últimos que llegaron: la cartera abre bien desde el primer momento.
 */
const SPLITS_KEY = `${PORTFOLIO_EXTRA_PREFIX}splits`;

export interface KnownSplits {
  /** Acciones y CEDEARs con historia, hayan tenido un split o no. */
  keys: FeedKey[];
  adjustments: PriceAdjustment[];
}

export const NO_SPLITS: KnownSplits = { keys: [], adjustments: [] };

const EQUITY_KEY = /^(stocks|cedears):[A-Z0-9.]{1,12}$/;
const isEquityKey = (v: unknown): v is FeedKey => typeof v === "string" && EQUITY_KEY.test(v);
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

export const readRawSplits = (): string | null => readRawKey(SPLITS_KEY);

export function parseSplits(raw: string | null): KnownSplits {
  if (!raw) return NO_SPLITS;
  try {
    const saved = JSON.parse(raw) as Partial<Record<keyof KnownSplits, unknown>> | null;
    const keys = Array.isArray(saved?.keys) ? saved.keys.filter(isEquityKey) : [];
    const adjustments = (Array.isArray(saved?.adjustments) ? saved.adjustments : []).filter(
      (a: Partial<PriceAdjustment> | null): a is PriceAdjustment =>
        isEquityKey(a?.key) && ISO_DATE.test(a.date ?? "") && typeof a.factor === "number" && Number.isFinite(a.factor) && a.factor > 0
    );
    return { keys, adjustments };
  } catch {
    return NO_SPLITS;
  }
}

/** De cada papel vale lo último que llegó. El que no vino esta vez conserva lo guardado. */
export function mergeSplits(saved: KnownSplits, history: Pick<PortfolioHistoryResponse, "prices" | "adjustments">): KnownSplits {
  const fresh = Object.keys(history.prices).filter(isEquityKey);
  const isFresh = new Set(fresh);
  return {
    keys: [...new Set([...saved.keys, ...fresh])].sort(),
    adjustments: [...saved.adjustments.filter((a) => !isFresh.has(a.key)), ...history.adjustments.filter((a) => isFresh.has(a.key))].sort(
      (a, b) => a.key.localeCompare(b.key) || a.date.localeCompare(b.date)
    ),
  };
}

/** Se llama con cada historia que llega; no escribe si nada cambió. */
export function rememberSplits(history: Pick<PortfolioHistoryResponse, "prices" | "adjustments">): void {
  const raw = readRawSplits();
  const next = JSON.stringify(mergeSplits(parseSplits(raw), history));
  if (next !== raw) writeKey(SPLITS_KEY, next);
}

/** Acciones y CEDEARs con operaciones de los que no se sabe si tuvieron un split. */
export function withoutKnownSplits(holdings: readonly BookHolding[], known: KnownSplits): BookHolding[] {
  const keys = new Set(known.keys);
  return holdings.filter(
    (h) => h.fromTrades && (h.holdingClass === "stock" || h.holdingClass === "cedear") && !(h.feedKey && keys.has(h.feedKey))
  );
}
