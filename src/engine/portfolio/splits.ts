import { resolveActiveEvents } from "@/engine/portfolio/events";
import type { ReturnPanel } from "@/engine/portfolio/returnPanel";
import { isoToDayNum } from "@/lib/calendarAR";
import { CORPORATE_ACTIONS } from "@/lib/equity/catalog";
import type { AssetQuote, FeedKey, PriceAdjustment } from "@/types/portfolio";
import type { InstrumentRef, PortfolioEvent } from "@/types/portfolioV2";

/**
 * Qué splits y cambios de ratio valen para la Cartera, y la historia y las cotizaciones en esa misma unidad.
 * Un split cambia la cantidad y el precio a la vez: si se corrige uno solo, aparece una ganancia o una
 * pérdida que no existe.
 */

/** Un split cargado a mano y el que trae la historia son el mismo si caen con pocos días de diferencia. */
const SAME_SPLIT_DAYS = 7;
/** Un salto más chico no se distingue de un día común. Es el mismo corte que usa `historyPayload.ts`. */
const MIN_CHECKABLE_FACTOR = Math.log(1.5);

export const feedOf = (i: InstrumentRef): FeedKey | null =>
  i.assetKind === "stock" ? `stocks:${i.symbol}` : i.assetKind === "cedear" ? `cedears:${i.symbol}` : null;
const isNear = (a: string, b: string) => Math.abs(isoToDayNum(a) - isoToDayNum(b)) <= SAME_SPLIT_DAYS;
export const hasSplit = (list: readonly PriceAdjustment[], key: FeedKey | null, date: string): boolean =>
  list.some((a) => a.key === key && isNear(a.date, date));

const isCheckable = (factor: number) => Math.abs(Math.log(factor)) > MIN_CHECKABLE_FACTOR;
/** El cambio de precio se parece más al del split que a un día común. */
const isSplitJump = (change: number, factor: number) => Math.abs(Math.log(change)) >= Math.abs(Math.log(change / factor));

/** Cierres de un papel, sin las ruedas vacías. */
const closesOf = (panel: ReturnPanel | null, key: FeedKey) =>
  panel?.dates.flatMap((date, i) => {
    const close = panel.history.prices[key]?.[i] ?? null;
    return close === null ? [] : [{ date, close }];
  }) ?? [];

const quoteOf = (quotes: Readonly<Record<string, AssetQuote>>, key: FeedKey): AssetQuote | null => {
  const [kind, symbol] = key.split(":");
  const quote = quotes[symbol];
  return quote && `${quote.assetClass}s` === kind ? quote : null;
};

/**
 * El precio de hoy ya es el nuevo. En la rueda del split, un papel que todavía no operó muestra el cierre
 * anterior: multiplicar la cantidad en ese momento inflaría el valor.
 */
function isInPrice(a: PriceAdjustment, panel: ReturnPanel | null, quote: AssetQuote | null, dateISO: string): boolean {
  const last = closesOf(panel, a.key).at(-1);
  if (last && last.date >= a.date) return true;
  if (!quote || (quote.volume ?? 0) > 0) return true;
  if (!last) return !(quote.volume === 0 && a.date === dateISO);
  return isCheckable(a.factor) && quote.last !== null && quote.last > 0 ? isSplitJump(quote.last / last.close, a.factor) : quote.volume !== 0;
}

/** Lleva a unidades de hoy los cierres anteriores a un split que la historia no conocía, si no venían corregidos. */
function rescale(panel: ReturnPanel, a: PriceAdjustment, quote: AssetQuote | null): ReturnPanel {
  const closes = closesOf(panel, a.key);
  if (!closes.some((c) => c.date < a.date)) return panel;
  let from = a.date;
  if (isCheckable(a.factor)) {
    // La fecha cargada a mano puede no ser la primera rueda con el precio nuevo.
    const jump = closes.findIndex((c, i) => i > 0 && isNear(c.date, a.date) && isSplitJump(c.close / closes[i - 1].close, a.factor));
    const last = closes[closes.length - 1];
    if (jump > 0) from = closes[jump].date;
    else if (last.date >= a.date || (quote?.last && !isSplitJump(quote.last / last.close, a.factor))) return panel;
  }
  const prices = panel.history.prices[a.key]!.map((p, i) => (p !== null && panel.dates[i] < from ? p * a.factor : p));
  return { ...panel, history: { ...panel.history, prices: { ...panel.history.prices, [a.key]: prices } } };
}

export interface SplitsInput {
  /** Los que dedujo la historia de precios. */
  known: readonly PriceAdjustment[];
  events: readonly PortfolioEvent[];
  panel: ReturnPanel | null;
  quotes: Record<string, AssetQuote>;
  /** Rueda de los precios. */
  dateISO: string;
}

export interface ResolvedSplits {
  adjustments: PriceAdjustment[];
  panel: ReturnPanel | null;
  quotes: Record<string, AssetQuote>;
}

/**
 * Manda el catálogo, que tiene fuente; después lo que se ve en los precios y, por último, lo cargado a mano.
 * El catálogo hace falta aunque la historia no marque nada: la fuente puede haber corregido sus precios
 * viejos, y lo comprado antes sigue en unidades de antes.
 */
export function resolveSplits({ known, events, panel, quotes, dateISO }: SplitsInput): ResolvedSplits {
  const isDue = (a: PriceAdjustment) => a.date <= dateISO && isInPrice(a, panel, quoteOf(quotes, a.key), dateISO);
  const listed = CORPORATE_ACTIONS.flatMap(({ key, date, factor }) => (factor === null ? [] : [{ key, date, factor }]));
  const seen = known.filter((a) => !hasSplit(listed, a.key, a.date));
  const own = new Map<string, PriceAdjustment>();
  for (const ev of resolveActiveEvents(events).active) {
    const key = ev.type === "SPLIT" ? feedOf(ev.instrument) : null;
    if (ev.type !== "SPLIT" || key === null || hasSplit(listed, key, ev.effectiveDate) || hasSplit(seen, key, ev.effectiveDate)) continue;
    own.set(`${key}|${ev.effectiveDate}`, { key, date: ev.effectiveDate, factor: ev.factor });
  }
  const adjustments = [...listed, ...seen, ...own.values()].filter(isDue);

  let fitted = panel;
  const fixed = { ...quotes };
  let isFixed = false;
  for (const a of adjustments) {
    const quote = quoteOf(quotes, a.key);
    if (fitted && !hasSplit(fitted.history.adjustments, a.key, a.date)) fitted = rescale(fitted, a, quote);
    if (a.date !== dateISO || quote === null || quote.pctChange === null || !isCheckable(a.factor)) continue;
    // La fuente puede medir la variación de hoy contra el cierre sin corregir.
    const change = 1 + quote.pctChange / 100;
    if (!(change > 0) || !isSplitJump(change, a.factor)) continue;
    fixed[quote.symbol] = { ...quote, pctChange: (change / a.factor - 1) * 100 };
    isFixed = true;
  }
  return { adjustments, panel: fitted, quotes: isFixed ? fixed : quotes };
}

/** Un split a mano que todavía no rige no toca la cantidad: queda para cuando el precio sea el nuevo. */
export const withoutPendingSplits = (events: readonly PortfolioEvent[], adjustments: readonly PriceAdjustment[]): PortfolioEvent[] =>
  events.filter((ev) => {
    const key = ev.type === "SPLIT" ? feedOf(ev.instrument) : null;
    return ev.type !== "SPLIT" || key === null || hasSplit(adjustments, key, ev.effectiveDate);
  });
