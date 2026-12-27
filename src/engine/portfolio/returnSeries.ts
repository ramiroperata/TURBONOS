import { accrueCaucion } from "@/engine/portfolio/cashLedger";
import { resolveActiveEvents } from "@/engine/portfolio/events";
import { actualFlows, paymentNear } from "@/engine/portfolio/performance";
import { carryForward, pesosPer, type ReturnPanel } from "@/engine/portfolio/returnPanel";
import {
  computeDailyTwr,
  computeRealReturn,
  decomposeReturnWithInteraction,
  REAL_LABELS,
  type RealReturnResult,
  type ReturnDecomposition,
  type TwrResult,
} from "@/engine/portfolio/twr";
import { computeXirr, type XirrResult } from "@/engine/portfolio/xirr";
import { holdingKeyOf } from "@/lib/portfolio/eventAdapters";
import type { MacroPoint } from "@/types/macro";
import type { PortfolioBook } from "@/types/portfolio";
import type { BaseCurrency, CashCurrency, PortfolioEvent, UnifiedBookState } from "@/types/portfolioV2";
import type { BondCatalogItem } from "@/types/turbonos";

/**
 * TWR, TIR de los aportes y descomposición de la cartera entera, con su caja. Los activos se siguen con la
 * misma cuenta que el resto de Rendimiento (`performance.ts`) y la caja sale del `CashLedger`: acá solo se
 * juntan y se separa lo que es un aporte de lo que es un resultado.
 */

export const BASE_CURRENCIES: ReadonlyArray<{ value: BaseCurrency; label: string }> = [
  { value: "ARS", label: "Pesos" },
  { value: "MEP", label: "Dólar MEP" },
  { value: "CCL", label: "Dólar CCL" },
  { value: "REAL_CER", label: REAL_LABELS.REAL_CER },
  { value: "REAL_IPC", label: REAL_LABELS.REAL_IPC },
];

export type CashMode = "full" | "invested_only";

/** `cash_negative`: el patrimonio llegó a cero por compras sin depósito. `no_data`: nada con historia. */
export type ReturnsProblem = "cash_negative" | "no_data";

export interface PortfolioReturns {
  base: BaseCurrency;
  mode: CashMode;
  problem: ReturnsProblem | null;
  twr: TwrResult | null;
  /** Solo en `REAL_IPC`, donde el retorno se mide por meses completos. */
  real: (RealReturnResult & { from: string; to: string }) | null;
  xirr: XirrResult | null;
  split: ReturnDecomposition | null;
  /** Retornos de cada rueda desde el inicio, para los ratios de riesgo. */
  daily: Array<{ date: string; index: number; value: number }>;
  /** Hubo caja negativa en alguna rueda: el retorno incluye un apalancamiento que quizás no existió. */
  hadNegativeCash: boolean;
  /** Tenencias que no entran, porque no tienen historia, tienen huecos o no tienen fecha de compra. */
  leftOut: string[];
}

/** Un centavo: menos que eso es redondeo. */
const EPS = 0.01;

const indexFrom = (dates: readonly string[], date: string) => {
  const i = dates.findIndex((d) => d >= date);
  return i < 0 ? dates.length : i;
};

interface CashPath {
  value: number[];
  external: number[];
  income: number[];
  fxPnl: number[];
  negative: boolean;
}

/** La caja rueda por rueda, en la moneda pedida. */
function cashPath(p: { unified: UnifiedBookState; panel: ReturnPanel; keys: ReadonlySet<string>; to: ReadonlyArray<number | null> }): CashPath {
  const { unified, panel, keys, to } = p;
  const { dates, history } = panel;
  const { active } = resolveActiveEvents(unified.auditLog);
  const eventOf = new Map(active.map((ev) => [ev.id, ev]));
  const currencies: readonly CashCurrency[] = ["ARS", "USD_MEP", "USD_CCL", "USD_EXT"];
  const blank = () => dates.map(() => 0);
  const own = new Map(currencies.map((c) => [c, { delta: blank(), external: blank(), income: blank(), accrued: blank() }]));

  /** El cobro de un activo entra el día en que su precio deja de incluirlo, como en la cuenta del activo. */
  const dateOf = (ev: PortfolioEvent, fallback: string): string => {
    if (ev.type === "CAUCION_MATURE") return ev.realizedDate;
    if (ev.type !== "COUPON" && ev.type !== "AMORTIZATION") return fallback;
    const feed = `bonds:${ev.instrument.symbol}`;
    return paymentNear(ev.paymentDate, history.payments[feed] ?? [])?.date ?? ev.paymentDate;
  };
  const isInside = (ev: PortfolioEvent) => !("instrument" in ev) || ev.instrument === null || keys.has(holdingKeyOf(ev.instrument));

  const post = (ev: PortfolioEvent, currency: CashCurrency, amount: number, date: string) => {
    const i = indexFrom(dates, date);
    if (i >= dates.length) return;
    const row = own.get(currency)!;
    row.delta[i] += amount;
    const isFlow = ev.type === "DEPOSIT" || ev.type === "WITHDRAWAL" || (ev.type === "ADJUST" && !ev.income) || !isInside(ev);
    if (isFlow) row.external[i] += amount;
    else if (ev.type === "COUPON" || ev.type === "DIVIDEND" || ev.type === "CAUCION_MATURE" || (ev.type === "ADJUST" && ev.income)) row.income[i] += amount;
  };
  for (const e of unified.cash.entries) {
    const ev = eventOf.get(e.eventId);
    if (ev) post(ev, e.currency, e.amount, dateOf(ev, e.tradeDate));
  }
  for (const r of unified.cash.receivables) {
    const ev = eventOf.get(r.eventId);
    if (ev) post(ev, r.currency, r.netAmount, dateOf(ev, r.recordDate));
  }

  // El interés de una caución se devenga día por día, y al vencer lo reemplaza el que se cobró.
  const matured = new Map(active.flatMap((ev) => (ev.type === "CAUCION_MATURE" ? [[`${ev.accountId}|${ev.caucionId}`, ev.realizedDate] as const] : [])));
  for (const ev of active) {
    if (ev.type !== "CAUCION_OPEN") continue;
    const end = matured.get(`${ev.accountId}|${ev.caucionId}`);
    const last = end === undefined ? dates.length : indexFrom(dates, end);
    for (let i = indexFrom(dates, ev.tradeDate); i < last; i++) own.get(ev.settlementCurrency)!.accrued[i] += accrueCaucion(ev, dates[i]).accruedInterest;
  }

  const out: CashPath = { value: blank(), external: blank(), income: blank(), fxPnl: blank(), negative: false };
  for (const currency of currencies) {
    const { delta, external, income, accrued } = own.get(currency)!;
    if ([delta, external, accrued].every((row) => row.every((v) => v === 0))) continue;
    const from = currency === "ARS" ? dates.map(() => 1) : carryForward(currency === "USD_MEP" ? history.fx.mep : history.fx.ccl);
    const rate = from.map((f, i) => (f !== null && to[i] !== null && to[i]! > 0 ? f / to[i]! : null));
    // Antes del primer tipo de cambio publicado se usa ese: es la fecha más cercana que hay.
    const first = rate.find((r) => r !== null) ?? null;
    if (first === null) continue;
    const rateAt = (i: number) => rate[Math.max(0, i)] ?? first;
    let balance = 0;
    let previous = 0;
    for (let i = 0; i < dates.length; i++) {
      balance += delta[i];
      if (balance < -0.01) out.negative = true;
      const total = balance + accrued[i];
      out.value[i] += total * rateAt(i);
      // Un aporte entra al principio del día: con el tipo de cambio de la rueda anterior.
      const opening = previous + external[i];
      out.external[i] += external[i] * rateAt(i - 1);
      out.income[i] += (income[i] + accrued[i] - (i > 0 ? accrued[i - 1] : 0)) * rateAt(i);
      if (i > 0) out.fxPnl[i] += opening * (rateAt(i) - rateAt(i - 1));
      previous = total;
    }
  }
  return out;
}

export interface PortfolioReturnsInput {
  book: PortfolioBook;
  /** Con los eventos que deduce la app. */
  unified: UnifiedBookState;
  panel: ReturnPanel;
  catalog: readonly BondCatalogItem[];
  base: BaseCurrency;
  mode: CashMode;
  /** Variación mensual del IPC, en %. Solo hace falta en `REAL_IPC`. */
  ipc?: readonly MacroPoint[] | null;
}

const NOTHING: Omit<PortfolioReturns, "base" | "mode" | "leftOut" | "problem"> = { twr: null, real: null, xirr: null, split: null, daily: [], hadNegativeCash: false };

export function computePortfolioReturns(input: PortfolioReturnsInput): PortfolioReturns {
  const { book, unified, panel, catalog, base, mode } = input;
  const { dates } = panel;
  const isReal = base === "REAL_CER" || base === "REAL_IPC";
  // Lo real se mide en pesos y después se le saca la inflación.
  const currency = isReal ? "ARS" : base;
  const withCash = mode === "full";
  const assets = actualFlows(book, panel, catalog, currency, withCash);
  const leftOut = book.holdings.filter((h) => h.holdingClass !== "cash" && !assets.keys.has(h.key)).map((h) => h.symbol);
  const head = { base, mode, leftOut };
  const cash = withCash ? cashPath({ unified, panel, keys: assets.keys, to: pesosPer(panel, currency) }) : null;
  const cer = base === "REAL_CER" ? carryForward(panel.history.cer) : null;

  const nav = dates.map((_, i) => assets.value[i] + (cash?.value[i] ?? 0));
  const start = nav.findIndex((v, i) => Math.abs(v) > EPS || (cash?.external[i] ?? 0) > EPS || assets.inflow[i] > EPS);
  if (assets.keys.size === 0 || start < 0 || dates.length < 2 || (cer && cer[start] === null)) return { ...head, ...NOTHING, problem: "no_data" };

  /** Lo que entró al principio del día y lo que salió al final. */
  const flowOf = (i: number): { in: number; out: number } => {
    if (!cash) return { in: assets.inflow[i], out: assets.outflow[i] };
    const net = cash.external[i] + assets.inKindIn[i] - assets.inKindOut[i];
    return net > 0 ? { in: net, out: 0 } : { in: 0, out: -net };
  };

  const daily: PortfolioReturns["daily"] = [];
  const cashflows = [];
  const points = [];
  let level = 1;
  // `growth` es lo acumulado en la moneda de cada activo: reparte precio y renta sin dejar resto.
  let [growth, priceSum, incomeSum, fxLevel] = [1, 0, 0, 1];
  let isBroken = false;
  for (let i = start; i < dates.length; i++) {
    const isFirst = i === start;
    // Lo que ya estaba el primer día con historia es el capital inicial.
    const isOpening = isFirst && i === 0;
    const flow = isOpening ? { in: nav[0], out: 0 } : flowOf(i);
    const opening = (isFirst ? 0 : nav[i - 1]) + flow.in;
    const deflator = cer && !isFirst ? (cer[i] !== null && cer[i - 1] !== null ? cer[i]! / cer[i - 1]! : 1) : 1;
    if (flow.in > EPS) cashflows.push({ date: dates[i], amount: -flow.in / (cer?.[i] ?? 1) });
    if (flow.out > EPS) cashflows.push({ date: dates[i], amount: flow.out / (cer?.[i] ?? 1) });
    let r = 0;
    if (opening > EPS) {
      r = (nav[i] + flow.out) / opening / deflator - 1;
      const fxOnly = 1 + (assets.fxPnl[i] + (cash?.fxPnl[i] ?? 0)) / opening;
      const fx = fxOnly > 0 ? fxOnly : 1;
      const local = ((1 + r) * deflator) / fx - 1;
      const income = (cash ?? assets).income[i] / opening / fx;
      incomeSum += growth * income;
      priceSum += growth * (local - income);
      growth *= 1 + local;
      fxLevel *= fx / deflator;
    }
    // Un patrimonio sin aportes que lo expliquen, o por debajo de cero, no tiene un retorno que medir.
    if (nav[i] < -EPS || r <= -1 || (opening <= EPS && nav[i] > EPS)) isBroken = true;
    level *= 1 + r;
    if (!isFirst || Math.abs(r) > 0) daily.push({ date: dates[i], index: i, value: r });
    points.push(
      cash && !cer
        ? { date: dates[i], nav: nav[i], externalFlow: flow.in > 0 ? flow.in : -flow.out, timing: flow.in > 0 ? ("SOD" as const) : ("EOD" as const) }
        : // Sin caja, cada compra y cada venta es un aporte o un retiro: la cadena va sobre un índice que arranca en 1.
          { date: dates[i], nav: level, externalFlow: isFirst ? 1 : 0, timing: "SOD" as const }
    );
  }
  const hadNegativeCash = cash?.negative ?? false;
  if (isBroken) return { ...head, ...NOTHING, hadNegativeCash, problem: "cash_negative" };

  const twr = computeDailyTwr(points);
  const last = dates.length - 1;
  const xirr = computeXirr([...cashflows, { date: dates[last], amount: nav[last] / (cer?.[last] ?? 1) }]);
  const split = decomposeReturnWithInteraction(priceSum, incomeSum, fxLevel - 1);
  if (base !== "REAL_IPC") return { ...head, problem: null, twr, real: null, xirr, split, daily, hadNegativeCash };
  return { ...head, ...NOTHING, hadNegativeCash, problem: null, real: realByIpc(twr, dates.slice(start), input.ipc ?? null) };
}

/** El IPC es mensual: se mide de fin de mes a fin de mes, solo con meses enteros y ya publicados. */
function realByIpc(twr: TwrResult, dates: readonly string[], ipc: readonly MacroPoint[] | null): PortfolioReturns["real"] {
  const label = { basis: "REAL_IPC" as const };
  const none = { ...computeRealReturn({ nominalReturn: 0, deflatorStart: null, deflatorEnd: null, ...label }), from: "", to: "" };
  if (!ipc || ipc.length === 0) return none;
  const byMonth = new Map(ipc.map(([date, value]) => [date.slice(0, 7), value]));
  const closes = dates.flatMap((d, i) => (i + 1 < dates.length && dates[i + 1].slice(0, 7) !== d.slice(0, 7) ? [i] : []));
  const from = closes[0];
  if (from === undefined) return none;
  let to = from;
  let deflator = 1;
  for (const i of closes.slice(1)) {
    const value = byMonth.get(dates[i].slice(0, 7));
    if (value === undefined) break;
    deflator *= 1 + value / 100;
    to = i;
  }
  if (to === from) return none;
  const nominalReturn = twr.days[to].cumulativeFactor / twr.days[from].cumulativeFactor - 1;
  return { ...computeRealReturn({ nominalReturn, deflatorStart: 1, deflatorEnd: deflator, ...label }), from: dates[from], to: dates[to] };
}
