import type { CashLine } from "@/engine/portfolio/book";
import { resolveActiveEvents } from "@/engine/portfolio/events";
import type { PortfolioHealthInput } from "@/engine/portfolio/health";
import type { ReturnPanel } from "@/engine/portfolio/returnPanel";
import { evaluateUnifiedPortfolio } from "@/engine/portfolio/unifiedLedger";
import { buildLotMoves, lotNominalsAtRecord } from "@/engine/tradeSettlement";
import { isoToDayNum, subArgSessions } from "@/lib/calendarAR";
import { holdingKeyOf, projectLegacy } from "@/lib/portfolio/eventAdapters";
import type { FeedKey, PortfolioBook, PriceAdjustment } from "@/types/portfolio";
import type {
  CashCurrency,
  CashLedgerState,
  EventEnvelope,
  FxSnapshotRef,
  InstrumentRef,
  MarketPriceInput,
  PortfolioEvent,
  UnifiedBookState,
  UnifiedValuationSnapshot,
} from "@/types/portfolioV2";
import type { CollectedCashflowItem } from "@/types/turbonos";

/**
 * Lo que une el libro de eventos con el libro que ve la pantalla: los eventos que la app deduce sola
 * (cupones, amortizaciones y splits), los renglones de caja y los precios con los que el valuador v2 tiene
 * que llegar al mismo total.
 */

type FxAt = (dateISO: string) => number | null;

/**
 * Completa el MEP y el CCL que falten con el cierre publicado de esa fecha. Es un dato de mercado, no una
 * aproximación: sin cierre cercano queda en null. No cambia lo guardado. Las fotos sin fecha no se tocan.
 */
export function withMarketFx(events: readonly PortfolioEvent[], mepAt?: FxAt, cclAt?: FxAt): PortfolioEvent[] {
  return events.map((ev) => {
    if (ev.snapshot || (ev.fxRefs.mep !== null && ev.fxRefs.ccl !== null)) return ev;
    const mep = ev.fxRefs.mep ?? mepAt?.(ev.tradeDate) ?? null;
    const ccl = ev.fxRefs.ccl ?? cclAt?.(ev.tradeDate) ?? null;
    if (mep === ev.fxRefs.mep && ccl === ev.fxRefs.ccl) return ev;
    return { ...ev, fxRefs: { ...ev.fxRefs, mep, ccl, source: ev.fxRefs.source === "legacy_missing" ? "al30_close" : ev.fxRefs.source } };
  });
}

/** Un split cargado a mano y el que trae la historia son el mismo si caen con pocos días de diferencia. */
const SAME_SPLIT_DAYS = 7;
const feedOf = (i: InstrumentRef): FeedKey | null =>
  i.assetKind === "stock" ? `stocks:${i.symbol}` : i.assetKind === "cedear" ? `cedears:${i.symbol}` : null;
const isNear = (a: string, b: string) => Math.abs(isoToDayNum(a) - isoToDayNum(b)) <= SAME_SPLIT_DAYS;

/** Los splits de la historia más los cargados a mano que la historia no conoce. */
export function mergeUserSplits(known: readonly PriceAdjustment[], events: readonly PortfolioEvent[]): PriceAdjustment[] {
  const own = resolveActiveEvents(events).active.flatMap((ev): PriceAdjustment[] => {
    const key = ev.type === "SPLIT" ? feedOf(ev.instrument) : null;
    return ev.type === "SPLIT" && key && !known.some((k) => k.key === key && isNear(k.date, ev.effectiveDate))
      ? [{ key, date: ev.effectiveDate, factor: ev.factor }]
      : [];
  });
  const unique = new Map(own.map((a) => [`${a.key}|${a.date}`, a]));
  return [...known, ...unique.values()];
}

export interface DerivedInput {
  /** Los eventos que se están viendo, con sus reversiones. */
  events: readonly PortfolioEvent[];
  collected: readonly CollectedCashflowItem[];
  adjustments: readonly PriceAdjustment[];
  todayISO: string;
}

const SYSTEM_TIME = "1970-01-01T00:00:00.000Z";

/**
 * Eventos que no carga el usuario ni se guardan: cada vez se deducen de los nominales, el prospecto y la
 * historia. Un pago se reparte entre las cuentas según los nominales que cada una tenía en la fecha de registro.
 */
export function deriveSystemEvents({ events, collected, adjustments, todayISO }: DerivedInput): PortfolioEvent[] {
  const { active } = resolveActiveEvents(events);
  const out: PortfolioEvent[] = [];
  const base = (id: string, accountId: string, portfolioId: string, date: string, currency: CashCurrency, fxRefs: FxSnapshotRef): EventEnvelope => ({
    id: `sys:${id}`,
    portfolioId,
    accountId,
    tradeDate: date,
    settlementDate: date,
    settlementTerm: "CI",
    settlementCurrency: currency,
    fxRefs,
    fees: [],
    taxes: [],
    source: "system_flow",
    importBatchId: null,
    sourceRowHash: null,
    reversesEventId: null,
    createdAt: SYSTEM_TIME,
  });

  const accounts = [...new Set(active.map((ev) => ev.accountId))];
  const portfolioId = active[0]?.portfolioId ?? "";
  const instruments = new Map<string, InstrumentRef>();
  for (const ev of active) if ("instrument" in ev && ev.instrument) instruments.set(holdingKeyOf(ev.instrument), ev.instrument);
  const byTicker = new Map([...instruments.values()].flatMap((i) => (i.species ? [[`${i.underlyingId.split(":")[1]}|${i.species}`, i] as const] : [])));
  const accountOf = new Map(active.map((ev) => [ev.legacyId ?? ev.id, ev.accountId]));
  const { trades } = projectLegacy(active);
  const movesOf = new Map(accounts.map((id) => [id, buildLotMoves(trades.filter((t) => accountOf.get(t.id) === id))]));

  collected.forEach((c, index) => {
    const instrument = byTicker.get(`${c.ticker}|${c.species}`);
    const recordDate = c.recordDate ?? c.date;
    if (!instrument || !(c.nominalHeld > 0)) return;
    const held = accounts.flatMap((id) => {
      const vn = lotNominalsAtRecord(movesOf.get(id)?.get(c.ticker)?.get(c.species) ?? [], recordDate);
      return vn > 0 ? [{ id, vn }] : [];
    });
    const total = held.reduce((s, h) => s + h.vn, 0);
    for (const { id: accountId, vn } of held) {
      const share = vn / total;
      const nominalHeld = c.nominalHeld * share;
      const mep = c.amountUsd > 0 && c.amountArs > 0 ? c.amountArs / c.amountUsd : null;
      const isCable = instrument.paymentCurrency === "USD_CCL";
      const fxRefs: FxSnapshotRef = {
        mep,
        ccl: isCable && c.totalAmount > 0 && c.amountArs > 0 ? c.amountArs / c.totalAmount : null,
        a3500: null,
        source: mep === null ? "legacy_missing" : "al30_close",
        asOf: c.date,
      };
      const env = (kind: string) => base(`${kind}:${accountId}:${c.ticker}:${c.species}:${c.date}:${index}`, accountId, portfolioId, recordDate, instrument.paymentCurrency, fxRefs);
      const common = { instrument, nominalHeld, recordDate, paymentDate: c.paymentDate ?? c.date, ...(c.detail ? { detail: c.detail } : {}) };
      if (c.couponAmount > 0) out.push({ ...env("cupon"), ...common, type: "COUPON", grossAmount: c.couponAmount * share });
      if (!(c.principalAmount > 0)) continue;
      const amortUnitsPer100 = c.amortUnitsPer100 ?? 0;
      const residualBeforePer100 = c.residualBeforePer100 ?? 0;
      out.push({ ...env("amort"), ...common, type: "AMORTIZATION", grossAmount: c.principalAmount * share, amortUnitsPer100, residualBeforePer100 });
      if (amortUnitsPer100 > 0 && residualBeforePer100 - amortUnitsPer100 <= 1e-9) {
        // Con la última amortización el bono deja de existir: los nominales salen de la tenencia.
        out.push({ ...env("cierre"), type: "ADJUST", instrument, cashCurrency: null, quantityDelta: -nominalHeld, amountDelta: null, reason: "Amortización final" });
      }
    }
  });

  const own = active.flatMap((ev) => (ev.type === "SPLIT" ? [ev] : []));
  for (const a of adjustments) {
    if (a.date > todayISO) continue;
    for (const instrument of instruments.values()) {
      if (feedOf(instrument) !== a.key) continue;
      for (const accountId of accounts) {
        if (own.some((ev) => ev.accountId === accountId && feedOf(ev.instrument) === a.key && isNear(ev.effectiveDate, a.date))) continue;
        out.push({
          ...base(`split:${accountId}:${a.key}:${a.date}`, accountId, portfolioId, a.date, instrument.quoteCurrency, { mep: null, ccl: null, a3500: null, source: "legacy_missing", asOf: a.date }),
          type: "SPLIT",
          instrument,
          factor: a.factor,
          effectiveDate: a.date,
        });
      }
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Caja
// ---------------------------------------------------------------------------

export const CASH_NAME: Record<CashCurrency, string> = {
  ARS: "Pesos",
  USD_MEP: "Dólares MEP",
  USD_CCL: "Dólares cable",
  USD_EXT: "Dólares en el exterior",
};
/** Para el medio de una frase: "dólares MEP". */
export const cashName = (c: CashCurrency): string => CASH_NAME[c][0].toLowerCase() + CASH_NAME[c].slice(1);
/** `cash:USD` es la clave que ya usan los motores para los dólares MEP. */
const cashSuffix = (c: CashCurrency) => (c === "USD_MEP" ? "USD" : c);
const DUST = 0.005;

/** Los saldos, las cauciones y los cobros pendientes como tenencias, sumando las cuentas. */
export function cashLinesOf(cash: CashLedgerState): CashLine[] {
  const total = <T,>(rows: readonly T[], currency: (r: T) => CashCurrency, amount: (r: T) => number) => {
    const sums = new Map<CashCurrency, number>();
    for (const r of rows) sums.set(currency(r), (sums.get(currency(r)) ?? 0) + amount(r));
    return [...sums].filter(([, v]) => Math.abs(v) >= DUST);
  };
  const line = (kind: CashLine["kind"], prefix: string, name: (c: CashCurrency) => string) => ([currency, amount]: [CashCurrency, number]): CashLine => ({
    key: `cash:${prefix}${cashSuffix(currency)}`,
    kind,
    symbol: name(currency),
    name: name(currency),
    currency,
    amount,
  });
  return [
    ...total(cash.balances, (b) => b.currency, (b) => b.netTotal).map(line("balance", "", (c) => CASH_NAME[c])),
    ...total(cash.openCauciones, (c) => c.currency, (c) => c.carryingValue).map(line("caucion", "caucion:", (c) => `Caución en ${cashName(c)}`)),
    ...total(cash.receivables, (r) => r.currency, (r) => r.netAmount).map(line("receivable", "cobro:", (c) => `Por cobrar en ${cashName(c)}`)),
  ];
}

// ---------------------------------------------------------------------------
// Valuación y salud
// ---------------------------------------------------------------------------

/** Más de tres ruedas sin un precio nuevo. */
const STALE_SESSIONS = 3;

/** Fecha del último precio de cada tenencia. null: no se sabe. */
function lastPriceDates(book: PortfolioBook, panel: ReturnPanel | null): Map<string, string | null> {
  return new Map(
    book.holdings.map((h) => {
      if (h.priceSource === "file") return [h.key, h.priceDate];
      if ((h.tradedArs ?? 0) > 0 || !h.feedKey || !panel) return [h.key, book.dateISO];
      const closes = panel.history.prices[h.feedKey];
      const last = closes?.findLastIndex((p) => p !== null) ?? -1;
      return [h.key, last < 0 ? book.dateISO : panel.dates[last]];
    })
  );
}

function marketPrices(book: PortfolioBook, unified: UnifiedBookState, panel: ReturnPanel | null): Record<string, MarketPriceInput> {
  const holdings = new Map(book.holdings.map((h) => [h.key, h]));
  const dates = lastPriceDates(book, panel);
  const cutoff = subArgSessions(book.dateISO, STALE_SESSIONS);
  const prices: Record<string, MarketPriceInput> = {};
  for (const { instrument } of unified.lots) {
    const h = holdings.get(holdingKeyOf(instrument));
    if (!h) continue;
    const currency: CashCurrency = h.currency === "ARS" ? "ARS" : h.species === "ccl" ? "USD_CCL" : "USD_MEP";
    const priceDate = dates.get(h.key) ?? null;
    const toArs = currency === "ARS" ? 1 : currency === "USD_CCL" ? book.fx.ccl : book.fx.mep;
    const theoretical = h.price === null && h.theoreticalValueArs != null && toArs !== null ? ((h.theoreticalValueArs / toArs) * h.priceUnit) / h.quantity : null;
    prices[instrument.instrumentId] = {
      price: h.price,
      priceUnit: h.priceUnit,
      currency,
      marketStatus: h.price === null ? "missing" : priceDate === null || priceDate < cutoff ? "stale" : "live",
      priceDate,
      source: h.priceSource === "file" ? "archivo" : "mercado",
      ...(theoretical !== null ? { theoreticalPrice: theoretical, theoreticalSource: "DCF" } : {}),
    };
  }
  return prices;
}

/** Sin caja: el patrimonio son solo los activos. El saldo no se borra, se deja de contar. */
export const withoutCash = (book: UnifiedBookState): UnifiedBookState => ({
  ...book,
  cash: { ...book.cash, balances: [], receivables: [], openCauciones: [] },
});

/**
 * Valúa el libro v2 con los precios de la pantalla. La reconciliación compara dos cuentas independientes:
 * el patrimonio del libro de eventos contra el total del libro que se muestra.
 */
export function valuePortfolio(unified: UnifiedBookState, book: PortfolioBook, panel: ReturnPanel | null): UnifiedValuationSnapshot {
  const snapshot = evaluateUnifiedPortfolio(unified, {
    asOfISO: unified.asOfDate,
    reportCurrency: "ARS",
    pricesByInstrumentId: marketPrices(book, unified, panel),
    liveFx: { mep: book.fx.mep, ccl: book.fx.ccl },
  });
  if (snapshot.nav === null) return snapshot;
  const reconciliationDiff = Math.max(snapshot.quality.reconciliationDiff, Math.abs(snapshot.nav - book.totalArs));
  return { ...snapshot, quality: { ...snapshot.quality, reconciliationDiff } };
}

/** El total en pesos, o null si falta el dólar de un saldo o el precio de todos los activos: una parte sola engaña. */
export function knownTotalArs(snapshot: UnifiedValuationSnapshot, book: PortfolioBook): number | null {
  const assets = book.holdings.filter((h) => h.holdingClass !== "cash");
  return snapshot.nav === null || (assets.length > 0 && assets.every((h) => h.price === null)) ? null : book.totalArs;
}

export function healthInput(params: {
  snapshot: UnifiedValuationSnapshot;
  book: PortfolioBook;
  /** Claves pedidas que no tienen historia o no se pudieron bajar. */
  missingKeys: readonly FeedKey[];
  storageStatus: PortfolioHealthInput["storageStatus"];
  lastBackupAt: string | null;
  lastWriteError: string | null;
  investedOnly: boolean;
  now: Date;
}): PortfolioHealthInput {
  const { snapshot, book } = params;
  const missing = new Set<string>(params.missingKeys);
  const without = book.holdings.filter((h) => h.feedKey !== null && missing.has(h.feedKey));
  const stale = new Set(snapshot.quality.staleIds);
  const staleValue = snapshot.positions.reduce((s, p) => (stale.has(p.lot.instrument.instrumentId) ? s + (p.marketValue.value ?? 0) : s), 0);
  return {
    quality: snapshot.quality,
    staleSharePct: snapshot.nav !== null && snapshot.nav > 0 ? (staleValue / snapshot.nav) * 100 : 0,
    missingHistoryIds: [...new Set(without.map((h) => h.symbol))],
    missingHistoryNavPct: without.reduce((s, h) => s + Math.abs(h.weightPct), 0),
    storageStatus: params.storageStatus,
    backupAgeDays: params.lastBackupAt === null ? null : Math.max(0, (params.now.getTime() - Date.parse(params.lastBackupAt)) / 86_400_000),
    lastWriteError: params.lastWriteError,
    investedOnly: params.investedOnly,
  };
}
