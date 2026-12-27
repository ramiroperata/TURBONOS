/**
 * Historia de precios de la Cartera: limpieza de los cierres, splits, pagos de los bonos y armado de
 * la respuesta. Módulo puro: la red está en `priceHistory.ts` y en la ruta.
 */
import { historicalSettlementDate } from "@/engine/bondTrack";
import { cerReferenceDate } from "@/engine/cerProjection";
import { computeFlowRecordDates } from "@/engine/couponCutEngine";
import { normalTurnover } from "@/engine/equity/liquidity";
import { adjustFollowingBusinessDay, isArgTradingDay } from "@/lib/calendarAR";
import { DATA912_TICKER } from "@/lib/data912History";
import { corporateActionsOf } from "@/lib/equity/catalog";
import { bondFlowsSince, flowAmount, isCorporate, paysInDollars, type PayingBond } from "@/lib/pastBondFlows";
import { contractualUsdFlows } from "@/lib/sovereignUsdTerms";
import type { NormalTurnover } from "@/types/equity";
import type { Ccy, FeedKey, FeedKind, FxRoute, HistoryPayment, LastTrade, PortfolioHistoryResponse, PriceAdjustment } from "@/types/portfolio";
import type { DailySeriesPoint } from "@/types/turbonos";

/** Desde acá se guarda historia: antes no están ni los pagos ni el calendario. */
export const HISTORY_MIN_DATE = "2019-01-01";
export const MAX_HISTORY_KEYS = 60;

const KINDS: readonly FeedKind[] = ["bonds", "stocks", "cedears"];

export function parseFeedKey(raw: string): { key: FeedKey; kind: FeedKind; ticker: string } | null {
  const at = raw.indexOf(":");
  const kind = KINDS.find((k) => k === raw.slice(0, at).trim().toLowerCase());
  const ticker = raw.slice(at + 1).trim().toUpperCase();
  return at > 0 && kind && DATA912_TICKER.test(ticker) ? { key: `${kind}:${ticker}`, kind, ticker } : null;
}

const addDaysISO = (iso: string, n: number) => new Date(Date.parse(`${iso}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

// ---------------------------------------------------------------------------
// Limpieza
// ---------------------------------------------------------------------------

export interface RawClose {
  date: string;
  close: number;
  open?: number;
  volume?: number;
}

export interface DatedClose {
  date: string;
  close: number;
}

/**
 * El 3/8/2023 Data912 tiene mal cargados dos de cada tres papeles: GGAL cae 45% y T, 13%, y al día siguiente
 * vuelven. Ese día alcanza con un salto chico que se revierte.
 */
const BAD_SESSION = "2023-08-03";
const MAX_BAD_RUN = 3;

interface SpikeRule {
  /** Distancia mínima, en logaritmo, contra el precio de antes y el de después. */
  min: number;
  /** Cuánto puede quedar sin revertir, como fracción del salto. */
  maxLeft: number;
}

const BAD_SESSION_RULE: SpikeRule = { min: 0.05, maxLeft: 0.6 };
/** El 20/10/2023, antes de la elección, los CEDEARs subieron hasta 21% y volvieron: eso fue real. */
const ANY_SESSION_RULE: SpikeRule = { min: Math.log(1.3), maxLeft: 0.5 };
/** Un salto menor que este se cree si el papel abrió cerca del cierre anterior: se movió en la rueda. */
const HUGE_SPIKE = Math.log(2);

function isSpike(before: number, run: readonly RawClose[], after: number, rule: SpikeRule): boolean {
  const middle = Math.sqrt(before * after);
  const offs = run.map((p) => Math.log(p.close / middle));
  const smallest = Math.min(...offs.map(Math.abs));
  if (smallest < rule.min || new Set(offs.map(Math.sign)).size !== 1) return false;
  if (Math.abs(Math.log(after / before)) > rule.maxLeft * smallest) return false;
  const { open } = run[0];
  const movedInside = open !== undefined && Math.abs(Math.log(open / before)) < smallest / 2;
  return rule === BAD_SESSION_RULE || smallest >= HUGE_SPIKE || !movedInside;
}

/**
 * Saca las ruedas sin operaciones (repiten un cierre viejo) y las que tienen el precio mal: un salto enorme
 * que se revierte en una a tres ruedas. No las reemplaza: quedan sin dato.
 */
export function cleanCloses(points: readonly RawClose[]): RawClose[] {
  const hasVolume = points.some((p) => (p.volume ?? 0) > 0);
  const traded = points.filter((p) => p.date >= HISTORY_MIN_DATE && p.close > 0 && !(hasVolume && p.volume === 0));
  const out: RawClose[] = [];
  for (let i = 0; i < traded.length; ) {
    const before = out.at(-1);
    let skip = 0;
    for (let n = 1; before && n <= MAX_BAD_RUN && i + n < traded.length; n++) {
      const run = traded.slice(i, i + n);
      const rule = run.every((p) => p.date === BAD_SESSION) ? BAD_SESSION_RULE : ANY_SESSION_RULE;
      if (isSpike(before.close, run, traded[i + n].close, rule)) {
        skip = n;
        break;
      }
    }
    if (skip === 0) out.push(traded[i]);
    i += Math.max(1, skip);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Splits y cambios de ratio
// ---------------------------------------------------------------------------

/**
 * Un evento cargado manda sobre lo que se deduce del precio, salvo que el precio diga que la fuente ya venía
 * corregida: aplicarlo de nuevo dejaría un salto al revés. Los chicos no se pueden distinguir de un día común.
 */
const MIN_CHECKABLE_FACTOR = Math.log(1.5);

/** Factor de los eventos cargados en `corporate_actions.json` entre dos ruedas. undefined: no hay ninguno. */
function knownFactor(key: FeedKey, before: DatedClose, day: RawClose): number | null | undefined {
  const actions = corporateActionsOf(key).filter((a) => a.date > before.date && a.date <= day.date);
  if (actions.length === 0) return undefined;
  const factor = actions.reduce<number | null>((f, a) => (f === null || a.factor === null ? null : f * a.factor), 1);
  if (factor === null) return null;
  const jump = Math.log((day.open ?? day.close) / before.close);
  const isAlreadyAdjusted = Math.abs(Math.log(factor)) > MIN_CHECKABLE_FACTOR && Math.abs(jump) < Math.abs(jump - Math.log(factor));
  return isAlreadyAdjusted ? undefined : factor;
}

const RATIOS = [2, 3, 4, 5, 6, 7, 8, 9, 10, 12, 15, 20, 25, 30, 40, 50, 60, 75, 80, 90, 100, 120, 150, 200];
/** Cuánto puede alejarse la apertura del precio teórico. El 12/8/2019 GGAL abrió 40% abajo y no fue un split. */
const OPEN_TOLERANCE = 0.06;
const CLOSE_TOLERANCE = 0.2;
/** Un salto más grande que este, que no se revierte ni es un split, no es un movimiento del papel. */
const UNEXPLAINED_JUMP = Math.log(2.5);

/** Factor exacto para los precios anteriores: 1/k en un split k a 1, k si se agrupan. null: no fue un split. */
function splitFactor(before: number, day: RawClose): number | null {
  const open = Math.log((day.open ?? day.close) / before);
  const close = Math.log(day.close / before);
  let best: { factor: number; miss: number } | null = null;
  for (const k of RATIOS) {
    for (const factor of [1 / k, k]) {
      const miss = Math.abs(open - Math.log(factor));
      if (miss > OPEN_TOLERANCE || Math.abs(close - Math.log(factor)) > CLOSE_TOLERANCE) continue;
      if (best === null || miss < best.miss) best = { factor, miss };
    }
  }
  return best?.factor ?? null;
}

const trim = (value: number) => Number(value.toPrecision(7));

/** Lleva los precios anteriores a cada split a unidades de hoy. Los cierres ya tienen que venir limpios. */
export function adjustSplits(
  key: FeedKey,
  points: readonly RawClose[]
): { closes: DatedClose[]; adjustments: PriceAdjustment[] } {
  const adjustments: PriceAdjustment[] = [];
  let start = 0;
  for (let i = 1; i < points.length; i++) {
    const day = points[i];
    const before = points[i - 1].close;
    const known = knownFactor(key, points[i - 1], day);
    const factor = known === undefined ? splitFactor(before, day) : known;
    if (factor !== null) {
      adjustments.push({ key, date: day.date, factor });
      continue;
    }
    const jump = Math.min(Math.abs(Math.log((day.open ?? day.close) / before)), Math.abs(Math.log(day.close / before)));
    if (known === null || jump > UNEXPLAINED_JUMP) start = i;
  }
  const from = points[start]?.date ?? "";
  const kept = adjustments.filter((a) => a.date > from);
  const closes = points.slice(start).map(({ date, close }) => {
    const factor = kept.reduce((f, a) => (date < a.date ? f * a.factor : f), 1);
    return { date, close: factor === 1 ? close : trim(close * factor) };
  });
  return { closes, adjustments: kept };
}

// ---------------------------------------------------------------------------
// Pagos de los bonos
// ---------------------------------------------------------------------------

/** Primera rueda cuya liquidación ya no cobra un pago con esa última fecha de cobro. */
function firstExSession(lastPayableSettlement: string): string {
  let date = addDaysISO(lastPayableSettlement, -10);
  while (!isArgTradingDay(date) || historicalSettlementDate(date) <= lastPayableSettlement) date = addDaysISO(date, 1);
  return date;
}

export interface PaymentInputs {
  /** Moneda del precio, no del bono. */
  currency: Ccy;
  /** Primer y último cierre de la serie. */
  fromISO: string;
  toISO: string;
  cerByDate: ReadonlyMap<string, number>;
  /** MEP de cada rueda, para pasar a pesos lo que un bono en dólares paga. */
  mepAt: (date: string) => number | null;
}

/** Pagos que el precio dejó de incluir entre el primer y el último cierre, en la moneda de la serie. */
export function bondPayments(bond: PayingBond, p: PaymentInputs): HistoryPayment[] {
  const contractual = !isCorporate(bond) && contractualUsdFlows(bond) !== null;
  const flows = bondFlowsSince(bond, addDaysISO(p.fromISO, -10));
  const out: HistoryPayment[] = [];
  for (const flow of flows) {
    if (flow.date > addDaysISO(p.toISO, 10)) break;
    const { adjustedPaymentDate, recordDate } = computeFlowRecordDates(flow.date, bond);
    // Los del canje 2020 siguen el criterio de bondTrack: el precio incluye lo que se paga después de liquidar.
    const date = firstExSession(contractual ? addDaysISO(adjustFollowingBusinessDay(flow.date), -1) : recordDate);
    if (date <= p.fromISO || date > p.toISO) continue;
    let amount = flowAmount(flow);
    if (amount !== null && !isCorporate(bond) && bond.type === "CER") {
      const cer = p.cerByDate.get(cerReferenceDate(adjustedPaymentDate, bond.cerLagBusinessDays));
      amount = cer !== undefined && bond.cerBase ? (amount * cer) / bond.cerBase : null;
    }
    if (amount !== null && paysInDollars(bond) && p.currency === "ARS") {
      const mep = p.mepAt(date);
      amount = mep === null ? null : amount * mep;
    }
    out.push({ date, amount: amount === null ? null : trim(amount) });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Respuesta
// ---------------------------------------------------------------------------

export interface SeriesHistory {
  currency: Ccy;
  closes: DatedClose[];
  payments: HistoryPayment[];
  adjustments: PriceAdjustment[];
  lastTrade?: LastTrade;
  turnoverArs?: ReadonlyMap<string, number>;
}

export interface HistoryPayloadInput {
  keys: readonly string[];
  fromISO: string;
  histories: Partial<Record<string, SeriesHistory>>;
  /** Cierres de AL30 en pesos: marcan qué días hubo rueda. */
  axis: ReadonlyArray<{ date: string }>;
  /** Rueda actual o última abierta, para excluirla de la mediana de 20 ruedas previas. */
  latestSessionISO?: string;
  fx: ReadonlyArray<{ date: string; mep: number | null; ccl: number | null }>;
  official: readonly DailySeriesPoint[];
  cer: readonly DailySeriesPoint[];
  plazoFijo: readonly DailySeriesPoint[];
  tamar: readonly DailySeriesPoint[];
  updatedAt: string;
}

/** Ruedas: los días con cierre de AL30. Antes de que exista AL30, los días con cierre de algún papel pedido. */
function sessionDates(input: HistoryPayloadInput): string[] {
  const { axis, histories, keys, fromISO } = input;
  const dates = new Set(axis.map((p) => p.date));
  const firstAxis = axis.reduce<string | null>((min, p) => (min === null || p.date < min ? p.date : min), null);
  for (const key of keys) {
    for (const { date } of histories[key]?.closes ?? []) {
      if (firstAxis === null || date < firstAxis) dates.add(date);
    }
  }
  return [...dates].filter((d) => d >= fromISO && isArgTradingDay(d)).sort();
}

const round = (v: number | null | undefined, digits: number): number | null => (v === null || v === undefined ? null : Number(v.toFixed(digits)));

export function buildHistoryPayload(input: HistoryPayloadInput): PortfolioHistoryResponse {
  const { histories, updatedAt } = input;
  const keys = [...new Set(input.keys)];
  const dates = sessionDates(input);
  const previousSessions = input.axis
    .map((p) => p.date)
    .filter((d) => isArgTradingDay(d) && (input.latestSessionISO ? d < input.latestSessionISO : true))
    .sort();
  const align = (points: ReadonlyArray<{ date: string; value: number | null }>, digits = 2) => {
    const byDate = new Map(points.map((p) => [p.date, p.value]));
    return dates.map((d) => round(byDate.get(d), digits));
  };

  const prices: PortfolioHistoryResponse["prices"] = {};
  const currency: PortfolioHistoryResponse["currency"] = {};
  const payments: PortfolioHistoryResponse["payments"] = {};
  const adjustments: PriceAdjustment[] = [];
  const lastTrades: PortfolioHistoryResponse["lastTrades"] = {};
  const normalTurnoverMap: Record<string, NormalTurnover> = {};
  const missing: string[] = [];
  for (const key of keys) {
    const history = histories[key];
    const byDate = new Map(history?.closes.map((c) => [c.date, c.close]));
    const closes = dates.map((d) => byDate.get(d) ?? null);
    // Un split viejo hace falta igual: la compra puede ser anterior a la ventana pedida.
    if (history) adjustments.push(...history.adjustments);
    if (!history || closes.every((c) => c === null)) {
      missing.push(key);
      continue;
    }
    prices[key] = closes;
    currency[key] = history.currency;
    payments[key] = history.payments.filter((p) => p.date > dates[0]);
    if (history.lastTrade) lastTrades[key] = history.lastTrade;
    if (history.turnoverArs) {
      const normal = normalTurnover(history.turnoverArs, previousSessions);
      if (normal) normalTurnoverMap[key] = { ...normal, medianArs: Math.round(normal.medianArs) };
    }
  }

  const fxOf = (route: "mep" | "ccl") => align(input.fx.map((p) => ({ date: p.date, value: p[route] })));
  const fx: Record<FxRoute, Array<number | null>> = { mep: fxOf("mep"), ccl: fxOf("ccl"), official: align(input.official) };
  return {
    updatedAt,
    dates,
    prices,
    currency,
    payments,
    adjustments,
    lastTrades,
    normalTurnover: normalTurnoverMap,
    missing,
    fx,
    cer: align(input.cer, 4),
    rates: { plazoFijo: align(input.plazoFijo), tamar: align(input.tamar) },
  };
}
