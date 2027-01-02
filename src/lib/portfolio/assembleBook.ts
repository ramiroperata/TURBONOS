import { bondKey, buildPortfolioBook, sessionVolumes } from "@/engine/portfolio/book";
import { cashResultOf } from "@/engine/portfolio/cashResult";
import { feedKeyOf } from "@/engine/portfolio/performance";
import { cashLinesOf, deriveSystemEvents, withMarketFx, withoutCash } from "@/engine/portfolio/portfolioState";
import type { ReturnPanel } from "@/engine/portfolio/returnPanel";
import type { CashMode } from "@/engine/portfolio/returnSeries";
import { resolveSplits, withoutPendingSplits } from "@/engine/portfolio/splits";
import { buildUnifiedBook } from "@/engine/portfolio/unifiedLedger";
import { computePortfolioLedgerAnalytics } from "@/engine/portfolioEngine";
import { CORPORATE_SUBTYPE } from "@/lib/corporateBonds";
import { projectLegacy, type LegacyPortfolio } from "@/lib/portfolio/eventAdapters";
import { cclLookup, mepLookup } from "@/lib/portfolio/useMepHistory";
import type { AssetQuote, BookHolding, FeedKey, FundQuote, PortfolioBook, PriceAdjustment } from "@/types/portfolio";
import type { PortfolioEvent, UnifiedBookState } from "@/types/portfolioV2";
import type { BondCatalogItem, BondValuation, HistoricalPoint, LiveFxSnapshot, MarketQuote, PortfolioLedgerAnalytics, RemDefaults } from "@/types/turbonos";

/**
 * De los eventos guardados al libro valuado, sin React. Cartera, Macro e Investigación lo arman con estos
 * mismos pasos, así un papel vale lo mismo en las tres.
 */

/** Lo que la app ya tiene y hace falta para valuar la cartera. */
export interface BookMarket {
  valuations: BondValuation[];
  quotes: Record<string, MarketQuote>;
  liveFx: LiveFxSnapshot;
  /** Rueda de los precios. */
  valuationDateISO: string;
  todayISO: string;
  rem?: RemDefaults;
}

/** Qué precios y qué historia hacen falta. Sale de lo cargado, no del libro: el libro los necesita. */
export function wantedFeeds({ positions, trades, assets }: LegacyPortfolio, catalog: readonly BondCatalogItem[]) {
  const corporates = new Set(catalog.filter((b) => b.subType === CORPORATE_SUBTYPE).map((b) => b.ticker));
  const lots = [...assets.positions, ...[...assets.trades].reverse()];
  const keys = new Set<FeedKey>();
  const add = (key: string) => {
    const feed = feedKeyOf(key, catalog);
    if (feed) keys.add(feed);
  };
  for (const p of positions) add(bondKey(p.ticker, p.species, corporates.has(p.ticker)));
  for (const l of lots) add(`${l.assetClass}:${l.symbol}`);
  for (const t of [...trades].reverse()) add(bondKey(t.ticker, t.species, corporates.has(t.ticker)));
  const symbolsOf = (match: (assetClass: string) => boolean) => [...new Set(lots.filter((l) => match(l.assetClass)).map((l) => l.symbol))];
  return { symbols: symbolsOf((c) => c === "stock" || c === "cedear"), funds: symbolsOf((c) => c === "fci"), keys: [...keys] };
}

export interface PastIndexes {
  cerByDate: Record<string, number>;
  mepAt: (dateISO: string) => number | null;
  cclAt: (dateISO: string) => number | null;
}

/** La historia completa lo que las series del día no traen: el CER y el dólar de los cobros viejos. */
export function pastIndexesOf(panel: ReturnPanel): PastIndexes {
  const { dates, cer } = panel.history;
  return {
    cerByDate: Object.fromEntries(dates.flatMap((d, i) => (cer[i] === null ? [] : [[d, cer[i]]]))) as Record<string, number>,
    mepAt: mepLookup(panel.history),
    cclAt: cclLookup(panel.history),
  };
}

/** Lo que falte de MEP y CCL se completa con el cierre de esa fecha, sin tocar lo guardado. */
export function completeEvents(stored: readonly PortfolioEvent[], past: PastIndexes | null): { events: PortfolioEvent[]; legacy: LegacyPortfolio } {
  const events = withMarketFx(stored, past?.mepAt, past?.cclAt);
  return { events, legacy: projectLegacy(events) };
}

/** Los dos libros: el que valúa bonos y el que lleva la caja. */
export function buildLedgers({
  events,
  legacy: { trades, positions },
  past,
  adjustments,
  cashMode,
  market: { valuations, quotes, liveFx, valuationDateISO, todayISO, rem },
}: ReturnType<typeof completeEvents> & {
  past: PastIndexes | null;
  adjustments: readonly PriceAdjustment[];
  cashMode: CashMode;
  market: BookMarket;
}): { ledger: PortfolioLedgerAnalytics; unified: UnifiedBookState } {
  const ledger = computePortfolioLedgerAnalytics({
    trades,
    legacyPositions: positions,
    valuations,
    quotes,
    liveFx,
    valuationDateISO,
    indexHistory: {
      cerByDate: { ...past?.cerByDate, ...rem?.cerByDate },
      tamarHistory: rem?.tamarHistory,
      fxA3500ByDate: rem?.fxA3500ByDate,
    },
    mepAt: past?.mepAt,
    cclAt: past?.cclAt,
  });
  const derived = withMarketFx(deriveSystemEvents({ events, collected: ledger.collectedCashflows, adjustments, todayISO }), past?.mepAt, past?.cclAt);
  const full = buildUnifiedBook([...withoutPendingSplits(events, adjustments), ...derived], todayISO);
  return { ledger, unified: cashMode === "full" ? full : withoutCash(full) };
}

export function valueBook({
  legacy: { trades, assets },
  ledger,
  unified,
  adjustments,
  cashMode,
  panel,
  assetQuotes,
  funds,
  officialFx,
  bondHistory,
  market: { valuations, quotes, liveFx, valuationDateISO },
}: ReturnType<typeof buildLedgers> & {
  legacy: LegacyPortfolio;
  adjustments: readonly PriceAdjustment[];
  cashMode: CashMode;
  panel: ReturnPanel | null;
  assetQuotes: Record<string, AssetQuote>;
  funds: Record<string, FundQuote>;
  officialFx: number | null;
  /** Ruedas guardadas de cada bono: de ahí sale lo operado con el mercado cerrado. */
  bondHistory: Readonly<Record<string, readonly HistoricalPoint[]>>;
  market: BookMarket;
}): PortfolioBook {
  return buildPortfolioBook({
    ledger,
    trades,
    valuations,
    quotes,
    assets,
    assetQuotes,
    funds,
    adjustments,
    cashLines: cashLinesOf(unified.cash),
    // Sin caja, el resultado es solo el de los activos.
    cashResult: cashMode === "full" ? cashResultOf(unified, liveFx) : undefined,
    sessionVolumes: sessionVolumes(valuationDateISO, bondHistory, panel?.history.lastTrades ?? {}),
    liveFx,
    officialFx,
    dateISO: valuationDateISO,
  });
}

/** Los activos abiertos, sin la caja. Sale del libro sin pedir ningún precio: sirve la cantidad, no el valor. */
export function openHoldings(
  events: readonly PortfolioEvent[],
  knownSplits: readonly PriceAdjustment[],
  market: Pick<BookMarket, "valuations" | "liveFx" | "valuationDateISO" | "todayISO">
): BookHolding[] {
  const { adjustments } = resolveSplits({ known: knownSplits, events, panel: null, quotes: {}, dateISO: market.valuationDateISO });
  const completed = completeEvents(events, null);
  const shared = { legacy: completed.legacy, adjustments, cashMode: "invested_only" as const, market: { ...market, quotes: {} } };
  const ledgers = buildLedgers({ ...completed, ...shared, past: null });
  const book = valueBook({ ...ledgers, ...shared, panel: null, assetQuotes: {}, funds: {}, officialFx: null, bondHistory: {} });
  return book.holdings.filter((h) => h.holdingClass !== "cash");
}

/** Una copia del libro con otros eventos, con los mismos pasos y los mismos precios que el de la pantalla. */
export function assembleCopy({
  events,
  ...rest
}: { events: readonly PortfolioEvent[] } & Omit<Parameters<typeof valueBook>[0], "legacy" | "ledger" | "unified">): { book: PortfolioBook; legacy: LegacyPortfolio } {
  const past = rest.panel ? pastIndexesOf(rest.panel) : null;
  const completed = completeEvents(events, past);
  const ledgers = buildLedgers({ ...completed, past, adjustments: rest.adjustments, cashMode: rest.cashMode, market: rest.market });
  return { book: valueBook({ ...ledgers, ...rest, legacy: completed.legacy }), legacy: completed.legacy };
}
