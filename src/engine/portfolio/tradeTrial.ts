/**
 * Probar una operación antes de hacerla: cada punta a un precio operable, lo que cuesta y los eventos que la
 * cartera tendría si se hiciera. Nada de esto se guarda: los eventos se suman a una copia del libro.
 */
import { oneWayCostBps } from "@/engine/executionEngine";
import { bondKey, speciesTicker } from "@/engine/portfolio/book";
import { convertCurrency } from "@/engine/portfolio/unifiedLedger";
import { addArgBusinessDays, isArgTradingDay } from "@/lib/calendarAR";
import { CORPORATE_SUBTYPE } from "@/lib/corporateBonds";
import { assetTradeEvent, bondTradeEvent, catalogMapOf, instantsFrom, type AdapterContext } from "@/lib/portfolio/eventAdapters";
import type { AssetClass, AssetQuote, BookHolding, Ccy, FundQuote } from "@/types/portfolio";
import { newUuidV7, type CashCurrency, type PortfolioEvent } from "@/types/portfolioV2";
import type { BondValuation, CalculatorSpecies, ExecutionCostConfig, LiveFxSnapshot, MarketQuote } from "@/types/turbonos";

/** Una punta de la operación, como la arma el usuario. */
export interface TrialLeg {
  id: string;
  side: "BUY" | "SELL";
  assetClass: "bond" | Exclude<AssetClass, "cash">;
  /** Ticker en pesos del bono u ON, o símbolo. Vacío: todavía no se eligió. */
  symbol: string;
  /** Solo bonos en dólares. null: la de la venta, o la D. */
  species: CalculatorSpecies | null;
  /** Solo lo que no es un bono. */
  currency: Ccy;
  /** null: no se cargó, o es una compra con lo que entra. */
  quantity: number | null;
  /** Una compra que usa lo que dejan las ventas. */
  usesProceeds: boolean;
  /** Precio puesto a mano. null: el de la punta. */
  price: number | null;
  /** Gastos puestos a mano, en %. null: los del perfil de costos. */
  feePct: number | null;
}

export interface TrialMarket {
  valuations: readonly BondValuation[];
  quotes: Readonly<Record<string, MarketQuote>>;
  assetQuotes: Readonly<Record<string, AssetQuote>>;
  funds: Readonly<Record<string, FundQuote>>;
  liveFx: LiveFxSnapshot;
  costs: ExecutionCostConfig;
}

/** `book`: la punta que corresponde. `last`: no hay esa punta. `saved`: precio cargado o valor de cuotaparte. */
export type TrialPriceBasis = "book" | "last" | "saved" | "manual";

interface LegPrice {
  price: number;
  basis: TrialPriceBasis;
  /** Punto medio de las dos puntas. null: falta alguna o están cruzadas. */
  mid: number | null;
  /** Cantidad en la primera punta. */
  size: number | null;
}

export interface ResolvedLeg {
  leg: TrialLeg;
  /** Clave de la tenencia en el libro de Cartera. */
  key: string;
  name: string;
  species: CalculatorSpecies | null;
  currency: CashCurrency;
  priceUnit: 1 | 100;
  quantity: number;
  price: number;
  basis: TrialPriceBasis;
  mid: number | null;
  size: number | null;
  feePct: number;
  gross: number;
  fee: number;
  /** Lo que sale de la caja en una compra, o lo que entra en una venta. */
  net: number;
  /** Lo que se pierde contra el punto medio. null: no hay dos puntas para medirlo. */
  crossing: number | null;
  /** Cuánto había antes. */
  held: number;
}

export type TrialProblem = "symbol" | "quantity" | "price" | "notHeld" | "oversold" | "noProceeds";

/** Un cambio de moneda comprando y vendiendo AL30, para pagar la compra con lo que dejó la venta. */
export interface TrialConversion {
  from: CashCurrency;
  fromAmount: number;
  to: CashCurrency;
  toAmount: number;
  /** Con qué bono se midió. */
  via: string;
  /** false: no había puntas, como con el mercado cerrado, y se usó el último operado. */
  isAtBook: boolean;
}

export interface TrialPlan {
  legs: ResolvedLeg[];
  problems: Array<{ legId: string; problem: TrialProblem; held?: number }>;
  conversions: TrialConversion[];
  /** Lo que queda de más o de menos en la caja, por moneda, después de los cambios. */
  net: Partial<Record<CashCurrency, number>>;
}

const positive = (v: number | null | undefined): number | null => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : null);
const midOf = (bid: number | null, ask: number | null) => (bid !== null && ask !== null && ask >= bid ? (bid + ask) / 2 : null);
const isUsdBond = (v: BondValuation) => v.bond.type === "HARD_DOLLAR" || v.bond.type === "BOPREAL";

interface Identity {
  key: string;
  name: string;
  species: CalculatorSpecies | null;
  currency: CashCurrency;
  priceUnit: 1 | 100;
  valuation: BondValuation | null;
  holding: BookHolding | undefined;
}

/** La punta que corresponde: se compra a la vendedora y se vende a la compradora. Sin ella, el último precio. */
function legPrice(leg: TrialLeg, id: Identity, market: TrialMarket): LegPrice | null {
  const pick = (q: { bid: number | null; ask: number | null; last: number | null; bidSize?: number | null; askSize?: number | null } | undefined, scale = 1): LegPrice | null => {
    if (!q) return null;
    const [bid, ask, last] = [positive(q.bid), positive(q.ask), positive(q.last)];
    const own = leg.side === "BUY" ? ask : bid;
    const mid = midOf(bid, ask);
    if (own !== null) {
      return { price: own * scale, basis: "book", mid: mid === null ? null : mid * scale, size: positive(leg.side === "BUY" ? q.askSize : q.bidSize) };
    }
    return last === null ? null : { price: last * scale, basis: "last", mid: null, size: null };
  };
  const held = positive(id.holding?.price);
  const saved: LegPrice | null = held === null ? null : { price: held, basis: id.holding?.priceSource === "live" ? "last" : "saved", mid: null, size: null };

  if (id.valuation) {
    const ticker = speciesTicker(id.valuation, id.species ?? "ars");
    const hasOwnTicker = id.currency === "ARS" || ticker !== id.valuation.bond.ticker;
    const quote = hasOwnTicker ? market.quotes[ticker] : undefined;
    // Un cable calculado desde la D no es una punta: nadie compra ni vende a ese precio.
    return (quote?.isDerived ? null : pick(quote)) ?? saved;
  }
  if (leg.assetClass === "stock" || leg.assetClass === "cedear") {
    const mep = positive(market.liveFx.mep);
    if (leg.currency === "USD" && mep === null) return null;
    return pick(market.assetQuotes[leg.symbol], leg.currency === "USD" ? 1 / mep! : 1) ?? saved;
  }
  const fund = leg.assetClass === "fci" ? market.funds[leg.symbol] : undefined;
  return fund && fund.currency === leg.currency ? { price: fund.price, basis: "saved", mid: null, size: null } : saved;
}

const MEP_ROUTES = ["AL30", "GD30"] as const;

/**
 * Cuánto de `to` se consigue con cada unidad de `from`, comprando un bono en una moneda y vendiéndolo en la
 * otra, a las puntas y con los gastos de las dos operaciones. Sin puntas en ninguno, al último operado. null: no
 * hay precio.
 */
export function conversionRate(from: CashCurrency, to: CashCurrency, market: Pick<TrialMarket, "quotes" | "costs">): { rate: number; via: string; isAtBook: boolean } | null {
  const suffix: Partial<Record<CashCurrency, string>> = { ARS: "", USD_MEP: "D", USD_CCL: "C" };
  const [buyIn, sellIn] = [suffix[from], suffix[to]];
  if (buyIn === undefined || sellIn === undefined) return null;
  const fee = oneWayCostBps(market.costs) / 10_000;
  for (const isAtBook of [true, false]) {
    for (const via of MEP_ROUTES) {
      const [bought, sold] = [market.quotes[`${via}${buyIn}`], market.quotes[`${via}${sellIn}`]];
      const [paid, received] = isAtBook ? [positive(bought?.ask), positive(sold?.bid)] : [positive(bought?.last), positive(sold?.last)];
      if (paid === null || received === null || bought?.isDerived || sold?.isDerived) continue;
      return { rate: (received * (1 - fee)) / (paid * (1 + fee)), via, isAtBook };
    }
  }
  return null;
}

const DUST = 0.005;

/** Resuelve cada punta: precio, cantidad, gastos, cambios de moneda y lo que impide hacerla. */
export function planTrial(legs: readonly TrialLeg[], holdings: readonly BookHolding[], market: TrialMarket, options: { convert: boolean }): TrialPlan {
  const byTicker = new Map(market.valuations.map((v) => [v.bond.ticker, v]));
  const byKey = new Map(holdings.map((h) => [h.key, h]));
  const problems: TrialPlan["problems"] = [];
  const net: TrialPlan["net"] = {};
  const add = (currency: CashCurrency, amount: number) => (net[currency] = (net[currency] ?? 0) + amount);
  /** Lo que ya se vendió de cada tenencia en las puntas anteriores. */
  const sold = new Map<string, number>();
  let saleSpecies: CalculatorSpecies | null = null;

  const identify = (leg: TrialLeg): Identity | null => {
    if (leg.assetClass !== "bond") {
      const key = `${leg.assetClass}:${leg.symbol}`;
      const holding = byKey.get(key);
      return { key, name: holding?.name ?? leg.symbol, species: null, currency: leg.currency === "USD" ? "USD_MEP" : "ARS", priceUnit: 1, valuation: null, holding };
    }
    const valuation = byTicker.get(leg.symbol);
    if (!valuation) return null;
    const isCorporate = valuation.bond.subType === CORPORATE_SUBTYPE;
    const keyIn = (species: CalculatorSpecies) => bondKey(leg.symbol, species, isCorporate);
    let species: CalculatorSpecies = leg.species ?? (isUsdBond(valuation) ? (saleSpecies ?? "mep") : "ars");
    let holding = byKey.get(keyIn(species));
    // Se vende lo que se tiene: si está cargado en otra especie, se usa esa.
    if (leg.side === "SELL" && !holding) {
      holding = holdings.find((h) => h.symbol === leg.symbol && h.species !== null);
      species = holding?.species ?? species;
    }
    const currency: CashCurrency = !isUsdBond(valuation) || species === "ars" ? "ARS" : species === "ccl" ? "USD_CCL" : "USD_MEP";
    return { key: keyIn(species), name: valuation.bond.name, species, currency, priceUnit: 100, valuation, holding };
  };

  const resolve = (leg: TrialLeg, sizeFor?: (unitCost: number, currency: CashCurrency) => number | null): ResolvedLeg | null => {
    const fail = (problem: TrialProblem, held?: number) => {
      problems.push({ legId: leg.id, problem, ...(held === undefined ? {} : { held }) });
      return null;
    };
    const id = leg.symbol ? identify(leg) : null;
    if (!id) return fail("symbol");
    const held = id.holding?.quantity ?? 0;
    if (leg.side === "SELL" && !(held > 0)) return fail("notHeld");
    const quoted = legPrice(leg, id, market);
    const manual = positive(leg.price);
    const price = manual ?? quoted?.price ?? null;
    if (price === null) return fail("price");
    const feePct = leg.feePct !== null && leg.feePct >= 0 ? leg.feePct : leg.assetClass === "fci" ? 0 : oneWayCostBps(market.costs, id.valuation?.bond) / 100;
    const unit = price / id.priceUnit;
    let quantity = positive(leg.quantity);
    if (sizeFor) {
      const size = sizeFor(unit * (1 + feePct / 100), id.currency);
      quantity = size === null ? null : positive(leg.assetClass === "fci" ? size : Math.floor(size + 1e-9));
      if (quantity === null) return fail("noProceeds");
    }
    if (quantity === null) return fail("quantity");
    if (leg.side === "SELL") {
      const before = sold.get(id.key) ?? 0;
      if (before + quantity > held + 1e-6) return fail("oversold", Math.max(0, held - before));
      sold.set(id.key, before + quantity);
      saleSpecies ??= id.currency === "ARS" ? "ars" : id.species;
    }
    const gross = quantity * unit;
    const fee = (gross * feePct) / 100;
    const sign = leg.side === "BUY" ? 1 : -1;
    const total = gross + sign * fee;
    add(id.currency, -sign * total);
    const mid = quoted?.mid ?? null;
    return {
      leg,
      key: id.key,
      name: id.name,
      species: id.species,
      currency: id.currency,
      priceUnit: id.priceUnit,
      quantity,
      price,
      basis: manual !== null ? "manual" : quoted!.basis,
      mid,
      size: quoted?.size ?? null,
      feePct,
      gross,
      fee,
      net: total,
      crossing: mid === null ? null : (sign * (price - mid) * quantity) / id.priceUnit,
      held,
    };
  };

  const resolved = new Map<string, ResolvedLeg>();
  const run = (leg: TrialLeg, sizeFor?: Parameters<typeof resolve>[1]) => {
    const done = resolve(leg, sizeFor);
    if (done) resolved.set(leg.id, done);
  };
  // Primero las ventas: de ahí sale con cuánto se compra y en qué especie.
  for (const leg of legs) if (leg.side === "SELL") run(leg);
  for (const leg of legs) if (leg.side === "BUY" && !leg.usesProceeds) run(leg);
  for (const leg of legs) {
    if (leg.side !== "BUY" || !leg.usesProceeds) continue;
    run(leg, (unitCost, currency) => {
      let available = 0;
      for (const [from, amount] of Object.entries(net) as Array<[CashCurrency, number]>) {
        if (from === currency) available += amount;
        else if (amount > DUST && options.convert) available += amount * (conversionRate(from, currency, market)?.rate ?? 0);
      }
      return available > 0 ? available / unitCost : null;
    });
  }

  const conversions: TrialConversion[] = [];
  if (options.convert) {
    for (const to of Object.keys(net) as CashCurrency[]) {
      for (const from of Object.keys(net) as CashCurrency[]) {
        const [missing, spare] = [-(net[to] ?? 0), net[from] ?? 0];
        if (missing <= DUST || spare <= DUST) continue;
        const route = conversionRate(from, to, market);
        if (!route) continue;
        const fromAmount = Math.min(spare, missing / route.rate);
        const toAmount = fromAmount * route.rate;
        conversions.push({ from, fromAmount, to, toAmount, via: route.via, isAtBook: route.isAtBook });
        add(from, -fromAmount);
        add(to, toAmount);
      }
    }
  }
  return { legs: legs.flatMap((l) => resolved.get(l.id) ?? []), problems, conversions, net };
}

/** El primer día con rueda desde hoy, y cuándo liquida a 24 hs. */
export function trialSettlement(todayISO: string): { sessionISO: string; settlementISO: string } {
  let sessionISO = todayISO;
  while (!isArgTradingDay(sessionISO)) sessionISO = new Date(Date.parse(`${sessionISO}T12:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
  return { sessionISO, settlementISO: addArgBusinessDays(sessionISO, 1) };
}

/**
 * Los eventos del plan, para sumar a una copia del libro. Van con fecha de hoy y liquidan a 24 hs de la próxima
 * rueda: de eso depende si la compra llega a cobrar el cupón que viene.
 */
export function trialEvents(
  plan: TrialPlan,
  context: { stored: readonly PortfolioEvent[]; portfolioId: string; accountId: string; valuations: readonly BondValuation[]; liveFx: LiveFxSnapshot; todayISO: string }
): PortfolioEvent[] {
  const { stored, portfolioId, todayISO, liveFx } = context;
  const { settlementISO } = trialSettlement(todayISO);
  const ctx: AdapterContext = {
    portfolioId,
    accountId: context.accountId,
    catalog: catalogMapOf(context.valuations.map((v) => v.bond)),
    source: "manual",
    batchId: null,
    todayISO,
    nextInstant: instantsFrom(new Date(`${todayISO}T23:59:59.000-03:00`)),
  };
  const [mep, ccl] = [positive(liveFx.mep), positive(liveFx.ccl)];
  const ordered = [...plan.legs].sort((a, b) => Number(a.leg.side === "BUY") - Number(b.leg.side === "BUY"));
  const trades = ordered.map((r): PortfolioEvent => {
    const base = { id: `prueba:${r.leg.id}`, date: todayISO, side: r.leg.side, fxMepAtTrade: mep };
    if (r.leg.assetClass === "bond") {
      return bondTradeEvent(
        { ...base, ticker: r.leg.symbol, species: r.species ?? "ars", nominalVN: r.quantity, pricePer100: r.price, feePct: r.feePct, ...(ccl === null ? {} : { fxCclAtTrade: ccl }), settlementTerm: "24H", settlementDate: settlementISO },
        ctx
      );
    }
    return {
      ...assetTradeEvent({ ...base, assetClass: r.leg.assetClass, symbol: r.leg.symbol, name: r.name, currency: r.leg.currency, quantity: r.quantity, price: r.price, feeAmount: r.fee, source: "manual" }, ctx),
      settlementDate: settlementISO,
      settlementTerm: "24H",
    } as PortfolioEvent;
  });
  const conversions = plan.conversions.map((c): PortfolioEvent => {
    const now = ctx.nextInstant();
    return {
      id: newUuidV7(now),
      portfolioId,
      accountId: context.accountId,
      tradeDate: todayISO,
      settlementDate: settlementISO,
      settlementTerm: "24H",
      settlementCurrency: c.to,
      fxRefs: { mep, ccl, a3500: null, source: "live", asOf: todayISO },
      fees: [],
      taxes: [],
      source: "manual",
      importBatchId: null,
      sourceRowHash: null,
      reversesEventId: null,
      createdAt: now.toISOString(),
      type: "FX_CONVERSION",
      fromCurrency: c.from,
      fromAmount: c.fromAmount,
      toCurrency: c.to,
      toAmount: c.toAmount,
      impliedRate: c.fromAmount > c.toAmount ? c.fromAmount / c.toAmount : c.toAmount / c.fromAmount,
    };
  });
  return [...stored, ...trades, ...conversions];
}

export interface TrialCost {
  /** Comisiones y derechos, en pesos. */
  feesArs: number;
  /** Comprar a la punta vendedora y vender a la compradora, contra el punto medio. */
  crossingArs: number;
  /** El cambio de moneda, contra el dólar de la pantalla. */
  conversionArs: number;
  totalArs: number;
  /** Sobre lo operado, en %. */
  ofTradedPct: number | null;
  tradedArs: number;
  /** Puntas sin punto medio: su cruce no está en la cuenta. */
  withoutCrossing: string[];
}

/** Lo que cuesta el plan. null: falta un tipo de cambio. */
export function trialCost(plan: TrialPlan, liveFx: LiveFxSnapshot): TrialCost | null {
  const fx = { mep: positive(liveFx.mep), ccl: positive(liveFx.ccl) };
  let isMissingFx = false;
  const toArs = (amount: number, currency: CashCurrency) => {
    const ars = convertCurrency(amount, currency, "ARS", fx);
    if (ars === null) isMissingFx = true;
    return ars ?? 0;
  };
  const sum = (pick: (r: ResolvedLeg) => number) => plan.legs.reduce((s, r) => s + toArs(pick(r), r.currency), 0);
  const [feesArs, crossingArs, tradedArs] = [sum((r) => r.fee), sum((r) => r.crossing ?? 0), sum((r) => r.gross)];
  const conversionArs = plan.conversions.reduce((s, c) => s + toArs(c.fromAmount, c.from) - toArs(c.toAmount, c.to), 0);
  if (isMissingFx) return null;
  const totalArs = feesArs + crossingArs + conversionArs;
  return {
    feesArs,
    crossingArs,
    conversionArs,
    totalArs,
    ofTradedPct: tradedArs > 0 ? (totalArs / tradedArs) * 100 : null,
    tradedArs,
    withoutCrossing: plan.legs.filter((r) => r.crossing === null).map((r) => r.leg.symbol),
  };
}
