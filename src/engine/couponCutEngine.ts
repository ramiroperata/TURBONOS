/**
 * Corte de cupón y fecha de registro por plazo de liquidación (CI vs 24 hs).
 *
 * Regla de Caja de Valores / BYMA: cobra el pago quien tiene los títulos
 * acreditados al cierre de la fecha de registro, que por defecto es el día
 * hábil anterior a la fecha de pago (ajustada Following Business Day).
 *
 * Una operación cobra el pago si liquida a más tardar en la fecha de registro:
 *   - Contado Inmediato (CI) liquida T+0.
 *   - 24 hs liquida T+1 hábil.
 * Por eso, el día de registro CI todavía opera "con cupón" y 24 hs ya opera "ex".
 *
 * Lag de registro (por bono, auditable):
 *   - recordDateLagCalendarDays (indentures Ley NY / ONs): registro = fecha contractual
 *     del pago menos N días corridos. Prevalece si está cargado.
 *   - recordDateLagBdays: registro = pago ajustado Following menos N días hábiles AR.
 *   - Sin override: 1 día hábil (DEFAULT_RECORD_LAG_BDAYS). No se cargan lags de
 *     prospectos sin verificar.
 */

import {
  addArgBusinessDays,
  adjustFollowingBusinessDay,
  countArgBusinessDays,
  isArgBusinessDay,
  isTradingOnlyDay,
  subArgBusinessDays,
  subArgSessions,
} from "@/lib/calendarAR";
import type {
  BaseCashFlow,
  BondCatalogItem,
  CouponCutFlow,
  CouponCutoffStatus,
  ProjectedCashFlow,
} from "@/types/turbonos";

export type CutLegStatus = "cum" | "ex";

/**
 * far: el registro está a más de `windowBdays` hábiles; ambos plazos con cupón.
 * soon: el registro está dentro de la ventana; ambos plazos todavía con cupón.
 * split: hoy es el último día con cupón para CI; 24 hs ya opera ex.
 * ex_pending: ambos plazos ya operan ex y el pago todavía no se hizo.
 */
export type CouponCutPhase = "far" | "soon" | "split" | "ex_pending";

export interface CouponCutLeg {
  status: CutLegStatus;
  /** Fecha en que liquida una operación concertada en tradeDate. */
  settlementDate: string;
  /** Última fecha de concertación en este plazo que todavía cobra el pago. */
  lastCumTradeDate: string;
}

export interface CouponCutInfo {
  ticker: string;
  /** Rueda a la que aplica el estado: hoy si es hábil, si no la próxima rueda. */
  tradeDate: string;
  /** Fecha contractual del flujo (catálogo). */
  contractualDate: string;
  /** Fecha de pago efectiva (Following Business Day). */
  paymentDate: string;
  /** Fecha de registro: cobra quien tiene los títulos acreditados al cierre de este día. */
  recordDate: string;
  /** Días hábiles desde tradeDate hasta la fecha de registro (0 = hoy es el registro). */
  bdaysToRecord: number;
  phase: CouponCutPhase;
  ci: CouponCutLeg;
  h24: CouponCutLeg;
  /** Pago total por 100 VN originales en la moneda indicada, si se conoce. */
  amountPer100: number | null;
  interestPer100: number | null;
  amortizationPer100: number | null;
  /** Moneda del monto informado. */
  amountCurrency: "ARS" | "USD" | null;
  /** true si el monto se proyectó (CER, TAMAR, DL) en lugar de ser fijo. */
  amountIsProjected: boolean;
  /** Si el flujo incluye amortización, además de renta. */
  includesAmortization: boolean;
  /** Lag de registro aplicado (default 1 hábil u override del ticker). */
  recordLag: RecordDateLag;
}

export const DEFAULT_RECORD_LAG_BDAYS = 1;
export const DEFAULT_CUT_WINDOW_BDAYS = 5;

export type RecordDateLagSource = Pick<
  BondCatalogItem,
  "recordDateLagBdays" | "recordDateLagCalendarDays"
>;

export interface RecordDateLag {
  kind: "bdays" | "calendar";
  days: number;
  /** true si no hay override por ticker y se usa el default de 1 hábil. */
  isDefault: boolean;
}

function isPositiveInteger(n: number | undefined): n is number {
  return n !== undefined && Number.isInteger(n) && n > 0;
}

/** Lag de registro efectivo: días corridos si están cargados, si no hábiles (default 1). */
export function resolveRecordDateLag(src: RecordDateLagSource = {}): RecordDateLag {
  if (isPositiveInteger(src.recordDateLagCalendarDays)) {
    return { kind: "calendar", days: src.recordDateLagCalendarDays, isDefault: false };
  }
  if (isPositiveInteger(src.recordDateLagBdays)) {
    return { kind: "bdays", days: src.recordDateLagBdays, isDefault: false };
  }
  return { kind: "bdays", days: DEFAULT_RECORD_LAG_BDAYS, isDefault: true };
}

function subCalendarDays(iso: string, n: number): string {
  const ms = Date.parse(`${iso}T12:00:00Z`) - n * 86_400_000;
  return new Date(ms).toISOString().slice(0, 10);
}

export function firstBusinessDayOnOrAfter(iso: string): string {
  return isArgBusinessDay(iso) ? iso : adjustFollowingBusinessDay(iso);
}

/** Último día hábil AR menor o igual a la fecha. */
export function lastBusinessDayOnOrBefore(iso: string): string {
  return isArgBusinessDay(iso) ? iso : subArgBusinessDays(iso, 1);
}

/**
 * Fecha de pago ajustada (Following, hábiles AR) y fecha de registro de un flujo.
 * El registro en días hábiles se cuenta desde el pago ajustado; en días corridos,
 * desde la fecha contractual (como definen los indentures).
 */
export function computeFlowRecordDates(
  contractualDate: string,
  src: RecordDateLagSource = {}
): { adjustedPaymentDate: string; recordDate: string } {
  const adjustedPaymentDate = adjustFollowingBusinessDay(contractualDate);
  const lag = resolveRecordDateLag(src);
  const recordDate =
    lag.kind === "calendar"
      ? subCalendarDays(contractualDate, lag.days)
      : subArgBusinessDays(adjustedPaymentDate, lag.days);
  return { adjustedPaymentDate, recordDate };
}

/** Una operación que liquida en settlementDate cobra el flujo sii settlementDate <= recordDate. */
export function isFlowPayableForSettlement(
  flow: Pick<BaseCashFlow, "date">,
  settlementDate: string,
  src: RecordDateLagSource = {}
): boolean {
  return settlementDate <= computeFlowRecordDates(flow.date, src).recordDate;
}

const INDEXED_TYPES: ReadonlySet<BondCatalogItem["type"]> = new Set([
  "CER",
  "TAMAR",
  "DUAL_CER_TAMAR",
  "DUAL_TAMAR_DL",
  "DOLLAR_LINKED",
]);

function findProjection(
  flows: ProjectedCashFlow[] | undefined,
  contractualDate: string
): ProjectedCashFlow | undefined {
  return flows?.find((p) => p.date === contractualDate);
}

/**
 * Montos del flujo por 100 VN originales. Fijos (FIXED, HARD_DOLLAR, BOPREAL) salen
 * del catálogo; indexados (CER, TAMAR, duales, DL) solo de la proyección del motor DCF
 * (índice con su lag oficial). Sin proyección quedan en null: nunca se usa el cupón
 * base sin ajustar.
 */
export function resolveCutFlowAmounts(
  bond: BondCatalogItem,
  cf: BaseCashFlow,
  projectedFlows?: ProjectedCashFlow[]
): Pick<CouponCutFlow, "interest" | "amortization" | "total" | "currency" | "isProjected"> {
  if (INDEXED_TYPES.has(bond.type) || cf.isVariableCoupon) {
    const pf = findProjection(projectedFlows, cf.date);
    if (!pf) return { interest: null, amortization: null, total: null, currency: null, isProjected: true };
    return {
      interest: pf.nominalCoupon,
      amortization: pf.nominalPrincipal,
      total: pf.nominalAmount,
      currency: "ARS",
      isProjected: true,
    };
  }
  const interest = cf.interest ?? 0;
  const amortization = cf.amortization ?? 0;
  const total = cf.amount ?? interest + amortization;
  return {
    interest,
    amortization,
    total,
    currency: bond.currency === "ARS" ? "ARS" : "USD",
    isProjected: false,
  };
}

/**
 * Estado de corte entre Contado Inmediato (liquida ciDate) y 24 hs (liquida t1Date).
 * - CUTS_TODAY_IN_CI: algún flujo con ciDate <= recordDate < t1Date.
 * - EX_COUPON_BOTH: algún flujo con recordDate < ciDate cuyo pago es posterior a ciDate.
 * - NONE: ninguno de los anteriores.
 * cutFlows trae los flujos del estado informado con renta, amortización y moneda.
 */
export function getCouponCutoffStatus(
  bond: BondCatalogItem,
  tradeDate: string,
  ciDate: string,
  t1Date: string,
  opts: { projectedFlows?: ProjectedCashFlow[] } = {}
): CouponCutoffStatus {
  const cutsToday: CouponCutFlow[] = [];
  const exBoth: CouponCutFlow[] = [];
  const flows = [...bond.cashflows].sort((a, b) => a.date.localeCompare(b.date));
  for (const cf of flows) {
    const { adjustedPaymentDate, recordDate } = computeFlowRecordDates(cf.date, bond);
    if (adjustedPaymentDate <= ciDate) continue;
    const isCutToday = ciDate <= recordDate && recordDate < t1Date;
    const isExBoth = recordDate < ciDate;
    if (!isCutToday && !isExBoth) continue;
    const item: CouponCutFlow = {
      contractualDate: cf.date,
      adjustedPaymentDate,
      recordDate,
      ...resolveCutFlowAmounts(bond, cf, opts.projectedFlows),
    };
    if (isCutToday) cutsToday.push(item);
    else exBoth.push(item);
  }
  const status = cutsToday.length > 0 ? "CUTS_TODAY_IN_CI" : exBoth.length > 0 ? "EX_COUPON_BOTH" : "NONE";
  return {
    status,
    tradeDate,
    ciDate,
    t1Date,
    cutFlows: status === "CUTS_TODAY_IN_CI" ? cutsToday : status === "EX_COUPON_BOTH" ? exBoth : [],
  };
}

/**
 * Suma de los flujos cortados (renta + amortización) en una sola moneda.
 * null si algún flujo no tiene monto o si mezclan monedas.
 */
export function sumCutFlows(
  flows: CouponCutFlow[]
): { total: number; interest: number; amortization: number; currency: "ARS" | "USD" } | null {
  if (flows.length === 0) return null;
  const currency = flows[0].currency;
  if (currency === null) return null;
  let total = 0;
  let interest = 0;
  let amortization = 0;
  for (const f of flows) {
    if (f.currency !== currency || f.total === null) return null;
    total += f.total;
    interest += f.interest ?? 0;
    amortization += f.amortization ?? 0;
  }
  return { total, interest, amortization, currency };
}

function fixedAmounts(
  bond: BondCatalogItem,
  cf: BaseCashFlow
): { interest: number | null; amort: number | null; total: number | null; currency: "ARS" | "USD" | null } {
  if (bond.type === "DOLLAR_LINKED") {
    const interest = cf.usdInterest ?? null;
    const amort = cf.usdAmortization ?? null;
    const total =
      cf.usdAmount ?? (interest !== null || amort !== null ? (interest ?? 0) + (amort ?? 0) : null);
    // Monto en USD al A3500: se informa en USD (se cobra en pesos).
    return { interest, amort, total, currency: total !== null ? "USD" : null };
  }
  const variable =
    cf.isVariableCoupon ||
    bond.type === "CER" ||
    bond.type === "TAMAR" ||
    bond.type === "DUAL_CER_TAMAR" ||
    bond.type === "DUAL_TAMAR_DL";
  if (variable) return { interest: null, amort: null, total: null, currency: null };
  const interest = cf.interest ?? null;
  const amort = cf.amortization ?? null;
  const total =
    cf.amount ?? (interest !== null || amort !== null ? (interest ?? 0) + (amort ?? 0) : null);
  const currency = bond.currency === "USD" ? "USD" : "ARS";
  return { interest, amort, total, currency: total !== null ? currency : null };
}

/**
 * Estado de corte del próximo pago del bono para una rueda dada.
 * Devuelve null si el bono no tiene pagos futuros.
 */
export function computeCouponCut(
  bond: BondCatalogItem,
  todayISO: string,
  opts: {
    windowBdays?: number;
    /** Flujos proyectados de la valuación, para estimar montos variables (CER, TAMAR). */
    projectedFlows?: ProjectedCashFlow[];
  } = {}
): CouponCutInfo | null {
  const windowBdays = opts.windowBdays ?? DEFAULT_CUT_WINDOW_BDAYS;
  // Un día que se negocia sin liquidar es una rueda: lo operado liquida el hábil siguiente.
  const tradeDate = isTradingOnlyDay(todayISO) ? todayISO : firstBusinessDayOnOrAfter(todayISO);

  const flows = [...bond.cashflows].sort((a, b) => a.date.localeCompare(b.date));
  let cf: BaseCashFlow | undefined;
  let paymentDate = "";
  for (const f of flows) {
    const pay = adjustFollowingBusinessDay(f.date);
    // El pago del día ya no se puede capturar operando hoy.
    if (pay > tradeDate) {
      cf = f;
      paymentDate = pay;
      break;
    }
  }
  if (!cf) return null;

  const { recordDate } = computeFlowRecordDates(cf.date, bond);
  const lastCumCI = lastBusinessDayOnOrBefore(recordDate);
  const settleCI = firstBusinessDayOnOrAfter(tradeDate);
  const settle24 = addArgBusinessDays(tradeDate, 1);
  const ciStatus: CutLegStatus = settleCI <= recordDate ? "cum" : "ex";
  const h24Status: CutLegStatus = settle24 <= recordDate ? "cum" : "ex";

  const bdaysToRecord =
    lastCumCI >= tradeDate
      ? countArgBusinessDays(tradeDate, lastCumCI)
      : -countArgBusinessDays(lastCumCI, tradeDate);

  let phase: CouponCutPhase;
  if (ciStatus === "ex") phase = "ex_pending";
  else if (h24Status === "ex") phase = "split";
  else if (bdaysToRecord <= windowBdays) phase = "soon";
  else phase = "far";

  const fixed = fixedAmounts(bond, cf);
  let interest = fixed.interest;
  let amort = fixed.amort;
  let total = fixed.total;
  let currency = fixed.currency;
  let projected = false;
  const preferProjection = total === null || bond.type === "DOLLAR_LINKED";
  if (preferProjection && opts.projectedFlows) {
    const pf = opts.projectedFlows.find(
      (p) => p.date === cf!.date || (p.paymentDate ?? p.date) === paymentDate
    );
    if (pf) {
      interest = pf.nominalCoupon;
      amort = pf.nominalPrincipal;
      total = pf.nominalAmount;
      currency = "ARS";
      projected = true;
    }
  }
  if (bond.type === "DOLLAR_LINKED" && total !== null) projected = true;

  const includesAmortization =
    cf.date === bond.maturityDate ||
    (amort ?? cf.amortization ?? cf.realAmortization ?? cf.usdAmortization ?? 0) > 0;

  return {
    ticker: bond.ticker,
    tradeDate,
    contractualDate: cf.date,
    paymentDate,
    recordDate,
    bdaysToRecord,
    phase,
    ci: { status: ciStatus, settlementDate: settleCI, lastCumTradeDate: lastCumCI },
    h24: {
      status: h24Status,
      settlementDate: settle24,
      lastCumTradeDate: subArgSessions(lastCumCI, 1),
    },
    amountPer100: total,
    interestPer100: interest,
    amortizationPer100: amort,
    amountCurrency: currency,
    amountIsProjected: projected,
    includesAmortization,
    recordLag: resolveRecordDateLag(bond),
  };
}

/** Bonos cuyo corte cae dentro de la ventana (soon, split o ex_pending), ordenados por fecha de registro. */
export function listUpcomingCouponCuts(
  bonds: BondCatalogItem[],
  todayISO: string,
  opts: { windowBdays?: number; projectedFlowsByTicker?: Record<string, ProjectedCashFlow[]> } = {}
): CouponCutInfo[] {
  const out: CouponCutInfo[] = [];
  for (const b of bonds) {
    const info = computeCouponCut(b, todayISO, {
      windowBdays: opts.windowBdays,
      projectedFlows: opts.projectedFlowsByTicker?.[b.ticker],
    });
    if (info && info.phase !== "far") out.push(info);
  }
  return out.sort(
    (a, b) => a.recordDate.localeCompare(b.recordDate) || a.ticker.localeCompare(b.ticker)
  );
}

/** Texto corto para la UI: "con cupón" / "ex-cupón". */
export function legStatusLabel(s: CutLegStatus, includesAmortization = false): string {
  if (s === "cum") return includesAmortization ? "con pago" : "con cupón";
  return includesAmortization ? "ex-pago" : "ex-cupón";
}
