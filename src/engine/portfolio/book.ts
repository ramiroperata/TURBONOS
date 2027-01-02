/**
 * La cartera entera en una sola lista: junta el libro de bonos y ONs con el de acciones, CEDEARs,
 * fondos y efectivo. Todas las solapas de Cartera leen de acá.
 */
import type { CashResult } from "@/engine/portfolio/cashResult";
import { buildAssetLedger, type AssetLot } from "@/engine/portfolio/assetLedger";
import { convertCurrency } from "@/engine/portfolio/unifiedLedger";
import { atPutHorizon } from "@/engine/putHorizon";
import { computeVolumeAnalytics } from "@/engine/volumeEngine";
import { CORPORATE_SUBTYPE } from "@/lib/corporateBonds";
import type {
  AssetClass,
  AssetQuote,
  AssetResult,
  BookHolding,
  BookMove,
  Ccy,
  FeedKey,
  FundQuote,
  LastTrade,
  PortfolioAssets,
  PortfolioBook,
  PriceAdjustment,
} from "@/types/portfolio";
import type { CashCurrency } from "@/types/portfolioV2";
import type {
  BondValuation,
  CalculatorSpecies,
  HistoricalPoint,
  LiveFxSnapshot,
  MarketQuote,
  PortfolioLedgerAnalytics,
  PortfolioTrade,
} from "@/types/turbonos";

export const ASSET_CLASS_LABEL: Record<AssetClass, string> = {
  stock: "Acciones",
  cedear: "CEDEARs",
  fci: "Fondos",
  cash: "Efectivo",
  other: "Otros",
};

const positiveOrNull = (v: number | null | undefined): number | null =>
  typeof v === "number" && Number.isFinite(v) && v > 0 ? v : null;

export const bondKey = (ticker: string, species: CalculatorSpecies, isCorporate: boolean) =>
  `${isCorporate ? "on" : "bond"}:${ticker}:${species}`;

/** Resultado del día de un valor que cambió `pct`, medido en la moneda que cambió `fxPct`. */
const dayPnl = (value: number, pct: number) => (pct > -100 ? value - value / (1 + pct / 100) : 0);

/** Si una tenencia sin fecha es parte de la fila de ese bono: la fila junta las de todas las cuentas. */
export const isPositionOf = (h: Pick<BookHolding, "symbol" | "species">, p: { ticker: string; species: CalculatorSpecies }) =>
  p.ticker === h.symbol && p.species === h.species;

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
  daySoldArs?: number;
  daySoldUsd?: number;
}

/** Variación del día en las dos monedas. En la otra moneda hace falta saber cuánto se movió el dólar. */
function dayMove(p: {
  valueArs: number;
  valueUsd: number | null;
  currency: "ARS" | "USD";
  pct: number | null;
  /** Variación del dólar con el que se valúa, en %. */
  fxPct: number | null;
  quantity: number;
  /** Lo operado del activo desde esa rueda. */
  traded?: DayTrades;
}): DayMove {
  if (p.pct === null) return { dayChangePct: null, dayPnlArs: null, dayPnlUsd: null };
  const own = 1 + p.pct / 100;
  const fx = p.fxPct === null ? null : 1 + p.fxPct / 100;
  const inArs = p.currency === "ARS" ? own : fx === null ? null : own * fx;
  const inUsd = p.currency === "USD" ? own : fx === null || !(fx > 0) ? null : own / fx;
  const t = p.traded;
  /** Lo que ya estaba gana la variación de la rueda; lo operado ese día, la diferencia contra su precio. */
  const pnl = (value: number | null, growth: number | null, cash: (d: DayTrades) => number | null) => {
    if (growth === null || value === null) return null;
    if (!t || !(p.quantity > 0)) return dayPnl(value, (growth - 1) * 100);
    const paid = cash(t);
    if (paid === null) return null;
    const unit = value / p.quantity;
    const heldBefore = Math.max(0, p.quantity - t.netUnits);
    return dayPnl(unit * heldBefore, (growth - 1) * 100) + unit * t.pricedUnits - paid;
  };
  return {
    dayChangePct: p.pct,
    dayPnlArs: pnl(p.valueArs, inArs, (d) => d.netArs),
    dayPnlUsd: pnl(p.valueUsd, inUsd, (d) => d.netUsd),
    ...(t && t.soldArs > 0 ? { daySoldArs: t.soldArs } : {}),
    ...(t && t.soldUsd > 0 ? { daySoldUsd: t.soldUsd } : {}),
  };
}

/** Lo comprado menos lo vendido de un activo desde la rueda de los precios. */
interface DayTrades {
  /** Unidades que entraron menos las que salieron: con esto se vuelve a lo que había al cierre anterior. */
  netUnits: number;
  /** Las de `netUnits` operadas en esa rueda y con plata: se miden contra su precio. */
  pricedUnits: number;
  /** Lo que se pagó menos lo que entró por ellas, con gastos. null: falta el dólar de alguna. */
  netArs: number | null;
  netUsd: number | null;
  soldArs: number;
  soldUsd: number;
}

/**
 * Lo operado desde la rueda `dateISO`, por activo. Una compra posterior no estuvo en esa rueda y no gana ni pierde.
 * Una transferencia no tiene precio propio. Un ajuste hacia abajo corrige unidades que no existían.
 */
function tradedSince(moves: readonly BookMove[], dateISO: string): Map<string, DayTrades> {
  const byKey = new Map<string, DayTrades>();
  for (const m of moves) {
    if (m.kind === "INCOME" || m.date < dateISO || (m.kind === "SELL" && m.inKind === "adjust")) continue;
    const t = byKey.get(m.key) ?? { netUnits: 0, pricedUnits: 0, netArs: 0, netUsd: 0, soldArs: 0, soldUsd: 0 };
    byKey.set(m.key, t);
    const sign = m.kind === "BUY" ? 1 : -1;
    t.netUnits += sign * m.quantity;
    if (m.inKind || m.date > dateISO) continue;
    t.pricedUnits += sign * m.quantity;
    t.netArs = t.netArs === null || !(m.amountArs > 0) ? null : t.netArs + sign * m.amountArs;
    t.netUsd = t.netUsd === null || !(m.amountUsd > 0) ? null : t.netUsd + sign * m.amountUsd;
    if (m.kind === "SELL") {
      t.soldArs += m.amountArs;
      t.soldUsd += m.amountUsd;
    }
  }
  return byKey;
}

/**
 * Variación del día de un grupo, en %, sobre lo que había más lo que se puso. Lo cobrado por una venta está en la caja:
 * si la caja no entra en el grupo, se suma, porque esa plata también estuvo invertida.
 */
export function dayPctOf(rows: readonly BookHolding[], currency: Ccy): number | null {
  const isArs = currency === "ARS";
  const hasCash = rows.some((h) => h.holdingClass === "cash");
  let [pnl, base] = [0, 0];
  for (const h of rows) {
    const own = isArs ? h.dayPnlArs : h.dayPnlUsd;
    const value = isArs ? h.valueArs : h.valueUsd;
    if (own === null || value === null) continue;
    pnl += own;
    base += value - own + (hasCash ? 0 : ((isArs ? h.daySoldArs : h.daySoldUsd) ?? 0));
  }
  return base > 0 ? (pnl / base) * 100 : null;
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
  /** Caja, cauciones y cobros pendientes del libro de caja. Si viene, reemplaza al efectivo de `assets`. */
  cashLines?: readonly CashLine[];
  /** Gastos, impuestos e intereses que no son de ningún activo. Sin él, el resultado es solo el de los activos. */
  cashResult?: CashResult;
  liveFx: LiveFxSnapshot;
  officialFx: number | null;
  dateISO: string;
}

export interface CashLine {
  key: string;
  kind: NonNullable<BookHolding["cashKind"]>;
  symbol: string;
  name: string;
  currency: CashCurrency;
  /** Puede ser negativo: una compra sin el depósito cargado. */
  amount: number;
  /** Cuándo se puede usar. Sin fecha: ya está en la caja. */
  availableISO?: string;
}

function cashHolding(line: CashLine, liveFx: LiveFxSnapshot): BookHolding {
  const isUsd = line.currency !== "ARS";
  const fx = { mep: positiveOrNull(liveFx.mep), ccl: positiveOrNull(liveFx.ccl) };
  const valueArs = convertCurrency(line.amount, line.currency, "ARS", fx);
  const valueUsd = convertCurrency(line.amount, line.currency, "MEP", fx);
  const isCable = line.currency === "USD_CCL" || line.currency === "USD_EXT";
  return {
    key: line.key,
    holdingClass: "cash",
    symbol: line.symbol,
    name: line.name,
    familyLabel: ASSET_CLASS_LABEL.cash,
    species: null,
    currency: isUsd ? "USD" : "ARS",
    cashCurrency: line.currency,
    quantity: line.amount,
    priceUnit: 1,
    price: 1,
    priceSource: "live",
    priceDate: null,
    ...dayMove({ valueArs: valueArs ?? 0, valueUsd, currency: isUsd ? "USD" : "ARS", pct: 0, fxPct: isCable ? liveFx.cclPctChange : liveFx.mepPctChange, quantity: line.amount }),
    valueArs: valueArs ?? 0,
    valueUsd,
    missingLiveFx: valueArs === null || valueUsd === null,
    weightPct: 0,
    avgCost: null,
    costArs: null,
    costUsd: null,
    pnlArs: null,
    pnlArsPct: null,
    pnlUsd: null,
    pnlUsdPct: null,
    firstBuyDate: null,
    modifiedDuration: null,
    dv01Usd: null,
    maturityDate: null,
    yieldPct: null,
    yieldLabel: null,
    tradedArs: null,
    feedKey: null,
    fromTrades: true,
    positionId: null,
    cashKind: line.kind,
    ...(line.availableISO ? { availableISO: line.availableISO } : {}),
  };
}

const refPrice = (q: { last: number | null; bid?: number | null; ask?: number | null } | undefined): number | null =>
  q ? (q.last ?? q.bid ?? q.ask ?? null) : null;

function bondHoldings(input: BookInput, traded: ReadonlyMap<string, DayTrades>): BookHolding[] {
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
        priceSource: h.pricePer100 === null ? "missing" : "live",
        ...(h.estimatedFrom ? { priceEstimatedFrom: h.estimatedFrom } : {}),
        priceDate: null,
        ...dayMove({
          valueArs: h.marketValueArs,
          valueUsd: h.marketValueUsd,
          currency: h.currency,
          pct: h.pricePer100 === null || h.estimatedFrom ? null : (quotes[feedTicker]?.pctChange ?? null),
          fxPct: quoted === "ccl" ? liveFx.cclPctChange : liveFx.mepPctChange,
          quantity: h.position.nominalVN,
          traded: traded.get(bondKey(ticker, species, isCorporate)),
        }),
        valueArs: h.marketValueArs,
        valueUsd: h.marketValueUsd,
        theoreticalValueArs: h.theoreticalValueArs ?? null,
        theoreticalValueUsd: h.theoreticalValueUsd ?? null,
        missingLiveFx: h.missingLiveFx ?? false,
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

function assetHolding(lot: AssetLot, input: BookInput, mep: number | null, traded: DayTrades | undefined): BookHolding {
  const { assetQuotes, funds, liveFx } = input;
  const isUsd = lot.currency === "USD";
  let price: number | null = null;
  let priceSource: BookHolding["priceSource"] = "live";
  let priceDate: string | null = null;
  let pct: number | null = null;
  let tradedArs: number | null = null;
  let feedKey: FeedKey | null = null;
  let blockedByFx = false;

  if (lot.assetClass === "cash") {
    price = 1;
    pct = 0;
  } else if (lot.assetClass === "stock" || lot.assetClass === "cedear") {
    feedKey = `${lot.assetClass === "stock" ? "stocks" : "cedears"}:${lot.symbol}`;
    const pesos = assetQuotes[lot.symbol];
    const pesosPrice = refPrice(pesos);
    // La especie en pesos es la que más opera: en dólares se muestra al MEP, sin depender de la D.
    if (pesosPrice !== null && isUsd && mep === null) {
      blockedByFx = true;
      price = null;
    } else {
      price = pesosPrice === null ? null : isUsd ? pesosPrice / mep! : pesosPrice;
    }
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
    if (fund.currency !== lot.currency && mep === null) {
      blockedByFx = true;
      price = null;
    } else {
      price =
        fund.currency === lot.currency
          ? fund.price
          : isUsd
            ? fund.price / mep!
            : fund.price * mep!;
    }
    priceSource = "file";
    priceDate = fund.date;
  }
  if (price === null && lot.savedPrice !== null) {
    price = lot.savedPrice.price;
    priceSource = "file";
    priceDate = lot.savedPrice.date;
    blockedByFx = false;
  }
  if (price === null) priceSource = "missing";

  const hasPrice = price !== null;
  const native = hasPrice ? lot.quantity * price! : 0;
  const missingLiveFx = blockedByFx || (hasPrice && mep === null);
  const valueArs = isUsd ? (hasPrice && mep !== null ? native * mep : 0) : native;
  const valueUsd: number | null = isUsd ? (blockedByFx ? null : native) : hasPrice ? (mep !== null ? native / mep : null) : 0;
  const hasCost =
    lot.assetClass !== "cash" &&
    ((lot.costArs !== null && lot.costArs > 0) || (lot.costUsd !== null && lot.costUsd > 0));
  const costArs = hasCost && lot.costArs !== null && lot.costArs > 0 ? lot.costArs : null;
  const costUsd = hasCost && lot.costUsd !== null && lot.costUsd > 0 ? lot.costUsd : null;
  const canArs = hasPrice && (!isUsd || mep !== null);
  const pnlArs = costArs !== null && canArs ? valueArs - costArs : null;
  const pnlUsd = costUsd !== null && hasPrice && valueUsd !== null ? valueUsd - costUsd : null;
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
    ...dayMove({ valueArs, valueUsd, currency: lot.currency, pct: hasPrice ? pct : null, fxPct: liveFx.mepPctChange, quantity: lot.quantity, traded }),
    valueArs,
    valueUsd,
    missingLiveFx,
    weightPct: 0,
    avgCost:
      hasCost && lot.quantity > 0
        ? isUsd
          ? costUsd !== null
            ? costUsd / lot.quantity
            : null
          : costArs !== null
            ? costArs / lot.quantity
            : null
        : null,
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

/** Lo que se tiene y no se puede pasar a pesos, porque no llegó el dólar. Su `valueArs` es 0. */
export const missingArsByFx = (h: BookHolding): boolean => h.missingLiveFx === true && h.valueArs === 0 && h.quantity !== 0;

/** Si hay con qué decir cuánto vale la cartera. Si no, un porcentaje sobre el total engaña. */
export function isTotalKnown(book: Pick<PortfolioBook, "holdings">): boolean {
  const assets = book.holdings.filter((h) => h.holdingClass !== "cash");
  return !book.holdings.some(missingArsByFx) && (assets.length === 0 || assets.some((h) => h.price !== null));
}

/** Un activo abierto que no se puede valuar en una moneda no tiene resultado en ella, y su costo no va al divisor. */
function onlyMeasured(r: AssetResult, h: BookHolding | undefined): AssetResult {
  if (!h) return r;
  const noArs = h.costArs !== null && h.pnlArs === null;
  const noUsd = h.costUsd !== null && h.pnlUsd === null;
  return {
    ...r,
    ...(noArs ? { investedArs: 0, unrealizedArs: 0, realizedArs: 0, incomeArs: 0, totalArs: 0 } : {}),
    ...(noUsd ? { investedUsd: 0, unrealizedUsd: 0, realizedUsd: 0, incomeUsd: 0, totalUsd: 0 } : {}),
  };
}

const withTotal = (r: Omit<AssetResult, "totalArs" | "totalUsd">): AssetResult => ({
  ...r,
  totalArs: r.unrealizedArs + r.realizedArs + r.incomeArs,
  totalUsd: r.unrealizedUsd + r.realizedUsd + r.incomeUsd,
});

/** Movimientos de bonos y ONs, con los mismos importes que usa su libro. */
function bondMoves(input: BookInput, corporates: ReadonlySet<string>, mep: number | null, ccl: number | null): BookMove[] {
  const { trades, valuations, ledger } = input;
  const byTicker = new Map(valuations.map((v) => [v.bond.ticker, v]));
  const open = new Map<string, number>();
  /** Lo que se puso y sigue adentro: es lo que se lleva una transferencia de salida. */
  const cost = new Map<string, { ars: number; usd: number }>();
  const moves: BookMove[] = [];
  for (const t of [...trades].sort((a, b) => a.date.localeCompare(b.date))) {
    const v = byTicker.get(t.ticker);
    if (!v) continue;
    const isUsdBond = v.bond.type === "HARD_DOLLAR" || v.bond.type === "BOPREAL";
    const isCcl = isUsdBond && t.species === "ccl";
    const isMep = isUsdBond && t.species === "mep";
    const fxMep = positiveOrNull(t.fxMepAtTrade) ?? mep;
    const fxCcl = positiveOrNull(t.fxCclAtTrade) ?? ccl;
    const key = bondKey(t.ticker, t.species, corporates.has(t.ticker));
    const held = open.get(key) ?? 0;
    const quantity = t.side === "BUY" ? t.nominalVN : Math.min(held, t.nominalVN);
    if (!(quantity > 0)) continue;
    open.set(key, t.side === "BUY" ? held + quantity : held - quantity);
    const gross = (quantity / 100) * t.pricePer100;
    const native = gross * (1 + ((t.side === "BUY" ? 1 : -1) * t.feePct) / 100);
    let amountArs = 0;
    let amountUsd = 0;
    if (isCcl) {
      amountArs = fxCcl !== null ? native * fxCcl : 0;
      amountUsd = fxCcl !== null && fxMep !== null ? amountArs / fxMep : 0;
    } else if (isMep) {
      amountUsd = native;
      amountArs = fxMep !== null ? native * fxMep : 0;
    } else {
      amountArs = native;
      amountUsd = fxMep !== null ? native / fxMep : 0;
    }
    const put = cost.get(key) ?? { ars: 0, usd: 0 };
    if (t.side === "BUY") {
      if (t.inKind === "adjust" && held > 0) [amountArs, amountUsd] = [(put.ars * quantity) / held, (put.usd * quantity) / held];
      cost.set(key, { ars: put.ars + amountArs, usd: put.usd + amountUsd });
    } else {
      const share = quantity / held;
      if (t.inKind) [amountArs, amountUsd] = [put.ars * share, put.usd * share];
      cost.set(key, { ars: put.ars * (1 - share), usd: put.usd * (1 - share) });
    }
    moves.push({
      date: t.date,
      key,
      kind: t.side,
      quantity,
      amountArs,
      amountUsd,
      ...(t.inKind ? { inKind: t.side === "BUY" && t.inKind === "adjust" && held <= 0 ? "unknownCost" : t.inKind } : {}),
    });
  }
  for (const c of ledger.collectedCashflows) {
    const key = bondKey(c.ticker, c.species, corporates.has(c.ticker));
    // Sin fecha de compra no hay un rendimiento al que sumarle este cobro.
    if (!open.has(key)) continue;
    moves.push({
      date: c.paymentDate ?? c.date,
      key,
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
  const mep = positiveOrNull(liveFx.mep);
  const ccl = positiveOrNull(liveFx.ccl);
  const corporates = new Set(input.valuations.filter((v) => v.bond.subType === CORPORATE_SUBTYPE).map((v) => v.bond.ticker));
  const assetLedger = buildAssetLedger(assets, mep, input.adjustments);

  const moves = [...bondMoves(input, corporates, mep, ccl), ...assetLedger.moves].sort((a, b) => a.date.localeCompare(b.date));
  const traded = tradedSince(moves, input.dateISO);

  const open = [
    ...bondHoldings(input, traded),
    ...assetLedger.lots
      .filter((l) => l.quantity > 0 && (l.assetClass !== "cash" || input.cashLines === undefined))
      .map((l) => assetHolding(l, input, mep, traded.get(l.key))),
    ...(input.cashLines ?? []).map((line) => cashHolding(line, liveFx)),
  ];
  const totalArs = open.reduce((s, h) => s + h.valueArs, 0);
  // El peso es sobre lo que se tiene: un saldo negativo achica el total, pero no agranda cada activo.
  const ownedArs = open.reduce((s, h) => s + Math.max(0, h.valueArs), 0);
  const holdings = open
    .map((h) => ({ ...h, weightPct: ownedArs > 0 ? (Math.max(0, h.valueArs) / ownedArs) * 100 : 0 }))
    .sort((a, b) => b.valueArs - a.valueArs);
  const byKey = new Map(holdings.map((h) => [h.key, h]));

  // Con costo y sin precio no hay resultado: contarlo en cero achicaría el rendimiento del resto.
  const unpriced = new Set(
    holdings
      .filter((h) => (h.costArs !== null || h.costUsd !== null) && h.price === null)
      .map((h) => h.key)
  );

  const results = [
    ...ledger.lotResults.map((l) => {
      const key = bondKey(l.ticker, l.species, corporates.has(l.ticker));
      const holding = byKey.get(key);
      const hasArs = l.hasArsCost !== false;
      const hasUsd = l.hasUsdCost !== false;
      return withTotal({
        key,
        symbol: l.ticker,
        name: l.bondName,
        holdingClass: corporates.has(l.ticker) ? "on" : "bond",
        familyLabel: l.familyLabel,
        isOpen: l.isOpen,
        investedArs: hasArs ? l.investedArs : 0,
        investedUsd: hasUsd ? l.investedUsd : 0,
        unrealizedArs: hasArs ? (holding?.pnlArs ?? 0) : 0,
        unrealizedUsd: hasUsd ? (holding?.pnlUsd ?? 0) : 0,
        realizedArs: hasArs ? l.realizedArs : 0,
        realizedUsd: hasUsd ? l.realizedUsd : 0,
        incomeArs: hasArs ? l.couponsArs : 0,
        incomeUsd: hasUsd ? l.couponsUsd : 0,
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
  ]
    .map((r) => onlyMeasured(r, byKey.get(r.key)))
    .filter((r) => (r.investedArs > 0 || r.investedUsd > 0 || r.totalArs !== 0 || r.totalUsd !== 0) && !unpriced.has(r.key));

  const sum = <T,>(rows: readonly T[], pick: (row: T) => number) => rows.reduce((s, row) => s + pick(row), 0);
  const cash = holdings.filter((h) => h.holdingClass === "cash" && (h.cashKind ?? "balance") === "balance");
  const moved = holdings.filter((h) => h.dayPnlArs !== null);
  const dayPnlArs = sum(moved, (h) => h.dayPnlArs ?? 0);
  const investedArs = sum(results, (r) => r.investedArs);
  const investedUsd = sum(results, (r) => r.investedUsd);
  const cashResult = input.cashResult ?? { ars: 0, usd: 0, missingFx: 0 };
  const totalPnlArs = sum(results, (r) => r.totalArs) + cashResult.ars;
  const totalPnlUsd = sum(results, (r) => r.totalUsd) + cashResult.usd;

  return {
    dateISO: input.dateISO,
    fx: { mep, ccl, official: input.officialFx },
    holdings,
    results,
    moves,
    totalArs,
    ownedArs,
    totalUsd: mep !== null ? totalArs / mep : null,
    cashArs: sum(cash, (h) => (h.currency === "ARS" ? h.valueArs : 0)),
    cashUsd: sum(cash, (h) => (h.currency === "USD" ? (h.valueUsd ?? 0) : 0)),
    dayPnlArs,
    dayPnlUsd: mep !== null ? sum(holdings, (h) => h.dayPnlUsd ?? 0) : null,
    dayPct: dayPctOf(holdings, "ARS"),
    daySoldOut: results
      .filter((r) => !byKey.has(r.key) && (traded.get(r.key)?.soldArs || traded.get(r.key)?.soldUsd))
      .map((r) => r.symbol),
    dayCoveragePct: ownedArs > 0 ? (sum(moved, (h) => Math.max(0, h.valueArs)) / ownedArs) * 100 : 0,
    investedArs,
    investedUsd,
    cashResult,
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
    withoutPrice: holdings.filter((h) => h.price === null && !h.missingLiveFx).map((h) => h.symbol),
    withoutFx: holdings.filter((h) => h.missingLiveFx === true).map((h) => h.symbol),
    withoutCost: holdings.filter((h) => h.holdingClass !== "cash" && h.costArs === null && h.costUsd === null).map((h) => h.symbol),
    ledger: { ...ledger, oversoldTrades: [...ledger.oversoldTrades, ...assetLedger.oversold] },
  };
}
