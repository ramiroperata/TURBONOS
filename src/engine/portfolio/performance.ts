/**
 * Rendimiento de la cartera, con dos miradas que no se mezclan. `actual`: lo que rindió, con las
 * compras, las ventas y los cobros en su fecha. `today`: las tenencias de hoy llevadas hacia atrás.
 * Los precios son los cierres de la historia; el efectivo entra solo en la segunda, porque no se sabe
 * cuándo se depositó.
 */
import { format, parseISO, subMonths } from "date-fns";
import type { ContributionLeg, ResultSplit } from "@/engine/portfolio/contribution";
import {
  assetReturns,
  benchmarkReturns,
  carryForward,
  pesosPer,
  zeroWhenQuiet,
  type ReturnPanel,
  type ReturnSeries,
} from "@/engine/portfolio/returnPanel";
import { beta, correlation, pairs, SESSIONS_PER_YEAR, stdev } from "@/engine/portfolio/stats";
import type {
  AssetResult,
  Benchmark,
  BenchmarkRef,
  BookHolding,
  BookMove,
  FeedKey,
  HistoryPayment,
  PortfolioBook,
  ReturnCurrency,
} from "@/types/portfolio";
import type { BondCatalogItem } from "@/types/turbonos";

const EPS = 1e-9;
const DAY_MS = 86_400_000;
/** Con el último precio más viejo que esto, la curva sería una línea plana inventada. */
const MAX_BLIND_SESSIONS = 10;
/** Entre que el precio deja de incluir un pago y que se cobra: la fecha de registro más larga es de 15 días. */
const PAYMENT_LAG_DAYS = { before: 5, after: 20 };
/** Con menos ruedas en común, una beta o un tracking error son ruido. */
export const MIN_COMMON_SESSIONS = 40;

// ---------------------------------------------------------------------------
// Claves
// ---------------------------------------------------------------------------

type Route = "mep" | "ccl";

export function bondOf(key: string, catalog: readonly BondCatalogItem[]): { bond: BondCatalogItem; species: string } | null {
  const [kind, ticker, species] = key.split(":");
  if (kind !== "bond" && kind !== "on") return null;
  const bond = catalog.find((b) => b.ticker === ticker);
  return bond ? { bond, species } : null;
}

const paysDollars = (bond: BondCatalogItem) => bond.type === "HARD_DOLLAR" || bond.type === "BOPREAL";

/** Historia de precios de una clave del libro, siga abierta o no. null: no tiene. */
export function feedKeyOf(key: string, catalog: readonly BondCatalogItem[]): FeedKey | null {
  const [kind, ...symbol] = key.split(":");
  if (kind === "stock") return `stocks:${symbol.join(":")}`;
  if (kind === "cedear") return `cedears:${symbol.join(":")}`;
  const found = bondOf(key, catalog);
  if (!found) return null;
  const { bond, species } = found;
  // Un bono en pesos guardado como "mep" cotiza en pesos: mismo criterio que el libro.
  if (!paysDollars(bond) || species === "ars") return `bonds:${bond.ticker}`;
  return `bonds:${(species === "ccl" ? bond.tickerCCL : bond.tickerMEP) ?? bond.ticker}`;
}

/** Qué dólar mueve el valor del activo, aunque cotice en pesos. null: es un activo en pesos. */
export function dollarOf(key: string, catalog: readonly BondCatalogItem[]): Route | null {
  if (key.startsWith("cedear:") || key === "cash:USD") return "mep";
  if (key.startsWith("cash:USD_")) return "ccl";
  const found = bondOf(key, catalog);
  return found && paysDollars(found.bond) ? (found.species === "ccl" ? "ccl" : "mep") : null;
}

/** Los movimientos en dólares se pasan a pesos por acá. null: el precio está en pesos. */
function priceRoute(key: string, catalog: readonly BondCatalogItem[]): Route | null {
  const found = bondOf(key, catalog);
  return found && found.species !== "ars" ? dollarOf(key, catalog) : null;
}

// ---------------------------------------------------------------------------
// Fechas y tipos de cambio
// ---------------------------------------------------------------------------

export type PeriodId = "1M" | "3M" | "6M" | "YTD" | "1Y" | "3Y" | "MAX";

const PERIOD_MONTHS: Record<Exclude<PeriodId, "YTD" | "MAX">, number> = { "1M": 1, "3M": 3, "6M": 6, "1Y": 12, "3Y": 36 };

/** Desde qué cierre se mide. "MAX" no tiene fecha propia: es la primera compra. */
export function periodStartISO(period: Exclude<PeriodId, "MAX">, endISO: string): string {
  if (period === "YTD") return `${Number(endISO.slice(0, 4)) - 1}-12-31`;
  return format(subMonths(parseISO(endISO), PERIOD_MONTHS[period]), "yyyy-MM-dd");
}

function lastIndexUntil(dates: readonly string[], iso: string): number {
  let i = dates.length - 1;
  while (i >= 0 && dates[i] > iso) i--;
  return i;
}

/** dates.length si la fecha es posterior a la última rueda. */
function firstIndexFrom(dates: readonly string[], iso: string): number {
  const i = dates.findIndex((d) => d >= iso);
  return i < 0 ? dates.length : i;
}

/** Pesos por unidad de la moneda elegida. En pesos reales, la unidad es el peso de la última rueda. */
export function targetScale(panel: ReturnPanel, currency: ReturnCurrency): Array<number | null> {
  const per = pesosPer(panel, currency);
  const last = per.at(-1);
  return currency === "REAL" && last ? per.map((v) => (v === null ? null : v / last)) : per;
}

/** Lo mismo con el tipo de cambio de este momento, para valuar las tenencias de hoy. */
function targetNow(book: PortfolioBook, currency: ReturnCurrency): number | null {
  return { ARS: 1, MEP: book.fx.mep, CCL: book.fx.ccl, OFFICIAL: book.fx.official, REAL: 1 }[currency];
}

const ratio = (a: number | null | undefined, b: number | null | undefined): number | null =>
  a === null || a === undefined || !b || !(b > 0) ? null : a / b;

/** Cambio diario de la moneda del activo contra la elegida. null: es la misma, o no se separa. */
function currencyMoves(panel: ReturnPanel, route: Route | null, currency: ReturnCurrency): number[] | null {
  if (currency === "REAL") return null;
  if ((route === null && currency === "ARS") || (route === "mep" && currency === "MEP") || (route === "ccl" && currency === "CCL")) return null;
  const from = route === null ? panel.dates.map(() => 1) : carryForward(panel.history.fx[route]);
  const to = pesosPer(panel, currency);
  const level = from.map((f, i) => ratio(f, to[i]));
  return level.map((v, i) => (ratio(v, level[i - 1]) ?? 1) - 1);
}

// ---------------------------------------------------------------------------
// Cobros
// ---------------------------------------------------------------------------

const daysAfter = (from: string, to: string) => (Date.parse(to) - Date.parse(from)) / DAY_MS;

/** El pago de la historia que corresponde a un cobro de esa fecha: el precio deja de incluirlo unos días antes. */
export const paymentNear = (date: string, payments: readonly HistoryPayment[]): HistoryPayment | undefined =>
  payments.find((p) => {
    const lag = daysAfter(p.date, date);
    return lag >= -PAYMENT_LAG_DAYS.before && lag <= PAYMENT_LAG_DAYS.after;
  });

const unitOf = (key: string) => (key.startsWith("bond:") || key.startsWith("on:") ? 100 : 1);

export interface OddTrade {
  key: string;
  date: string;
  side: "BUY" | "SELL";
  /** Precio de la operación sobre el cierre de ese día. */
  ratio: number;
}

/** Ninguna acción ni bono opera en la rueda tan lejos de su cierre. */
const ODD_RATIO = 1.6;

/**
 * Operaciones a un precio que no se parece al cierre de ese día. Casi siempre son nominales o precios en
 * unidades de antes o de después de un split, y falsean todo el resultado del activo.
 */
export function oddTrades(book: Pick<PortfolioBook, "moves">, panel: ReturnPanel, catalog: readonly BondCatalogItem[]): OddTrade[] {
  const { dates, history } = panel;
  return book.moves.flatMap((m): OddTrade[] => {
    const feed = m.kind === "INCOME" || m.inKind || !(m.quantity > 0) ? null : feedKeyOf(m.key, catalog);
    const close = feed ? history.prices[feed]?.[dates.indexOf(m.date)] : null;
    if (!feed || !close || m.kind === "INCOME") return [];
    const paid = (history.currency[feed] === "USD" ? m.amountUsd : m.amountArs) / m.quantity;
    const ratio = (paid * unitOf(m.key)) / close;
    return ratio > ODD_RATIO || ratio < 1 / ODD_RATIO ? [{ key: m.key, date: m.date, side: m.kind, ratio }] : [];
  });
}

/** Qué parte de un cobro es renta: el resto es capital que el bono devolvió. null: no se sabe. */
function couponShares(book: PortfolioBook): (income: BookMove) => number | null {
  const shares = new Map<string, number>();
  for (const c of book.ledger.collectedCashflows) {
    if (c.totalAmount > 0) shares.set(`${c.ticker}:${c.species}|${c.paymentDate ?? c.date}`, c.couponAmount / c.totalAmount);
  }
  return (m) => {
    const [kind, ...rest] = m.key.split(":");
    return kind === "bond" || kind === "on" ? (shares.get(`${rest.join(":")}|${m.date}`) ?? null) : 1;
  };
}

/** Sin precio de hoy el libro no mide su resultado. */
const lacksPrice = (h: BookHolding) => h.price === null && h.valueArs === 0;

// ---------------------------------------------------------------------------
// Qué queda afuera
// ---------------------------------------------------------------------------

/**
 * noHistory: ninguna fuente tiene sus cierres. undated: no tiene operaciones, no se sabe cuándo se compró.
 * gaps: pasa más de `MAX_BLIND_SESSIONS` ruedas sin precio. late: su historia empieza después. noFx: falta el
 * tipo de cambio de la compra.
 * noPrice: no hay precio de hoy.
 */
export type LeftOutReason = "noHistory" | "undated" | "gaps" | "late" | "noFx" | "noPrice";

export interface LeftOut {
  key: string;
  symbol: string;
  /** Peso en la cartera de hoy. 0 si ya se cerró. */
  weightPct: number;
  isOpen: boolean;
  reason: LeftOutReason;
}

/** Un activo con historia, para abrir su resultado rueda por rueda. */
export interface HeldPath {
  /** Lo que valía al empezar cada rueda, sin lo que se compró ese día. 0 fuera del período. */
  opening: number[];
  /** Lo que sumó el tipo de cambio en el período. null: el activo ya está en la moneda elegida. */
  fxPnl: number | null;
}

/** Lo que se sabe de un período, igual para las dos miradas. */
export interface PeriodRead {
  /** Cierre contra el que se mide. */
  baseIndex: number;
  /** La cartera o su historia empiezan después de lo que pide el período. */
  isClipped: boolean;
  /** Retorno acumulado en cada rueda desde el cierre inicial, en fracción. El primero es 0. Vacío si no hay curva. */
  levels: number[];
  /** Retorno de cada rueda, alineado con las fechas del panel. null fuera del período. */
  returns: ReturnSeries;
  /** null si ningún activo tiene historia. */
  total: number | null;
  legs: ContributionLeg[];
  /** No están en la curva. */
  leftOut: LeftOut[];
  /** No están en la contribución. */
  legsLeftOut: LeftOut[];
  /** Parte de la cartera de hoy que está en la curva, en %. */
  coveragePct: number;
  /** Por clave del libro. Solo los activos con historia. */
  held: ReadonlyMap<string, HeldPath>;
}

/** Los retornos de una moneda, listos para leer cualquier período. */
export interface Track {
  currency: ReturnCurrency;
  panel: ReturnPanel;
  read: (period: PeriodId) => PeriodRead | null;
}

/** Cierre inicial del período. El feriado de un borde no lo invalida. */
export function periodBase(dates: readonly string[], period: Exclude<PeriodId, "MAX">): { index: number; isClipped: boolean } {
  const start = periodStartISO(period, dates[dates.length - 1]);
  const index = lastIndexUntil(dates, start);
  return index >= 0 ? { index, isClipped: false } : { index: 0, isClipped: daysAfter(start, dates[0]) > 7 };
}

/** Hay un precio reciente en el cierre inicial y en todas las ruedas que siguen. */
export function isContinuous(values: ReadonlyArray<number | null>, base: number): boolean {
  let seen = values.findLastIndex((v, i) => v !== null && i <= base);
  if (seen < 0) return false;
  for (let i = base; i < values.length; i++) {
    if (values[i] !== null) seen = i;
    else if (i - seen > MAX_BLIND_SESSIONS) return false;
  }
  return true;
}

export function chain(returns: ReturnSeries, base: number): number[] {
  let level = 1;
  return returns.slice(base).map((r, i) => (i === 0 ? 0 : (level *= 1 + (r ?? 0)) - 1));
}

// ---------------------------------------------------------------------------
// Lo que rindió
// ---------------------------------------------------------------------------

/** Un activo rueda por rueda, en la moneda elegida. */
interface AssetPath {
  meta: Pick<ContributionLeg, "key" | "symbol" | "name" | "holdingClass" | "familyLabel" | "isOpen">;
  value: number[];
  /** Compras, al principio del día. */
  inflow: number[];
  /** Ventas y cobros, al final. */
  outflow: number[];
  /** La parte de `inflow` y `outflow` sin plata de por medio: transferencias, ajustes y pagos de monto desconocido. */
  inKindIn: number[];
  inKindOut: number[];
  income: number[];
  /** Ruedas con un cobro del que no se sabe cuánto era renta. */
  unclearIncome: boolean[];
  fx: number[] | null;
  /** Última rueda en la que se tenía sin un precio reciente. -1 si siempre lo hubo. */
  blindUntil: number;
  blindReason: "gaps" | "late";
}

const metaOf = (r: AssetResult): AssetPath["meta"] => ({
  key: r.key,
  symbol: r.symbol,
  name: r.name,
  holdingClass: r.holdingClass,
  familyLabel: r.familyLabel,
  isOpen: r.isOpen,
});

interface PathInput {
  panel: ReturnPanel;
  feed: FeedKey;
  currency: ReturnCurrency;
  catalog: readonly BondCatalogItem[];
  moves: readonly BookMove[];
  /** Fechas de los pagos que el libro no pudo calcular. */
  pendingDates: readonly string[];
  couponShare: (income: BookMove) => number | null;
  meta: AssetPath["meta"];
}

function buildPath({ panel, feed, currency, catalog, moves, pendingDates, couponShare, meta }: PathInput): AssetPath {
  const { dates, history } = panel;
  const n = dates.length;
  const closes = history.prices[feed];
  const payments = history.payments[feed] ?? [];
  const isUsd = history.currency[feed] === "USD";
  const from = isUsd ? carryForward(history.fx[meta.key.endsWith(":ccl") ? "ccl" : "mep"]) : dates.map(() => 1);
  const to = targetScale(panel, currency);
  const unit = unitOf(meta.key);
  const rate = dates.map((_, i) => ratio(from[i], to[i]));
  /** El importe en la moneda del precio no se conoce. */
  const isBlind = (m: BookMove) => m.fxMissing === true && (isUsd ? m.amountUsd : m.amountArs) === 0;
  const money = (m: BookMove, i: number) => (rate[i] === null ? null : (isUsd ? m.amountUsd : m.amountArs) * rate[i]!);

  const byDay = new Map<number, BookMove[]>();
  // Un bono que terminó de pagar se cierra sin una venta: con su último cobro.
  let paidOffOn = -1;
  for (const m of moves) {
    // El precio deja de incluir un pago antes de que se cobre: se anota ese día para no inventar una caída.
    const date = m.kind === "INCOME" ? (paymentNear(m.date, payments)?.date ?? m.date) : m.date;
    const i = firstIndexFrom(dates, date);
    if (!meta.isOpen) paidOffOn = m.kind === "INCOME" ? i : -1;
    if (i >= n) continue;
    byDay.set(i, [...(byDay.get(i) ?? []), m]);
  }

  const unknownOn = new Set(pendingDates.flatMap((d) => paymentNear(d, payments)?.date ?? []).map((d) => firstIndexFrom(dates, d)));

  const blank = () => dates.map(() => 0);
  const path: AssetPath = {
    meta,
    value: blank(),
    inflow: blank(),
    outflow: blank(),
    income: blank(),
    inKindIn: blank(),
    inKindOut: blank(),
    unclearIncome: dates.map(() => false),
    fx: currencyMoves(panel, dollarOf(meta.key, catalog), currency),
    blindUntil: -1,
    blindReason: "gaps",
  };
  let units = 0;
  let last: number | null = null;
  /** Última rueda con precio o, si todavía no hubo ninguno, cuándo se abrió la posición. */
  let seenAt = 0;
  let previous = 0;
  for (let i = 0; i < n; i++) {
    const heldBefore = units;
    const wasValued = last !== null;
    let [bought, received, tradePrice]: [number, number, number | null] = [0, 0, null];
    const market: number | null = closes[i] !== null && rate[i] !== null ? (closes[i]! / unit) * rate[i]! : last;
    for (const m of byDay.get(i) ?? []) {
      // Lo que entró o salió sin plata de por medio vale su precio de ese día, no lo que costó.
      const amount: number | null = (m.inKind || isBlind(m)) && m.quantity > 0 && market !== null ? m.quantity * market : money(m, i);
      if (m.inKind && i > 0) path[m.kind === "BUY" ? "inKindIn" : "inKindOut"][i] += amount ?? 0;
      if (m.kind === "INCOME") {
        const share = couponShare(m);
        received += amount ?? 0;
        path.income[i] += (amount ?? 0) * (share ?? 1);
        if (share === null) path.unclearIncome[i] = true;
        continue;
      }
      units += m.kind === "BUY" ? m.quantity : -m.quantity;
      if (m.kind === "BUY") bought += amount ?? 0;
      else received += amount ?? 0;
      if (amount !== null && m.quantity > 0) tradePrice = amount / m.quantity;
    }
    if (units < EPS || i === paidOffOn) units = 0;
    if (heldBefore === 0 && last === null) seenAt = i;

    const close = closes[i];
    // Sin cierre ese día, el precio más nuevo que hay es el de la propia operación.
    const seen: number | null = close !== null && rate[i] !== null ? (close / unit) * rate[i]! : tradePrice;
    if (seen !== null) {
      last = seen;
      seenAt = i;
    }
    if (units > 0 && i - seenAt > MAX_BLIND_SESSIONS) {
      path.blindUntil = i;
      path.blindReason = last === null ? "late" : "gaps";
    }
    const value = last === null ? 0 : units * last;
    path.value[i] = value;
    if (i > 0) {
      if (heldBefore > 0 && !wasValued) {
        // Recién ahora se sabe cuánto vale: entra a la cuenta desde acá, sin resultado ese día.
        path.inflow[i] = value + received;
        path.outflow[i] = received;
        path.inKindIn[i] = value;
      } else {
        path.inflow[i] = bought;
        path.outflow[i] = received;
        // Un pago de monto desconocido baja el precio: ese día el activo no suma ni resta.
        if (unknownOn.has(i)) {
          path.outflow[i] = previous + bought - value;
          path.inKindOut[i] += path.outflow[i] - received;
        }
      }
    }
    previous = value;
  }
  return path;
}

/** Resultado y capital de un activo desde el cierre `base`. */
function pathLeg(path: AssetPath, base: number): ContributionLeg {
  const { value, inflow, outflow, income, unclearIncome, fx, meta } = path;
  const capital: number[] = [];
  let [pnl, incomes, fxResult] = [0, 0, 0];
  let isClear = true;
  let invested = value[base];
  for (let i = base + 1; i < value.length; i++) {
    const opening = value[i - 1] + inflow[i];
    invested += inflow[i];
    capital.push(invested);
    pnl += value[i] + outflow[i] - opening;
    incomes += income[i];
    if (fx) fxResult += opening * fx[i];
    if (unclearIncome[i]) isClear = false;
    // Lo que se retira achica el capital en la misma proporción que el valor, sin llevarse la ganancia de la base.
    const gross = value[i] + outflow[i];
    invested = gross > EPS ? (invested * value[i]) / gross : 0;
  }
  const split: ResultSplit | null = isClear
    ? { price: pnl - incomes - (fx ? fxResult : 0), income: incomes, fx: fx ? fxResult : null }
    : null;
  return { ...meta, pnl, capital, split };
}

const pathHeld = ({ value, inflow, fx }: AssetPath, base: number): HeldPath => ({
  opening: value.map((_, i) => (i > base ? value[i - 1] : 0)),
  fxPnl: fx ? fx.reduce((s, move, i) => (i > base ? s + (value[i - 1] + inflow[i]) * move : s), 0) : null,
});

/** Un activo sin historia comprado dentro del período: alcanza con lo que se pagó, lo que entró y lo que vale hoy. */
function boughtInsideLeg(p: {
  book: PortfolioBook;
  result: AssetResult;
  holding: BookHolding | undefined;
  moves: readonly BookMove[];
  panel: ReturnPanel;
  catalog: readonly BondCatalogItem[];
  currency: ReturnCurrency;
  base: number;
  couponShare: (income: BookMove) => number | null;
}): ContributionLeg | null {
  const { book, result, holding, moves, panel, catalog, currency, base, couponShare } = p;
  const { dates, history } = panel;
  const firstBuy = moves.find((m) => m.kind === "BUY");
  if (!firstBuy || firstBuy.date <= dates[base]) return null;
  const now = holding ? valueNow(book, holding, currency) : 0;
  if (now === null || (result.isOpen && (!holding || holding.pnlArs === null))) return null;

  const route = priceRoute(result.key, catalog);
  const from = route ? carryForward(history.fx[route]) : null;
  const to = targetScale(panel, currency);
  const sessions = dates.length - 1 - base;
  const events = moves.map((m) => {
    const i = Math.min(firstIndexFrom(dates, m.date), dates.length - 1);
    const rate = from ? ratio(from[i], to[i]) : ratio(1, to[i]);
    return { m, step: Math.max(0, i - base - 1), amount: rate === null ? null : (from ? m.amountUsd : m.amountArs) * rate };
  });
  if (events.some((e) => e.amount === null)) return null;

  let [pnl, income, invested, units] = [now, 0, 0, 0];
  let isClear = true;
  const capital: number[] = [];
  for (let step = 0; step < sessions; step++) {
    const today = events.filter((e) => e.step === step);
    for (const { m, amount } of today) {
      if (m.kind !== "BUY") continue;
      pnl -= amount!;
      invested += amount!;
      units += m.quantity;
    }
    capital.push(invested);
    for (const { m, amount } of today) {
      if (m.kind === "BUY") continue;
      pnl += amount!;
      if (m.kind === "SELL") {
        invested *= units > EPS ? Math.max(0, 1 - m.quantity / units) : 0;
        units = Math.max(0, units - m.quantity);
        continue;
      }
      const share = couponShare(m);
      if (share === null) isClear = false;
      income += amount! * (share ?? 1);
    }
    if (!result.isOpen && today.some((e) => e.m === moves[moves.length - 1])) invested = 0;
  }
  // Sin historia no se puede seguir al dólar rueda por rueda: si el activo es en otra moneda, no se separa.
  const canSplit = isClear && currencyMoves(panel, dollarOf(result.key, catalog), currency) === null;
  return { ...metaOf(result), pnl, capital, split: canSplit ? { price: pnl - income, income, fx: null } : null };
}

const valueNow = (book: PortfolioBook, h: BookHolding, currency: ReturnCurrency): number | null => ratio(h.valueArs, targetNow(book, currency));

function buildAssetPaths(book: PortfolioBook, panel: ReturnPanel, catalog: readonly BondCatalogItem[], currency: ReturnCurrency) {
  const { history } = panel;
  const couponShare = couponShares(book);
  const holdings = new Map(book.holdings.map((h) => [h.key, h]));
  const movesOf = new Map<string, BookMove[]>();
  for (const m of book.moves) movesOf.set(m.key, [...(movesOf.get(m.key) ?? []), m]);

  const assets = book.results.flatMap((result) => {
    const own = movesOf.get(result.key) ?? [];
    if (!own.some((m) => m.kind === "BUY")) return [];
    const feed = feedKeyOf(result.key, catalog);
    const hasHistory = feed !== null && (history.prices[feed]?.some((p) => p !== null) ?? false);
    const pendingDates = book.ledger.pendingIndexCashflows.flatMap((p) => (p.ticker === result.symbol ? [p.date] : []));
    const path = hasHistory
      ? buildPath({ panel, feed, currency, catalog, moves: own, pendingDates, couponShare, meta: metaOf(result) })
      : null;
    return [{ result, own, holding: holdings.get(result.key), path }];
  });
  return { assets, holdings, movesOf, couponShare };
}

/** Todas las compras, ventas y cobros de los activos con historia, sumados rueda por rueda. */
export interface ActualFlows {
  dates: readonly string[];
  /** Claves del libro que entran: las que tuvieron precio en todo momento. */
  keys: ReadonlySet<string>;
  value: number[];
  inflow: number[];
  outflow: number[];
  inKindIn: number[];
  inKindOut: number[];
  income: number[];
  /** Lo que sumó el tipo de cambio en la rueda, sobre el valor de apertura. */
  fxPnl: number[];
}

export function actualFlows(
  book: PortfolioBook,
  panel: ReturnPanel,
  catalog: readonly BondCatalogItem[],
  currency: ReturnCurrency,
  /** Con la caja adentro, lo que se compró en el día traía el dólar de la caja: no suma dos veces. */
  paidFromCash = false
): ActualFlows {
  const paths = buildAssetPaths(book, panel, catalog, currency).assets.flatMap(({ path }) => (path && path.blindUntil < 0 ? [path] : []));
  const sum = (pick: (p: AssetPath, i: number) => number) => panel.dates.map((_, i) => paths.reduce((s, p) => s + pick(p, i), 0));
  return {
    dates: panel.dates,
    keys: new Set(paths.map((p) => p.meta.key)),
    value: sum((p, i) => p.value[i]),
    inflow: sum((p, i) => p.inflow[i]),
    outflow: sum((p, i) => p.outflow[i]),
    inKindIn: sum((p, i) => p.inKindIn[i]),
    inKindOut: sum((p, i) => p.inKindOut[i]),
    income: sum((p, i) => p.income[i]),
    fxPnl: sum((p, i) => (p.fx && i > 0 ? (p.value[i - 1] + (paidFromCash ? p.inKindIn[i] : p.inflow[i])) * p.fx[i] : 0)),
  };
}

export function trackActual(
  book: PortfolioBook,
  panel: ReturnPanel,
  catalog: readonly BondCatalogItem[],
  currency: ReturnCurrency
): Track {
  const { dates } = panel;
  const { assets, holdings, movesOf, couponShare } = buildAssetPaths(book, panel, catalog, currency);
  const unmeasured = book.holdings.flatMap((h): LeftOut[] => {
    const isDated = movesOf.get(h.key)?.some((m) => m.kind === "BUY");
    if (h.holdingClass === "cash" || (isDated && !lacksPrice(h))) return [];
    return [{ key: h.key, symbol: h.symbol, weightPct: h.weightPct, isOpen: true, reason: isDated ? "noPrice" : "undated" }];
  });

  return {
    currency,
    panel,
    read: (period) => {
      if (dates.length < 2) return null;
      const asked = period === "MAX" ? null : periodBase(dates, period);
      const drawn = assets.flatMap(({ path }) => (path && path.blindUntil < (asked?.index ?? 0) ? [path] : []));
      const sum = (pick: (p: AssetPath) => number[]) => dates.map((_, i) => drawn.reduce((s, p) => s + pick(p)[i], 0));
      const [value, inflow, outflow] = [sum((p) => p.value), sum((p) => p.inflow), sum((p) => p.outflow)];
      const first = value.findIndex((v, i) => v > EPS || inflow[i] > EPS);
      // Las compras entran al principio del día: se mide desde el cierre anterior a la primera.
      const inception = first < 0 ? null : Math.max(0, first - 1);
      // Sin ninguna curva igual puede haber aportes de lo que se compró dentro del período.
      const base = Math.max(asked?.index ?? 0, inception ?? 0);
      if (base >= dates.length - 1) return null;

      const legs = drawn.map((p) => pathLeg(p, base)).filter((l) => l.capital.some((c) => c > 0) || Math.abs(l.pnl) > EPS);
      const leftOut: LeftOut[] = [...unmeasured];
      const legsLeftOut: LeftOut[] = [...unmeasured];
      for (const { result, own, holding, path } of assets) {
        // Una posición cerrada antes del período no es una falta.
        if ((path && drawn.includes(path)) || (!result.isOpen && own[own.length - 1].date <= dates[base])) continue;
        const reason = path ? path.blindReason : "noHistory";
        const row: LeftOut = { key: result.key, symbol: result.symbol, weightPct: holding?.weightPct ?? 0, isOpen: result.isOpen, reason };
        leftOut.push(row);
        const leg = boughtInsideLeg({ book, result, holding, moves: own, panel, catalog, currency, base, couponShare });
        if (leg) legs.push(leg);
        else legsLeftOut.push(row);
      }
      const daily: ReturnSeries = dates.map((_, i) => {
        const opening = i > base ? value[i - 1] + inflow[i] : 0;
        return opening > EPS ? (value[i] + outflow[i]) / opening - 1 : null;
      });
      const levels = inception === null ? [] : chain(daily, base);
      return {
        baseIndex: base,
        isClipped: asked !== null && (asked.isClipped || base > asked.index),
        levels,
        returns: daily,
        total: levels.at(-1) ?? null,
        legs,
        leftOut,
        legsLeftOut,
        coveragePct: drawn.reduce((s, p) => s + (holdings.get(p.meta.key)?.weightPct ?? 0), 0),
        held: new Map(drawn.map((p) => [p.meta.key, pathHeld(p, base)])),
      };
    },
  };
}

// ---------------------------------------------------------------------------
// La cartera de hoy hacia atrás
// ---------------------------------------------------------------------------

/**
 * Las tenencias de hoy con los retornos totales pasados: cada pago se reinvierte en el mismo activo. Con
 * cantidades fijas, el aporte de cada uno es su cambio de valor sobre el valor inicial de la cartera.
 */
export function trackToday(
  book: PortfolioBook,
  panel: ReturnPanel,
  catalog: readonly BondCatalogItem[],
  currency: ReturnCurrency
): Track {
  const { dates, history } = panel;
  const n = dates.length;
  const to = targetScale(panel, currency);
  const mep = carryForward(history.fx.mep);

  const lines = book.holdings.map((holding) => {
    const fx = currencyMoves(panel, dollarOf(holding.key, catalog), currency);
    if (holding.holdingClass === "cash") {
      const level = dates.map((_, i) => ratio(holding.currency === "USD" ? mep[i] : 1, to[i]));
      return { holding, fx, closes: level, start: level.findIndex((v) => v !== null), returns: level.map((v, i) => (ratio(v, level[i - 1]) ?? 1) - 1) };
    }
    const closes = holding.feedKey ? history.prices[holding.feedKey] : undefined;
    if (!holding.feedKey || !closes?.some((p) => p !== null)) return { holding, fx, closes: [], start: -1, returns: [] };
    const isUsd = history.currency[holding.feedKey] === "USD";
    const start = closes.findIndex((p, i) => p !== null && to[i] !== null && (!isUsd || mep[i] !== null));
    return {
      holding,
      fx,
      closes,
      start,
      returns: zeroWhenQuiet(assetReturns(panel, holding.feedKey, currency)).map((r) => r ?? 0),
    };
  });

  return {
    currency,
    panel,
    read: (period) => {
      if (n < 2) return null;
      const { index: base, isClipped } = period === "MAX" ? { index: 0, isClipped: false } : periodBase(dates, period);
      if (base >= n - 1) return null;
      const leftOut: LeftOut[] = [];
      const legs: ContributionLeg[] = [];
      const held = new Map<string, HeldPath>();
      const value = dates.slice(base).map(() => 0);
      let coveragePct = 0;
      for (const { holding: h, fx, closes, start, returns } of lines) {
        const now = valueNow(book, h, currency);
        const reason: LeftOutReason | null = lacksPrice(h) ? "noPrice" : start < 0 ? "noHistory" : start > base ? "late" : !isContinuous(closes, base) ? "gaps" : now === null ? "noFx" : null;
        if (reason !== null || now === null) {
          leftOut.push({ key: h.key, symbol: h.symbol, weightPct: h.weightPct, isOpen: true, reason: reason ?? "noFx" });
          continue;
        }
        const growth = chain(returns, base).map((g) => 1 + g);
        const opening = now / growth[growth.length - 1];
        growth.forEach((g, i) => (value[i] += opening * g));
        const pnl = now - opening;
        const fxResult = fx ? growth.slice(1).reduce((s, _, i) => s + opening * growth[i] * fx[base + 1 + i], 0) : null;
        held.set(h.key, { opening: dates.map((_, i) => (i > base ? opening * growth[i - base - 1] : 0)), fxPnl: fxResult });
        legs.push({
          key: h.key,
          symbol: h.holdingClass === "cash" ? (h.currency === "USD" ? "Dólares" : "Pesos") : h.symbol,
          name: h.name,
          holdingClass: h.holdingClass,
          familyLabel: h.familyLabel,
          isOpen: true,
          pnl,
          capital: [opening],
          split: { price: pnl - (fxResult ?? 0), income: null, fx: fxResult },
        });
        coveragePct += h.weightPct;
      }
      if (!(value[0] > 0)) return null;
      const levels = value.map((v) => v / value[0] - 1);
      return {
        baseIndex: base,
        isClipped,
        levels,
        returns: dates.map((_, i) => (i > base ? value[i - base] / value[i - base - 1] - 1 : null)),
        total: levels[levels.length - 1],
        legs,
        leftOut,
        legsLeftOut: leftOut,
        coveragePct,
        held,
      };
    },
  };
}

// ---------------------------------------------------------------------------
// Desde la compra, sobre lo invertido
// ---------------------------------------------------------------------------

/**
 * Resultado de cada activo desde que se compró, sobre la plata puesta en compras. En pesos y al MEP sale
 * del libro y no necesita historia, así que entran todos; en el resto hace falta el tipo de cambio de
 * cada fecha.
 */
export function sinceBuyLegs(
  book: PortfolioBook,
  panel: ReturnPanel | null,
  catalog: readonly BondCatalogItem[],
  currency: ReturnCurrency
): { legs: ContributionLeg[]; leftOut: LeftOut[] } {
  const holdings = new Map(book.holdings.map((h) => [h.key, h]));
  const couponShare = couponShares(book);
  const to = panel ? targetScale(panel, currency) : null;
  const now = targetNow(book, currency);
  const legs: ContributionLeg[] = [];
  const leftOut = book.holdings
    .filter((h) => h.costArs !== null && lacksPrice(h))
    .map((h): LeftOut => ({ key: h.key, symbol: h.symbol, weightPct: h.weightPct, isOpen: true, reason: "noPrice" }));

  for (const r of book.results) {
    const holding = holdings.get(r.key);
    const own = book.moves.filter((m) => m.key === r.key);
    const skip = (reason: LeftOutReason) =>
      leftOut.push({ key: r.key, symbol: r.symbol, weightPct: holding?.weightPct ?? 0, isOpen: r.isOpen, reason });
    if (currency === "ARS" || currency === "MEP") {
      const inArs = currency === "ARS";
      const pnl = inArs ? r.totalArs : r.totalUsd;
      const income = inArs ? r.incomeArs : r.incomeUsd;
      const isDated = own.some((m) => m.kind === "BUY");
      const fx =
        book.fx.mep === null
          ? undefined
          : fxOfResult(r, own, currency, dollarOf(r.key, catalog), book.fx.mep, couponShare);
      // Sin fecha de compra no se sabe a qué dólar se compró.
      const canSplit = fx !== undefined && (isDated || fx === null);
      legs.push({
        ...metaOf(r),
        pnl,
        capital: [inArs ? r.investedArs : r.investedUsd],
        split: canSplit ? { price: pnl - income - (fx ?? 0), income, fx: fx ?? null } : null,
      });
      continue;
    }

    if (!own.some((m) => m.kind === "BUY")) {
      skip("undated");
      continue;
    }
    const amounts = own.map((m) => {
      const i = panel ? lastIndexUntil(panel.dates, m.date) : -1;
      return { m, amount: i < 0 || !to || m.fxMissing || m.inKind === "unknownCost" ? null : ratio(m.amountArs, to[i]) };
    });
    const value = holding ? ratio(holding.valueArs, now) : 0;
    if (value === null || amounts.some((a) => a.amount === null)) {
      skip("noFx");
      continue;
    }
    const total = (kind: BookMove["kind"]) => amounts.reduce((s, a) => (a.m.kind === kind ? s + a.amount! : s), 0);
    legs.push({ ...metaOf(r), pnl: value + total("SELL") + total("INCOME") - total("BUY"), capital: [total("BUY")], split: null });
  }
  return { legs, leftOut };
}

/**
 * Cuánto del resultado viene de que se movió el dólar. La ganancia en la moneda del activo se pasa al
 * tipo de cambio al que se cobró (lo vendido) o al de hoy (lo abierto); el resto es el tipo de cambio.
 * null: el activo ya está en esa moneda. undefined: falta un dato.
 */
function fxOfResult(
  r: AssetResult,
  moves: readonly BookMove[],
  currency: "ARS" | "MEP",
  route: Route | null,
  mepNow: number,
  couponShare: (income: BookMove) => number | null
): number | null | undefined {
  const inArs = currency === "ARS";
  if (inArs === (route === null)) return null;
  let [soldArs, soldUsd] = [0, 0];
  for (const m of moves) {
    if (m.kind === "BUY") continue;
    const share = m.kind === "SELL" ? 0 : (couponShare(m) ?? 0);
    soldArs += m.amountArs * (1 - share);
    soldUsd += m.amountUsd * (1 - share);
  }
  const mepSold = soldUsd > EPS ? soldArs / soldUsd : null;
  const hasRealized = Math.abs(r.realizedArs) > EPS || Math.abs(r.realizedUsd) > EPS;
  if (hasRealized && mepSold === null) return undefined;
  return inArs
    ? r.unrealizedArs - r.unrealizedUsd * mepNow + r.realizedArs - r.realizedUsd * (mepSold ?? 0)
    : r.unrealizedUsd - r.unrealizedArs / mepNow + r.realizedUsd - (mepSold ? r.realizedArs / mepSold : 0);
}

// ---------------------------------------------------------------------------
// Benchmark
// ---------------------------------------------------------------------------

export interface BenchmarkRead {
  levels: number[];
  returns: ReturnSeries;
  total: number;
}

/** El componente ya tenía dato en el cierre inicial, y su historia no se corta. */
function isKnownBy(panel: ReturnPanel, ref: BenchmarkRef, base: number): boolean {
  const { history } = panel;
  const seen = (values: ReadonlyArray<number | null> | undefined) => values?.slice(0, base + 1).some((v) => v !== null) ?? false;
  if (ref.kind === "fx") return seen(history.fx[ref.route]);
  if (ref.kind === "cer") return seen(history.cer);
  if (ref.kind === "rate") return seen(history.rates[ref.rate]);
  return isContinuous(history.prices[ref.key] ?? [], base) && (history.currency[ref.key] !== "USD" || seen(history.fx.mep));
}

/** null si a algún componente le falta historia al principio del período: no se compara con un tramo más corto. */
export function readBenchmark(panel: ReturnPanel, benchmark: Benchmark, currency: ReturnCurrency, base: number): BenchmarkRead | null {
  const legs = benchmark.components.filter((c) => c.weightPct > 0);
  if (legs.length === 0 || pesosPer(panel, currency)[base] === null || !legs.every((c) => isKnownBy(panel, c.ref, base))) return null;
  const returns = benchmarkReturns(panel, benchmark, currency).map((r, i) => (i > base ? (r ?? 0) : null));
  const levels = chain(returns, base);
  return { levels, returns, total: levels[levels.length - 1] };
}

export interface BenchmarkComparison {
  /** Ruedas en las que hay dato de los dos. */
  sessions: number;
  beta: number | null;
  correlation: number | null;
  /** Desvío anual de la diferencia de retornos, en %. */
  trackingErrorPct: number | null;
  /** Ruedas en las que rindió más que el benchmark, en %. */
  aheadPct: number | null;
}

/** Con menos de `MIN_COMMON_SESSIONS` ruedas no se informa ningún número. */
export function compareReturns(portfolio: ReturnSeries, benchmark: ReturnSeries): BenchmarkComparison {
  const [own, other] = pairs(portfolio, benchmark);
  if (own.length < MIN_COMMON_SESSIONS) {
    return { sessions: own.length, beta: null, correlation: null, trackingErrorPct: null, aheadPct: null };
  }
  const gaps = own.map((r, i) => r - other[i]);
  const deviation = stdev(gaps);
  return {
    sessions: own.length,
    beta: beta(own, other),
    correlation: correlation(own, other),
    trackingErrorPct: deviation === null ? null : deviation * Math.sqrt(SESSIONS_PER_YEAR) * 100,
    aheadPct: (gaps.filter((g) => g > 0).length / gaps.length) * 100,
  };
}
