/**
 * Libro de lo que no está en el catálogo de bonos: acciones, CEDEARs, fondos y efectivo. Mismo criterio
 * que el de bonos (`portfolioEngine.ts`): precio promedio ponderado, gastos dentro del costo, y el
 * costo en dólares al MEP del día de cada compra.
 */
import type { AssetClass, AssetIncome, AssetPosition, AssetTrade, BookMove, Ccy, PortfolioAssets, PriceAdjustment } from "@/types/portfolio";

export interface AssetLot {
  key: string;
  assetClass: AssetClass;
  symbol: string;
  name: string;
  /** Moneda en la que se muestra: dólares solo si todas las compras fueron en dólares. */
  currency: Ccy;
  quantity: number;
  /** null: la tenencia no tiene costo cargado. */
  costArs: number | null;
  costUsd: number | null;
  investedArs: number;
  investedUsd: number;
  realizedArs: number;
  realizedUsd: number;
  incomeArs: number;
  incomeUsd: number;
  feesArs: number;
  feesUsd: number;
  firstBuyDate: string | null;
  fromTrades: boolean;
  position: AssetPosition | null;
  /** El último precio que se conoce por el archivo del broker o por una operación, si no hay uno de mercado. */
  savedPrice: { price: number; date: string | null } | null;
}

export interface AssetLedger {
  lots: AssetLot[];
  moves: BookMove[];
  /** Ventas por más de lo que había: el excedente no se cuenta. */
  oversold: Array<{ date: string; ticker: string; excessVN: number }>;
}

export const assetKey = (a: { assetClass: AssetClass; symbol: string }): string => `${a.assetClass}:${a.symbol}`;

const EPS = 1e-9;

/** Por cuánto se multiplica una cantidad vieja para tenerla en unidades de hoy. */
export function splitMultiplier(asset: { assetClass: AssetClass; symbol: string }, date: string, adjustments: readonly PriceAdjustment[]): number {
  const feed = asset.assetClass === "stock" ? "stocks" : asset.assetClass === "cedear" ? "cedears" : null;
  if (feed === null) return 1;
  return adjustments
    .filter((a) => a.key === `${feed}:${asset.symbol}` && date < a.date && a.factor > 0)
    .reduce((m, a) => m / a.factor, 1);
}

const newLot = (a: AssetTrade | AssetPosition | AssetIncome): AssetLot => ({
  key: assetKey(a),
  assetClass: a.assetClass,
  symbol: a.symbol,
  name: ("name" in a && a.name) || a.symbol,
  currency: a.currency,
  quantity: 0,
  costArs: 0,
  costUsd: 0,
  investedArs: 0,
  investedUsd: 0,
  realizedArs: 0,
  realizedUsd: 0,
  incomeArs: 0,
  incomeUsd: 0,
  feesArs: 0,
  feesUsd: 0,
  firstBuyDate: null,
  fromTrades: true,
  position: null,
  savedPrice: null,
});

/** El último precio con fecha le gana a uno anterior o sin fecha. */
function keepNewest(lot: AssetLot, saved: NonNullable<AssetLot["savedPrice"]>): void {
  if (lot.savedPrice === null || (saved.date ?? "") >= (lot.savedPrice.date ?? "")) lot.savedPrice = saved;
}

export function buildAssetLedger(assets: PortfolioAssets, fxMepNow: number | null, adjustments: readonly PriceAdjustment[] = []): AssetLedger {
  const lots = new Map<string, AssetLot>();
  const moves: BookMove[] = [];
  const oversold: AssetLedger["oversold"] = [];
  const liveMep = fxMepNow !== null && fxMepNow > 0 ? fxMepNow : null;

  const trades = [...assets.trades].sort((a, b) => a.date.localeCompare(b.date));
  for (const t of trades) {
    const key = assetKey(t);
    const lot = lots.get(key) ?? newLot(t);
    lots.set(key, lot);
    const fx = t.fxMepAtTrade !== null && t.fxMepAtTrade > 0 ? t.fxMepAtTrade : null;
    const toArs = (x: number) => (t.currency === "USD" ? (fx !== null ? x * fx : 0) : x);
    const toUsd = (x: number) => (t.currency === "USD" ? x : fx !== null ? x / fx : 0);
    const hasArsFx = t.currency === "ARS" || fx !== null;
    const hasUsdFx = t.currency === "USD" || fx !== null;
    const fxMissing = fx === null ? { fxMissing: true } : {};
    const gross = t.quantity * t.price;
    const units = t.quantity * splitMultiplier(t, t.date, adjustments);
    if (t.name) lot.name = t.name;
    lot.feesArs += toArs(t.feeAmount);
    lot.feesUsd += toUsd(t.feeAmount);

    if (t.inKind !== undefined && (t.side === "SELL" || t.inKind !== "transfer")) {
      // Sin plata de por medio: entra o sale con su costo por unidad, y el resultado no cambia.
      if (t.side === "BUY") {
        // Un ajuste hacia arriba suma unidades al costo promedio: conciliar no crea una ganancia.
        const share = t.inKind === "adjust" && lot.quantity > 0 ? units / lot.quantity : null;
        if (share === null) [lot.costArs, lot.costUsd] = [null, null];
        const [inArs, inUsd] = [(lot.costArs ?? 0) * (share ?? 0), (lot.costUsd ?? 0) * (share ?? 0)];
        lot.quantity += units;
        if (lot.costArs !== null) lot.costArs += inArs;
        if (lot.costUsd !== null) lot.costUsd += inUsd;
        lot.investedArs += inArs;
        lot.investedUsd += inUsd;
        lot.firstBuyDate ??= t.date;
        moves.push({ date: t.date, key, kind: "BUY", quantity: units, amountArs: inArs, amountUsd: inUsd, inKind: share === null ? "unknownCost" : t.inKind });
        continue;
      }
      if (units > lot.quantity * (1 + EPS) + EPS) oversold.push({ date: t.date, ticker: t.symbol, excessVN: units - lot.quantity });
      const out = Math.min(units, lot.quantity);
      if (!(out > 0)) continue;
      const share = out / lot.quantity;
      const [outArs, outUsd] = [(lot.costArs ?? 0) * share, (lot.costUsd ?? 0) * share];
      lot.quantity = lot.quantity - out < EPS ? 0 : lot.quantity - out;
      if (lot.costArs !== null) lot.costArs -= outArs;
      if (lot.costUsd !== null) lot.costUsd -= outUsd;
      lot.investedArs -= outArs;
      lot.investedUsd -= outUsd;
      moves.push({ date: t.date, key, kind: "SELL", quantity: out, amountArs: outArs, amountUsd: outUsd, inKind: t.inKind });
      continue;
    }

    if (t.side === "BUY") {
      const paid = gross + t.feeAmount;
      if (t.currency === "ARS") lot.currency = "ARS";
      lot.quantity += units;
      lot.costArs = hasArsFx && lot.costArs !== null ? lot.costArs + toArs(paid) : null;
      lot.costUsd = hasUsdFx && lot.costUsd !== null ? lot.costUsd + toUsd(paid) : null;
      lot.investedArs += toArs(paid);
      lot.investedUsd += toUsd(paid);
      lot.firstBuyDate ??= t.date;
      moves.push({ date: t.date, key, kind: "BUY", quantity: units, amountArs: toArs(paid), amountUsd: toUsd(paid), ...(t.inKind ? { inKind: t.inKind } : {}), ...fxMissing });
      continue;
    }

    if (units > lot.quantity * (1 + EPS) + EPS) oversold.push({ date: t.date, ticker: t.symbol, excessVN: units - lot.quantity });
    const sold = Math.min(units, lot.quantity);
    if (!(sold > 0)) continue;
    const received = (gross - t.feeAmount) * (sold / units);
    const share = sold / lot.quantity;
    const costArs = lot.costArs !== null ? lot.costArs * share : 0;
    const costUsd = lot.costUsd !== null ? lot.costUsd * share : 0;
    if (hasArsFx && lot.costArs !== null) lot.realizedArs += toArs(received) - costArs;
    if (hasUsdFx && lot.costUsd !== null) lot.realizedUsd += toUsd(received) - costUsd;
    lot.quantity = lot.quantity - sold < EPS ? 0 : lot.quantity - sold;
    lot.costArs = hasArsFx && lot.costArs !== null ? lot.costArs - costArs : null;
    lot.costUsd = hasUsdFx && lot.costUsd !== null ? lot.costUsd - costUsd : null;
    moves.push({ date: t.date, key, kind: "SELL", quantity: sold, amountArs: toArs(received), amountUsd: toUsd(received), ...fxMissing });
  }

  // Una foto del broker solo cuenta si el papel no tiene operaciones, igual que en los bonos. El precio que trae, sí.
  for (const p of assets.positions) {
    const key = assetKey(p);
    const known = lots.get(key);
    // Lo que hubo después de la foto cambia la cantidad, no lo que costó.
    // La cantidad y el precio pueden ser de días distintos: cada uno se corrige desde el suyo.
    const since = (date: string | undefined) => (date ? splitMultiplier(p, date, adjustments) : 1);
    const split = since(p.asOfISO ?? p.refPriceDate);
    const lot = known ?? { ...newLot(p), fromTrades: false, position: p, costArs: null, costUsd: null };
    if (p.refPrice !== undefined && p.currency === lot.currency) keepNewest(lot, { price: p.refPrice / since(p.refPriceDate ?? p.asOfISO), date: p.refPriceDate ?? null });
    if (lot.fromTrades) continue;
    lots.set(key, lot);
    lot.quantity += p.quantity * split;
    if (p.assetClass === "cash" || !(p.avgCost !== undefined && p.avgCost > 0)) continue;
    const fx = p.costFxMep !== undefined && p.costFxMep > 0 ? p.costFxMep : liveMep;
    const cost = p.quantity * p.avgCost;
    if (p.currency === "USD") {
      lot.costUsd = (lot.costUsd ?? 0) + cost;
      lot.investedUsd += cost;
      if (fx !== null) {
        const costArs = cost * fx;
        lot.costArs = (lot.costArs ?? 0) + costArs;
        lot.investedArs += costArs;
      }
    } else {
      lot.costArs = (lot.costArs ?? 0) + cost;
      lot.investedArs += cost;
      if (fx !== null) {
        const costUsd = cost / fx;
        lot.costUsd = (lot.costUsd ?? 0) + costUsd;
        lot.investedUsd += costUsd;
      }
    }
  }

  for (const income of assets.incomes) {
    const lot = lots.get(assetKey(income)) ?? newLot(income);
    lots.set(lot.key, lot);
    const fx = income.fxMepAtDate !== null && income.fxMepAtDate > 0 ? income.fxMepAtDate : null;
    const amountArs = income.currency === "USD" ? (fx !== null ? income.amount * fx : 0) : income.amount;
    const amountUsd = income.currency === "USD" ? income.amount : fx !== null ? income.amount / fx : 0;
    lot.incomeArs += amountArs;
    lot.incomeUsd += amountUsd;
    moves.push({ date: income.date, key: lot.key, kind: "INCOME", quantity: 0, amountArs, amountUsd, ...(fx === null ? { fxMissing: true } : {}) });
  }

  // Un fondo o un activo sin cotización pública: a falta de otro precio, el de su última operación.
  for (const t of trades) {
    const lot = lots.get(assetKey(t))!;
    if ((t.assetClass === "fci" || t.assetClass === "other") && t.price > 0 && !t.inKind && t.currency === lot.currency) keepNewest(lot, { price: t.price, date: t.date });
  }

  return { lots: [...lots.values()], moves, oversold };
}

/** Cuántos activos quedan abiertos, sin contar el efectivo. */
export const countOpenAssets = (assets: PortfolioAssets): number =>
  buildAssetLedger(assets, 1).lots.filter((l) => l.assetClass !== "cash" && l.quantity > 0).length;
