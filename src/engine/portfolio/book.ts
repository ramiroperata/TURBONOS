/**
 * La cartera entera en una sola lista: junta el libro de bonos y ONs con el de acciones, CEDEARs,
 * fondos y efectivo. Todas las solapas de Cartera leen de acá.
 */
import { buildAssetLedger, type AssetLot } from "@/engine/portfolio/assetLedger";
import { atPutHorizon } from "@/engine/putHorizon";
import { computeVolumeAnalytics } from "@/engine/volumeEngine";
import { CORPORATE_SUBTYPE } from "@/lib/corporateBonds";
import type {
  AssetClass,
  AssetQuote,
  AssetResult,
  BookHolding,
  BookMove,
  FeedKey,
  FundQuote,
  LastTrade,
  PortfolioAssets,
  PortfolioBook,
  PriceAdjustment,
} from "@/types/portfolio";
import type {
  BondValuation,
  CalculatorSpecies,
  HistoricalPoint,
  LiveFxSnapshot,
  MarketQuote,
  PortfolioLedgerAnalytics,
  PortfolioTrade,
} from "@/types/turbonos";

/** El mismo que usa el libro de bonos cuando no hay MEP en vivo. */
const FALLBACK_MEP = 1500;

export const ASSET_CLASS_LABEL: Record<AssetClass, string> = {
  stock: "Acciones",
  cedear: "CEDEARs",
  fci: "Fondos",
  cash: "Efectivo",
  other: "Otros",
};

export const bondKey = (ticker: string, species: CalculatorSpecies, isCorporate: boolean) =>
  `${isCorporate ? "on" : "bond"}:${ticker}:${species}`;

/** Resultado del día de un valor que cambió `pct`, medido en la moneda que cambió `fxPct`. */
const dayPnl = (value: number, pct: number) => (pct > -100 ? value - value / (1 + pct / 100) : 0);

/** Con qué ticker cotiza un bono en la especie pedida. */
export function speciesTicker(v: BondValuation, species: CalculatorSpecies): string {
  if (species === "mep") return v.bond.tickerMEP ?? v.bond.ticker;
  if (species === "ccl") return v.bond.tickerCCL ?? v.bond.ticker;
  return v.bond.ticker;
}

interface DayMove {
  dayChangePct: number | null;
  dayPnlArs: number | null;
  dayPnlUsd: number | null;
}

/** Variación del día en las dos monedas. En la otra moneda hace falta saber cuánto se movió el dólar. */
function dayMove(p: {
  valueArs: number;
  valueUsd: number;
  currency: "ARS" | "USD";
  pct: number | null;
  /** Variación del dólar con el que se valúa, en %. */
  fxPct: number | null;
}): DayMove {
  if (p.pct === null) return { dayChangePct: null, dayPnlArs: null, dayPnlUsd: null };
  const own = 1 + p.pct / 100;
  const fx = p.fxPct === null ? null : 1 + p.fxPct / 100;
  const inArs = p.currency === "ARS" ? own : fx === null ? null : own * fx;
  const inUsd = p.currency === "USD" ? own : fx === null || !(fx > 0) ? null : own / fx;
  return {
    dayChangePct: p.pct,
    dayPnlArs: inArs === null ? null : dayPnl(p.valueArs, (inArs - 1) * 100),
    dayPnlUsd: inUsd === null ? null : dayPnl(p.valueUsd, (inUsd - 1) * 100),
  };
}

export interface SessionVolumes {
  /** Pesos de cada bono, con todas sus especies, por ticker del catálogo. */
  bondsArs: Readonly<Record<string, number>>;
  /** Nominales de cada acción y CEDEAR. */
  assets: Readonly<Partial<Record<FeedKey, number>>>;
}

/** Lo operado en una rueda según lo guardado. Lo de otra fecha no cuenta. */
export function sessionVolumes(
  dateISO: string,
  bondSeries: Readonly<Record<string, readonly HistoricalPoint[]>>,
  lastTrades: Readonly<Record<string, LastTrade>>
): SessionVolumes {
  const bondsArs: Record<string, number> = {};
  for (const [ticker, series] of Object.entries(bondSeries)) {
    const volumeArsM = series.findLast((p) => p.date === dateISO && p.isReal !== false)?.volumeArsM ?? 0;
    if (volumeArsM > 0) bondsArs[ticker] = volumeArsM * 1_000_000;
  }
  const assets: Partial<Record<FeedKey, number>> = {};
  for (const [key, { date, volume }] of Object.entries(lastTrades)) {
    if (date === dateISO) assets[key as FeedKey] = volume;
  }
  return { bondsArs, assets };
}

export interface BookInput {
  ledger: PortfolioLedgerAnalytics;
  /** Operaciones de bonos y ONs, las mismas que entraron en `ledger`. */
  trades: PortfolioTrade[];
  valuations: BondValuation[];
  /** Cotizaciones de bonos y ONs. */
  quotes: Record<string, MarketQuote>;
  assets: PortfolioAssets;
  /** Cotizaciones de acciones y CEDEARs, por símbolo. */
  assetQuotes: Record<string, AssetQuote>;
  /** Por el nombre del fondo en la cartera. */
  funds: Record<string, FundQuote>;
  /** Lo operado en la rueda de `dateISO`, para cuando la cotización ya no lo trae. */
  sessionVolumes?: SessionVolumes;
  /** Splits, de la historia de precios. */
  adjustments?: readonly PriceAdjustment[];
  liveFx: LiveFxSnapshot;
  officialFx: number | null;
  dateISO: string;
}

const refPrice = (q: { last: number | null; bid?: number | null; ask?: number | null } | undefined): number | null =>
  q ? (q.last ?? q.bid ?? q.ask ?? null) : null;

function bondHoldings(input: BookInput): BookHolding[] {
  const { ledger, valuations, quotes, liveFx } = input;
  const byTicker = new Map(valuations.map((v) => [v.bond.ticker, v]));
  const volumes = computeVolumeAnalytics({ catalog: valuations.map((v) => v.bond), quotes, liveFx }).volumeArsMByTicker;

  return ledger.holdings.flatMap((h): BookHolding[] => {
    const { ticker, species } = h.position;
    const v = byTicker.get(ticker);
    if (!v) return [];
    const isCorporate = v.bond.subType === CORPORATE_SUBTYPE;
    // La especie que efectivamente dio el precio: un bono en pesos guardado como "mep" cotiza en pesos.
    const quoted = h.currency === "USD" ? species : "ars";
    const feedTicker = speciesTicker(v, quoted);
    const rated = atPutHorizon(v);
    return [
      {
        key: bondKey(ticker, species, isCorporate),
        holdingClass: isCorporate ? "on" : "bond",
        symbol: ticker,
        name: h.bondName,
        familyLabel: h.familyLabel,
        species,
        currency: h.currency,
        quantity: h.position.nominalVN,
        priceUnit: 100,
        price: h.pricePer100,
        priceSource: h.pricePer100 === null ? "model" : "live",
        priceDate: null,
        ...dayMove({
          valueArs: h.marketValueArs,
          valueUsd: h.marketValueUsd,
          currency: h.currency,
          pct: quotes[feedTicker]?.pctChange ?? null,
          fxPct: quoted === "ccl" ? liveFx.cclPctChange : liveFx.mepPctChange,
        }),
        valueArs: h.marketValueArs,
        valueUsd: h.marketValueUsd,
        weightPct: 0,
        avgCost: h.avgCostPriceNative,
        costArs: h.costValueArs,
        costUsd: h.costValueUsd,
        pnlArs: h.unrealizedPnlArs,
        pnlArsPct: h.unrealizedPnlPct,
        pnlUsd: h.unrealizedPnlUsd,
        pnlUsdPct: h.unrealizedPnlUsdPct,
        firstBuyDate: h.firstBuyDate,
        modifiedDuration: h.modifiedDuration,
        dv01Usd: h.dv01Usd,
        maturityDate: rated.putHorizon?.date ?? v.bond.maturityDate,
        yieldPct: h.nativeYieldPct,
        yieldLabel: h.nativeYieldLabel,
        tradedArs: volumes[ticker] !== undefined ? volumes[ticker] * 1_000_000 : (input.sessionVolumes?.bondsArs[ticker] ?? null),
        feedKey: `bonds:${feedTicker}`,
        fromTrades: h.isFromTrades,
        positionId: h.isFromTrades ? null : h.position.id,
      },
    ];
  });
}

function assetHolding(lot: AssetLot, input: BookInput, mep: number): BookHolding {
  const { assetQuotes, funds, liveFx } = input;
  const isUsd = lot.currency === "USD";
  let price: number | null = null;
  let priceSource: BookHolding["priceSource"] = "live";
  let priceDate: string | null = null;
  let pct: number | null = null;
  let tradedArs: number | null = null;
  let feedKey: FeedKey | null = null;

  if (lot.assetClass === "cash") {
    price = 1;
    pct = 0;
  } else if (lot.assetClass === "stock" || lot.assetClass === "cedear") {
    feedKey = `${lot.assetClass === "stock" ? "stocks" : "cedears"}:${lot.symbol}`;
    const pesos = assetQuotes[lot.symbol];
    const pesosPrice = refPrice(pesos);
    // La especie en pesos es la que más opera: en dólares se muestra al MEP, sin depender de la D.
    price = pesosPrice === null ? null : isUsd ? pesosPrice / mep : pesosPrice;
    // Sin volumen en la cotización, la variación es de esta rueda solo si la historia dice que operó.
    const volume = pesos?.volume ?? input.sessionVolumes?.assets[feedKey] ?? 0;
    const own = volume > 0 ? (pesos?.pctChange ?? null) : null;
    pct =
      own === null || !isUsd
        ? own
        : liveFx.mepPctChange === null
          ? null
          : ((1 + own / 100) / (1 + liveFx.mepPctChange / 100) - 1) * 100;
    if (volume > 0 && pesosPrice !== null) tradedArs = volume * pesosPrice;
  } else if (lot.assetClass === "fci" && funds[lot.symbol]) {
    const fund = funds[lot.symbol];
    price = fund.currency === lot.currency ? fund.price : isUsd ? fund.price / mep : fund.price * mep;
    priceSource = "file";
    priceDate = fund.date;
  }
  if (price === null && lot.savedPrice !== null) {
    price = lot.savedPrice.price;
    priceSource = "file";
    priceDate = lot.savedPrice.date;
  }
  if (price === null) priceSource = "model";

  const native = lot.quantity * (price ?? 0);
  const valueArs = isUsd ? native * mep : native;
  const valueUsd = isUsd ? native : native / mep;
  const hasCost = lot.assetClass !== "cash" && lot.costArs !== null && lot.costUsd !== null && lot.costArs > 0;
  const costArs = hasCost ? lot.costArs : null;
  const costUsd = hasCost ? lot.costUsd : null;
  const pnlArs = costArs !== null && price !== null ? valueArs - costArs : null;
  const pnlUsd = costUsd !== null && price !== null ? valueUsd - costUsd : null;
  return {
    key: lot.key,
    holdingClass: lot.assetClass,
    symbol: lot.symbol,
    name: lot.name,
    familyLabel: ASSET_CLASS_LABEL[lot.assetClass],
    species: null,
    currency: lot.currency,
    quantity: lot.quantity,
    priceUnit: 1,
    price,
    priceSource,
    priceDate,
    ...dayMove({ valueArs, valueUsd, currency: lot.currency, pct, fxPct: liveFx.mepPctChange }),
    valueArs,
    valueUsd,
    weightPct: 0,
    avgCost: hasCost && lot.quantity > 0 ? (isUsd ? lot.costUsd! : lot.costArs!) / lot.quantity : null,
    costArs,
    costUsd,
    pnlArs,
    pnlArsPct: pnlArs !== null && costArs ? (pnlArs / costArs) * 100 : null,
    pnlUsd,
    pnlUsdPct: pnlUsd !== null && costUsd ? (pnlUsd / costUsd) * 100 : null,
    firstBuyDate: lot.firstBuyDate,
    modifiedDuration: null,
    dv01Usd: null,
    maturityDate: null,
    yieldPct: null,
    yieldLabel: null,
    tradedArs,
    feedKey,
    fromTrades: lot.fromTrades,
    positionId: lot.position?.id ?? null,
  };
}

const withTotal = (r: Omit<AssetResult, "totalArs" | "totalUsd">): AssetResult => ({
  ...r,
  totalArs: r.unrealizedArs + r.realizedArs + r.incomeArs,
  totalUsd: r.unrealizedUsd + r.realizedUsd + r.incomeUsd,
});

/** Movimientos de bonos y ONs, con los mismos importes que usa su libro. */
function bondMoves(input: BookInput, corporates: ReadonlySet<string>, mep: number): BookMove[] {
  const { trades, valuations, ledger } = input;
  const byTicker = new Map(valuations.map((v) => [v.bond.ticker, v]));
  const open = new Map<string, number>();
  const moves: BookMove[] = [];
  for (const t of [...trades].sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id))) {
    const v = byTicker.get(t.ticker);
    if (!v) continue;
    const isUsdBond = v.bond.type === "HARD_DOLLAR" || v.bond.type === "BOPREAL";
    const isUsd = isUsdBond && t.species !== "ars";
    const fx = t.fxMepAtTrade > 0 ? t.fxMepAtTrade : mep;
    const key = bondKey(t.ticker, t.species, corporates.has(t.ticker));
    const held = open.get(key) ?? 0;
    const quantity = t.side === "BUY" ? t.nominalVN : Math.min(held, t.nominalVN);
    if (!(quantity > 0)) continue;
    open.set(key, t.side === "BUY" ? held + quantity : held - quantity);
    const gross = (quantity / 100) * t.pricePer100;
    const native = gross * (1 + ((t.side === "BUY" ? 1 : -1) * t.feePct) / 100);
    moves.push({
      date: t.date,
      key,
      kind: t.side,
      quantity,
      amountArs: isUsd ? native * fx : native,
      amountUsd: isUsd ? native : native / fx,
    });
  }
  for (const c of ledger.collectedCashflows) {
    moves.push({
      date: c.paymentDate ?? c.date,
      key: bondKey(c.ticker, c.species, corporates.has(c.ticker)),
      kind: "INCOME",
      quantity: 0,
      amountArs: c.amountArs,
      amountUsd: c.amountUsd,
    });
  }
  return moves;
}

export function buildPortfolioBook(input: BookInput): PortfolioBook {
  const { ledger, assets, liveFx } = input;
  const mep = liveFx.mep ?? FALLBACK_MEP;
  const ccl = liveFx.ccl ?? mep;
  const corporates = new Set(input.valuations.filter((v) => v.bond.subType === CORPORATE_SUBTYPE).map((v) => v.bond.ticker));
  const assetLedger = buildAssetLedger(assets, mep, input.adjustments);

  const open = [
    ...bondHoldings(input),
    ...assetLedger.lots.filter((l) => l.quantity > 0).map((l) => assetHolding(l, input, mep)),
  ];
  const totalArs = open.reduce((s, h) => s + h.valueArs, 0);
  const holdings = open
    .map((h) => ({ ...h, weightPct: totalArs > 0 ? (h.valueArs / totalArs) * 100 : 0 }))
    .sort((a, b) => b.valueArs - a.valueArs);
  const byKey = new Map(holdings.map((h) => [h.key, h]));

  // Con costo y sin precio no hay resultado: contarlo en cero achicaría el rendimiento del resto.
  const unpriced = new Set(holdings.filter((h) => h.costArs !== null && h.pnlArs === null).map((h) => h.key));

  const results = [
    ...ledger.lotResults.map((l) => {
      const key = bondKey(l.ticker, l.species, corporates.has(l.ticker));
      const holding = byKey.get(key);
      return withTotal({
        key,
        symbol: l.ticker,
        name: l.bondName,
        holdingClass: corporates.has(l.ticker) ? "on" : "bond",
        familyLabel: l.familyLabel,
        isOpen: l.isOpen,
        investedArs: l.investedArs,
        investedUsd: l.investedUsd,
        unrealizedArs: holding?.pnlArs ?? 0,
        unrealizedUsd: holding?.pnlUsd ?? 0,
        realizedArs: l.realizedArs,
        realizedUsd: l.realizedUsd,
        incomeArs: l.couponsArs,
        incomeUsd: l.couponsUsd,
      });
    }),
    ...assetLedger.lots
      .filter((l) => l.assetClass !== "cash")
      .map((l) => {
        const holding = byKey.get(l.key);
        return withTotal({
          key: l.key,
          symbol: l.symbol,
          name: l.name,
          holdingClass: l.assetClass,
          familyLabel: ASSET_CLASS_LABEL[l.assetClass],
          isOpen: l.quantity > 0,
          investedArs: l.investedArs,
          investedUsd: l.investedUsd,
          unrealizedArs: holding?.pnlArs ?? 0,
          unrealizedUsd: holding?.pnlUsd ?? 0,
          realizedArs: l.realizedArs,
          realizedUsd: l.realizedUsd,
          incomeArs: l.incomeArs,
          incomeUsd: l.incomeUsd,
        });
      }),
  ].filter((r) => (r.investedArs > 0 || r.totalArs !== 0) && !unpriced.has(r.key));

  const sum = <T,>(rows: readonly T[], pick: (row: T) => number) => rows.reduce((s, row) => s + pick(row), 0);
  const cash = holdings.filter((h) => h.holdingClass === "cash");
  const moved = holdings.filter((h) => h.dayPnlArs !== null);
  const dayPnlArs = sum(moved, (h) => h.dayPnlArs ?? 0);
  const movedArs = sum(moved, (h) => h.valueArs);
  const investedArs = sum(results, (r) => r.investedArs);
  const investedUsd = sum(results, (r) => r.investedUsd);
  const totalPnlArs = sum(results, (r) => r.totalArs);
  const totalPnlUsd = sum(results, (r) => r.totalUsd);

  return {
    dateISO: input.dateISO,
    fx: { mep, ccl, official: input.officialFx },
    holdings,
    results,
    moves: [...bondMoves(input, corporates, mep), ...assetLedger.moves].sort((a, b) => a.date.localeCompare(b.date)),
    totalArs,
    totalUsd: totalArs / mep,
    cashArs: sum(cash, (h) => (h.currency === "ARS" ? h.valueArs : 0)),
    cashUsd: sum(cash, (h) => (h.currency === "USD" ? h.valueUsd : 0)),
    dayPnlArs,
    dayPnlUsd: sum(holdings, (h) => h.dayPnlUsd ?? 0),
    dayPct: movedArs - dayPnlArs > 0 ? (dayPnlArs / (movedArs - dayPnlArs)) * 100 : null,
    dayCoveragePct: totalArs > 0 ? (movedArs / totalArs) * 100 : 0,
    investedArs,
    investedUsd,
    totalPnlArs,
    totalPnlUsd,
    returnArsPct: investedArs > 0 ? (totalPnlArs / investedArs) * 100 : null,
    returnUsdPct: investedUsd > 0 ? (totalPnlUsd / investedUsd) * 100 : null,
    unrealizedArs: sum(results, (r) => r.unrealizedArs),
    unrealizedUsd: sum(results, (r) => r.unrealizedUsd),
    realizedArs: sum(results, (r) => r.realizedArs),
    realizedUsd: sum(results, (r) => r.realizedUsd),
    incomeArs: sum(results, (r) => r.incomeArs),
    incomeUsd: sum(results, (r) => r.incomeUsd),
    feesArs: ledger.totalFeesArs + sum(assetLedger.lots, (l) => l.feesArs),
    feesUsd: ledger.totalFeesUsd + sum(assetLedger.lots, (l) => l.feesUsd),
    withoutPrice: holdings.filter((h) => h.price === null && h.valueArs === 0).map((h) => h.symbol),
    withoutCost: holdings.filter((h) => h.holdingClass !== "cash" && h.costArs === null).map((h) => h.symbol),
    ledger: { ...ledger, oversoldTrades: [...ledger.oversoldTrades, ...assetLedger.oversold] },
  };
}
