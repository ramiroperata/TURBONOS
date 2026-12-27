import { addDaysISO } from "@/engine/curveEngine";
import { addArgBusinessDays, adjustFollowingBusinessDay } from "@/lib/calendarAR";
import { accrualFraction } from "@/lib/dayCount";
import { computeFlowRecordDates } from "@/engine/couponCutEngine";
import { computeImpliedTEA, diffCalendarDays, teaToSemiannualYield } from "@/engine/dcfEngine";
import type { BaseCashFlow, CorporateBondItem, CorporateCallTerms, YieldToWorst } from "@/types/turbonos";

/** Preaviso supuesto cuando el prospecto no lo dice o no se leyó: el más común en ONs locales. */
export const DEFAULT_CALL_NOTICE_BDAYS = 10;

/** Por debajo de este plazo, anualizar un rescate da números sin sentido: se muestra el resultado directo. */
export const MIN_DAYS_TO_ANNUALIZE = 90;

/** Primer día en que el emisor puede pagar un rescate si lo anuncia en `settlementDate`. */
export function earliestCallDate(terms: CorporateCallTerms | undefined, settlementDate: string): string {
  if (terms?.minNoticeDays !== undefined) return addDaysISO(settlementDate, terms.minNoticeDays);
  return addArgBusinessDays(settlementDate, terms?.minNoticeBdays ?? DEFAULT_CALL_NOTICE_BDAYS);
}

interface DatedFlow {
  daysFromSettlement: number;
  nominalAmount: number;
}

/** Interés corrido (c/100 VN) entre el cupón anterior y `date`, sobre el residual de ese período. */
function accruedAt(item: CorporateBondItem, flows: BaseCashFlow[], date: string): number {
  const i = flows.findIndex((f) => f.date > date);
  if (i < 0) return 0;
  const next = flows[i];
  const start = next.accrualStart ?? flows[i - 1]?.date;
  const dayCount = item.dayCount ?? "30/360";
  const residual = next.residualBefore ?? 0;
  if (start) {
    return start >= date ? 0 : ((residual * item.couponTnaPct) / 100) * accrualFraction(dayCount, start, date);
  }
  // Primer flujo listado y sin inicio cargado: el período es el regular y termina en ese cupón.
  const pending = accrualFraction(dayCount, date, next.date);
  return Math.max(0, (next.interest ?? 0) - ((residual * item.couponTnaPct) / 100) * pending);
}

function toYield(kind: YieldToWorst["kind"], date: string, callPricePct: number | null, flows: DatedFlow[], price: number): YieldToWorst {
  const daysToDate = flows[flows.length - 1].daysFromSettlement;
  const teaPct = computeImpliedTEA(flows, price);
  return {
    kind,
    date,
    callPricePct,
    daysToDate,
    teaPct,
    saPct: teaPct === null ? null : teaToSemiannualYield(teaPct),
    directReturnPct: (flows.reduce((sum, f) => sum + f.nominalAmount, 0) / price - 1) * 100,
  };
}

/**
 * Rendimiento a cada escenario: el vencimiento y el primer día posible de cada escalón de rescate.
 * Dentro de un escalón el precio es constante, así que el rendimiento es monótono en la fecha: el
 * mínimo cae en el inicio o contra el escalón siguiente (o el vencimiento), que ya están en la lista.
 */
export function computeCallScenarios(item: CorporateBondItem, settlementDate: string, price: number): YieldToWorst[] {
  const flows = item.cashflows;
  if (!flows || !(price > 0)) return [];

  const pending = flows.flatMap((cf) => {
    const { adjustedPaymentDate, recordDate } = computeFlowRecordDates(cf.date, item);
    const days = diffCalendarDays(settlementDate, adjustedPaymentDate);
    if (days <= 0 || settlementDate > recordDate) return [];
    return [{ cf, date: cf.date, daysFromSettlement: days, nominalAmount: (cf.interest ?? 0) + (cf.amortization ?? 0) }];
  });
  if (pending.length === 0) return [];
  const scenarios = [toYield("MATURITY", adjustFollowingBusinessDay(item.maturityDate), null, pending, price)];

  const steps = item.callTerms?.steps ?? [];
  const earliest = earliestCallDate(item.callTerms, settlementDate);
  steps.forEach((step, i) => {
    const exercise = step.from > earliest ? step.from : earliest;
    const until = steps[i + 1]?.from ?? item.maturityDate;
    if (exercise >= until) return;
    const paid = pending.filter((f) => f.date <= exercise);
    const residual = pending.filter((f) => f.date > exercise).reduce((sum, f) => sum + (f.cf.amortization ?? 0), 0);
    if (!(residual > 0)) return;
    const payDate = adjustFollowingBusinessDay(exercise);
    const redemption = (residual * step.pricePct) / 100 + accruedAt(item, flows, exercise);
    const callFlows = [
      ...paid,
      { daysFromSettlement: diffCalendarDays(settlementDate, payDate), nominalAmount: redemption },
    ];
    scenarios.push(toYield("CALL", payDate, step.pricePct, callFlows, price));
  });
  return scenarios;
}

/**
 * Compara escenarios de plazos muy distintos: por rendimiento anualizado, salvo que falte
 * (pérdida fuera de escala), que es peor que cualquier otro.
 */
const rank = (s: YieldToWorst) => s.teaPct ?? (s.directReturnPct < 0 ? -Infinity : Infinity);

/** Peor caso para el que compra hoy. null si la ON no tiene la cláusula de rescate verificada. */
export function computeYieldToWorst(item: CorporateBondItem, settlementDate: string, price: number): YieldToWorst | null {
  if (!item.callTerms) return null;
  const scenarios = computeCallScenarios(item, settlementDate, price);
  return scenarios.length === 0 ? null : scenarios.reduce((worst, s) => (rank(s) < rank(worst) ? s : worst));
}
