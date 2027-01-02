import { convertCurrency } from "@/engine/portfolio/unifiedLedger";
import { sumLines } from "@/engine/portfolio/cashLedger";
import { buildReversalEvents, resolveActiveEvents, resolveSettlementDate } from "@/engine/portfolio/events";
import { CORPORATE_SUBTYPE } from "@/lib/corporateBonds";
import { PROVINCIAL_SUBTYPE } from "@/lib/provincialBonds";
import {
  EMPTY_ASSETS,
  type AssetClass,
  type AssetIncome,
  type AssetPosition,
  type AssetTrade,
  type Ccy,
  type InKind,
  type PortfolioAssets,
} from "@/types/portfolio";
import {
  newUuidV7,
  type AdjustEvent,
  type CashCurrency,
  type EconomicExposure,
  type EventEnvelope,
  type EventSource,
  type FxSnapshotRef,
  type InstrumentRef,
  type PortfolioEvent,
  type TransferInEvent,
} from "@/types/portfolioV2";
import type { BondCatalogItem, CalculatorSpecies, PortfolioPosition, PortfolioTrade } from "@/types/turbonos";

/**
 * Puente entre el libro de eventos v2 (lo único que se guarda) y las listas de operaciones y tenencias
 * que leen los motores y formularios que ya existen. Las listas se calculan desde los eventos, nunca se
 * guardan. Un cambio en una lista vuelve al libro como altas y reversiones, sin borrar nada.
 */

export interface LegacyPortfolio {
  positions: PortfolioPosition[];
  trades: PortfolioTrade[];
  assets: PortfolioAssets;
}

export const EMPTY_LEGACY: LegacyPortfolio = { positions: [], trades: [], assets: EMPTY_ASSETS };

export type CatalogMap = ReadonlyMap<string, BondCatalogItem>;
export const catalogMapOf = (catalog: readonly BondCatalogItem[]): CatalogMap => new Map(catalog.map((b) => [b.ticker, b]));

const positive = (v: number | null | undefined): number | null =>
  typeof v === "number" && Number.isFinite(v) && v > 0 ? v : null;

// ---------------------------------------------------------------------------
// Instrumentos
// ---------------------------------------------------------------------------

function bondEconomicExposure(bond: BondCatalogItem | undefined, species: CalculatorSpecies): EconomicExposure {
  if (!bond) return species === "ars" ? "ARS_FIXED" : "USD_HD";
  switch (bond.type) {
    case "HARD_DOLLAR":
    case "BOPREAL":
      return "USD_HD";
    case "CER":
      return "ARS_CER";
    case "TAMAR":
      return "ARS_TAMAR";
    case "DOLLAR_LINKED":
      return "ARS_DL";
    case "FIXED":
      return "ARS_FIXED";
    case "DUAL_CER_TAMAR":
    case "DUAL_TAMAR_DL":
      return "MIXED";
  }
}

export function makeBondInstrument(ticker: string, species: CalculatorSpecies, catalog: CatalogMap): InstrumentRef {
  const bond = catalog.get(ticker);
  const paysUsd = !bond || bond.type === "HARD_DOLLAR" || bond.type === "BOPREAL";
  const isCorporate = !bond || bond.subType === CORPORATE_SUBTYPE;
  const own = species === "ccl" ? bond?.tickerCCL : species === "mep" ? bond?.tickerMEP : ticker;
  const symbol = (paysUsd ? own : undefined) ?? ticker;
  const isProvincial = bond?.subType === PROVINCIAL_SUBTYPE;
  const prefix = isCorporate ? "ON" : "BONO";
  const quoteCurrency: CashCurrency = !paysUsd || species === "ars" ? "ARS" : species === "ccl" ? "USD_CCL" : "USD_MEP";
  return {
    // Sin ticker propio, dos especies en dólares no pueden compartir el identificador: valen distinto.
    instrumentId: `${prefix}:${symbol}${paysUsd && species !== "ars" && !own ? `:${species}` : ""}`,
    underlyingId: `${prefix}:${ticker}`,
    assetKind: isCorporate ? "on" : isProvincial ? "provincial" : "bond",
    symbol,
    species,
    quoteCurrency,
    paymentCurrency: !paysUsd ? "ARS" : species === "ccl" ? "USD_CCL" : "USD_MEP",
    economicExposure: bondEconomicExposure(bond, species),
    catalogSource: isCorporate ? "corporate_catalog" : isProvincial ? "provinciales_catalog" : "bonds_catalog",
  };
}

export type InstrumentClass = Exclude<AssetClass, "cash">;

const ASSET_META: Record<InstrumentClass, Pick<InstrumentRef, "assetKind" | "catalogSource"> & { prefix: string }> = {
  stock: { prefix: "EQ", assetKind: "stock", catalogSource: "equity_catalog" },
  cedear: { prefix: "CEDEAR", assetKind: "cedear", catalogSource: "equity_catalog" },
  fci: { prefix: "FCI", assetKind: "fci", catalogSource: "argentinadatos_fci" },
  other: { prefix: "OTHER", assetKind: "other", catalogSource: "manual" },
};

export function makeAssetInstrument(assetClass: InstrumentClass, symbol: string, currency: Ccy, name?: string): InstrumentRef {
  const { prefix, assetKind, catalogSource } = ASSET_META[assetClass];
  const quoteCurrency: CashCurrency = currency === "USD" ? "USD_MEP" : "ARS";
  return {
    instrumentId: `${prefix}:${symbol}`,
    underlyingId: `${prefix}:${symbol}`,
    assetKind,
    symbol,
    ...(name && name !== symbol ? { name } : {}),
    species: currency === "USD" ? "mep" : "ars",
    quoteCurrency,
    paymentCurrency: assetClass === "cedear" && currency === "ARS" ? "USD_CCL" : quoteCurrency,
    economicExposure:
      assetClass === "stock" ? "ARS_EQUITY" : assetClass === "cedear" ? "USD_EQUITY" : assetClass === "other" && currency === "USD" ? "USD_HD" : "MIXED",
    catalogSource,
  };
}

const isBondKind = (i: InstrumentRef) => i.assetKind === "bond" || i.assetKind === "on" || i.assetKind === "provincial";
const tickerOf = (i: InstrumentRef) => i.underlyingId.slice(i.underlyingId.indexOf(":") + 1);
const classOf = (i: InstrumentRef): InstrumentClass =>
  i.assetKind === "stock" || i.assetKind === "cedear" || i.assetKind === "fci" ? i.assetKind : "other";
const ccyOf = (c: CashCurrency): Ccy => (c === "ARS" ? "ARS" : "USD");

/** La clave de la tenencia en el libro de Cartera (`book.ts`). */
export const holdingKeyOf = (i: InstrumentRef): string =>
  isBondKind(i) ? `${i.assetKind === "on" ? "on" : "bond"}:${tickerOf(i)}:${i.species ?? "ars"}` : `${classOf(i)}:${i.symbol}`;

// ---------------------------------------------------------------------------
// De las listas a eventos
// ---------------------------------------------------------------------------

export interface AdapterContext {
  portfolioId: string;
  accountId: string;
  catalog: CatalogMap;
  source: EventSource;
  batchId: string | null;
  todayISO: string;
  /** Cada evento lleva un milisegundo más que el anterior: conserva el orden de carga dentro del día. */
  nextInstant: () => Date;
  /** Deja una marca para no repetir el mismo registro. */
  hashOf?: (kind: LegacyKind, id: string) => string | null;
}

export type LegacyKind = "trade" | "pos" | "at" | "ai" | "ap";

export function instantsFrom(now: Date): () => Date {
  let ms = now.getTime();
  return () => new Date(ms++);
}

const NO_FX = (asOf: string): FxSnapshotRef => ({ mep: null, ccl: null, a3500: null, source: "legacy_missing", asOf });
const fxFrom = (asOf: string, mep: number | null, ccl: number | null = null): FxSnapshotRef =>
  mep === null && ccl === null ? NO_FX(asOf) : { mep, ccl, a3500: null, source: "user", asOf };

type EnvelopeInput = Pick<EventEnvelope, "tradeDate" | "settlementCurrency" | "fxRefs"> &
  Partial<Pick<EventEnvelope, "settlementDate" | "settlementTerm" | "fees" | "note" | "snapshot" | "origin">>;

function envelope(ctx: AdapterContext, kind: LegacyKind, legacyId: string, p: EnvelopeInput): EventEnvelope {
  const now = ctx.nextInstant();
  return {
    id: newUuidV7(now),
    portfolioId: ctx.portfolioId,
    accountId: ctx.accountId,
    settlementDate: p.tradeDate,
    settlementTerm: "CI",
    fees: [],
    taxes: [],
    ...p,
    source: ctx.source,
    importBatchId: ctx.batchId,
    sourceRowHash: ctx.hashOf?.(kind, legacyId) ?? null,
    reversesEventId: null,
    legacyId,
    createdAt: now.toISOString(),
  };
}

export function bondTradeEvent(t: PortfolioTrade, ctx: AdapterContext): PortfolioEvent {
  const instrument = makeBondInstrument(t.ticker, t.species, ctx.catalog);
  const term = t.settlementTerm ?? "CI";
  const grossAmount = (t.nominalVN / 100) * t.pricePer100;
  const fee = t.feePct > 0 ? grossAmount * (t.feePct / 100) : 0;
  return {
    ...envelope(ctx, "trade", t.id, {
      tradeDate: t.date,
      settlementDate: t.settlementDate ?? resolveSettlementDate(t.date, term),
      settlementTerm: term,
      settlementCurrency: instrument.quoteCurrency,
      fxRefs: fxFrom(t.date, positive(t.fxMepAtTrade), positive(t.fxCclAtTrade)),
      fees: fee > 0 ? [{ kind: "broker", amount: fee, currency: instrument.quoteCurrency }] : [],
      note: t.notes,
    }),
    type: t.side,
    instrument,
    quantity: t.nominalVN,
    unitPrice: t.pricePer100,
    priceUnit: 100,
    grossAmount,
  };
}

const UNDATED = "Cargada sin fecha de compra";

export function bondPositionEvent(p: PortfolioPosition, ctx: AdapterContext): TransferInEvent {
  const instrument = makeBondInstrument(p.ticker, p.species, ctx.catalog);
  const date = p.asOfISO ?? ctx.todayISO;
  const price = positive(p.avgCostPrice);
  const cost = price === null ? null : (p.nominalVN / 100) * price;
  return {
    ...envelope(ctx, "pos", p.id, {
      tradeDate: date,
      settlementCurrency: instrument.quoteCurrency,
      fxRefs: NO_FX(date),
      snapshot: true,
      note: p.notes ? `${UNDATED} | ${p.notes}` : UNDATED,
    }),
    type: "TRANSFER_IN",
    instrument,
    quantity: p.nominalVN,
    carryCostArs: instrument.quoteCurrency === "ARS" ? cost : null,
    carryCostUsdMep: instrument.quoteCurrency === "USD_MEP" ? cost : null,
    carryCostNative: cost,
  };
}

export function assetTradeEvent(t: AssetTrade, ctx: AdapterContext): PortfolioEvent {
  const currency: CashCurrency = t.currency === "USD" ? "USD_MEP" : "ARS";
  const base = envelope(ctx, "at", t.id, {
    tradeDate: t.date,
    settlementCurrency: currency,
    fxRefs: fxFrom(t.date, positive(t.fxMepAtTrade)),
    fees: t.feeAmount > 0 && t.assetClass !== "cash" ? [{ kind: "broker", amount: t.feeAmount, currency }] : [],
    origin: t.source,
  });
  const grossAmount = t.quantity * t.price;
  if (t.assetClass === "cash") return { ...base, type: t.side === "BUY" ? "DEPOSIT" : "WITHDRAWAL", cashCurrency: currency, amount: grossAmount };
  return {
    ...base,
    type: t.side,
    instrument: makeAssetInstrument(t.assetClass, t.symbol, t.currency, t.name),
    quantity: t.quantity,
    unitPrice: t.price,
    priceUnit: 1,
    grossAmount,
  };
}

export function assetIncomeEvent(inc: AssetIncome, ctx: AdapterContext): PortfolioEvent {
  const currency: CashCurrency = inc.currency === "USD" ? "USD_MEP" : "ARS";
  const base = envelope(ctx, "ai", inc.id, {
    tradeDate: inc.date,
    settlementCurrency: currency,
    fxRefs: fxFrom(inc.date, positive(inc.fxMepAtDate)),
  });
  const instrument = inc.assetClass === "cash" ? null : makeAssetInstrument(inc.assetClass, inc.symbol, inc.currency);
  if (inc.kind === "DIVIDEND" && instrument) {
    return { ...base, type: "DIVIDEND", instrument, grossAmount: inc.amount, sharesHeld: null, exDate: inc.date, paymentDate: inc.date };
  }
  return {
    ...base,
    type: "ADJUST",
    instrument,
    cashCurrency: currency,
    quantityDelta: null,
    amountDelta: inc.amount,
    income: { kind: inc.kind, assetClass: inc.assetClass, symbol: inc.symbol },
    reason: `Renta legacy ${inc.kind} (${inc.symbol})`,
  };
}

export function assetPositionEvent(p: AssetPosition, ctx: AdapterContext): PortfolioEvent {
  const currency: CashCurrency = p.currency === "USD" ? "USD_MEP" : "ARS";
  const date = p.asOfISO ?? p.refPriceDate ?? ctx.todayISO;
  const mep = positive(p.costFxMep);
  const common = { tradeDate: date, settlementCurrency: currency, fxRefs: fxFrom(date, mep), snapshot: true, origin: p.source } as const;
  if (p.assetClass === "cash") {
    return { ...envelope(ctx, "ap", p.id, { ...common, note: "Saldo inicial de efectivo" }), type: "DEPOSIT", cashCurrency: currency, amount: p.quantity };
  }
  const avgCost = positive(p.avgCost);
  const cost = avgCost === null ? null : p.quantity * avgCost;
  const isUsd = p.currency === "USD";
  return {
    ...envelope(ctx, "ap", p.id, { ...common, note: UNDATED }),
    type: "TRANSFER_IN",
    instrument: makeAssetInstrument(p.assetClass, p.symbol, p.currency, p.name),
    quantity: p.quantity,
    carryCostArs: cost === null ? null : isUsd ? (mep === null ? null : cost * mep) : cost,
    carryCostUsdMep: cost === null ? null : isUsd ? cost : mep === null ? null : cost / mep,
    carryCostNative: cost,
    ...(positive(p.refPrice) !== null ? { refPrice: p.refPrice } : {}),
    ...(p.refPriceDate ? { refPriceDate: p.refPriceDate } : {}),
  };
}

function without<T extends object, K extends keyof T>(source: T, keys: readonly K[]): Omit<T, K> {
  const dropped = new Set<PropertyKey>(keys);
  return Object.fromEntries(Object.entries(source).filter(([key]) => !dropped.has(key))) as Omit<T, K>;
}

/** Una foto de un papel que ya tiene operaciones: queda anotada, pero no suma a la cantidad. */
function coverSnapshot(ev: TransferInEvent): AdjustEvent {
  const { quantity, carryCostNative, refPrice, refPriceDate } = ev;
  const base = without(ev, ["type", "quantity", "carryCostArs", "carryCostUsdMep", "carryCostNative", "refPrice", "refPriceDate", "counterpartyAccountId"]);
  const unit = isBondKind(ev.instrument) ? 100 : 1;
  return {
    ...base,
    type: "ADJUST",
    cashCurrency: null,
    quantityDelta: null,
    amountDelta: null,
    coveredSnapshot: {
      quantity,
      ...(carryCostNative != null ? { avgCost: (carryCostNative / quantity) * unit } : {}),
      ...(refPrice !== undefined ? { refPrice } : {}),
      ...(refPriceDate !== undefined ? { refPriceDate } : {}),
    },
    reason: "Tenencia sin fecha reemplazada por las operaciones cargadas",
  };
}

function uncoverSnapshot(ev: AdjustEvent & { instrument: InstrumentRef }, now: Date): TransferInEvent {
  const { quantity, avgCost, refPrice, refPriceDate } = ev.coveredSnapshot!;
  const base = without(ev, ["type", "cashCurrency", "quantityDelta", "amountDelta", "coveredSnapshot", "reason", "income"]);
  const cost = avgCost === undefined ? null : (quantity / (isBondKind(ev.instrument) ? 100 : 1)) * avgCost;
  const { quoteCurrency } = ev.instrument;
  return {
    ...base,
    id: newUuidV7(now),
    sourceRowHash: null,
    createdAt: now.toISOString(),
    type: "TRANSFER_IN",
    quantity,
    carryCostArs: cost === null ? null : convertCurrency(cost, quoteCurrency, "ARS", ev.fxRefs),
    carryCostUsdMep: cost === null ? null : convertCurrency(cost, quoteCurrency, "MEP", ev.fxRefs),
    carryCostNative: cost,
    ...(refPrice !== undefined ? { refPrice } : {}),
    ...(refPriceDate !== undefined ? { refPriceDate } : {}),
  };
}

const orderOf = (a: { date: string; id: string }, b: { date: string; id: string }) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id);

/** Todas las listas pasadas a eventos. Una tenencia de un papel con operaciones no suma, igual que en v1. */
export function legacyToEvents(data: LegacyPortfolio, ctx: AdapterContext): { events: PortfolioEvent[]; coveredSymbols: string[] } {
  const coveredSymbols: string[] = [];
  const traded = new Set<string>();
  const trades = [...data.trades].sort(orderOf).map((t) => bondTradeEvent(t, ctx));
  const assetTrades = [...data.assets.trades].sort(orderOf).map((t) => assetTradeEvent(t, ctx));
  for (const ev of [...trades, ...assetTrades]) if (ev.type === "BUY" || ev.type === "SELL") traded.add(holdingKeyOf(ev.instrument));
  const settle = (ev: PortfolioEvent): PortfolioEvent => {
    if (ev.type !== "TRANSFER_IN" || !traded.has(holdingKeyOf(ev.instrument))) return ev;
    coveredSymbols.push(ev.instrument.symbol);
    return coverSnapshot(ev);
  };
  return {
    events: [
      ...trades,
      ...data.positions.map((p) => settle(bondPositionEvent(p, ctx))),
      ...assetTrades,
      ...[...data.assets.incomes].sort(orderOf).map((i) => assetIncomeEvent(i, ctx)),
      ...data.assets.positions.map((p) => settle(assetPositionEvent(p, ctx))),
    ],
    coveredSymbols,
  };
}

// ---------------------------------------------------------------------------
// De eventos a las listas
// ---------------------------------------------------------------------------

/** El renglón que solo aporta un precio, no una cantidad. No es un registro: no se puede borrar ni editar. */
const PRICE_ONLY = "#precio";

type QuantityEvent = Extract<PortfolioEvent, { type: "BUY" | "SELL" | "TRANSFER_IN" | "TRANSFER_OUT" }> | (AdjustEvent & { instrument: InstrumentRef; quantityDelta: number });

const isQuantityEvent = (ev: PortfolioEvent): ev is QuantityEvent =>
  ev.type === "BUY" ||
  ev.type === "SELL" ||
  ev.type === "TRANSFER_IN" ||
  ev.type === "TRANSFER_OUT" ||
  (ev.type === "ADJUST" && ev.instrument !== null && ev.quantityDelta !== null && ev.quantityDelta !== 0);

const defined = <T extends object>(value: T): T =>
  Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as T;

const noteOf = (note: string | undefined) => (note === undefined || note === UNDATED ? undefined : note.replace(`${UNDATED} | `, ""));

/** Costo total de una transferencia en la moneda de la especie. null: no se sabe. */
function nativeCarry(ev: TransferInEvent): number | null {
  if (ev.carryCostNative != null) return ev.carryCostNative;
  const to = ev.instrument.quoteCurrency;
  const target = to === "ARS" ? "ARS" : to === "USD_MEP" ? "MEP" : "CCL";
  if (ev.carryCostArs !== null) return convertCurrency(ev.carryCostArs, "ARS", target, ev.fxRefs);
  return ev.carryCostUsdMep === null ? null : convertCurrency(ev.carryCostUsdMep, "USD_MEP", target, ev.fxRefs);
}

/** Una transferencia o un ajuste, como movimiento sin plata de por medio. */
function inKindOf(ev: Exclude<QuantityEvent, { type: "BUY" | "SELL" }>): { side: "BUY" | "SELL"; quantity: number; price: number; inKind: InKind; mep: number | null } {
  if (ev.type === "ADJUST") {
    return { side: ev.quantityDelta > 0 ? "BUY" : "SELL", quantity: Math.abs(ev.quantityDelta), price: 0, inKind: "adjust", mep: null };
  }
  if (ev.type === "TRANSFER_OUT") return { side: "SELL", quantity: ev.quantity, price: 0, inKind: "transfer", mep: null };
  const cost = nativeCarry(ev);
  const implied = ev.carryCostArs !== null && ev.carryCostUsdMep !== null && ev.carryCostUsdMep > 0 ? ev.carryCostArs / ev.carryCostUsdMep : null;
  return {
    side: "BUY",
    quantity: ev.quantity,
    price: cost === null ? 0 : (cost / ev.quantity) * (isBondKind(ev.instrument) ? 100 : 1),
    inKind: cost === null ? "unknownCost" : "transfer",
    mep: positive(implied) ?? positive(ev.fxRefs.mep),
  };
}

/**
 * Las listas de v1 calculadas desde los eventos vigentes. Una foto sin fecha es una tenencia mientras sea
 * lo único del papel; si además hay ventas, compras o transferencias, se suma con ellas.
 */
export function projectLegacy(events: readonly PortfolioEvent[]): LegacyPortfolio {
  const { active } = resolveActiveEvents(events);
  const out = { positions: [] as PortfolioPosition[], trades: [] as PortfolioTrade[], assets: { positions: [], trades: [], incomes: [] } as PortfolioAssets };
  const mixed = new Set<string>();
  const traded = new Set<string>();
  for (const ev of active) {
    if (!isQuantityEvent(ev)) continue;
    traded.add(holdingKeyOf(ev.instrument));
    if (ev.type !== "TRANSFER_IN" || !ev.snapshot) mixed.add(holdingKeyOf(ev.instrument));
  }

  for (const ev of active) {
    const id = ev.legacyId ?? ev.id;
    const date = ev.tradeDate;
    const source = ev.origin ?? "manual";
    if (ev.type === "DEPOSIT" || ev.type === "WITHDRAWAL") {
      if (ev.legacyId === undefined) continue;
      const currency = ccyOf(ev.cashCurrency);
      const base = { id, assetClass: "cash" as const, symbol: currency, currency, quantity: ev.amount, source };
      if (ev.snapshot) out.assets.positions.push(base);
      else out.assets.trades.push({ ...base, date, side: ev.type === "DEPOSIT" ? "BUY" : "SELL", price: 1, feeAmount: 0, fxMepAtTrade: ev.fxRefs.mep });
      continue;
    }
    if (ev.type === "DIVIDEND" || (ev.type === "ADJUST" && ev.income && ev.cashCurrency !== null && ev.amountDelta !== null)) {
      const currency = ev.type === "DIVIDEND" ? ev.settlementCurrency : ev.cashCurrency!;
      const net = (ev.type === "DIVIDEND" ? ev.grossAmount : ev.amountDelta!) - sumLines(ev.fees, currency) - sumLines(ev.taxes, currency);
      const isCable = currency === "USD_CCL" || currency === "USD_EXT";
      // El libro de acciones solo conoce pesos y MEP: el cable se lleva a MEP si se saben los dos dólares.
      const inMep = isCable ? convertCurrency(net, currency, "MEP", ev.fxRefs) : null;
      out.assets.incomes.push({
        id,
        date: ev.type === "DIVIDEND" ? (ev.exDate ?? date) : date,
        kind: ev.type === "DIVIDEND" ? "DIVIDEND" : ev.income!.kind,
        assetClass: ev.type === "DIVIDEND" ? classOf(ev.instrument) : ev.income!.assetClass,
        symbol: ev.type === "DIVIDEND" ? ev.instrument.symbol : ev.income!.symbol,
        currency: ccyOf(currency),
        amount: inMep ?? net,
        fxMepAtDate: ev.fxRefs.mep,
      });
      continue;
    }
    if (ev.type === "ADJUST" && ev.coveredSnapshot && ev.instrument) {
      const { quantity, avgCost, refPrice, refPriceDate } = ev.coveredSnapshot;
      if (!traded.has(holdingKeyOf(ev.instrument))) continue;
      if (isBondKind(ev.instrument)) {
        out.positions.push(defined({ id, ticker: tickerOf(ev.instrument), nominalVN: quantity, asOfISO: ev.tradeDate, avgCostPrice: avgCost, species: ev.instrument.species ?? "ars", notes: noteOf(ev.note) }));
      } else {
        out.assets.positions.push(
          defined({ id, assetClass: classOf(ev.instrument), symbol: ev.instrument.symbol, name: ev.instrument.name, currency: ccyOf(ev.instrument.quoteCurrency), quantity, asOfISO: ev.tradeDate, avgCost, costFxMep: positive(ev.fxRefs.mep) ?? undefined, refPrice, refPriceDate, source })
        );
      }
      continue;
    }
    if (!isQuantityEvent(ev)) continue;

    const { instrument } = ev;
    const isBond = isBondKind(instrument);
    if (ev.type === "BUY" || ev.type === "SELL") {
      const fees = sumLines([...ev.fees, ...ev.taxes], ev.settlementCurrency);
      if (isBond) {
        out.trades.push(
          defined({
            id,
            date,
            side: ev.type,
            ticker: tickerOf(instrument),
            species: instrument.species ?? "ars",
            nominalVN: ev.quantity,
            pricePer100: ev.unitPrice,
            feePct: ev.grossAmount > 0 ? (fees / ev.grossAmount) * 100 : 0,
            fxMepAtTrade: ev.fxRefs.mep,
            fxCclAtTrade: ev.fxRefs.ccl ?? undefined,
            notes: ev.note,
            settlementTerm: ev.settlementTerm === "CUSTOM" ? undefined : ev.settlementTerm,
            settlementDate: ev.settlementDate,
          })
        );
      } else {
        out.assets.trades.push(
          defined({ id, date, side: ev.type, assetClass: classOf(instrument), symbol: instrument.symbol, name: instrument.name, currency: ccyOf(ev.settlementCurrency), quantity: ev.quantity, price: ev.unitPrice, feeAmount: fees, fxMepAtTrade: ev.fxRefs.mep, source })
        );
      }
      continue;
    }

    const isPosition = ev.type === "TRANSFER_IN" && ev.snapshot === true && !mixed.has(holdingKeyOf(instrument));
    if (ev.type === "TRANSFER_IN" && (isPosition || (!isBond && ev.refPrice !== undefined))) {
      const cost = nativeCarry(ev);
      const avgCost = cost === null ? undefined : (cost / ev.quantity) * (isBond ? 100 : 1);
      if (isBond) {
        out.positions.push(defined({ id, ticker: tickerOf(instrument), nominalVN: ev.quantity, asOfISO: ev.tradeDate, avgCostPrice: avgCost, species: instrument.species ?? "ars", notes: noteOf(ev.note) }));
      } else {
        out.assets.positions.push(
          defined({ id: isPosition ? id : `${id}${PRICE_ONLY}`, assetClass: classOf(instrument), symbol: instrument.symbol, name: instrument.name, currency: ccyOf(instrument.quoteCurrency), quantity: ev.quantity, asOfISO: ev.tradeDate, avgCost, costFxMep: positive(ev.fxRefs.mep) ?? undefined, refPrice: ev.refPrice, refPriceDate: ev.refPriceDate, source })
        );
      }
      if (isPosition) continue;
    }
    const move = inKindOf(ev);
    if (isBond) {
      out.trades.push(
        defined({ id, date, side: move.side, ticker: tickerOf(instrument), species: instrument.species ?? "ars", nominalVN: move.quantity, pricePer100: move.price, feePct: 0, fxMepAtTrade: move.mep, fxCclAtTrade: ev.fxRefs.ccl ?? undefined, inKind: move.inKind, settlementDate: ev.settlementDate })
      );
    } else {
      out.assets.trades.push(
        defined({ id, date, side: move.side, assetClass: classOf(instrument), symbol: instrument.symbol, name: instrument.name, currency: ccyOf(instrument.quoteCurrency), quantity: move.quantity, price: move.price, feeAmount: 0, fxMepAtTrade: move.mep, inKind: move.inKind, source })
      );
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Un cambio en las listas, como altas y reversiones
// ---------------------------------------------------------------------------

function byId(data: LegacyPortfolio): Map<string, { kind: LegacyKind; id: string; value: object }> {
  const rows = new Map<string, { kind: LegacyKind; id: string; value: object }>();
  const add = (kind: LegacyKind, list: ReadonlyArray<{ id: string }>) => {
    for (const value of list) if (!value.id.endsWith(PRICE_ONLY)) rows.set(`${kind}:${value.id}`, { kind, id: value.id, value });
  };
  add("trade", data.trades);
  add("pos", data.positions);
  add("at", data.assets.trades);
  add("ap", data.assets.positions);
  add("ai", data.assets.incomes);
  return rows;
}

const fingerprint = (value: object) => JSON.stringify(Object.entries(value).filter(([, v]) => v !== undefined).sort(([a], [b]) => a.localeCompare(b)));

/**
 * Una foto sin fecha que quedó tapada por operaciones, o al revés. Una compra con fecha anterior o igual a
 * la foto ya está adentro de ella: contar las dos duplicaría la tenencia. Lo posterior a la foto se suma.
 */
export function settleSnapshots(events: readonly PortfolioEvent[], nextInstant: () => Date): PortfolioEvent[] {
  const { active } = resolveActiveEvents(events);
  const buys = new Map<string, string>();
  const traded = new Set<string>();
  for (const ev of active) {
    if (ev.type !== "BUY" && ev.type !== "SELL") continue;
    const key = `${ev.accountId}|${holdingKeyOf(ev.instrument)}`;
    traded.add(key);
    if (ev.type === "BUY" && ev.tradeDate < (buys.get(key) ?? "9999")) buys.set(key, ev.tradeDate);
  }
  const out: PortfolioEvent[] = [];
  const replace = (old: PortfolioEvent, make: (now: Date) => PortfolioEvent, reason: string) => {
    out.push(...buildReversalEvents([old], nextInstant().toISOString(), reason), make(nextInstant()));
  };
  for (const ev of active) {
    if (ev.type === "TRANSFER_IN" && ev.snapshot && (buys.get(`${ev.accountId}|${holdingKeyOf(ev.instrument)}`) ?? "9999") <= ev.tradeDate) {
      replace(ev, (now) => ({ ...coverSnapshot(ev), id: newUuidV7(now), sourceRowHash: null, createdAt: now.toISOString() }), "La compra cargada ya está en esta tenencia");
    }
    if (ev.type === "ADJUST" && ev.coveredSnapshot && ev.instrument && !traded.has(`${ev.accountId}|${holdingKeyOf(ev.instrument)}`)) {
      const covered = { ...ev, instrument: ev.instrument };
      replace(ev, (now) => uncoverSnapshot(covered, now), "Ya no hay operaciones: vuelve a contar la tenencia sin fecha");
    }
  }
  return out;
}

/**
 * Los eventos que llevan el libro de lo que hay a `next`. Lo que se agregó entra como alta, lo que falta se
 * anula con una reversión y lo que cambió hace las dos cosas. `scope` son los eventos que se están viendo.
 */
export function planLegacyChange(scope: readonly PortfolioEvent[], next: LegacyPortfolio, ctx: AdapterContext): PortfolioEvent[] {
  const { active } = resolveActiveEvents(scope);
  const before = byId(projectLegacy(scope));
  const after = byId(next);
  const eventOf = new Map(active.map((ev) => [ev.legacyId ?? ev.id, ev]));

  const dropped: PortfolioEvent[] = [];
  const added: LegacyPortfolio = { positions: [], trades: [], assets: { positions: [], trades: [], incomes: [] } };
  const accountOf = new Map<string, string>();
  const batchOf = new Map<string, string | null>();
  const add = (key: string) => {
    const { kind, value } = after.get(key)!;
    if (kind === "trade") added.trades.push(value as PortfolioTrade);
    else if (kind === "pos") added.positions.push(value as PortfolioPosition);
    else if (kind === "at") added.assets.trades.push(value as AssetTrade);
    else if (kind === "ap") added.assets.positions.push(value as AssetPosition);
    else added.assets.incomes.push(value as AssetIncome);
  };
  for (const [key, { id, value }] of before) {
    const now = after.get(key);
    if (now && fingerprint(now.value) === fingerprint(value)) continue;
    const ev = eventOf.get(id);
    if (!ev) continue;
    dropped.push(ev);
    if (now) {
      accountOf.set(id, ev.accountId);
      batchOf.set(id, ev.importBatchId);
      add(key);
    }
  }
  for (const key of after.keys()) if (!before.has(key)) add(key);

  const reason = "Corrección desde la cartera";
  const reversals = dropped.map((ev) => buildReversalEvents([ev], ctx.nextInstant().toISOString(), accountOf.has(ev.legacyId ?? ev.id) ? reason : "Anulado desde la cartera")[0]);
  const created = legacyToEvents(added, ctx).events.map((ev) => ({
    ...ev,
    accountId: accountOf.get(ev.legacyId!) ?? ev.accountId,
    // Lo importado y después corregido a mano sigue siendo de esa importación: deshacerla se lo lleva.
    importBatchId: ev.importBatchId ?? batchOf.get(ev.legacyId!) ?? null,
    // El motivo no está en las listas: lo que se corrige conserva el que tenía.
    ...(accountOf.has(ev.legacyId!) && eventOf.get(ev.legacyId!)?.rationale ? { rationale: eventOf.get(ev.legacyId!)!.rationale } : {}),
  }));
  // Si el papel ya tenía operaciones, la tenencia que entra ahora tampoco suma.
  const held = new Set(
    active.flatMap((ev) => ((ev.type === "BUY" || ev.type === "SELL") && !dropped.includes(ev) ? [`${ev.accountId}|${holdingKeyOf(ev.instrument)}`] : []))
  );
  const settled = created.map((ev) => (ev.type === "TRANSFER_IN" && held.has(`${ev.accountId}|${holdingKeyOf(ev.instrument)}`) ? coverSnapshot(ev) : ev));
  const plan = [...reversals, ...settled];
  return [...plan, ...settleSnapshots([...scope, ...plan], ctx.nextInstant)];
}
